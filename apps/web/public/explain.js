// Explain section on the reel detail screen (F4, US-8, US-4b; T33, parts T51): the reel's text (caption, text on
// screen, spoken words typed or from uploaded audio) -> summary, explanation, key points and a title suggestion.
// Bangla only when the owner taps "Translate to Bangla" in the বাংলা tab. Transcript lines can be corrected one by one.
// Text from the server (transcripts, summaries) goes in via textContent only, never innerHTML.

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // same cap as the server (PRD F4)
const MAX_SPOKEN_CHARS = 20000;
const MAX_BOX_CHARS = 5000;
// Phones label some files with types the server does not list; map them (the server still checks the bytes).
const TYPE_FIX = {
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
};
const EXT_TYPE = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  webm: "video/webm",
};

function fileType(f) {
  if (f.type) return TYPE_FIX[f.type] || f.type;
  return EXT_TYPE[(f.name.split(".").pop() || "").toLowerCase()] || "";
}

const clock = (ms) => {
  const s = Math.floor(ms / 1000);
  return `[${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}]`;
};
const localTime = (unix) => new Date(unix * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** A plain-words message for an Explain error answer (DESIGN_SYSTEM "Voice"). */
export function errorText(status, j) {
  const e = (j && j.error) || "";
  if (e === "quota")
    return `Daily ${j.label || "AI"} limit reached. It resets at ${localTime(j.resets_at)} (your time).`;
  if (status === 413) return e === "too_long" ? "Text too long. Shorten one of the boxes." : "File too big, max 20 MB.";
  if (status === 415) return "This file is not audio or video. Try an MP3, M4A or MP4 file.";
  if (e === "no_transcript") return "Nothing to summarise yet. Fill at least one box or upload audio first.";
  if (e === "bad_text") return "“What they say” needs some words, not only numbers or signs.";
  if (e === "youtube_failed")
    return "Could not read this YouTube video (private, removed or age-limited). Use “Upload audio” or the boxes instead.";
  if (status === 404) return "This reel is not in the library any more.";
  if (status === 502) return "The AI service did not answer. Try again in a few minutes.";
  if (status === 503) return "Explain is not set up on the server yet.";
  return "Something went wrong. Try again in a moment.";
}

/**
 * The three boxes the owner fills for a Facebook, Instagram or TikTok reel (T51). Used on the reel page and
 * on the Add form. `values` prefills them. Returns { node, read() } where read() gives the request body:
 * caption and screen always (empty = clear), spoken only when typed (it replaces the transcript).
 */
export function textBoxes(el, values = {}) {
  const box = (label, help, max, rows, value = "") => {
    const area = el("textarea", { maxLength: max, rows, value });
    const node = el(
      "label",
      { className: "field" },
      el("span", { className: "label", textContent: label }),
      area,
      el("span", { className: "help", textContent: help }),
    );
    return { area, node };
  };
  const caption = box(
    "Caption",
    "The text the creator wrote under the reel. Copy it, or type the main lines.",
    MAX_BOX_CHARS,
    4,
    values.caption || "",
  );
  const spoken = box(
    "What they say",
    "The spoken words, or the main things said. Or leave empty and use “Upload audio”.",
    MAX_SPOKEN_CHARS,
    4,
  );
  const screen = box(
    "Text on screen",
    "Words shown on the video: steps, prices, names. Pause the reel to read them.",
    MAX_BOX_CHARS,
    3,
    values.screen || "",
  );
  return {
    node: el("div", { className: "stack boxes" }, caption.node, spoken.node, screen.node),
    read() {
      const body = { caption: caption.area.value.trim(), screen: screen.area.value.trim() };
      if (spoken.area.value.trim()) body.spoken = spoken.area.value;
      return body;
    },
    isEmpty: () => !caption.area.value.trim() && !spoken.area.value.trim() && !screen.area.value.trim(),
  };
}

/** POST a file with upload progress (fetch cannot report upload progress). Resolves { status, json }. */
function sendFile(path, file, type, onProgress) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open("POST", path);
    x.setRequestHeader("content-type", type);
    x.setRequestHeader("x-reel", "1");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      let json = null;
      try {
        json = JSON.parse(x.responseText);
      } catch {}
      resolve({ status: x.status, json });
    };
    x.onerror = () => resolve({ status: 0, json: null });
    x.send(file);
  });
}

