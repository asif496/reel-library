// Smart lists (F12, T47): the rule fields on the "New collection" form and a plain-words rule description.
// The server checks every value again (filters.ts); this only builds the form. Text via textContent only.

const PLATFORMS = { facebook: "Facebook", instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok" };
const STATUSES = { to_review: "To review", reviewed: "Reviewed", verified: "Verified", none: "No status" };

/** Rule fields inside a <details> "Make it a smart list". `read()` = the rule, or null when nothing is set. */
export function ruleFields(el) {
  const select = (label, options) => {
    const s = el("select", {}, el("option", { value: "", textContent: "Any" }));
    for (const [v, t] of Array.isArray(options) ? options : Object.entries(options))
      s.append(el("option", { value: v, textContent: t }));
    return [s, el("label", { className: "field" }, el("span", { className: "label", textContent: label }), s)];
  };
  const [platform, platformF] = select("Platform", PLATFORMS);
  // An array keeps 5 stars first (an object would sort the number keys 1 to 5).
  const [rating, ratingF] = select("Stars", [
    ["5", "★★★★★"],
    ["4", "★★★★ and up"],
    ["3", "★★★ and up"],
    ["2", "★★ and up"],
    ["1", "★ and up"],
  ]);
  const [status, statusF] = select("Status", STATUSES);
  const tag = el("input", { maxLength: 40, placeholder: "Any" });
  const tagF = el("label", { className: "field" }, el("span", { className: "label", textContent: "Tag" }), tag);
  const untitled = el("input", { type: "checkbox" });
  const untitledF = el("label", { className: "check" }, untitled, " Only reels without a title");
  const box = el(
    "details",
    { className: "smart-fields" },
    el("summary", { textContent: "Make it a smart list (fills itself)" }),
    el("div", { className: "filters-panel" }, platformF, ratingF, statusF, tagF, untitledF),
  );
  return {
    node: box,
    read() {
      if (!box.open) return null;
      const rule = {};
      if (platform.value) rule.platform = platform.value;
      if (rating.value) rule.min_rating = Number(rating.value);
      if (status.value) rule.review_status = status.value;
      if (tag.value.trim()) rule.tag = tag.value.trim();
      if (untitled.checked) rule.untitled = true;
      return Object.keys(rule).length ? rule : null;
    },
  };
}

/** "Instagram · 4+ stars · tag “food”" */
export function ruleText(rule) {
  const parts = [];
  if (rule.platform) parts.push(PLATFORMS[rule.platform] || rule.platform);
  if (rule.min_rating) parts.push(rule.min_rating === 5 ? "5 stars" : rule.min_rating + "+ stars");
  if (rule.review_status) parts.push(STATUSES[rule.review_status]);
  if (rule.tag) parts.push("tag “" + rule.tag + "”");
  if (rule.untitled) parts.push("no title");
  if (rule.source) parts.push("source " + rule.source);
  return parts.join(" · ");
}
