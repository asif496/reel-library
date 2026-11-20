// Select many (F7, T37): a "Select" button on the Library list. While selecting, a tap on a row ticks it
// instead of opening it, and a bar offers Add tag / Add to collection / Move to Trash for the ticked reels.
// Helpers come from app.js; text goes in via textContent only.

const MAX = 100; // same cap as POST /v1/reels/bulk

export function initBulk(h) {
  const { el, api, usable, say, busy, confirmTap, reload } = h;
  const list = document.getElementById("list");
  const picked = new Set();
  let on = false;

  const label = el("span", { className: "select-text", textContent: "Select" });
  const toggle = el("button", { type: "button", className: "chip-btn glass select-btn" }, h.icon("check"), label);
  toggle.setAttribute("aria-pressed", "false");
  document.querySelector(".chips-row").append(toggle);

  const count = el("span", { className: "bulk-count", textContent: "" });
  const tag = el("input", { maxLength: 40, placeholder: "Tag", ariaLabel: "Tag to add" });
  const addTag = el("button", { type: "button", className: "plain", textContent: "Add tag" });
  const pick = el("select", { ariaLabel: "Add to collection" });
  const trash = el("button", { type: "button", className: "danger", textContent: "Move to Trash" });
  const done = el("button", { type: "button", className: "plain", textContent: "Cancel" });
  const bar = el(
    "div",
    { className: "bulk-bar glass", role: "region", ariaLabel: "Selected reels", hidden: true },
    el("div", { className: "row" }, count, done),
    el("div", { className: "row" }, tag, addTag, pick, trash),
  );
  document.body.append(bar);

  const rows = () => [...list.querySelectorAll("a.reel")];
  const idOf = (a) => decodeURIComponent(a.getAttribute("href").replace("#/reel/", ""));

  function paint() {
    for (const a of rows()) {
      a.setAttribute("role", on ? "checkbox" : "link");
      if (on) a.setAttribute("aria-checked", String(picked.has(idOf(a))));
      else a.removeAttribute("aria-checked");
    }
    count.textContent = picked.size === 1 ? "1 selected" : picked.size + " selected";
    for (const b of [addTag, pick, trash]) b.disabled = !picked.size;
  }

  async function fillCollections() {
    pick.replaceChildren(el("option", { value: "", textContent: "Add to collection…" }));
    const res = await api("/v1/collections");
    if (!res.ok) return;
    const manual = (await res.json()).collections.filter((c) => !c.rule); // smart lists fill themselves
    pick.append(...manual.map((c) => el("option", { value: c.id, textContent: c.name })));
  }

  function setMode(next) {
    on = next;
    picked.clear();
    toggle.setAttribute("aria-pressed", String(on));
    label.textContent = on ? "Selecting" : "Select";
    list.classList.toggle("selecting", on);
    document.body.classList.toggle("bulk-on", on);
    bar.hidden = !on;
    if (on) fillCollections();
    paint();
  }

  async function send(body, btn, label, doneText) {
    const run = btn ? (fn) => busy(btn, label, fn) : (fn) => fn();
    await run(async () => {
      const res = await api("/v1/reels/bulk", { method: "POST", body: JSON.stringify({ ids: [...picked], ...body }) });
      if (!usable(res)) return;
      const j = await res.json().catch(() => ({}));
      if (!res.ok)
        return say(j.error === "invalid_tag" ? "Type a tag first." : "Could not do that. Try again.", "error");
      setMode(false);
      await reload();
      say(doneText(j.changed), "success");
    });
  }
  const reels = (n) => n + (n === 1 ? " reel" : " reels");

  toggle.onclick = () => setMode(!on);
  done.onclick = () => setMode(false);
  addTag.onclick = () =>
    send({ action: "add_tag", tag: tag.value }, addTag, "Adding…", (n) => "Tag added to " + reels(n) + ".");
  pick.onchange = () => {
    if (!pick.value) return;
    const name = pick.selectedOptions[0].textContent;
    pick.disabled = true;
    send({ action: "add_to_collection", collection_id: pick.value }, null, "", (n) =>
      n ? reels(n) + " added to “" + name + "”." : "Already in “" + name + "”.",
    );
  };
  confirmTap(trash, "Tap again to move to Trash", () =>
    send({ action: "trash" }, trash, "Moving…", (n) => reels(n) + " moved to Trash. Restore them from Trash."),
  );

  // While selecting, a tap on a row ticks it (capture phase: the row link and the page's own handlers never run).
  list.addEventListener(
    "click",
    (e) => {
      const a = on && e.target.closest && e.target.closest("a.reel");
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      const id = idOf(a);
      if (picked.has(id)) picked.delete(id);
      else if (picked.size < MAX) picked.add(id);
      else say("You can select up to " + MAX + " reels at a time.", "error");
      paint();
    },
    true,
  );
  // Rows added later ("Load more", search) get the same checkbox state.
  new MutationObserver(() => on && paint()).observe(list, { childList: true });
  window.addEventListener("hashchange", () => on && setMode(false));
}
