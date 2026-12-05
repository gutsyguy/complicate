import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { HttpError } from "./http";

// Google's public keys for Firebase Auth ID tokens.
const GOOGLE_JWKS_URL = new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
);
const JWKS_FETCH_TIMEOUT_MS = 5_000;
const JWKS_REFETCH_COOLDOWN_MS = 30_000;
const JWKS_CACHE_MAX_AGE_MS = 10 * 60_000;
const CLOCK_TOLERANCE_SECONDS = 30;
const FIREBASE_ISSUER_PREFIX = "https://securetoken.google.com/";
// Firebase uids are alphanumeric; the uid becomes part of an R2 key, so nothing else is accepted.
const UID_PATTERN = /^[A-Za-z0-9]{1,128}$/;
const BEARER_PREFIX = "Bearer ";
// Only Google sign-in is offered; this rejects tokens from any other provider enabled by mistake.
const REQUIRED_SIGN_IN_PROVIDER = "google.com";

export const RETRY_AFTER_SECONDS = 5;

// Module scope: keys are cached for the lifetime of the isolate and refetched on an unknown `kid`.
const googleKeys = createRemoteJWKSet(GOOGLE_JWKS_URL, {
  timeoutDuration: JWKS_FETCH_TIMEOUT_MS,
  cooldownDuration: JWKS_REFETCH_COOLDOWN_MS,
  cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
});

// Errors that mean "this token is not acceptable". Anything else (key fetch timeout,
// bad key-server response or keys, network failure) is our problem, not the client's.
const INVALID_TOKEN_ERRORS = [
  errors.JWTClaimValidationFailed,
  errors.JWTExpired,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
  // A token without a `kid` matches every published key; it is the client's fault, not an outage.
  errors.JWKSMultipleMatchingKeys,
];

const unauthenticated = (cause?: unknown) =>
  new HttpError(401, "missing or invalid credentials", { cause });

/** Verifies the request's Firebase ID token and returns the caller's uid. */
export async function verifyFirebaseToken(request: Request, projectId: string): Promise<string> {
  const header = request.headers.get("Authorization");
  if (!header?.startsWith(BEARER_PREFIX)) throw unauthenticated();
  const token = header.slice(BEARER_PREFIX.length).trim();
  if (!token) throw unauthenticated();

  let subject: string | undefined;
  let firebaseClaim: unknown;
  try {
    const { payload } = await jwtVerify(token, googleKeys, {
      algorithms: ["RS256"],
      issuer: FIREBASE_ISSUER_PREFIX + projectId,
      audience: projectId,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["sub", "exp", "iat"],
    });
    subject = payload.sub;
    firebaseClaim = payload.firebase;
  } catch (err) {
    if (INVALID_TOKEN_ERRORS.some((errorClass) => err instanceof errorClass)) {
      throw unauthenticated(err);
    }
    // 503, not 401: the client should retry rather than sign the user out.
    throw new HttpError(503, "authentication temporarily unavailable", {
      cause: err,
      headers: { "Retry-After": String(RETRY_AFTER_SECONDS) },
    });
  }

  if (!subject || !UID_PATTERN.test(subject)) throw unauthenticated();
  if (signInProvider(firebaseClaim) !== REQUIRED_SIGN_IN_PROVIDER) throw unauthenticated();
  return subject;
}

/** Reads `firebase.sign_in_provider` from an untrusted claim without assuming its shape. */
function signInProvider(firebaseClaim: unknown): string | undefined {
  if (typeof firebaseClaim !== "object" || firebaseClaim === null) return undefined;
  const provider: unknown = (firebaseClaim as Record<string, unknown>).sign_in_provider;
  return typeof provider === "string" ? provider : undefined;
}
