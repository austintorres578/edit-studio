/* Edit Studio: the Styles tab. A style is learnt from other people's videos (the references): the server measures
   how they are cut (styles.py: pace, jump cuts, punch-ins, cutaways, fades, colour, talking speed, music under the
   voice), Claude Code can study the contact sheets for the rest (STYLE.md), and Apply edits this project the same way
   in one undo step. Reference footage is only studied: it never goes onto the timeline. */
"use strict";

const ST = { list: [], open: null, loaded: false, jobsKey: "" };
const styleById = (id) => ST.list.find((s) => s.id === id) || null;

async function loadStyles() {
  try {
    const j = await (await fetch("/api/styles", { cache: "no-store" })).json();
    ST.list = j.styles || [];
    ST.loaded = true;
  } catch {
    return;
  }
  if (!styleById(ST.open)) ST.open = ST.list.length ? ST.list[0].id : null;
  renderStyles();
}
// from poll(): refresh while a reference is being studied, and once more when it finishes
function stylesPoll(jobs) {
  const key = jobs.map((j) => j.id + j.status + Math.round((j.progress || 0) * 20)).join(",");
  if (key === ST.jobsKey) return;
  ST.jobsKey = key;
  if (ST.loaded || jobs.length) loadStyles();
}

function newStyle() {
  const inp = el("input", "ins-text");
  inp.placeholder = "e.g. MrBeast pacing, Calm vlog, My favourite tutorial channel";
  inp.style.minHeight = "0";
  const go = async () => {
    const name = inp.value.trim();
    if (!name) return inp.focus();
    const r = await (await fetch("/api/style-new", { method: "POST", body: JSON.stringify({ name }) })).json();
    closeModal();
    ST.open = r.id;
    await loadStyles();
  };
  inp.onkeydown = (e) => { if (e.key === "Enter") go(); };
  modal("New style", [el("p", null, "Name it after what you want to borrow: a creator, a channel, a kind of video."), inp],
    [["Cancel", "ghost"], ["Create", "accent", go]]);
  setTimeout(() => inp.focus(), 30);
}

async function addReferences(files) {
  const s = styleById(ST.open);
  files = Array.from(files || []).filter((f) => /^video\//.test(f.type) || /\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(f.name));
  if (!s) return setSaveState("Make a style first (+ New style), then add its videos", "err");
  if (!files.length) return setSaveState("Styles learn from videos: drop an .mp4, .mov, .mkv or .webm", "err");
  showTab("styles");
  for (const f of files) {
    ST.uploading = { name: f.name, p: 0 };
    renderStyles();
    await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/style-import?style=" + encodeURIComponent(s.id) + "&name=" + encodeURIComponent(f.name));
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { ST.uploading.p = e.loaded / e.total; renderStyles(); } };
      xhr.onload = () => { if (xhr.status !== 200) setSaveState("Could not add " + f.name, "err"); resolve(); };
      xhr.onerror = () => { setSaveState("Server not reachable", "err"); resolve(); };
      xhr.send(f);
    });
  }
  ST.uploading = null;
  await loadStyles();
}

async function saveStyle(s, fields) {
  Object.assign(s.doc, fields);
  await fetch("/api/style-save", { method: "POST", body: JSON.stringify(Object.assign({ style: s.id }, fields)) });
}
const stylePost = (url, body) => fetch(url, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());

/* ---------- your notes (MY-NOTES.md in the style's folder) ---------- */
// One textarea per style, kept across re-renders (the panel redraws on every job update), saved as you type.
const myNotes = {};
const MY_NOTES_HINT = "What you like about this style, in your own words: the bits to copy (\"the big yellow word on the " +
  "punchline\", \"quick zoom on reactions\", \"chapter title cards\") and the bits to leave out (\"no meme cutaways\"). " +
  "Claude reads this first when it studies the style and when it applies it.";
