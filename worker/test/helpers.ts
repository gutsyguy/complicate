import { SELF } from "cloudflare:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { vi } from "vitest";
import { TEST_FIREBASE_PROJECT_ID } from "./constants";

const GOOGLE_KEYS_HOST = "www.googleapis.com";
const TEST_KEY_ID = "test-key-1";
const SECOND_PUBLISHED_KEY_ID = "test-key-2";
const ONE_HOUR_SECONDS = 3600;

// Generated per test run and kept in memory, so no private key is ever committed.
const signingKeys = await generateKeyPair("RS256", { extractable: true });
const otherKeys = await generateKeyPair("RS256", { extractable: true });
const publicJwk = { ...(await exportJWK(signingKeys.publicKey)), kid: TEST_KEY_ID, alg: "RS256" };
// Google publishes several keys at once; a second one makes a token without `kid` ambiguous, as in production.
const secondPublishedKeys = await generateKeyPair("RS256", { extractable: true });
const secondPublicJwk = {
  ...(await exportJWK(secondPublishedKeys.publicKey)),
  kid: SECOND_PUBLISHED_KEY_ID,
  alg: "RS256",
};

/** Answers the Worker's fetch of Google's key set; every other fetch is untouched. */
export function mockGoogleKeys(state: "up" | "down") {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== GOOGLE_KEYS_HOST) return realFetch(input, init);
    if (state === "down") throw new TypeError("network connection lost");
    return Response.json({ keys: [publicJwk, secondPublicJwk] });
  });
}

interface TokenOptions {
  uid?: string;
  audience?: string;
  issuer?: string;
  issuedAt?: number;
  expiresAt?: number;
  signWithUnknownKey?: boolean;
  omitKeyId?: boolean;
  /** The `firebase` claim; defaults to a Google sign-in. */
  firebaseClaim?: unknown;
}

const GOOGLE_SIGN_IN = { sign_in_provider: "google.com" };

/** Mints a Firebase-shaped ID token signed by the mocked Google key. */
export async function mintToken(options: TokenOptions = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = "firebaseClaim" in options ? { firebase: options.firebaseClaim } : { firebase: GOOGLE_SIGN_IN };
  return new SignJWT(claims)
    .setProtectedHeader(options.omitKeyId ? { alg: "RS256" } : { alg: "RS256", kid: TEST_KEY_ID })
    .setSubject(options.uid ?? randomUid())
    .setAudience(options.audience ?? TEST_FIREBASE_PROJECT_ID)
    .setIssuer(options.issuer ?? `https://securetoken.google.com/${TEST_FIREBASE_PROJECT_ID}`)
    .setIssuedAt(options.issuedAt ?? now)
    .setExpirationTime(options.expiresAt ?? now + ONE_HOUR_SECONDS)
    .sign(options.signWithUnknownKey ? otherKeys.privateKey : signingKeys.privateKey);
}

/** A correctly-claimed token signed with HS256 instead of Google's RS256 keys. */
export async function mintTokenWithWrongAlgorithm() {
  return new SignJWT({ firebase: GOOGLE_SIGN_IN })
    .setProtectedHeader({ alg: "HS256", kid: TEST_KEY_ID })
    .setSubject(randomUid())
    .setAudience(TEST_FIREBASE_PROJECT_ID)
    .setIssuer(`https://securetoken.google.com/${TEST_FIREBASE_PROJECT_ID}`)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode("a-shared-secret-an-attacker-could-know"));
}

/** A fresh uid per test keeps tests independent of each other's stored files. */
export function randomUid() {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 28);
}

export const newFileId = (extension: "pdf" | "docx") => `${crypto.randomUUID()}.${extension}`;

export function pdfBytes(text = "resume") {
  return new TextEncoder().encode(`%PDF-1.7\n${text}\n%%EOF`);
}

export function docxBytes() {
  return new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);
}

export function pngBytes() {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
}

export async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function fileUrl(id: string) {
  return `https://worker.test/v1/files/${id}`;
}

export async function putFile(
  token: string | null,
  id: string,
  body: Uint8Array | ReadableStream<Uint8Array>,
  sha256?: string,
  origin?: string,
): Promise<Response> {
  const headers = new Headers();
  if (origin) headers.set("Origin", origin);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const hash = sha256 ?? (body instanceof Uint8Array ? await sha256Hex(body) : "0".repeat(64));
  headers.set("X-Content-SHA256", hash);
  return SELF.fetch(fileUrl(id), { method: "PUT", headers, body });
}

export function getFile(token: string | null, id: string, origin?: string): Promise<Response> {
  const headers = new Headers();
  if (origin) headers.set("Origin", origin);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return SELF.fetch(fileUrl(id), { headers });
}