/**
 * The Explain parts of the open reel (T56): one shared state filling four tab panes. `ui` = the page helpers
 * from app.js: { el, api, busy, usable, say, reload }. Returns { status, summary, transcript, bangla, claims } at once
 * (status = the progress line above the tabs) and fills the panes when the transcript and summary have loaded.
 */
export function explainTabs(r, ui) {
  const { el, api, usable, say } = ui;
  const base = "/v1/reels/" + encodeURIComponent(r.id);
  const status = el("p", { className: "meta explain-status", textContent: "Loading…" });
  status.setAttribute("aria-live", "polite");
  const summaryPane = el("div", { className: "stack" });
  const transcriptPane = el("div", { className: "stack" });
  const banglaPane = el("div", { className: "stack" });
  const claimsPane = el("div", { className: "stack" });
  const hint = (text) => el("p", { className: "meta", textContent: text });
  let state = { segments: [], low: false, summary: null, claims: null };

  const fail = (res, j) => {
    status.textContent = "";
    if (res.status === 401) return usable(res);
    say(errorText(res.status, j), "error");
  };

  async function load() {
    const [t, s, c] = await Promise.all([api(base + "/transcript"), api(base + "/summary"), api(base + "/checks")]);
    if (!usable(t)) return;
    const tj = await t.json();
    state = {
      segments: tj.segments || [],
      low: !!tj.low_confidence,
      summary: s.ok ? await s.json() : null,
      claims: c.ok ? await c.json() : null,
    };
    status.textContent = "";
    render();
  }

  /** Make a summary. `fields` = the boxes' values (saved first), or undefined to use what is saved. */
  async function summarise(fields) {
    status.textContent = "Writing summary… (about 15 seconds)";
    const res = await api(base + "/summary", {
      method: "POST",
      body: fields === undefined ? "" : JSON.stringify(fields),
    });
    const j = await res.json().catch(() => null);
    if (res.status !== 201) {
      fail(res, j);
      if (j && j.transcript_saved) await load(); // what was typed is kept even though the summary failed
      return;
    }
    if (fields) Object.assign(r, { caption: fields.caption || null, screen_text: fields.screen || null });
    say("Summary ready.", "success");
    await load();
  }

  async function upload(file, btn) {
    const type = fileType(file);
    if (file.size > MAX_UPLOAD_BYTES) return say("File too big, max 20 MB.", "error");
    if (!type) return say("This file is not audio or video. Try an MP3, M4A or MP4 file.", "error");
    btn.disabled = true;
    try {
      const res = await sendFile(base + "/explain", file, type, (p) => {
        status.textContent = p < 1 ? `Uploading… ${Math.round(p * 100)}%` : "Transcribing… (up to a minute)";
      });
      if (res.status !== 201) return fail(res, res.json);
      if (res.json.no_speech) {
        status.textContent = "";
        return say("No speech found in this file.", "error");
      }
      await summarise();
    } finally {
      btn.disabled = false;
    }
  }

  /** YouTube reels: Gemini reads the public video from its link (first 5 minutes), then the summary is made. */
  async function fromYouTube() {
    status.textContent = "Reading the video… (up to a minute)";
    const res = await api(base + "/youtube", { method: "POST" });
    const j = await res.json().catch(() => null);
    if (res.status !== 201) return fail(res, j);
    status.textContent = "";
    say(j.summary_en ? "Summary ready." : "No speech or text found in the video.", j.summary_en ? "success" : "error");
    await load();
  }

  function inputs() {
    const hasText = !!(state.summary || state.segments.length || r.caption || r.screen_text);
    const boxes = textBoxes(el, { caption: r.caption, screen: r.screen_text });
    const go = el("button", { className: "primary", type: "button", textContent: "Summarise" });
    go.onclick = () => {
      if (boxes.isEmpty() && !state.segments.length) return say("Fill at least one box first.", "error");
      ui.busy(go, "Working…", () => summarise(boxes.read()));
    };
    const form = el(
      "div",
      { className: "stack", hidden: hasText },
      boxes.node,
      el("p", { className: "help", textContent: "Notes and tags are never sent." }),
      el("div", { className: "row" }, go),
    );
    const pick = el("input", { type: "file", accept: "audio/*,video/*", hidden: true });
    const up = el("button", { className: "plain", type: "button", textContent: "Upload audio" });
    up.onclick = () => pick.click();
    pick.onchange = () => pick.files[0] && upload(pick.files[0], up);
    const toggle = el("button", { className: "plain", type: "button", textContent: "Change the reel's text" });
    toggle.onclick = () => {
      form.hidden = !form.hidden;
      toggle.hidden = !form.hidden;
    };
    toggle.hidden = !hasText;
    const yt = el("button", {
      className: hasText ? "plain" : "primary",
      type: "button",
      textContent: "Explain from YouTube",
    });
    yt.onclick = () => ui.busy(yt, "Reading…", fromYouTube);
    return [
      el("p", {
        className: "help",
        textContent: "Fill the boxes below, or upload the reel's audio or a screen recording (max 20 MB).",
      }),
      el("div", { className: "row" }, ...(r.platform === "youtube" ? [yt] : []), up, toggle, pick),
      form,
    ];
  }

  /** One language's parts: summary, explanation, key points. */
  function parts(s, lang) {
    const bn = lang === "bn";
    const summaryText = bn ? s.summary_bn : s.summary_en;
    const explainText = bn ? s.explain_bn : s.explain_en;
    const points = (bn ? s.points_bn : s.points_en) || [];
    const p = (text) => el("p", { className: "summary", lang, textContent: text });
    return el(
      "div",
      { className: "stack parts", lang },
      el("h3", { textContent: bn ? "সারাংশ" : "Summary" }),
      p(summaryText),
      ...(explainText ? [el("h3", { textContent: bn ? "ব্যাখ্যা" : "Explanation" }), p(explainText)] : []),
      ...(points.length
        ? [
            el("h3", { textContent: bn ? "মূল তথ্য" : "Key points" }),
            el("ul", { className: "points" }, ...points.map((x) => el("li", { lang, textContent: x }))),
          ]
        : []),
    );
  }

  /** বাংলা tab: the saved Bangla parts, or a button that translates the English summary once. */
  function banglaBlock() {
    const s = state.summary;
    if (!s) return [hint("No summary yet. Make one in the Summary tab first.")];
    if (s.has_bangla) return [parts(s, "bn")];
    const bnBtn = el("button", { className: "primary", type: "button", textContent: "Translate to Bangla" });
    bnBtn.onclick = () =>
      ui.busy(bnBtn, "Translating…", async () => {
        const res = await api(base + "/summary/bangla", { method: "POST" });
        const j = await res.json().catch(() => null);
        if (!res.ok) return fail(res, j);
        state.summary = j;
        render();
      });
    return [
      hint("The summary is in English. Translate it once; the Bangla copy is saved."),
      el("div", { className: "row" }, bnBtn),
    ];
  }

  /** Summary tab: English parts and the suggested-title card. */
  function summaryBlock() {
    const s = state.summary;
    if (!s) return [];
    const out = [parts(s, "en")];
    const t = s.title_suggestion;
    if (t && t !== r.title) {
      const use = el("button", { className: "plain", type: "button", textContent: "Use this title" });
      const edit = el("button", { className: "plain", type: "button", textContent: "Edit title" });
      const wrap = el(
        "div",
        { className: "suggest" },
        el("span", { className: "label", textContent: "Suggested title" }),
        el("p", { textContent: t }),
        el("div", { className: "row" }, use, edit),
      );
      const saveTitle = (title, btn) =>
        ui.busy(btn, "Saving…", async () => {
          const res = await api(base, { method: "PATCH", body: JSON.stringify({ title }) });
          if (!usable(res)) return;
          if (!res.ok) return say("Could not save the title.", "error");
          say("Title saved.", "success");
          ui.reload();
        });
      use.onclick = () => saveTitle(t, use);
      edit.onclick = () => {
        const input = el("input", { value: t, maxLength: 300 });
        const save = el("button", { className: "primary", type: "button", textContent: "Save title" });
        save.onclick = () => input.value.trim() && saveTitle(input.value.trim(), save);
        wrap.replaceChildren(
          el("label", { className: "field" }, el("span", { className: "label", textContent: "Title" }), input),
          el("div", { className: "row" }, save),
        );
        input.focus();
      };
      out.push(wrap);
    }
    return out;
  }

  function lineEl(seg) {
    const li = el("li", { className: "seg" });
    const show = () => {
      const edit = el("button", {
        className: "plain",
        type: "button",
        textContent: "Edit",
        ariaLabel: "Edit line " + (seg.seq + 1),
      });
      edit.onclick = editMode;
      li.replaceChildren(
        el("span", { className: "meta", textContent: seg.start_ms == null ? "" : clock(seg.start_ms) }),
        el("span", { className: "seg-text", lang: seg.lang === "bn" ? "bn" : "en", textContent: seg.text }),
        seg.edited ? el("span", { className: "meta", textContent: "edited" }) : "",
        edit,
      );
    };
    const editMode = () => {
      const area = el("textarea", { value: seg.text, maxLength: 2000, rows: 3 });
      const save = el("button", { className: "primary", type: "button", textContent: "Save line" });
      const cancel = el("button", { className: "plain", type: "button", textContent: "Cancel" });
      cancel.onclick = show;
      save.onclick = () =>
        ui.busy(save, "Saving…", async () => {
          if (!area.value.trim()) return say("A line cannot be empty.", "error");
          const res = await api(`${base}/transcript/${seg.seq}`, {
            method: "PATCH",
            body: JSON.stringify({ text: area.value }),
          });
          if (!usable(res)) return;
          if (!res.ok) return say("Could not save the line.", "error");
          Object.assign(seg, await res.json());
          say("Line saved. Tap “Summarise again” to update the summary.", "success");
          show();
        });
      li.replaceChildren(area, el("div", { className: "row" }, save, cancel));
      area.focus();
    };
    show();
    return li;
  }

  /** One claim: the reel's words, the English line when different, where it starts, a low-confidence pill. */
  const LABEL_WORDS = {
    supported: "Supported",
    refuted: "Refuted",
    misleading: "Misleading",
    unverified: "Not verified",
    opinion: "Opinion",
    needs_context: "Needs context",
  };
  const STANCE_WORDS = { supports: "Supports", refutes: "Goes against", mixed: "Mixed", neutral: "Background" };
  const FLAG_WORDS = {
    single_source: "Only one source found.",
    low_transcript_confidence: "The claim comes from a transcript line that may have mistakes.",
  };
  const SOURCE_WORDS = { factcheck_api: "Fact-check", wikipedia: "Wikipedia", tavily: "Web" };

  /** One evidence card: who said it, the quote (checked to be in the source), a link to the source. */
  function cardEl(e) {
    const link = el("a", { textContent: e.title || e.url, target: "_blank", rel: "noopener noreferrer" });
    if (/^https:\/\//.test(e.url)) link.href = e.url;
    return el(
      "li",
      { className: "evidence" },
      el("p", {
        className: "meta",
        textContent: [
          SOURCE_WORDS[e.source_type],
          e.publisher === SOURCE_WORDS[e.source_type] ? "" : e.publisher,
          STANCE_WORDS[e.stance],
        ]
          .filter(Boolean)
          .join(" · "),
      }),
      el("p", { className: "quote", textContent: "“" + e.quote + "”" }),
      el("p", {}, link),
    );
  }

  /** A saved verdict: label pill, confidence, summary, cautions, evidence cards. */
  function verdictEl(v) {
    const box = el(
      "div",
      { className: "verdict stack" },
      el(
        "div",
        { className: "badges" },
        el("span", { className: "label-pill", textContent: LABEL_WORDS[v.label] || v.label }),
        el("span", { className: "meta", textContent: v.confidence_band + " confidence" }),
      ),
      el("p", { className: "summary", lang: "en", textContent: v.summary }),
    );
    box.querySelector(".label-pill").dataset.label = v.label;
    for (const f of v.caution_flags || []) if (FLAG_WORDS[f]) box.append(hint(FLAG_WORDS[f]));
    if (v.evidence.length) box.append(el("ul", { className: "cards" }, ...v.evidence.map(cardEl)));
    else box.append(hint("No source said anything clear about this claim."));
    return box;
  }

  /** One claim: the reel's words, the English line when different, where it starts, a low-confidence pill,
   *  then its verdict (T41) and a Check / Check again button. */
  function claimEl(c) {
    const li = el("li", { className: "claim" }, el("p", { className: "summary", textContent: c.text }));
    if (c.text_en && c.text_en !== c.text)
      li.append(el("p", { className: "meta", lang: "en", textContent: c.text_en }));
    const marks = [];
    if (c.start_ms != null)
      marks.push(el("span", { className: "meta", textContent: "from " + clock(c.start_ms).slice(1, -1) }));
    if (c.low_confidence) marks.push(el("span", { className: "auto", textContent: "may have mistakes" }));
    if (marks.length) li.append(el("div", { className: "badges" }, ...marks));
    if (c.verdict) li.append(verdictEl(c.verdict));
    const btn = el("button", { className: "plain", type: "button", textContent: c.verdict ? "Check again" : "Check" });
    btn.onclick = () =>
      ui.busy(btn, "Checking…", async () => {
        status.textContent = "Checking… (about 15 seconds)";
        const res = await api("/v1/claims/" + encodeURIComponent(c.id) + "/check", { method: "POST" });
        const j = await res.json().catch(() => null);
        if (!res.ok) return fail(res, j);
        status.textContent = "";
        c.verdict = j.verdict;
        render();
      });
    li.append(el("div", { className: "row" }, btn));
    return li;
  }

  /** Claims tab (T39, T41): up to 3 checkable claims, found only when the owner taps (1 AI request); each can be
   *  checked on its own (1 AI request + free searches). */
  function claimsBlock() {
    const c = state.claims;
    const made = !!(c && c.made_at);
    if (!state.segments.length && !r.caption && !r.screen_text)
      return [hint("No text yet. Upload the reel's audio or fill the boxes in the Summary tab first.")];
    const btn = el("button", {
      className: made ? "plain" : "primary",
      type: "button",
      textContent: made ? "Find again" : "Find claims",
    });
    btn.onclick = () =>
      ui.busy(btn, "Looking…", async () => {
        status.textContent = "Looking for claims… (about 10 seconds)";
        const res = await api(base + "/claims", { method: "POST" });
        const j = await res.json().catch(() => null);
        if (!res.ok) return fail(res, j);
        const again = await api(base + "/checks"); // the new claims with their ids
        status.textContent = "";
        state.claims = again.ok ? await again.json() : null;
        render();
      });
    const out = [];
    if (!made) out.push(hint("Find up to 3 statements in this reel that could be checked as true or false."));
    else if (!c.claims.length) out.push(hint("No checkable claims in this reel."));
    else
      out.push(
        el("ol", { className: "points claims" }, ...c.claims.map(claimEl)),
        hint("A check is a guide, not a final answer. Open the sources to read more."),
      );
    out.push(el("div", { className: "row" }, btn));
    return out;
  }

  function render() {
    const sum = [...summaryBlock()];
    const hasText = state.segments.length || r.caption || r.screen_text;
    if (hasText) {
      const again = el("button", { className: "plain", type: "button", textContent: "Summarise again" });
      again.onclick = () => ui.busy(again, "Working…", () => summarise());
      sum.push(el("div", { className: "row" }, again));
    }
    sum.push(...inputs());
    summaryPane.replaceChildren(...sum);
    transcriptPane.replaceChildren(
      ...(state.segments.length
        ? [
            ...(state.low
              ? [
                  el("div", {
                    className: "banner",
                    textContent: "Backup engine used. This transcript may have mistakes.",
                  }),
                ]
              : []),
            el("ol", { className: "segs" }, ...state.segments.map(lineEl)),
          ]
        : [hint("No transcript yet. Upload the reel's audio or type what they say in the Summary tab.")]),
    );
    banglaPane.replaceChildren(...banglaBlock());
    claimsPane.replaceChildren(...claimsBlock());
  }

  load();
  return { status, summary: summaryPane, transcript: transcriptPane, bangla: banglaPane, claims: claimsPane };
}
