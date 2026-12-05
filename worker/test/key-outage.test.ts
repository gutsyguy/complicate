// Separate file: Google's keys are cached per isolate, so the outage must be the
// first thing this isolate's key cache ever sees.
import { beforeEach, expect, it, vi } from "vitest";
import { RETRY_AFTER_SECONDS } from "../src/auth";
import { TEST_ALLOWED_ORIGIN } from "./constants";
import { getFile, mintToken, mockGoogleKeys, newFileId, pdfBytes, putFile } from "./helpers";

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

it("returns 503 with a browser-readable Retry-After, not 401, when Google's keys can't be fetched", async () => {
  mockGoogleKeys("down");
  const token = await mintToken();
  for (const response of [
    await getFile(token, newFileId("pdf"), TEST_ALLOWED_ORIGIN),
    await putFile(token, newFileId("pdf"), pdfBytes(), undefined, TEST_ALLOWED_ORIGIN),
  ]) {
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe(String(RETRY_AFTER_SECONDS));
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(TEST_ALLOWED_ORIGIN);
    expect(response.headers.get("Access-Control-Expose-Headers")).toBe("Retry-After");
  }
});
