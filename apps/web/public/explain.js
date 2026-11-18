// Explain section on the reel detail screen (F4, US-8, US-4b; T33): upload audio or paste text -> transcript
// -> English + Bangla summary and a title suggestion. Lines of the transcript can be corrected one by one.
// Text from the server (transcripts, summaries) goes in via textContent only, never innerHTML.

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // same cap as the server (PRD F4)
const MAX_PASTE_CHARS = 20000;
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
function errorText(status, j) {
  const e = (j && j.error) || "";
  if (e === "quota")
    return `Daily ${j.label || "AI"} limit reached. It resets at ${localTime(j.resets_at)} (your time).`;
  if (status === 413) return e === "too_long" ? "Text too long (max 20,000 characters)." : "File too big, max 20 MB.";
  if (status === 415) return "This file is not audio or video. Try an MP3, M4A or MP4 file.";
  if (e === "no_transcript") return "There is no transcript yet. Upload audio or paste text first.";
  if (status === 404) return "This reel is not in the library any more.";
  if (status === 502) return "The AI service did not answer. Try again in a few minutes.";
  if (status === 503) return "Explain is not set up on the server yet.";
  return "Something went wrong. Try again in a moment.";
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
 * Build the Explain section for reel `r`. `ui` = the page helpers from app.js: { el, api, busy, usable, say, reload }.
 * Returns the element at once and fills it when the transcript and summary have loaded.
 */
export function explainSection(r, ui) {
  const { el, api, usable, say } = ui;
  const base = "/v1/reels/" + encodeURIComponent(r.id);
  const box = el("section", { className: "explain stack" }, el("h2", { textContent: "Explain" }));
  const status = el("p", { className: "meta", textContent: "Loading…" });
  status.setAttribute("aria-live", "polite");
  const body = el("div", { className: "stack" });
  box.append(status, body);
  let state = { segments: [], low: false, summary: null };

  const fail = (res, j) => {
    status.textContent = "";
    if (res.status === 401) return usable(res);
    say(errorText(res.status, j), "error");
  };

  async function load() {
    const [t, s] = await Promise.all([api(base + "/transcript"), api(base + "/summary")]);
    if (!usable(t)) return;
    const tj = await t.json();
    state = { segments: tj.segments || [], low: !!tj.low_confidence, summary: s.ok ? await s.json() : null };
    status.textContent = "";
    render();
  }

  async function summarise(text) {
    status.textContent = "Writing summary… (about 20 seconds)";
    const res = await api(base + "/summary", {
      method: "POST",
      body: text === undefined ? "" : JSON.stringify({ text }),
    });
    const j = await res.json().catch(() => null);
    if (res.status !== 201) {
      fail(res, j);
      if (j && j.transcript_saved) await load(); // pasted text was kept even though the summary failed
      return;
    }
    say(
      j.translation === "done"
        ? "Summary ready."
        : "Summary ready in English. The Bangla translation failed; try again later.",
      j.translation === "done" ? "success" : "error",
    );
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

  function inputs() {
    const pick = el("input", { type: "file", accept: "audio/*,video/*", hidden: true });
    const up = el("button", {
      className: state.segments.length ? "plain" : "primary",
      type: "button",
      textContent: "Upload audio",
    });
    const pasteBtn = el("button", { className: "plain", type: "button", textContent: "Paste text" });
    up.onclick = () => pick.click();
    pick.onchange = () => pick.files[0] && upload(pick.files[0], up);
    const area = el("textarea", { maxLength: MAX_PASTE_CHARS, rows: 5 });
    const go = el("button", { className: "primary", type: "button", textContent: "Summarise text" });
    const pasteForm = el(
      "div",
      { className: "stack", hidden: true },
      el(
        "label",
        { className: "field" },
        el("span", { className: "label", textContent: "Caption or transcript" }),
        area,
        el("span", {
          className: "help",
          textContent: "This replaces the current transcript. Notes and tags are never sent.",
        }),
      ),
      el("div", { className: "row" }, go),
    );
    pasteBtn.onclick = () => {
      pasteForm.hidden = !pasteForm.hidden;
      if (!pasteForm.hidden) area.focus();
    };
    go.onclick = () => {
      if (!area.value.trim()) return say("Paste some text first.", "error");
      ui.busy(go, "Working…", () => summarise(area.value));
    };
    return [
      el("p", {
        className: "help",
        textContent: "Upload the reel's audio or a screen recording (max 20 MB), or paste its caption.",
      }),
      el("div", { className: "row" }, up, pasteBtn, pick),
      pasteForm,
    ];
  }

  function summaryBlock() {
    const s = state.summary;
    if (!s) return [];
    const out = [
      el("h3", { textContent: "Summary" }),
      el("p", { className: "summary", textContent: s.summary_en }),
      s.summary_bn
        ? el("p", { className: "summary", lang: "bn", textContent: s.summary_bn })
        : el("p", { className: "meta", textContent: "No Bangla translation yet. Tap “Summarise again” to retry." }),
    ];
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

  function render() {
    const parts = [...summaryBlock()];
    if (state.segments.length) {
      const again = el("button", { className: "plain", type: "button", textContent: "Summarise again" });
      again.onclick = () => ui.busy(again, "Working…", () => summarise());
      parts.push(
        el("h3", { textContent: "Transcript" }),
        ...(state.low
          ? [el("div", { className: "banner", textContent: "Backup engine used. This transcript may have mistakes." })]
          : []),
        el("ol", { className: "segs" }, ...state.segments.map(lineEl)),
        el("div", { className: "row" }, again),
      );
    }
    parts.push(...inputs());
    body.replaceChildren(...parts);
  }

  load();
  return box;
}
