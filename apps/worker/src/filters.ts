// Library filters (F2, F3) as one rule set, shared by the Library list (GET /v1/reels) and smart lists (T47).
// Values are always bound (`args`); only the fixed SQL snippets here are joined into the query.

export const PLATFORMS = ["youtube", "tiktok", "instagram", "facebook", "other"] as const;
export const REVIEW_STATUSES = ["to_review", "reviewed", "verified"] as const;
export const SOURCES = ["manual", "import_chat", "import_instagram", "extension"] as const;

/** A filter set. Every key is optional; `untitled` true = only reels with no real title. */
export type Rule = {
  platform?: (typeof PLATFORMS)[number];
  tag?: string;
  source?: string;
  untitled?: boolean;
  min_rating?: number;
  review_status?: (typeof REVIEW_STATUSES)[number] | "none";
};

const has = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);

/** Read filters from query-string style values (strings), dropping anything not allowed. */
export function ruleFromQuery(q: (key: string) => string | undefined): Rule {
  const rule: Rule = {};
  const platform = q("platform");
  if (has(PLATFORMS, platform)) rule.platform = platform;
  const tag = q("tag");
  if (tag) rule.tag = tag.slice(0, 40);
  const source = q("source");
  if (source) rule.source = source.slice(0, 40);
  if (q("untitled") === "1") rule.untitled = true;
  const minRating = Number(q("min_rating"));
  if (Number.isInteger(minRating) && minRating >= 1 && minRating <= 5) rule.min_rating = minRating;
  const review = q("review_status");
  if (review === "none" || has(REVIEW_STATUSES, review)) rule.review_status = review;
  return rule;
}

/** A smart list rule from JSON: null when it is not an object, has an unknown key or value, or is empty. */
export function cleanRule(input: unknown): Rule | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  const allowed = ["platform", "tag", "source", "untitled", "min_rating", "review_status"];
  if (Object.keys(o).some((k) => !allowed.includes(k))) return null;
  const rule: Rule = {};
  if (o.platform !== undefined) {
    if (!has(PLATFORMS, o.platform)) return null;
    rule.platform = o.platform;
  }
  if (o.tag !== undefined) {
    if (typeof o.tag !== "string") return null;
    const tag = o.tag.trim().replace(/^#+/, "").replace(/\s+/g, " ").trim().slice(0, 40); // as cleanTags, spaces first
    if (!tag) return null;
    rule.tag = tag;
  }
  if (o.source !== undefined) {
    if (!has(SOURCES, o.source)) return null;
    rule.source = o.source;
  }
  if (o.untitled !== undefined) {
    if (typeof o.untitled !== "boolean") return null;
    if (o.untitled) rule.untitled = true;
  }
  if (o.min_rating !== undefined) {
    if (!(Number.isInteger(o.min_rating) && (o.min_rating as number) >= 1 && (o.min_rating as number) <= 5))
      return null;
    rule.min_rating = o.min_rating as number;
  }
  if (o.review_status !== undefined) {
    if (!(o.review_status === "none" || has(REVIEW_STATUSES, o.review_status))) return null;
    rule.review_status = o.review_status;
  }
  return Object.keys(rule).length ? rule : null;
}

/** SQL conditions (on `reels r`) and bound values for a rule: only the user's own reels (T63), never Trash. */
export function ruleWhere(rule: Rule, uid: string): { where: string[]; args: unknown[] } {
  const where = ["r.user_id = ?", "r.deleted_at IS NULL"];
  const args: unknown[] = [uid];
  if (rule.platform) (where.push("r.platform = ?"), args.push(rule.platform));
  if (rule.source) (where.push("r.source = ?"), args.push(rule.source));
  if (rule.tag) {
    where.push("r.id IN (SELECT rt.reel_id FROM reel_tags rt JOIN tags t ON t.id = rt.tag_id WHERE t.name = ?)");
    args.push(rule.tag);
  }
  if (rule.untitled) where.push("(r.title IS NULL OR trim(r.title) = '')"); // US-4b
  if (rule.min_rating) (where.push("r.rating >= ?"), args.push(rule.min_rating));
  if (rule.review_status === "none") where.push("r.review_status IS NULL");
  else if (rule.review_status) (where.push("r.review_status = ?"), args.push(rule.review_status));
  return { where, args };
}
