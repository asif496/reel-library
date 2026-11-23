// Quota guard (F5, US-9): every outside AI/search call spends from a daily counter first and fails closed.
// Each service counts on its own day (Gemini resets at midnight Pacific time). Guard limits are 95% of the
// free limits in docs/limits.md, leaving room for other use of the same account.
import { Hono } from "hono";
import type { Env } from "../env";
import { OWNER, uidOf } from "../users";

export type QuotaDef = {
  provider: string;
  unit: string;
  label: string;
  /** Guard limit per day, or per month when `period` is "month" (not the provider's full free limit). */
  limit: number;
  /** IANA time zone whose midnight starts the provider's day. */
  tz: string;
  /** "month" = the counter starts again on the 1st (Tavily, T40). Default: every day. */
  period?: "month";
};

export const QUOTAS: readonly QuotaDef[] = [
  {
    provider: "gemini_flash_lite",
    unit: "requests",
    label: "Gemini Flash Lite",
    limit: 475,
    tz: "America/Los_Angeles",
  },
  {
    provider: "workers_ai",
    unit: "neurons",
    label: "Workers AI (speech backup, meaning search)",
    limit: 9_500,
    tz: "UTC",
  },
  { provider: "groq_chat", unit: "requests", label: "Groq (summary backup)", limit: 950, tz: "UTC" },
  { provider: "groq_chat", unit: "tokens", label: "Groq tokens", limit: 190_000, tz: "UTC" },
  // Claim checks (T40). Fact Check has 300/min and no daily cap, Wikipedia needs no key: both limits are our own
  // fuses against a loop. Tavily Free is 1,000 credits a month (basic search = 1 credit).
  { provider: "factcheck", unit: "requests", label: "Google Fact Check", limit: 2_000, tz: "UTC" },
  { provider: "wikipedia", unit: "requests", label: "Wikipedia", limit: 2_000, tz: "UTC" },
  { provider: "tavily", unit: "credits", label: "Tavily web search (month)", limit: 950, tz: "UTC", period: "month" },
];

export const D1_MAX_BYTES = 500 * 1024 * 1024;

// ---- Per-friend daily caps (T65, demo) ----------------------------------------------------------
// Each friend gets their own counters in quota_ledger (provider "user:<uid>:ai" / "user:<uid>:check"), spent
// before the shared counter. The owner has none. The day starts at midnight Bangladesh time.
export const FRIEND_AI_PER_DAY = 20;
export const FRIEND_CHECKS_PER_DAY = 5;

export function friendQuota(uid: string, kind: "ai" | "check"): QuotaDef {
  return kind === "ai"
    ? { provider: `user:${uid}:ai`, unit: "requests", label: "demo AI", limit: FRIEND_AI_PER_DAY, tz: "Asia/Dhaka" }
    : {
        provider: `user:${uid}:check`,
        unit: "checks",
        label: "demo claim-check",
        limit: FRIEND_CHECKS_PER_DAY,
        tz: "Asia/Dhaka",
      };
}

// ---- Per-app limits (T65) -----------------------------------------------------------------------
// Two apps (owner + demo) share Workers AI (per Cloudflare account) and the Tavily key. The var QUOTA_LIMITS,
// e.g. "workers_ai:neurons=2500,tavily:credits=300", lowers or raises a guard limit for this app only. It is set
// from env at the start of every request and Cron run (the same value for the whole deploy). Bad entries are ignored.
let overrides = new Map<string, number>();
let overrideSpec: string | undefined;

export function setLimitOverrides(spec: string | undefined) {
  if (spec === overrideSpec) return;
  overrideSpec = spec;
  overrides = new Map();
  for (const part of (spec ?? "").split(/[,;\s]+/)) {
    const m = /^([a-z0-9_]+):([a-z_]+)=(\d{1,9})$/.exec(part.trim());
    if (m && QUOTAS.some((q) => q.provider === m[1] && q.unit === m[2])) overrides.set(`${m[1]}:${m[2]}`, +m[3]);
  }
}

/** The guard limit in force for this app. */
export const limitOf = (def: QuotaDef): number => overrides.get(`${def.provider}:${def.unit}`) ?? def.limit;

// ---- Days in a provider's time zone -------------------------------------------------------------

function localParts(tz: string, ms: number) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second };
}

