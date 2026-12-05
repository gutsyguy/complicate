/** An error that maps to a fixed HTTP status and a message that is safe to show clients. */
export class HttpError extends Error {
  readonly headers: HeadersInit | undefined;

  constructor(
    readonly status: number,
    message: string,
    options?: { cause?: unknown; headers?: HeadersInit },
  ) {
    super(message, { cause: options?.cause });
    this.name = "HttpError";
    this.headers = options?.headers;
  }
}

export function jsonResponse(status: number, body: unknown, headers?: HeadersInit): Response {
  const response = Response.json(body, { status, headers });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