function myNotesBox(s) {
  let n = myNotes[s.id];
  if (!n) {
    const ta = el("textarea", "ins-text sty-mine");
    ta.placeholder = MY_NOTES_HINT;
    ta.value = (s.mine || "").trim();
    ta.spellcheck = true;
    const state = el("span", "sty-mine-state");
    n = myNotes[s.id] = { ta, state, saved: ta.value, timer: null, chain: Promise.resolve() };
    const send = async () => {
      const text = ta.value;
      if (text === n.saved) return;
      state.textContent = "Saving…";
      try {
        const r = await stylePost("/api/style-my-notes", { style: s.id, text });
        if (r.error) throw new Error(r.error);
        n.saved = text;
        n.savedAt = Date.now();
        s.mine = text.trim();
        if (ta.value === text) state.textContent = text.trim() ? "Saved" : "";
        appActivity("style", "Notes saved for " + s.name, "debug");
      } catch (e) {
        state.textContent = "Not saved";
        setSaveState("Could not save your notes on " + s.name + ": " + e.message, "err");
      }
    };
    // one save at a time: a new one waits for the one in flight, then sends whatever the box says by then
    const save = () => {
      clearTimeout(n.timer);
      n.timer = null;
      return (n.chain = n.chain.then(send));
    };
    ta.oninput = () => { state.textContent = ""; n.savedAt = Date.now(); clearTimeout(n.timer); n.timer = setTimeout(save, 700); };
    ta.onblur = () => { if (!ST.redrawing) save(); };       // the panel redrawing isn't leaving the box
    n.save = save;
  } else if (document.activeElement !== n.ta && !n.timer && Date.now() - (n.savedAt || 0) > 10000 &&
             (s.mine || "").trim() !== n.saved.trim()) {
    n.ta.value = n.saved = (s.mine || "").trim();             // changed outside the app (e.g. in Notepad)
  } else {
    s.mine = n.saved.trim();                                  // a list fetched before the last save landed
  }
  return n;
}

/* ---------- the panel ---------- */
function renderStyles() {
  const box = $("#stylesPanel");
  if (!box) return;
  // keep typing in the notes box going through the redraw
  const live = Object.values(myNotes).find((n) => document.activeElement === n.ta);
  const caret = live && [live.ta.selectionStart, live.ta.selectionEnd, live.ta.scrollTop];
  ST.redrawing = true;
  box.innerHTML = "";
  ST.redrawing = false;
  const head = el("div", "sty-head");
  const pick = el("select");
  for (const s of ST.list) { const o = el("option", null, s.name); o.value = s.id; pick.appendChild(o); }
  pick.value = ST.open || "";
  pick.onchange = () => { ST.open = pick.value; renderStyles(); };
  const nb = el("button", "btn accent small", "+ New style");
  nb.onclick = newStyle;
  if (ST.list.length) head.appendChild(pick);
  head.appendChild(nb);
  box.appendChild(head);
  const s = styleById(ST.open);
  if (!s) {
    box.appendChild(el("p", "key-hint", "A style is how someone else edits. Make one, drop a few of their videos on it, and Edit Studio " +
      "measures how they are cut: how fast, jump cuts and punch-ins, cutaways, fades, colour, how tightly the talking is " +
      "cut, music under the voice. Then Apply does the same to this video. Their footage is only studied: none of it goes into your edit."));
    return;
  }
  if (S.project && typeof useBox === "function") box.appendChild(useBox("style", s));

  // your notes
  sect(box, "What I like about this style");
  const mine = myNotesBox(s);
  box.appendChild(mine.ta);
  const mineRow = el("div", "sty-mine-row");
  mineRow.append(el("span", "key-hint", "Saved in the style's folder as MY-NOTES.md"), mine.state);
  box.appendChild(mineRow);
  if (live === mine) { mine.ta.focus(); mine.ta.setSelectionRange(caret[0], caret[1]); mine.ta.scrollTop = caret[2]; }

  // the references
  sect(box, "Reference videos");
  const refs = el("div", "sty-refs");
  for (const r of s.refs) refs.appendChild(refRow(s, r));
  if (ST.uploading) refs.appendChild(el("div", "sty-ref busy", "Adding " + ST.uploading.name + "… " + Math.round(ST.uploading.p * 100) + "%"));
  if (!s.refs.length && !ST.uploading) refs.appendChild(el("p", "key-hint", "Drop videos you want to edit like here (or + Add video). " +
    "Two or three of the same creator's videos give steadier numbers than one."));
  box.appendChild(refs);
  const add = el("button", "btn ghost small", "+ Add video");
  const fin = el("input");
  fin.type = "file"; fin.multiple = true; fin.accept = "video/*,.mkv,.mov,.m4v"; fin.hidden = true;
  fin.onchange = () => { addReferences(fin.files); fin.value = ""; };
  add.onclick = () => fin.click();
  const fold = el("button", "btn ghost small", "Open folder");
  fold.onclick = () => stylePost("/api/style-reveal", { style: s.id });
  const row = el("div", "ins-btns");
  const del = el("button", "btn ghost small sty-del", "Delete style");
  del.title = "Delete this style: its reference video copies, measurements and Claude's study go to the Recycle Bin";
  del.onclick = () => deleteStyle(s);
  row.append(add, fin, fold, del);
  box.appendChild(row);

  // what was measured
  if (s.summary.length) {
    sect(box, "How it's edited");
    const ul = el("ul", "sty-sum");
    s.summary.forEach((t) => ul.appendChild(el("li", null, t)));
    box.appendChild(ul);
  }
  brollProfile(box, s);
  if (!s.refs.length && !s.study) return;
  sect(box, "Claude's study");
  if (s.study) {
    box.appendChild(studyView(s.study));
  } else {
    box.appendChild(el("p", "key-hint", "The numbers above come from measuring. For what they can't catch (caption look, text pop-ups, " +
      "sound effects, B-roll habits, how the hook is built) Claude Code watches the contact sheets and writes it down."));
  }
  const busy = (ST.claude || []).find((r) => r.kind === "study" && r.project === s.id);
  const study = el("button", "btn ghost small", busy ? (busy.status === "running" ? "Claude is studying it…" : "Claude: waiting…") :
    s.study ? "Ask Claude to study it again" : "Ask Claude to study it");
  study.disabled = !!busy || !s.refs.some((r) => r.status === "ready");
  if (busy && busy.now) study.title = busy.now;
  study.onclick = () => askClaudeStudy(s);
  box.appendChild(study);

  if (S.project && s.doc.measured && Object.keys(s.doc.measured).length) applyPanel(box, s);
}

