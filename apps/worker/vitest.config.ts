// Worker tests run inside the Workers runtime (Miniflare) with a fresh local D1 per test file.
// Node 22.23 (T48, 22 Nov 2026): pool-workers 0.23.0 (needs vitest 4.1, not 5), vitest 4.1.12, vite 6, wrangler 4.166.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // Test-only values; the real token is a Cloudflare secret / .dev.vars.
          bindings: {
            OWNER_TOKEN: "test-owner-token-0123456789abcdef0123456789",
            GEMINI_API_KEY: "test-gemini-key-not-real",
            // Tests use the guard limits as written in ai/quota.ts, not the deployed app's share (wrangler.jsonc vars).
            QUOTA_LIMITS: "",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
