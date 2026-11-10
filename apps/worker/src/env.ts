export type Bindings = {
  DB: D1Database;
  OWNER_TOKEN: string;
  /** Workers Rate Limiting binding (wrangler.jsonc "ratelimits"). Optional: the code works without it. */
  AUTH_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
};
export type Env = { Bindings: Bindings };
