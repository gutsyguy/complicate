import { CONTENT_SHA256_HEADER, FILES_PATH_PREFIX } from "./files";

// The methods routed under FILES_PATH_PREFIX in index.ts.
const ALLOWED_METHODS = "GET, PUT";
const ALLOWED_REQUEST_HEADERS = `Authorization, Content-Type, ${CONTENT_SHA256_HEADER}`;
// Lets the browser client read the 503 backoff the Worker sends during a key outage.
const EXPOSED_RESPONSE_HEADERS = "Retry-After";
const PREFLIGHT_CACHE_SECONDS = 600;

/** The request's Origin if it exactly matches the configured one; an empty config allows none. */
function allowedOrigin(request: Request, env: Env): string | undefined {
  const origin = request.headers.get("Origin");
  return env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN ? origin : undefined;
}

/** Answers a CORS preflight for the files API, or returns undefined to let normal routing handle it. */
export function preflight(request: Request, env: Env): Response | undefined {
  if (request.method !== "OPTIONS") return undefined;
  if (!new URL(request.url).pathname.startsWith(FILES_PATH_PREFIX)) return undefined;
  const origin = allowedOrigin(request, env);
  if (!origin) return undefined;
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": ALLOWED_METHODS,
      "Access-Control-Allow-Headers": ALLOWED_REQUEST_HEADERS,
      "Access-Control-Max-Age": String(PREFLIGHT_CACHE_SECONDS),
      Vary: "Origin",
    },
  });
}

/** Returns a copy of the response with CORS headers for an allowed origin; never mutates the original. */
export function withCors(request: Request, env: Env, response: Response): Response {
  const copy = new Response(response.body, response);
  if (!copy.headers.get("Vary")?.includes("Origin")) copy.headers.append("Vary", "Origin");
  const origin = allowedOrigin(request, env);
  if (origin) {
    copy.headers.set("Access-Control-Allow-Origin", origin);
    copy.headers.set("Access-Control-Expose-Headers", EXPOSED_RESPONSE_HEADERS);
  }
  return copy;
}
