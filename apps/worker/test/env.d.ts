declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    OWNER_TOKEN: string;
    TEST_MIGRATIONS: { name: string; queries: string[] }[];
  }
}
