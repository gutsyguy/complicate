import { HttpError, jsonResponse } from "./http";

const MIB = 1024 * 1024;
export const MAX_FILE_BYTES = 10 * MIB;
export const MAX_FILES_PER_USER = 50;
export const MAX_BYTES_PER_USER = 100 * MIB;
const FILE_TOO_LARGE_MESSAGE = `file exceeds ${MAX_FILE_BYTES / MIB}MB limit`;

// Readers accept a PDF whose "%PDF-" marker appears anywhere in the first 1024 bytes.
const PDF_MARKER_SEARCH_BYTES = 1024;
const PDF_MARKER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
const ZIP_LOCAL_FILE_HEADER = [0x50, 0x4b, 0x03, 0x04]; // "PK\x03\x04"; DOCX is a zip container

// The client generates ids with crypto.randomUUID(), so a retry reuses the same id.
const FILE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx)$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
export const CONTENT_SHA256_HEADER = "X-Content-SHA256";
export const FILES_PATH_PREFIX = "/v1/files/";

const CONTENT_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;
type ResumeType = keyof typeof CONTENT_TYPES;

interface StoredFile {
  id: string;
  size: number;
  contentType: string;
}

const userPrefix = (uid: string) => `users/${uid}/`;

/** Validates the id from the URL and returns its declared type. */
function parseFileId(id: string): ResumeType {
  const match = FILE_ID_PATTERN.exec(id);
  if (!match) throw new HttpError(400, "invalid file id");
  return match[1] as ResumeType;
}

/** Runs an R2 call, turning storage failures into a 502 without leaking R2's message. */
async function storage<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    throw new HttpError(502, "storage unavailable", { cause: err });
  }
}

function startsWithBytes(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false;
  return prefix.every((byte, i) => bytes[offset + i] === byte);
}

/** Detects a resume type from the file's own bytes; the client's claims are not trusted. */
export function detectResumeType(bytes: Uint8Array): ResumeType | null {
  if (startsWithBytes(bytes, ZIP_LOCAL_FILE_HEADER)) return "docx";
  const searchEnd = Math.min(bytes.length, PDF_MARKER_SEARCH_BYTES) - PDF_MARKER.length;
  for (let offset = 0; offset <= searchEnd; offset++) {
    if (startsWithBytes(bytes, PDF_MARKER, offset)) return "pdf";
  }
  return null;
}

/**
 * Reads the whole body, aborting as soon as it passes `limit`, so a missing or
 * understated Content-Length cannot get an oversized body through.
 */
async function readBodyWithLimit(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new HttpError(413, FILE_TOO_LARGE_MESSAGE);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function assertWithinQuota(bucket: R2Bucket, uid: string, incomingBytes: number) {
  const listing = await storage(() => bucket.list({ prefix: userPrefix(uid) }));
  const usedBytes = listing.objects.reduce((sum, object) => sum + object.size, 0);
  if (
    listing.truncated ||
    listing.objects.length >= MAX_FILES_PER_USER ||
    usedBytes + incomingBytes > MAX_BYTES_PER_USER
  ) {
    throw new HttpError(507, "storage quota reached");
  }
}

/** Answers a PUT for an id that already exists: a retry of the same file, or a conflict. */
function respondToExistingFile(existing: R2Object, id: string, sha256: string) {
  if (existing.customMetadata?.sha256 !== sha256) {
    throw new HttpError(409, "a different file already exists with this id");
  }
  const stored: StoredFile = {
    id,
    size: existing.size,
    contentType: existing.httpMetadata?.contentType ?? "application/octet-stream",
  };
  return jsonResponse(200, stored);
}

/**
 * Stores a resume at users/{uid}/{id}. Idempotent: re-sending the same id with the
 * same hash succeeds without writing; a different hash for an existing id is refused,
 * so a stored version can never be swapped.
 *
 * The hash is computed by the extension and stored as given, not re-computed here,
 * to stay inside the Workers free-plan CPU limit. It identifies which bytes the
 * client meant to send; revisit if the measured CPU time leaves room to verify it.
 */
export async function putFile(request: Request, bucket: R2Bucket, uid: string, id: string) {
  const declaredType = parseFileId(id);
  const sha256 = request.headers.get(CONTENT_SHA256_HEADER)?.toLowerCase() ?? "";
  if (!SHA256_HEX_PATTERN.test(sha256)) {
    throw new HttpError(400, `missing or invalid ${CONTENT_SHA256_HEADER} header`);
  }
  // Early rejection only; a missing or false header is caught by readBodyWithLimit.
  const declaredLength = Number(request.headers.get("Content-Length") ?? 0);
  if (declaredLength > MAX_FILE_BYTES) throw new HttpError(413, FILE_TOO_LARGE_MESSAGE);

  const key = userPrefix(uid) + id;
  const existing = await storage(() => bucket.head(key));
  if (existing) return respondToExistingFile(existing, id, sha256);

  const bytes = await readBodyWithLimit(request.body, MAX_FILE_BYTES);
  if (bytes.length === 0) throw new HttpError(400, "empty file");
  if (detectResumeType(bytes) !== declaredType) {
    throw new HttpError(415, "only PDF and DOCX files are accepted, matching the id's extension");
  }
  await assertWithinQuota(bucket, uid, bytes.length);

  const contentType = CONTENT_TYPES[declaredType];
  // "Only if no object exists": a concurrent PUT of the same id can never overwrite.
  const written = await storage(() =>
    bucket.put(key, bytes, {
      httpMetadata: { contentType },
      customMetadata: { sha256 },
      onlyIf: { etagDoesNotMatch: "*" },
    }),
  );
  if (!written) {
    const winner = await storage(() => bucket.head(key));
    if (!winner) throw new HttpError(502, "storage unavailable");
    return respondToExistingFile(winner, id, sha256);
  }
  const stored: StoredFile = { id, size: bytes.length, contentType };
  return jsonResponse(201, stored);
}

/** Streams users/{uid}/{id} back to its owner. Other users' ids are simply not found. */
export async function getFile(bucket: R2Bucket, uid: string, id: string) {
  const declaredType = parseFileId(id);
  const object = await storage(() => bucket.get(userPrefix(uid) + id));
  if (!object) throw new HttpError(404, "file not found");

  const headers = new Headers({
    "Content-Type": object.httpMetadata?.contentType ?? CONTENT_TYPES[declaredType],
    "Content-Length": String(object.size),
    "Content-Disposition": `attachment; filename="${id}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const sha256 = object.customMetadata?.sha256;
  if (sha256) headers.set(CONTENT_SHA256_HEADER, sha256);
  return new Response(object.body, { headers });
}
