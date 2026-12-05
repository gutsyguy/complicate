import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_ALLOWED_ORIGIN, TEST_FIREBASE_PROJECT_ID } from "./test/constants.ts";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Local R2 simulation comes from the wrangler binding; only plain vars are overridden.
      remoteBindings: false,
      miniflare: {
        bindings: { FIREBASE_PROJECT_ID: TEST_FIREBASE_PROJECT_ID, ALLOWED_ORIGIN: TEST_ALLOWED_ORIGIN },
      },
    }),
  ],
});
