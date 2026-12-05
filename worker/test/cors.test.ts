import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_ALLOWED_ORIGIN } from "./constants";
import { fileUrl, mintToken, mockGoogleKeys, newFileId, pdfBytes, putFile } from "./helpers";

const OTHER_ORIGIN = "https://evil.example";

beforeEach(() => {
  vi.restoreAllMocks();
  mockGoogleKeys("up");
});

function preflight(origin: string, path = fileUrl(newFileId("pdf"))) {
  return SELF.fetch(path, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "authorization, x-content-sha256",
    },
  });
}

describe("CORS", () => {
  it("answers a preflight from the allowed origin", async () => {
    const response = await preflight(TEST_ALLOWED_ORIGIN);
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(TEST_ALLOWED_ORIGIN);
    expect(response.headers.get("Access-Control-Allow-Methods")).toContain("PUT");
    expect(response.headers.get("Access-Control-Allow-Headers")).toContain("X-Content-SHA256");
    expect(response.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
  });

  it("does not answer a preflight from another origin or outside the files API", async () => {
    const otherOrigin = await preflight(OTHER_ORIGIN);
    expect(otherOrigin.status).toBe(404);
    expect(otherOrigin.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const otherPath = await preflight(TEST_ALLOWED_ORIGIN, "https://worker.test/health");
    expect(otherPath.status).toBe(404);
  });

  it("adds CORS headers to successes and errors for the allowed origin", async () => {
    const created = await putFile(await mintToken(), newFileId("pdf"), pdfBytes(), undefined, TEST_ALLOWED_ORIGIN);
    const rejected = await putFile(null, newFileId("pdf"), pdfBytes(), undefined, TEST_ALLOWED_ORIGIN);
    expect(created.status).toBe(201);
    expect(rejected.status).toBe(401);
    for (const response of [created, rejected]) {
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(TEST_ALLOWED_ORIGIN);
      expect(response.headers.get("Access-Control-Expose-Headers")).toBe("Retry-After");
      expect(response.headers.get("Vary")).toContain("Origin");
    }
  });

  it("adds no CORS grant for another origin or a request without one", async () => {
    for (const origin of [OTHER_ORIGIN, undefined]) {
      const response = await putFile(await mintToken(), newFileId("pdf"), pdfBytes(), undefined, origin);
      expect(response.status).toBe(201);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(response.headers.get("Vary")).toContain("Origin");
    }
  });
});