/** Milliseconds the zone is ahead of UTC at instant `ms` (negative west of UTC). */
function offsetMs(tz: string, ms: number) {
  const p = localParts(tz, ms);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ms / 1000) * 1000;
}

/** The provider's current day as `YYYY-MM-DD`, or month as `YYYY-MM` (the `quota_ledger.period` value). */
export function periodKey(def: QuotaDef, now: number): string {
  const p = localParts(def.tz, now * 1000);
  const month = `${p.y}-${String(p.m).padStart(2, "0")}`;
  return def.period === "month" ? month : `${month}-${String(p.d).padStart(2, "0")}`;
}

/** Unix seconds of the provider's next midnight (or the 1st of next month), when the counter starts again at 0. */
export function resetsAt(def: QuotaDef, now: number): number {
  const p = localParts(def.tz, now * 1000);
  const nextLocalMidnight = def.period === "month" ? Date.UTC(p.y, p.m, 1) : Date.UTC(p.y, p.m - 1, p.d + 1);
  const guess = nextLocalMidnight - offsetMs(def.tz, now * 1000);
  return (nextLocalMidnight - offsetMs(def.tz, guess)) / 1000; // second pass handles a DST change overnight
}

// ---- Spend and read -----------------------------------------------------------------------------

export type SpendResult = { ok: true; used: number; limit: number } | { ok: false; resets_at: number };

/** Atomically add `n` to today's counter. `ok: false` = over the limit: do NOT call the provider. */
export async function spendQuota(
  db: D1Database,
  def: QuotaDef,
  n = 1,
  now = Math.floor(Date.now() / 1000),
): Promise<SpendResult> {
  const period = periodKey(def, now);
  const limit = limitOf(def);
  if (!Number.isInteger(n) || n < 1) throw new Error("quota spend must be a positive integer");
  const [, upd] = await db.batch([
    db
      .prepare("INSERT OR IGNORE INTO quota_ledger (provider, period, unit, limit_value) VALUES (?, ?, ?, ?)")
      .bind(def.provider, period, def.unit, limit),
    db
      .prepare(
        `UPDATE quota_ledger SET used = used + ?, limit_value = ?, updated_at = unixepoch()
         WHERE provider = ? AND period = ? AND unit = ? AND used + ? <= ?
         RETURNING used`,
      )
      .bind(n, limit, def.provider, period, def.unit, n, limit),
  ]);
  const row = upd.results[0] as { used: number } | undefined;
  return row ? { ok: true, used: row.used, limit } : { ok: false, resets_at: resetsAt(def, now) };
}

/** Today's use of every guarded service, plus the database size (for the quota screen). A friend (T65) sees their
 *  own two caps first. */
export async function quotaStatus(
  db: D1Database,
  now = Math.floor(Date.now() / 1000),
  shared: readonly QuotaDef[] = QUOTAS,
  uid?: string,
) {
  const defs =
    uid && uid !== OWNER
      ? [
          { ...friendQuota(uid, "ai"), label: "Your AI requests today" },
          { ...friendQuota(uid, "check"), label: "Your claim checks today" },
          ...shared,
        ]
      : shared;
  const periods = [...new Set(defs.map((d) => periodKey(d, now)))];
  const res = await db
    .prepare(
      `SELECT provider, period, unit, used FROM quota_ledger WHERE period IN (${periods.map(() => "?").join(",")})`,
    )
    .bind(...periods)
    .all<{ provider: string; period: string; unit: string; used: number }>();
  const used = new Map(res.results.map((r) => [`${r.provider}|${r.period}|${r.unit}`, r.used]));
  return {
    services: defs.map((d) => ({
      key: `${d.provider}:${d.unit}`,
      label: d.label,
      unit: d.unit,
      used: used.get(`${d.provider}|${periodKey(d, now)}|${d.unit}`) ?? 0,
      limit: limitOf(d),
      resets_at: resetsAt(d, now),
      period: d.period ?? "day",
    })),
    db_size_bytes: res.meta.size_after ?? null,
    db_max_bytes: D1_MAX_BYTES,
  };
}

// GET /v1/quota (auth: the /v1/* middleware in index.ts). Read only.
export const quota = new Hono<Env>();
quota.get("/quota", async (c) => c.json(await quotaStatus(c.env.DB, undefined, QUOTAS, uidOf(c))));
