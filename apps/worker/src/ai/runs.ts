// Guarded provider calls (F4/F5): the ONLY way code may call an outside AI service.
// 1. spend quota first (fails closed: over the limit = the provider is never called),
// 2. log the call in analysis_runs, 3. mark it done or failed. Quota is not refunded on failure,
// because providers count failed calls too.
import { spendQuota, type QuotaDef } from "./quota";

/** Kinds the schema allows (CHECK in 0005); verify is for F9 later (T41). */
export type RunKind = "transcribe" | "summarize" | "translate" | "extract_claims";

export class QuotaExceeded extends Error {
  constructor(
    readonly label: string,
    readonly resets_at: number,
  ) {
    super(`quota_exceeded:${label}`);
    this.name = "QuotaExceeded";
  }
}

/** A provider answered with an error status (or timed out). Holds no request details, so never a key. */
export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    detail = "",
  ) {
    super(`${provider} ${status}${detail ? " " + detail : ""}`.slice(0, 300));
    this.name = "ProviderError";
  }
}

export interface CallOptions {
  reelId: string;
  kind: RunKind;
  quota: QuotaDef;
  /** Quota units to spend before the call (requests, neurons, ...). */
  units: number;
  /** Provider name stored in analysis_runs (gemini, workers_ai, ...). */
  provider: string;
  model: string;
  promptVersion: string;
  inputHash: string;
}

/** Given to the provider call. `spendRetry` spends quota for one more request to the same provider (T52:
 *  Gemini "busy" retry); false = over the limit, so the extra request must not be sent. */
export interface CallContext {
  spendRetry: () => Promise<boolean>;
}

export interface CallResult<T> {
  result: T;
  tokensIn?: number;
  tokensOut?: number;
  unitsUsed?: number;
}

export async function guardedCall<T>(
  db: D1Database,
  o: CallOptions,
  fn: (ctx: CallContext) => Promise<CallResult<T>>,
): Promise<{ runId: string; result: T }> {
  const spent = await spendQuota(db, o.quota, o.units);
  if (!spent.ok) throw new QuotaExceeded(o.quota.label, spent.resets_at);

  const runId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO analysis_runs (id, reel_id, kind, provider, model, prompt_version, input_hash, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'running')`,
    )
    .bind(runId, o.reelId, o.kind, o.provider, o.model, o.promptVersion, o.inputHash)
    .run();
  let extraUnits = 0;
  const ctx: CallContext = {
    spendRetry: async () => {
      const more = await spendQuota(db, o.quota, o.units);
      if (more.ok) extraUnits += o.units;
      return more.ok;
    },
  };
  try {
    const r = await fn(ctx);
    await db
      .prepare(
        `UPDATE analysis_runs SET status = 'done', tokens_in = ?, tokens_out = ?, units_used = ?, finished_at = unixepoch()
         WHERE id = ?`,
      )
      .bind(r.tokensIn ?? null, r.tokensOut ?? null, (r.unitsUsed ?? o.units) + extraUnits, runId)
      .run();
    return { runId, result: r.result };
  } catch (e) {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : "unknown error";
    await db
      .prepare(
        "UPDATE analysis_runs SET status = 'failed', error = ?, units_used = ?, finished_at = unixepoch() WHERE id = ?",
      )
      .bind(msg.slice(0, 300), o.units + extraUnits, runId)
      .run();
    throw e;
  }
}