// STYLE.md, lightly: headings, bullets and paragraphs (the title line is the style's name, already shown)
function studyView(md) {
  const box = el("div", "sty-study");
  let ul = null, para = null;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^# /.test(line)) { ul = para = null; continue; }
    if (/^#{2,} /.test(line)) { ul = para = null; box.appendChild(el("div", "sty-h", line.replace(/^#+\s*/, ""))); continue; }
    if (/^[-*] /.test(line)) {
      para = null;
      if (!ul) { ul = el("ul"); box.appendChild(ul); }
      ul.appendChild(el("li", null, line.slice(2).replace(/`/g, "")));
      continue;
    }
    if (!line) { ul = para = null; continue; }
    if (raw.startsWith("  ") && ul && ul.lastChild) { ul.lastChild.textContent += " " + line.replace(/`/g, ""); continue; }
    if (!para) { para = el("p"); box.appendChild(para); para.textContent = line.replace(/`/g, ""); }
    else para.textContent += " " + line.replace(/`/g, "");
  }
  return box;
}

function deleteStyle(s) {
  const n = s.refs.length;
  modal("Delete " + s.name + "?", [el("p", null, "Its " + (n ? n + " reference video" + (n === 1 ? "" : "s") + " (the copies in the style's folder), " : "") +
    "measurements, your notes and Claude's study go to the Recycle Bin, where you can restore them. Your original videos and anything you " +
    "already applied to a project stay as they are.")],
  [["Cancel", "ghost"], ["Delete", "accent", async () => {
    closeModal();
    const r = await stylePost("/api/style-delete", { style: s.id });
    if (r.error) return setSaveState("Could not delete the style: " + r.error, "err");
    ST.open = null;
    await loadStyles();
    setSaveState("Deleted " + s.name + " (it's in the Recycle Bin)", "ok");
  }]]);
}
function refRow(s, r) {
  const row = el("div", "sty-ref" + (r.status === "ready" ? "" : " busy"));
  const top = el("div", "sty-ref-top");
  top.appendChild(el("b", null, r.name));
  const m = r.measure;
  const stat = r.status === "ready" && m ? fmt(m.duration) + " · " + Math.round(m.cuts_per_min || 0) + " cuts/min" + (m.speech ? " · " + Math.round(m.speech.words_per_min) + " wpm" : "")
    : r.status === "error" ? "could not study it: " + r.message
      : r.status === "stopped" ? "stopped" + (r.measured ? " (the last study's numbers are kept)" : ": click Study again to finish it")
        : r.status === "new" || r.status === "queued" ? "waiting" : "studying… " + Math.round((r.progress || 0) * 100) + "%" + (r.message ? " (" + r.message + ")" : "");
  top.appendChild(el("span", "sty-stat" + (r.status === "error" ? " err" : ""), stat));
  row.appendChild(top);
  const b = el("div", "ins-btns");
  const mk = (label, title, fn) => { const x = el("button", "mini", label); x.title = title; x.onclick = fn; b.appendChild(x); };
  mk("Watch", "Play the reference", () => {
    const v = el("video");
    v.src = "/s/" + encodeURIComponent(s.id) + "/" + r.file.split("/").map(encodeURIComponent).join("/");
    v.controls = true; v.autoplay = true; v.className = "sty-video";
    pause();
    modal(r.name, [v], [["Close", "accent", () => { v.pause(); closeModal(); }]]);
  });
  if (m && m.sheets && m.sheets.length) mk("Contact sheets", "A frame every 2 s, to see the shots", () => {
    const imgs = m.sheets.map((f) => {
      const i = el("img", "sty-sheet");
      i.src = "/s/" + encodeURIComponent(s.id) + "/analysis/" + encodeURIComponent(r.name) + "/" + encodeURIComponent(f);
      return i;
    });
    const wrap = el("div", "sty-sheets");
    imgs.forEach((i) => wrap.appendChild(i));
    modal(r.name + ": a frame every 2 s", [wrap], [["Close", "accent"]]);
  });
  if (m) mk("Cuts", "Every cut and what kind it is", () => cutsSheet(s, r));
  if (m && m.cutaways && m.cutaways.length) mk("Cutaways (" + m.cutaways.length + ")", "A frame from every time it cuts away, with what was said: the B-roll it uses",
    () => cutawayGallery(s, r, m));
  if ((r.status === "running" || r.status === "queued") && r.job) mk("Stop", "Stop studying this video (closes its window)", async (e) => {
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = "Stopping…";
    await stylePost("/api/job-stop", { id: r.job });
    loadStyles();
  });
  if (r.status === "error" || r.status === "ready" || r.status === "stopped") mk("Study again", "Measure it again", async () => {
    await stylePost("/api/style-analyze", { style: s.id, ref: r.file.split("/").pop() });
    loadStyles();
  });
  mk("Remove", "Take it out of this style (deletes the copy in the style's folder)", () => {
    modal("Remove " + r.name + "?", [el("p", null, "The copy in this style's folder and its measurements are deleted. The original file is not touched.")],
      [["Cancel", "ghost"], ["Remove", "accent", async () => {
        closeModal();
        await stylePost("/api/style-remove-ref", { style: s.id, ref: r.file.split("/").pop() });
        loadStyles();
      }]]);
  });
  row.appendChild(b);
  return row;
}

// the style's B-roll, as Claude classified it from the cutaways (style.json "broll_profile")
const profileMix = (s) => {
  const t = ((s.doc.broll_profile || {}).types || []).slice(0, 3);
  return t.length ? ", in their mix: " + t.map((x) => Math.round(x.share * 100) + "% " + (BROLL_KINDS[x.kind] || x.kind).toLowerCase()).join(", ") : "";
};
function brollProfile(box, s) {
  const bp = s.doc.broll_profile;
  if (!bp || !Array.isArray(bp.types) || !bp.types.length) return;
  sect(box, "Its B-roll");
  const list = el("div", "sty-broll");
  for (const t of bp.types) {
    const row = el("div", "sty-bk");
    const bar = el("div", "sty-bar");
    const fill = el("i");
    fill.style.width = Math.round((t.share || 0) * 100) + "%";
    bar.appendChild(fill);
    row.append(el("b", null, (BROLL_KINDS[t.kind] || t.kind) + " · " + Math.round((t.share || 0) * 100) + "%"), bar, el("div", "sty-bk-how", t.how || ""));
    list.appendChild(row);
  }
  box.appendChild(list);
  const more = [["When", (bp.triggers || []).join(" · ")], ["Framing", bp.framing], ["Coming in", bp.entry], ["Left out", bp.skipped],
    ["Sets", (bp.sets || []).map((x) => x.name + (x.when ? " (" + x.when + ")" : "")).join(" · ")],
    ["The presenter", bp.presenter && bp.presenter.how]];
  const ul = el("ul", "sty-sum");
  for (const [k, v] of more) if (v) { const li = el("li"); li.append(el("b", null, k + ": "), document.createTextNode(v)); ul.appendChild(li); }
  box.appendChild(ul);
}
function cutawayGallery(s, r, m) {
  const base = "/s/" + encodeURIComponent(s.id) + "/analysis/" + encodeURIComponent(r.name) + "/";
  const kinds = {};
  for (const t of (s.doc.broll_profile || {}).types || []) for (const n of t.examples || []) kinds[n] = t.kind;
  const grid = el("div", "sty-gallery");
  for (const c of m.cutaways) {
    const f = el("figure");
    const img = el("img");
    img.src = base + c.frame.split("/").map(encodeURIComponent).join("/");
    img.loading = "lazy";
    const cap = el("figcaption", null, "#" + c.n + "  " + fmt(c.t) + " · " + c.len.toFixed(1) + " s" + (kinds[c.n] ? " · " + (BROLL_KINDS[kinds[c.n]] || kinds[c.n]) : ""));
    f.title = c.said ? "“" + c.said + "”" : "";
    f.append(img, cap);
    grid.appendChild(f);
  }
  modal(r.name + ": " + m.cutaways.length + " cutaways", [el("p", "key-hint", "A frame from the middle of each, hover for what was being said. " +
    "“Ask Claude to study it” sorts them into the style's B-roll profile."), grid], [["Close", "accent"]]);
}
async function cutsSheet(s, r) {
  const m = await (await fetch("/s/" + encodeURIComponent(s.id) + "/analysis/" + encodeURIComponent(r.name) + "/measure.json", { cache: "no-store" })).json();
  const names = { jump: "same shot (a jump cut, or a graphic popping on)", punch_in: "punch in", punch_out: "punch out",
    new: "different picture (cutaway, B-roll, angle)", overlay: "text or graphic changes (no cut)" };
  const t = el("table", "keys");
  for (const c of m.cut_list || []) {
    const tr = el("tr", c.type === "overlay" ? "dim" : null);
    tr.append(el("td", "k", fmt(c.t)), el("td", null, names[c.type] + (c.scale && c.type.startsWith("punch") ? " ×" + c.scale.toFixed(2) : "")));
    tr.style.cursor = "pointer";
    tr.title = "Watch it";
    tr.onclick = () => {
      const v = el("video");
      v.src = "/s/" + encodeURIComponent(s.id) + "/" + r.file.split("/").map(encodeURIComponent).join("/") + "#t=" + Math.max(0, c.t - 1.5);
      v.controls = true; v.autoplay = true; v.className = "sty-video";
      modal(r.name + " at " + fmt(c.t), [v], [["Back", "ghost", () => { v.pause(); cutsSheet(s, r); }], ["Close", "accent", () => { v.pause(); closeModal(); }]]);
    };
    t.appendChild(tr);
  }
  const dips = (m.dips || []).map((d) => fmt(d.from)).join(", ");
  modal(r.name + ": " + m.cuts + " cuts" + (m.cut_types.overlay ? ", " + m.cut_types.overlay + " text or graphic changes" : ""),
    [el("p", "key-hint", "Click one to watch it.") , t].concat(dips ? [el("p", null, "Fades through black at " + dips)] : []), [["Close", "accent"]]);
}

const myNotesLine = (s) => s.mine ? " Alex wrote what he likes and doesn't in " + s.folder + "\\MY-NOTES.md: follow it first." : "";

async function askClaudeStudy(s) {
  if (myNotes[s.id] && myNotes[s.id].timer) await myNotes[s.id].save();   // the notes he just typed go with it
  const sentence = "Edit Studio style \"" + s.name + "\" (" + s.folder + "): study its reference videos and write STYLE.md, following " +
    S.project.studio + "\\CLAUDE.md (Styles)." + myNotesLine(s);
  // Claude Code reads the measurements, looks through the contact sheets and the videos (captions, graphics, sound,
  // B-roll, the hook), writes what it finds into the style and tunes what Apply does: started in the background
  startClaude({ kind: "study", style: s.id }, sentence, "Claude is studying " + s.name + " (follow it in the Live log)");
}
// the studies Claude is doing: the button shows it, and the styles reload when one ends
function stylesClaude(live) {
  const mine = live.filter((r) => r.kind === "study");
  const key = mine.map((r) => r.id + r.status).join(",");
  if (key === ST.claudeKey) return;
  const ended = (ST.claude || []).some((r) => !mine.find((m) => m.id === r.id));
  ST.claude = mine;
  ST.claudeKey = key;
  if (ended) loadStyles();
  else if (ST.open) renderStyles();
}

/* ---------- apply ---------- */
function applyPanel(box, s) {
  const a = s.doc.apply || {};
  const m = s.doc.measured || {};
  sect(box, "Apply to " + S.project.name);
  const keep = (k, v) => {
    a[k] = Object.assign({}, a[k], v);
    const locked = Array.from(new Set((s.doc.locked || []).concat(k)));
    saveStyle(s, { apply: a, locked });
  };
  const check = (k, label, extra) => {
    const r = el("label", "ins-check sty-opt");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = !!(a[k] && a[k].on);
    cb.onchange = () => keep(k, { on: cb.checked });
    r.append(cb, el("span", null, label));
    box.appendChild(r);
    if (extra) box.appendChild(el("div", "ins-note dim sty-sub", extra));
  };
  const jumps = S.E.main.filter((c, k) => k && S.E.main[k - 1].src === c.src).length;
  const scenes = S.E.main.filter((c, k) => k && S.E.main[k - 1].src !== c.src).length;
  if (m.colour) check("colour", "Match its colour", "a grade on every clip, fitted to your footage (change it after in Clip > Colour)");
  if (a.punch) check("punch", "Punch in on jump cuts", Math.round((a.punch.share || 0) * 100) + "% of your " + jumps + " jump cuts zoom to " +
    Math.round(((a.punch.scale || 1.12) - 1) * 100) + "%" + (jumps ? "" : " (cut the clip into pieces first: there are none yet)"));
  if (a.transition) check("transition", "Fade through black between scenes", scenes ? "up to " + dipCount(s) + " of your " + scenes + " scene changes" : "there are no scene changes yet");
  if (a.captions) {
    check("captions", "Captions", "from the transcript, " + (a.captions.words || 3) + " words at a time");
    const r = el("div", "ins-row sty-sub");
    const sel = el("select");
    [[1, "1 word (fast, punchy)"], [2, "2 words"], [3, "3 words"], [4, "4 words"], [6, "6 words (calm)"]].forEach(([v, t]) => {
      const o = el("option", null, t); o.value = v; sel.appendChild(o);
    });
    sel.value = a.captions.words || 3;
    sel.onchange = () => { keep("captions", { words: +sel.value }); renderStyles(); };
    r.append(el("span", "ins-lbl", "Words"), sel);
    box.appendChild(r);
  }
  if (a.music && m.music_bed != null) check("music", m.music_bed ? "Music bed like theirs" : "Keep music out from under the voice",
    m.music_bed ? "your music at " + a.music.gain + " dB, ducked " + a.music.duck + " dB while you talk" + (S.E.music.length ? "" : " (add a music track first)")
      : "they leave the voice alone");
  if (a.pacing) check("pacing", "Tighten the pacing like theirs", "a request for Claude: pauses down to about " + (a.pacing.pause_max || 0.4).toFixed(2) +
    " s" + (a.pacing.cuts_per_min ? ", about " + Math.round(a.pacing.cuts_per_min) + " cuts a minute" : ""));
  if (a.template_broll) {
    const tb = a.template_broll, mins = (S.duration || 0) / 60;
    const nSpots = Math.max(1, Math.round((tb.per_min || 2) * mins));
    check("template_broll", "Template B-roll for you to source", "Claude marks about " + nSpots + (nSpots === 1 ? " spot (" : " spots (") + (tb.per_min || 2) + " a minute, ~" + (tb.len || 3) + " s each, like theirs)" + profileMix(s) + ", with the footage to find: black cards with " +
      "the shot written on them until you fill them, plus a shot list");
  }
  const bp = s.doc.broll_profile || {};
  const gsShare = ((bp.types || []).find((t) => t.kind === "greenscreen") || {}).share || 0;
  if ((bp.sets && bp.sets.length) || gsShare >= 0.15) {
    a.greenscreen_plan = a.greenscreen_plan || { on: true };
    check("greenscreen_plan", "Plan where you are on green screen", "Claude suggests a background for each section of your video" +
      (bp.sets && bp.sets.length ? " from their sets (" + bp.sets.map((x) => x.name.toLowerCase()).join("; ") + ")" : "") +
      (bp.presenter && bp.presenter.how ? ", framed like them: " + bp.presenter.how : "") + ". They appear on a Sets lane; fill each with a picture and you're keyed in front of it");
  }
  if (s.study || s.mine) a.study = a.study || { on: true };
  if (s.study) check("study", "The rest of Claude's study", "a request for Claude to add what STYLE.md describes (graphics, sounds, B-roll...)" +
    (s.mine ? ", led by what you wrote you like" : ""));
  else if (s.mine) check("study", "What I like about it", "a request for Claude to add what you wrote under What I like about this style");
  if (s.mine) box.appendChild(el("p", "key-hint", "Every request Claude gets from this style follows your notes first."));
  const go = el("button", "btn accent small", "Apply style");
  go.onclick = async () => {
    go.disabled = true;
    go.textContent = "Applying…";
    try { await applyStyle(s); } finally { go.disabled = false; go.textContent = "Apply style"; }
  };
  box.appendChild(go);
  box.appendChild(el("p", "key-hint", "One undo step (Ctrl+Z puts it all back). The requests go to the Claude tab."));
}

function dipCount(s) {
  const per = (s.doc.measured || {}).dips_per_min || 0;
  return Math.max(1, Math.round(per * (S.duration || 0) / 60));
}

async function applyStyle(s) {
  if (S.mode !== "edit") return setSaveState("Switch to the timeline (Edit) to apply a style", "err");
  if (myNotes[s.id] && myNotes[s.id].timer) await myNotes[s.id].save();
  const a = s.doc.apply || {};
  const m = s.doc.measured || {};
  const on = (k) => a[k] && a[k].on;
  const done = [], asks = [];
  let grades = null;
  if (on("colour")) {
    setSaveState("Matching the colour…");
    const r = await stylePost("/api/style-grade", { style: s.id });
    if (r.error) return setSaveState("Could not match the colour: " + r.error, "err");
    grades = r.grades;
  }
  const before = snapshot();
  const main = S.E.main;
  if (grades) {
    let n = 0;
    // over the clip's own grade: its tints, wheels and vignette stay, the basics move to the style's
    for (const c of main) if (grades[c.src] && Object.keys(grades[c.src]).length) { c.grade = Object.assign({}, c.grade, grades[c.src]); n++; }
    if (n) done.push("colour matched on " + n + " clip" + (n === 1 ? "" : "s"));
  }
  if (on("punch")) {
    // a share of the jump cuts become punches: zoomed in if the clip before was not, back out if it was
    const sc = clamp(a.punch.scale || 1.12, 1.05, 1.35), share = clamp(a.punch.share || 0.5, 0, 1);
    let acc = 0, n = 0;
    for (let k = 1; k < main.length; k++) {
      const c = main[k], p = main[k - 1];
      if (p.src !== c.src || c.zoom) continue;
      acc += share;
      const prevIn = !!(p.zoom && p.zoom.to > 1.01 && p.zoom.from > 1.01);
      if (acc >= 1) { acc -= 1; if (!prevIn) { c.zoom = { from: sc, to: sc, x: 0.5, y: 0.38 }; n++; } }
      else if (prevIn) { c.zoom = Object.assign({}, p.zoom); }
    }
    if (n) done.push(n + " punch-in" + (n === 1 ? "" : "s"));
  }
  if (on("transition")) {
    const scenes = [];
    for (let k = 1; k < main.length; k++) if (main[k - 1].src !== main[k].src && !main[k].trans) scenes.push(k);
    const want = Math.min(scenes.length, dipCount(s));
    const step = scenes.length / Math.max(want, 1);
    for (let i = 0; i < want; i++) main[scenes[Math.floor(i * step + step / 2)]].trans = { type: "dip", dur: a.transition.dur || 0.6 };
    if (want) done.push(want + " fade" + (want === 1 ? "" : "s") + " through black");
  }
  if (on("music") && m.music_bed != null && S.E.music.length) {
    for (const o of S.E.music) {
      if (m.music_bed) { o.gain = a.music.gain; o.duck = { on: true, amount: a.music.duck || 10, fade: 0.4 }; }
      else { o.gain = Math.min(o.gain == null ? -18 : o.gain, -24); o.duck = { on: true, amount: 18, fade: 0.3 }; }
    }
    done.push("music " + (m.music_bed ? "at " + a.music.gain + " dB, ducked under the voice" : "pulled out from under the voice"));
  }
  relayout();
  buildCaptions();
  if (on("captions") && S.words.length) {
    S.E.text = S.E.text.filter((x) => !x.auto);
    const n = autoCaptions({ words: a.captions.words || 3, style: a.captions.style || "caption", inside: true });
    if (n) done.push(n + " captions");
  } else if (on("captions")) done.push("no captions yet: the transcript isn't ready");
  if (on("pacing")) {
    asks.push(["Pacing", "Tighten the pacing to match the style \"" + s.name + "\" (" + s.folder + "\\style.json): cut pauses down to about " +
      (a.pacing.pause_max || 0.4).toFixed(2) + " s" + (m.cuts_per_min ? " and aim for about " + Math.round(m.cuts_per_min) + " cuts a minute" : "") +
      ", cutting between words (never mid-word). Hide the new jump cuts with punch-ins where the style uses them."]);
  }
  if (on("template_broll")) {
    const tb = a.template_broll, n = Math.max(1, Math.round((tb.per_min || 2) * (S.duration || 0) / 60));
    asks.push(["B-roll", "Add template B-roll in the style \"" + s.name + "\" (" + s.folder + "\\style.json): about " + n +
      " placeholders (" + (tb.per_min || 2) + " a minute), each about " + (tb.len || 3) + " s, where this video most needs a picture, " +
      "each saying exactly what footage to source" + (s.doc.broll_profile ? ", in the style's B-roll profile (style.json broll_profile: its kinds, " +
      "triggers and framing)" : "") + ". Follow CLAUDE.md (Template B-roll)." + (on("pacing") ? " Do it after the pacing request." : "")]);
  }
  if (on("greenscreen_plan")) {
    asks.push(["Effects", "Plan where I am on the green screen in the style \"" + s.name + "\" (" + s.folder + "\\style.json: broll_profile sets " +
      "and presenter): a background for each section as set suggestions, with how big and where I sit in the frame. Follow CLAUDE.md (Green screen plan)." +
      (on("template_broll") ? " Do it before the template B-roll request, so the cutaways fit the sets." : "")]);
  }
  if (on("study") && s.study) {
    asks.push(["Effects", "Add the rest of the style \"" + s.name + "\" from its study (" + s.folder + "\\STYLE.md): its text, graphics, sounds and " +
      "B-roll habits, in this video's own content. Don't copy their footage, music or branding."]);
  } else if (on("study") && s.mine) {
    asks.push(["Effects", "Add what I like about the style \"" + s.name + "\" (" + s.folder + "\\MY-NOTES.md, my own notes) to this video, " +
      "in its own content, and leave out what I said I don't want. Don't copy their footage, music or branding."]);
  }
  if (s.mine) for (const ask of asks) if (!ask[1].includes("MY-NOTES.md")) ask[1] += myNotesLine(s);
  if (!done.length && !asks.length) return setSaveState("Nothing to apply: tick what you want first", "err");
  if (done.length) commit(before);
  for (const [tag, text] of asks) {
    const maxId = S.doc.notes.reduce((mx, n) => Math.max(mx, parseInt(String(n.id).replace(/\D/g, "")) || 0), 0);
    S.doc.notes.push({ id: "r" + (maxId + 1), on: "edit", from: 0, to: null, anchor: null, tags: [tag], text, about: null,
      status: "open", created: new Date().toISOString(), media: [], links: [], style: s.id });
  }
  if (asks.length) { if (S.doc.status === "approved") S.doc.status = "draft"; notesChanged(); }
  const lines = done.map((t) => el("li", null, t));
  if (asks.length) lines.push(el("li", null, asks.length + " request" + (asks.length === 1 ? "" : "s") + " for Claude (Claude tab)"));
  const ul = el("ul", "sty-sum");
  lines.forEach((li) => ul.appendChild(li));
  modal("Applied " + s.name, [ul, el("p", "key-hint", done.length ? "Ctrl+Z undoes the timeline changes in one step." : "")],
    asks.length ? [["Close", "ghost"], ["Ask Claude now", "accent", () => { closeModal(); showTab("notes"); sendToClaude(); }]] : [["Close", "accent"]]);
  setSaveState("Style applied", "ok");
}
