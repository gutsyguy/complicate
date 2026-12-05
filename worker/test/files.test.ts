import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { MAX_BYTES_PER_USER, MAX_FILE_BYTES, MAX_FILES_PER_USER } from "../src/files";
import {
  docxBytes,
  fileUrl,
  getFile,
  mintToken,
  mintTokenWithWrongAlgorithm,
  mockGoogleKeys,
  newFileId,
  pdfBytes,
  pngBytes,
  putFile,
  randomUid,
  sha256Hex,
} from "./helpers";

beforeEach(() => {
  vi.restoreAllMocks();
  mockGoogleKeys("up");
});

describe("upload and download", () => {
  it("round-trips a PDF with identical bytes, type and hash", async () => {
    const token = await mintToken();
    const id = newFileId("pdf");
    const bytes = pdfBytes();

    const upload = await putFile(token, id, bytes);
    expect(upload.status).toBe(201);
    expect(await upload.json()).toEqual({ id, size: bytes.length, contentType: "application/pdf" });

    const download = await getFile(token, id);
    expect(download.status).toBe(200);
    expect(download.headers.get("Content-Type")).toBe("application/pdf");
    expect(download.headers.get("Content-Disposition")).toBe(`attachment; filename="${id}"`);
    expect(download.headers.get("Cache-Control")).toBe("private, no-store");
    expect(download.headers.get("X-Content-SHA256")).toBe(await sha256Hex(bytes));
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
  });

  it("accepts a DOCX", async () => {
    const response = await putFile(await mintToken(), newFileId("docx"), docxBytes());
    expect(response.status).toBe(201);
  });

  it("treats a retry with the same hash as success and refuses a different file under the same id", async () => {
    const token = await mintToken();
    const id = newFileId("pdf");
    expect((await putFile(token, id, pdfBytes("v1"))).status).toBe(201);
    expect((await putFile(token, id, pdfBytes("v1"))).status).toBe(200);
    const conflict = await putFile(token, id, pdfBytes("v2"));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "a different file already exists with this id" });

    const download = await getFile(token, id);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(pdfBytes("v1"));
  });
});

describe("isolation between users", () => {
  it("never lets one user read or overwrite another user's file", async () => {
    const alice = await mintToken({ uid: randomUid() });
    const bob = await mintToken({ uid: randomUid() });
    const id = newFileId("pdf");
    await putFile(alice, id, pdfBytes("alice"));

    expect((await getFile(bob, id)).status).toBe(404);
    // Bob's PUT with the same id lands in Bob's own space, not over Alice's file.
    expect((await putFile(bob, id, pdfBytes("bob"))).status).toBe(201);
    const aliceCopy = await getFile(alice, id);
    expect(new Uint8Array(await aliceCopy.arrayBuffer())).toEqual(pdfBytes("alice"));
    const bobCopy = await getFile(bob, id);
    expect(new Uint8Array(await bobCopy.arrayBuffer())).toEqual(pdfBytes("bob"));
  });
});

describe("authentication", () => {
  const now = () => Math.floor(Date.now() / 1000);

  it.each([
    ["no token", async () => null],
    ["a malformed token", async () => "not-a-jwt"],
    ["an expired token", async () => mintToken({ issuedAt: now() - 7200, expiresAt: now() - 3600 })],
    ["another project's token", async () => mintToken({ audience: "someone-else" })],
    ["a token from another issuer", async () => mintToken({ issuer: "https://evil.example" })],
    ["a token signed by an unknown key", async () => mintToken({ signWithUnknownKey: true })],
    ["a token without a key id", async () => mintToken({ omitKeyId: true })],
    ["a token using another algorithm", mintTokenWithWrongAlgorithm],
    ["a uid that is unsafe in a storage key", async () => mintToken({ uid: "../other" })],
    ["a password sign-in", async () => mintToken({ firebaseClaim: { sign_in_provider: "password" } })],
    ["an anonymous sign-in", async () => mintToken({ firebaseClaim: { sign_in_provider: "anonymous" } })],
    ["a token without a firebase claim", async () => mintToken({ firebaseClaim: undefined })],
    ["a non-object firebase claim", async () => mintToken({ firebaseClaim: "google.com" })],
  ])("rejects %s with 401 on upload and download", async (_label, makeToken) => {
    const token = await makeToken();
    const id = newFileId("pdf");
    const upload = await putFile(token, id, pdfBytes());
    expect(upload.status).toBe(401);
    expect(await upload.json()).toEqual({ error: "missing or invalid credentials" });
    expect((await getFile(token, id)).status).toBe(401);
  });
});

