// Worker tests run inside the Workers runtime (Miniflare) with a fresh local D1 per test file.
// Versions pinned for Node 20.18: pool-workers 0.15.1 (= wrangler 4.86), vitest 4.1, vite 6.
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
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
