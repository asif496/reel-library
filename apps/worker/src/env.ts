export type Bindings = {
  DB: D1Database;
  OWNER_TOKEN: string;
  /** Workers Rate Limiting binding (wrangler.jsonc "ratelimits"). Optional: the code works without it. */
  AUTH_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  /** Gemini key (Cloudflare secret; added with the Explain route in T31). */
  GEMINI_API_KEY?: string;
  /** Groq key (Cloudflare secret, T50): backup for the summary and Bangla translation. Optional. */
  GROQ_API_KEY?: string;
  /** Workers AI binding (added to wrangler.jsonc in T31). */
  AI?: import("./ai/workers-ai").AiRunner;
  /** Vectorize index `reel-meaning` (T47): meaning fingerprints, id = reel id. Optional: search by words still works. */
  VECTORIZE?: import("./meaning").VectorIndex;
};
export type Env = { Bindings: Bindings };