describe("file validation", () => {
  it("rejects a declared size over 10 MB with 413", async () => {
    const tooBig = new Uint8Array(MAX_FILE_BYTES + 1);
    tooBig.set(pdfBytes());
    const response = await putFile(await mintToken(), newFileId("pdf"), tooBig);
    expect(response.status).toBe(413);
  });

  it("rejects an oversized body sent without a length with 413", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    chunk.set(pdfBytes());
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_FILE_BYTES) return controller.close();
        controller.enqueue(chunk.slice());
        sent += chunk.byteLength;
      },
    });
    const response = await putFile(await mintToken(), newFileId("pdf"), stream);
    expect(response.status).toBe(413);
  });

  it.each([
    ["a PNG", newFileId("pdf"), pngBytes()],
    ["a PDF named .docx", newFileId("docx"), pdfBytes()],
    ["a DOCX named .pdf", newFileId("pdf"), docxBytes()],
  ])("rejects %s with 415", async (_label, id, bytes) => {
    expect((await putFile(await mintToken(), id, bytes)).status).toBe(415);
  });

  it("rejects an empty body with 400", async () => {
    expect((await putFile(await mintToken(), newFileId("pdf"), new Uint8Array(0))).status).toBe(400);
  });

  it.each([["a malformed", "nope"], ["an empty", ""]])("rejects %s hash with 400", async (_label, hash) => {
    const response = await putFile(await mintToken(), newFileId("pdf"), pdfBytes(), hash);
    expect(response.status).toBe(400);
  });

  it("rejects a missing hash header with 400", async () => {
    const response = await SELF.fetch(fileUrl(newFileId("pdf")), {
      method: "PUT",
      headers: { Authorization: `Bearer ${await mintToken()}` },
      body: pdfBytes(),
    });
    expect(response.status).toBe(400);
  });

  it.each([
    "not-a-uuid.pdf",
    `${crypto.randomUUID()}.exe`,
    `${crypto.randomUUID()}.PDF`,
    `..%2F${crypto.randomUUID()}.pdf`,
    `${crypto.randomUUID()}.pdf/`,
    "",
  ])("rejects the id '%s' with 400 on upload and download", async (id) => {
    const token = await mintToken();
    expect((await getFile(token, id)).status).toBe(400);
    expect((await putFile(token, id, pdfBytes())).status).toBe(400);
  });
});

describe("quota", () => {
  it(`refuses file number ${MAX_FILES_PER_USER + 1} with 507`, async () => {
    const token = await mintToken();
    for (let i = 0; i < MAX_FILES_PER_USER; i++) {
      expect((await putFile(token, newFileId("pdf"), pdfBytes(`v${i}`))).status).toBe(201);
    }
    const response = await putFile(token, newFileId("pdf"), pdfBytes("one too many"));
    expect(response.status).toBe(507);
  });

  it(`refuses bytes past ${MAX_BYTES_PER_USER / MAX_FILE_BYTES} full-size files, but still answers retries`, async () => {
    const token = await mintToken();
    const fullSizeFile = new Uint8Array(MAX_FILE_BYTES); // exactly at the per-file limit: accepted
    fullSizeFile.set(pdfBytes());
    const ids = Array.from({ length: MAX_BYTES_PER_USER / MAX_FILE_BYTES }, () => newFileId("pdf"));
    for (const id of ids) {
      expect((await putFile(token, id, fullSizeFile)).status).toBe(201);
    }

    expect((await putFile(token, newFileId("pdf"), pdfBytes())).status).toBe(507);
    expect((await putFile(token, ids[0] ?? "", fullSizeFile)).status).toBe(200);
  });
});

describe("failures", () => {
  const storageFailure = (): Promise<never> => Promise.reject(new Error("R2 internal detail"));

  it.each([
    ["checking for an existing file fails", "PUT", { head: storageFailure }],
    ["the write fails", "PUT", { head: async (): Promise<null> => null, list: (o: R2ListOptions) => env.FILES.list(o), put: storageFailure }],
    ["the read fails", "GET", { get: storageFailure }],
  ])("returns 502 without leaking details when %s", async (_label, method, bucket) => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const uid = randomUid();
    const token = await mintToken({ uid });
    const bytes = pdfBytes();
    const request = new Request<unknown, IncomingRequestCfProperties>(fileUrl(newFileId("pdf")), {
      method,
      headers: { Authorization: `Bearer ${token}`, "X-Content-SHA256": await sha256Hex(bytes) },
      body: method === "PUT" ? bytes : null,
    });

    const response = await worker.fetch(request, { ...env, FILES: bucket as unknown as R2Bucket });

    expect(response.status).toBe(502);
    const body = await response.json<{ error: string; requestId: string }>();
    expect(body.error).toBe("storage unavailable");
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(errorLog).toHaveBeenCalledOnce();
    const logLine = String(errorLog.mock.calls[0]?.[0]);
    expect(logLine).toContain(body.requestId);
    for (const secret of [token, uid, "R2 internal detail"]) expect(logLine).not.toContain(secret);
  });

  it("answers health checks and 404s unknown routes", async () => {
    expect((await SELF.fetch("https://worker.test/health")).status).toBe(200);
    expect((await SELF.fetch("https://worker.test/v1/other")).status).toBe(404);
    expect((await SELF.fetch(fileUrl(newFileId("pdf")), { method: "DELETE" })).status).toBe(404);
  });
});
