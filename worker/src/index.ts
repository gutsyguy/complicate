import { verifyFirebaseToken } from "./auth";
import { preflight, withCors } from "./cors";
import { FILES_PATH_PREFIX, getFile, putFile } from "./files";
import { HttpError, jsonResponse } from "./http";

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (pathname === "/health" && request.method === "GET") {
    return jsonResponse(200, { ok: true });
  }

  if (pathname.startsWith(FILES_PATH_PREFIX)) {
    // Raw (still percent-encoded) segment: "%2F", "/" or ".." can never pass the id check.
    const id = pathname.slice(FILES_PATH_PREFIX.length);
    if (request.method === "PUT" || request.method === "GET") {
      const uid = await verifyFirebaseToken(request, env.FIREBASE_PROJECT_ID);
      return request.method === "PUT"
        ? putFile(request, env.FILES, uid, id)
        : getFile(env.FILES, uid, id);
    }
  }

  throw new HttpError(404, "not found");
}

/** Logs server-side failures without tokens, uids or file contents. */
function logServerError(requestId: string, status: number, err: unknown) {
  const cause = err instanceof HttpError ? err.cause : err;
  const errorName = cause instanceof Error ? cause.name : typeof cause;
  console.error(JSON.stringify({ requestId, status, error: errorName }));
}

/** Answers the request; errors become sanitized JSON responses. */
async function handle(request: Request, env: Env): Promise<Response> {
  try {
    return preflight(request, env) ?? (await route(request, env));
  } catch (err) {
    const requestId = crypto.randomUUID();
    if (err instanceof HttpError) {
      if (err.status < 500) return jsonResponse(err.status, { error: err.message }, err.headers);
      // The request id lets a user's report be matched to the log line.
      logServerError(requestId, err.status, err);
      return jsonResponse(err.status, { error: err.message, requestId }, err.headers);
    }
    logServerError(requestId, 500, err);
    return jsonResponse(500, { error: "internal error", requestId });
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    return withCors(request, env, await handle(request, env));
  },
} satisfies ExportedHandler<Env>;
