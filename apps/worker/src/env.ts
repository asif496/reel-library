export type Bindings = {
  DB: D1Database;
  OWNER_TOKEN: string;
  /** Workers Rate Limiting binding (wrangler.jsonc "ratelimits"). Optional: the code works without it. */
  AUTH_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  /** Gemini key (Cloudflare secret; added with the Explain route in T31). */
  GEMINI_API_KEY?: string;
  /** Groq key (Cloudflare secret, T50): backup for the summary and Bangla translation. Optional. */
  GROQ_API_KEY?: string;
  /** Google Fact Check Tools key (Cloudflare secret, T40): claim reviews. Optional: that source is skipped. */
  FACT_CHECK_API_KEY?: string;
  /** Tavily key (T40): web search, 1 basic credit per check. Optional: skipped until the owner adds one. */
  TAVILY_API_KEY?: string;
  /** Workers AI binding (added to wrangler.jsonc in T31). */
  AI?: import("./ai/workers-ai").AiRunner;
  /** Vectorize index `reel-meaning` (T47): meaning fingerprints, id = reel id. Optional: search by words still works. */
  VECTORIZE?: import("./meaning").VectorIndex;
  /** Google sign-in for the demo (T64, Cloudflare secrets). Both unset = Google sign-in off (the owner app). */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Emails allowed to sign in with Google, comma or space separated. Unset or empty = nobody (fails closed). */
  ALLOWED_EMAILS?: string;
  /** Per-app guard limits (T65 var), e.g. "workers_ai:neurons=2500,tavily:credits=300". Unset = QUOTAS as written. */
  QUOTA_LIMITS?: string;
  /** "on" (demo only, T69): visitors without sign-in may read the instance owner's sample library (GET only). */
  GUEST_VIEW?: string;
  /** "1" (demo only, T69): every AI route answers 403 ai_off and the meaning Cron is skipped. */
  AI_OFF?: string;
};
/** `uid` = the signed-in user (src/users.ts), set by the auth middleware before any /v1 route runs. */
export type Env = { Bindings: Bindings; Variables: { uid: string; guest?: boolean } };
