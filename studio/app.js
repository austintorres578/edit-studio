/* Edit Studio: a local, AI-assisted video editor. Vanilla JS, no build step.
   The timeline (edit.json) plays live in the browser from fast "proxy" copies; Export renders it in full quality on the
   server; requests in "Ask Claude" go to Claude Code, which edits the same files (the app picks its changes up). */
"use strict";

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const TAGS = ["Cut", "Pacing", "Captions", "Text", "B-roll", "Music", "Audio", "Colour", "Effects"];
const PALETTE = ["#4f7cff", "#e0566f", "#3ecf8e", "#e8a33c", "#a35ce0", "#4cc9e0", "#f07bc8", "#c9e05c"];
const MIN_CLIP = 0.1;          // seconds: the shortest clip a trim or split can leave
const SNAP_PX = 8;             // B-roll and music snap to the playhead and clip edges within this many pixels
const BROLL_DEFAULT = 5;       // seconds of a video placed as B-roll; images get IMAGE_DEFAULT
const IMAGE_DEFAULT = 4;
const LANE_H = { main: 66, broll: 36, sets: 26, text: 26, music: 34, sfx: 26, captions: 22, notes: 22 };

const S = {
  project: null, lib: { items: {}, order: [] }, E: null, doc: { status: "draft", notes: [] },
  mode: "edit", render: null, renders: [], jobs: [],
  layout: [], duration: 0, t: 0, playing: false, fps: 30,
  pool: new Map(), cur: -1, curEl: null, prepared: -1, over: new Map(),
  tr: {}, trLoading: new Set(), words: [], caps: [],
  pps: 0, fitted: true, sel: null, waves: {}, waveLoading: new Set(),
  undo: [], redo: [], editTimer: null, editSaving: false, editDirty: false,
  knownEditMtime: null, knownLibMtime: null, knownNotesMtime: null,
  composer: { locked: false, from: 0, tags: new Set(), about: false, files: [], links: [] },
  filter: "open", uploading: false, dirty: false, saving: false, saveTimer: null,
  autoAdd: [], seenJobs: new Set(), seenRenders: null, uploads: [],
  claude: null, seenRuns: new Set(), hiddenRuns: new Set(), runsPrimed: false, seenProposals: new Set(),
};

/* ---------- small helpers ---------- */
function fmt(t) {
  if (!isFinite(t) || t < 0) t = 0;
  const tenths = Math.floor(t * 10 + 1e-6);
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  return m + ":" + (s < 10 ? "0" : "") + s.toFixed(1);
}
function parseTime(str) {
  str = (str || "").trim();
  if (!str) return null;
  let t = 0;
  for (const p of str.split(":")) {
    const n = parseFloat(p);
    if (isNaN(n)) return null;
    t = t * 60 + n;
  }
  return t;
}
const round3 = (t) => Math.round(t * 1000) / 1000;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const uid = (p) => p + Math.random().toString(36).slice(2, 8);
const fileUrl = (rel) => "/f/" + String(rel).split("/").map(encodeURIComponent).join("/");
const item = (id) => S.lib.items[id];
const ready = (it) => it && it.status === "ready";
const playUrl = (it) => (it.status === "deleted" ? "" : fileUrl(it.proxy || it.file));
const dbGain = (db) => Math.pow(10, (db == null ? -18 : db) / 20);
function colorFor(id) {
  const order = S.lib.order || [];
  const i = order.indexOf(id);
  return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
}
function fmtSize(b) {
  return b > 1e9 ? (b / 1e9).toFixed(1) + " GB" : b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1e3)) + " KB";
}
function ago(ms) {
  if (!ms) return "";
  const s = (Date.now() - ms) / 1000;
  if (s < 90) return "just now";
  if (s < 5400) return Math.round(s / 60) + " min ago";
  if (s < 129600) return Math.round(s / 3600) + " h ago";
  return new Date(ms).toLocaleDateString();
}

/* ---------- the timeline model: relayout, locate, plan and the player are in engine.js ---------- */
const trackList = (track) => (track === "main" ? S.E.main : track === "broll" ? S.E.broll : track === "text" ? S.E.text : S.E.music);
const findSel = () => (S.sel ? trackList(S.sel.track).find((x) => x.id === S.sel.id) : null);
const overDur = (b) => Math.max(0, b.out - b.in);

/* ---------- undo / redo / save ---------- */
const snapshot = () => JSON.stringify(S.E);
function commit(before) {
  S.undo.push(before);
  if (S.undo.length > 200) S.undo.shift();
  S.redo = [];
  afterEdit(true);
}
function afterEdit(save) {
  relayout();
  if (S.sel && !findSel()) S.sel = null;
  buildCaptions();
  renderTimeline();
  renderBin();
  renderSel();
  updateUndo();
  S.t = clamp(S.t, 0, S.duration);
  if (S.mode === "edit") seek(S.t);
  fitScreen();
  $("#player").classList.toggle("empty", !S.E.main.length && S.mode === "edit");
  $("#emptyScreen").classList.toggle("hidden", !!S.E.main.length || S.mode !== "edit");
  if (save) scheduleEditSave();
}
function undo() {
  if (!S.undo.length) return;
  S.redo.push(snapshot());
  S.E = JSON.parse(S.undo.pop());
  afterEdit(true);
  setSaveState("Undone", "ok");
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(snapshot());
  S.E = JSON.parse(S.redo.pop());
  afterEdit(true);
  setSaveState("Redone", "ok");
}
function updateUndo() {
  $("#undoBtn").disabled = !S.undo.length;
  $("#redoBtn").disabled = !S.redo.length;
}
function scheduleEditSave() {
  S.editDirty = true;
  S.editGen = (S.editGen || 0) + 1;
  setSaveState("Saving…");
  clearTimeout(S.editTimer);
  S.editTimer = setTimeout(saveEdit, 300);
}
// Each save says which version of the timeline its edits started from (S.editRev). If Claude changed the file since,
// the server merges the two clip by clip (studio_merge.py) and sends the merged timeline back, so both are kept.
async function saveEdit() {
  clearTimeout(S.editTimer);
  if (S.editSaving) { S.editTimer = setTimeout(saveEdit, 150); return; }
  S.editSaving = true;
  const gen = S.editGen;
  try {
    const res = await fetch("/api/edit", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...S.E, rev: S.editRev }) });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || res.statusText);
    S.knownEditMtime = out.state.edit_mtime;
    if (out.merged && gen === S.editGen) {
      // Claude changed the timeline while you edited: take the merged one (yours and Claude's); undo takes Claude's out
      S.undo.push(snapshot());
      S.redo = [];
      S.E = normEdit(out.merged);
      S.editRev = out.rev;
      afterEdit(false);
      setSaveState("Saved, with Claude's changes merged in", "ok");
      appActivity("save", "Merged Claude's timeline change with your edit (one undo takes Claude's out)", "info");
    } else if (!out.merged) S.editRev = out.rev;
    // merged while you kept editing: the next save starts from the old version again, so it merges once more
    if (gen === S.editGen) S.editDirty = false;
    if (!out.merged) setSaveState("Saved", "ok");
  } catch (err) {
    setSaveState("Not saved: " + err.message, "err");
  } finally {
    S.editSaving = false;
  }
}

/* ---------- editing operations ---------- */
function newClip(it) {
  return { id: uid("c"), src: it.id, in: 0, out: round3(it.duration) };
}
function addToTimeline(id, where) {
  const it = item(id);
  if (!ready(it) || it.kind !== "video") return;
  const before = snapshot();
  const c = newClip(it);
  if (where === "playhead" && S.layout.length) {
    const at = splitAt(S.t);
    S.E.main.splice(at, 0, c);
  } else S.E.main.push(c);
  S.sel = { track: "main", id: c.id };
  commit(before);
  setSaveState("Added " + it.name, "ok");
}
// Splits the main clip under t (if t is inside one) and returns the index a clip inserted at t goes to.
function splitAt(t) {
  const i = locate(t);
  if (i < 0) return 0;
  const L = S.layout[i];
  if (t - L.start < MIN_CLIP) return i;
  if (L.end - t < MIN_CLIP) return i + 1;
  const c = L.c;
  const cut = round3(srcAt(L, t));
  const right = JSON.parse(JSON.stringify(c));
  Object.assign(right, { id: uid("c"), in: cut });
  delete right.trans; delete right.split; delete right.fadeIn;
  delete c.fadeOut;
  c.out = cut;
  S.E.main.splice(i + 1, 0, right);
  return i + 1;
}
function addOverlay(id, track) {
  const it = item(id);
  if (!ready(it)) return;
  const before = snapshot();
  const at = round3(S.t >= S.duration - 0.05 ? 0 : S.t);
  let out;
  if (track === "music") out = it.duration || 30;
  else if (it.kind === "image") out = IMAGE_DEFAULT;
  else out = Math.min(it.duration || BROLL_DEFAULT, BROLL_DEFAULT);
  const o = { id: uid(track === "music" ? "m" : "b"), src: id, at, in: 0, out: round3(out) };
  if (track === "music") o.gain = -18;
  trackList(track).push(o);
  S.sel = { track, id: o.id };
  commit(before);
}
/* ---------- template B-roll: placeholders for footage still to source ---------- */
const isTemplate = (o) => !!(o && o.template && !item(o.src));
// a set: a green screen background suggested for a whole section (not a cutaway): no card over you, its own lane
const isSet = (o) => isTemplate(o) && !!o.set;
// the kinds of B-roll a style's profile and a placeholder use (styles.py BROLL_KINDS)
const BROLL_KINDS = { greenscreen: "Green screen", screen: "Screen recording", gameplay: "Gameplay", macro: "Close-up", meme: "Meme / clip",
  graphic: "Graphic", gag: "Gag / prop", location: "Another shot", stock: "Stock", archive: "Archive / news" };
function addPlaceholder(text, at, dur) {
  if (S.mode !== "edit" || !S.layout.length) return;
  const before = snapshot();
  const o = { id: uid("b"), template: true, text: text || "Describe the shot to find", at: round3(at == null ? (S.t >= S.duration - 0.05 ? 0 : S.t) : at),
    in: 0, out: round3(dur || 3) };
  S.E.broll.push(o);
  S.sel = { track: "broll", id: o.id };
  commit(before);
  showTab("clip");
  setTimeout(() => { const ta = $("#inspector textarea"); if (ta) { ta.focus(); ta.select(); } }, 30);
}
// the footage replaces the placeholder: same place and length (a video shorter than that keeps its own length)
function fillPlaceholder(o, id) {
  const it = item(id);
  if (!ready(it)) return;
  if (o.kind === "greenscreen") return fillBehind(o, id);
  const before = snapshot();
  const dur = o.out - o.in;
  o.src = id;
  o.in = 0;
  o.out = round3(it.kind === "video" ? Math.min(dur, it.duration || dur) : dur);
  o.was = o.text;
  delete o.template;
  delete o.text;
  commit(before);
  setSaveState("Placeholder filled with " + it.name, "ok");
}
// a green screen placeholder: split the main clips at its start and end, key that stretch and put the footage behind
// (the key copies one already tuned in this project, else Auto finds the screen like the Green screen tab does)
function fillBehind(o, id) {
  const a = o.at, b = o.at + overDur(o);
  const before = snapshot();
  for (const t of [a, b]) {
    relayout();
    const i = locate(t);
    if (i >= 0 && t - S.layout[i].start >= MIN_CLIP && S.layout[i].end - t >= MIN_CLIP) splitAt(t);
  }
  relayout();
  const pieces = S.layout.filter((L) => L.start >= a - 0.05 && L.end <= b + 0.05).map((L) => L.c);
  if (!pieces.length) { S.E = JSON.parse(before); relayout(); return setSaveState("No clip under that placeholder to key", "err"); }
  // a key someone set (Auto or the picker: not the default colour) on this same footage; another camera's key won't fit
  const set = (c) => keyOf(c) && c.key.color && String(c.key.color) !== String(KEY_DEFAULT.color);
  const tuned = pieces.find(set) || S.E.main.find((c) => set(c) && !pieces.includes(c) && c.src === pieces[0].src);
  const look = tuned ? (({ color, similarity, blend, spill, crop }) => ({ color, similarity, blend, spill, crop }))(tuned.key) : {};
  for (const c of pieces) c.key = Object.assign({}, KEY_DEFAULT, c.key || {}, look, { on: true, bg: { src: id, in: 0 } },
    o.frame ? { fg: Object.assign({}, o.frame) } : {});
  S.E.broll.splice(S.E.broll.indexOf(o), 1);
  S.sel = { track: "main", id: pieces[0].id };
  commit(before);
  seek(a + 0.05);
  showTab("key");
  if (tuned) return setSaveState("Keyed with your existing green screen settings: " + it_name(id) + " is behind you", "ok");
  // nothing tuned yet: find the screen on this frame, then give every piece the same key
  setTimeout(() => {
    autoAll(pieces[0]);
    const k = pieces[0].key;
    if (pieces.length > 1 && k) setNow(() => pieces.slice(1).forEach((c) => { c.key = Object.assign({}, k, { bg: { src: id, in: 0 } }); }));
    if (o.frame && pieces[0].key && !pieces[0].key.fg) setNow(() => pieces.forEach((c) => { c.key.fg = Object.assign({}, o.frame); }));
  }, 500);
}
const it_name = (id) => (item(id) || {}).name || "it";
const frameName = (f) => {
  const m = FG_PLACES.find(([, p]) => Math.abs(p.scale - (f.scale || 1)) < 0.05 && Math.abs(p.x - (f.x ?? 0.5)) < 0.1);
  return m ? m[0].toLowerCase() : Math.round((f.scale || 1) * 100) + "% size";
};
// "Where should I be?": a request for Claude to plan the green screen backgrounds (CLAUDE.md, Green screen plan)
function askGreenScreenPlan(styleName, folder) {
  const text = "Plan where I am on the green screen" + (styleName ? " in the style \"" + styleName + "\" (" + folder + "\\style.json)" : "") +
    ": a background for each section as set suggestions, with how big and where I sit in the frame. Follow CLAUDE.md (Green screen plan).";
  const maxId = S.doc.notes.reduce((mx, n) => Math.max(mx, parseInt(String(n.id).replace(/\D/g, "")) || 0), 0);
  S.doc.notes.push({ id: "r" + (maxId + 1), on: "edit", from: 0, to: null, anchor: null, tags: ["Effects"], text, about: null,
    status: "open", created: new Date().toISOString(), media: [], links: [] });
  if (S.doc.status === "approved") S.doc.status = "draft";
  notesChanged();
  return text;
}
function placeholders() {
  return S.E.broll.filter(isTemplate).sort((a, b) => a.at - b.at);
}
function brollShotList() {
  const list = placeholders();
  if (!list.length) return setSaveState("No B-roll placeholders on the timeline", "err");
  const text = "B-roll to source: " + S.project.name + " (" + list.length + " shot" + (list.length === 1 ? "" : "s") + ")\n\n" +
    list.map((o, i) => (i + 1) + ". " + fmt(o.at) + " – " + fmt(o.at + overDur(o)) + " (" + overDur(o).toFixed(1) + " s) " +
      (o.set ? "[Set] " : BROLL_KINDS[o.kind] ? "[" + BROLL_KINDS[o.kind] + "] " : "") + o.text +
      (o.set ? "  (a background for this whole section" + (o.frame ? ", you " + frameName(o.frame) : "") + ")" : o.kind === "greenscreen" ? "  (just the picture: you're keyed in front of it)" : "")).join("\n");
  const box = el("div", "copybox shotlist", text);
  const save = async () => {
    const r = await (await fetch("/api/save-text", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: S.project.name + "-broll-shot-list.txt", text }) })).json();
    closeModal();
    setSaveState("Shot list saved: " + r.file, "ok");
  };
  modal("B-roll shot list (" + list.length + ")", [
    el("p", null, "What to find or film. When you have a shot, import it, click its placeholder on the B-roll lane, then “Fill with this” on the footage in Media."),
    box],
  [["Save as a file", "ghost", save], ["Copy", "accent", () => {
    navigator.clipboard.writeText(text).then(() => { setSaveState("Shot list copied", "ok"); closeModal(); });
  }]]);
}
function split() {
  if (S.mode !== "edit") return;
  const t = S.t;
  const o = findSel();
  if (o && S.sel.track !== "main" && t > o.at + MIN_CLIP && t < o.at + overDur(o) - MIN_CLIP) {
    const before = snapshot();
    const cut = round3(o.in + (t - o.at));
    const right = { ...o, id: uid({ music: "m", text: "t" }[S.sel.track] || "b"), at: round3(t), in: cut };
    o.out = cut;
    const list = trackList(S.sel.track);
    list.splice(list.indexOf(o) + 1, 0, right);
    return commit(before);
  }
  const i = locate(t);
  if (i < 0) return;
  const L = S.layout[i];
  if (t - L.start < MIN_CLIP || L.end - t < MIN_CLIP) return setSaveState("Move the playhead inside a clip to split it", "err");
  const before = snapshot();
  splitAt(t);
  commit(before);
}
function deleteSel() {
  const o = findSel();
  if (!o) return;
  const before = snapshot();
  const list = trackList(S.sel.track);
  list.splice(list.indexOf(o), 1);
  S.sel = null;
  commit(before);
}
function select(track, id) {
  S.sel = track ? { track, id } : null;
  $$(".clip.sel").forEach((c) => c.classList.remove("sel"));
  if (S.sel) $(`.clip[data-track="${track}"][data-id="${CSS.escape(id)}"]`)?.classList.add("sel");
  renderSel();
  fillComposerFromSel();
  renderAbout();
  renderBin();                                   // "Fill with this" shows on footage while a B-roll placeholder is selected
}
// clicking a clip sets the Ask Claude request's start and end to that clip's time on the timeline (and makes it about it)
function fillComposerFromSel() {
  const o = S.mode === "edit" ? findSel() : null;
  if (!o) return;
  let a, b;
  if (S.sel.track === "main") {
    const L = S.layout.find((l) => l.c === o);
    if (!L) return;
    a = L.start; b = L.end;
  } else { a = o.at; b = o.at + overDur(o); }
  a = clamp(a, 0, S.duration); b = clamp(b, 0, S.duration);
  if (!(b > a)) return;
  S.composer.locked = true;
  S.composer.from = round3(a);
  S.composer.about = S.sel.track !== "text";
  $("#noteFrom").value = fmt(S.composer.from);
  $("#noteTo").value = fmt(round3(b));
}
function renderSel() {
  renderKeyPanel();
  renderInspector();
  const o = findSel();
  const box = $("#selInfo");
  $("#deleteBtn").disabled = !o;
  $("#gainBox").classList.toggle("hidden", !(o && S.sel.track === "music"));
  if (!o) { box.textContent = ""; return; }
  const it = item(o.src);
  const name = it ? it.name : "missing file";
  if (S.sel.track === "main") {
    const L = S.layout.find((l) => l.c === o);
    box.textContent = name + " · " + fmt(L ? L.start : 0) + " – " + fmt(L ? L.end : 0) + " (" + (L ? L.len : 0).toFixed(1) + " s" +
      (spd(o) !== 1 ? " at " + spd(o) + "×" : "") + ")";
  } else {
    const what = S.sel.track === "text" ? "Text · " + String(o.text || "").replace(/\n/g, " ").slice(0, 30)
      : S.sel.track === "broll" && isTemplate(o) ? (o.set ? "Set · " : "Placeholder · ") + String(o.text || "").slice(0, 30)
        : (S.sel.track === "music" ? (o.sfx ? "Sound · " : "Music · ") : "B-roll · ") + name;
    box.textContent = what + " · " + fmt(o.at) + " – " +
      fmt(o.at + overDur(o)) + " (" + overDur(o).toFixed(1) + " s)";
    if (S.sel.track === "music") {
      $("#gainRange").value = o.gain ?? -18;
      $("#gainVal").textContent = (o.gain ?? -18) + " dB";
    }
  }
}

/* ---------- the program monitor: plays the timeline across clips ---------- */
const vR = $("#vidRender");
let mainBox, overBox;
function speed() { return +$("#speed").value || 1; }
function overEl(o, track) {
  let x = S.over.get(o.id);
  if (o.template && !item(o.src)) {
    if (x && x.dataset.src !== "tpl") { x.remove(); S.over.delete(o.id); x = null; }
    if (!x) {
      x = el("div", "broll-layer tpl-card");
      x.dataset.src = "tpl";
      x.append(el("div", "tpl-label"), el("div", "tpl-text"));
      overBox.appendChild(x);
      S.over.set(o.id, x);
    }
    const H = $("#screen").clientHeight || 1;
    x.style.fontSize = 0.05 * H + "px";
    x.querySelector(".tpl-text").textContent = o.text || "B-roll";
    x.querySelector(".tpl-label").textContent = "B-ROLL TO SOURCE" + (BROLL_KINDS[o.kind] ? " · " + BROLL_KINDS[o.kind].toUpperCase() : "");
    return x;
  }
  const it = item(o.src);
  if (x && x.dataset.src !== o.src) { x.remove(); S.over.delete(o.id); x = null; }
  if (!x && it) {
    if (track === "music") {
      x = new Audio(playUrl(it));
      x.preload = "auto";
    } else if (it.kind === "image") {
      x = el("img", "broll-layer");
      x.src = fileUrl(it.file);
    } else {
      x = el("video", "broll-layer");
      x.muted = true;
      x.preload = "auto";
      x.playsInline = true;
      x.src = playUrl(it);
    }
    x.dataset.src = o.src;
    if (track !== "music") overBox.appendChild(x);
    S.over.set(o.id, x);
  }
  return x;
}
function syncOverlays(t, hard) {
  if (!S.E) return;
  const live = new Set();
  const playing = S.playing && S.mode === "edit";
  for (const track of ["broll", "music"]) {
    for (const o of trackList(track)) {
      if (!ready(item(o.src)) && !(o.template && track === "broll" && !o.set)) continue;
      live.add(o.id);
      const x = overEl(o, track);
      if (!x) continue;
      const active = S.mode === "edit" && t >= o.at && t < o.at + overDur(o) && t < S.duration;
      if (track === "broll") x.classList.toggle("on", active);
      if (x.tagName === "IMG" || x.tagName === "DIV") continue;
      if (active) {
        const target = o.in + (t - o.at);
        if (hard || Math.abs(x.currentTime - target) > 0.3) x.currentTime = target;
        x.playbackRate = speed();
        if (track === "music") x.volume = S.monitorMute ? 0 : clamp(dbGain((o.gain ?? -18) + duckDb(o, t)), 0, 1);
        if (playing && x.paused) x.play().catch(() => {});
        if (!playing && !x.paused) x.pause();
      } else if (!x.paused) x.pause();
    }
  }
  for (const [id, x] of S.over) {
    if (!live.has(id)) { x.pause?.(); x.remove(); S.over.delete(id); }
  }
  // later B-roll on top
  for (const o of S.E.broll) { const x = S.over.get(o.id); if (x && x.parentNode === overBox) overBox.appendChild(x); }
}
function fitScreen() {
  const box = $("#player").getBoundingClientRect();
  let ar = 16 / 9;
  if (S.mode === "render" && vR.videoWidth) ar = vR.videoWidth / vR.videoHeight;
  else {
    const first = S.layout.length ? item(S.layout[0].c.src) : null;
    if (first && first.width) ar = first.width / first.height;
  }
  const w = Math.min(box.width, box.height * ar);
  const scr = $("#screen");
  scr.style.width = Math.floor(w) + "px";
  scr.style.height = Math.floor(w / ar) + "px";
}

/* ---------- watch mode: an export or a version Claude made ---------- */
function setMode(mode, file) {
  if (mode === "render" && !file) file = S.render || (S.renders[0] && S.renders[0].file);
  if (mode === "render" && !file) {
    showTab("renders");
    return setSaveState("No versions yet: export, or ask Claude for one", "err");
  }
  if (S.mode === "edit") pause(); else vR.pause();
  S.mode = mode;
  document.body.classList.toggle("mode-render", mode === "render");
  $$("#modeToggle button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
  $("#program").classList.toggle("hidden", mode !== "edit");
  vR.classList.toggle("hidden", mode !== "render");
  if (mode === "render") {
    if (S.render !== file || !vR.getAttribute("src")) {
      S.render = file;
      const r = S.renders.find((x) => x.file === file);
      vR.src = fileUrl(file) + "?v=" + (r ? r.mtime : Date.now());
    }
    $("#renderBadge").textContent = "WATCHING " + file.split("/").pop();
    $("#renderBadge").classList.remove("hidden");
    hideProgram();
  } else {
    $("#renderBadge").classList.add("hidden");
  }
  $("#player").classList.toggle("empty", mode === "edit" && !S.E.main.length);
  $("#emptyScreen").classList.toggle("hidden", mode !== "edit" || !!S.E.main.length);
  renderRenders();
  S.pps = 0;
  renderTimeline();
  renderNotes();
  renderTranscript();
  resetComposer();
  if (mode === "edit") seek(S.t);
  fitScreen();
}

/* ---------- the per-frame update ---------- */
let lastT = -1;
function tick(force) {
  if (!S.E) return;                              // no project loaded yet (the picker is up)
  const playing = isPlaying();
  $("#player").classList.toggle("playing", playing);
  const t = now();
  if (!force && t === lastT) return;
  lastT = t;
  $("#timeNow").textContent = fmt(t);
  $("#timeDur").textContent = fmt(tlDuration());
  const x = t * S.pps;
  $("#playhead").style.left = x + "px";
  if (playing) {
    const sc = $("#tlScroll"), left = sc.scrollLeft, w = sc.clientWidth;
    if (x < left || x > left + w - 30) sc.scrollLeft = x - 40;
  }
  if (!S.composer.locked) {
    S.composer.from = round3(t);
    if (document.activeElement !== $("#noteFrom")) $("#noteFrom").value = fmt(t);
  }
  renderNotesLive(t);
  highlightWord(t, playing);
  renderOnscreen(t);
}
function loop() {
  if (S.mode === "edit" && S.playing) {
    advance();
    syncOverlays(S.t, false);
  }
  tick(false);
  renderKey();
  drawScopes();
  requestAnimationFrame(loop);
}
function renderOnscreen(t) {
  const box = $("#onscreenChips");
  if (S.mode !== "edit") { box.innerHTML = ""; return; }
  const names = [];
  const i = locate(t);
  if (i >= 0) names.push(["#9aa0ff", (item(S.layout[i].c.src) || {}).name || "?"]);
  for (const o of S.E.broll) if (t >= o.at && t < o.at + overDur(o)) names.push(isSet(o) ? ["#7fd88f", "Set to source: " + (o.text || "").slice(0, 40)]
    : ["#b9a3ff", "B-roll: " + (isTemplate(o) ? "▢ to source" : (item(o.src) || {}).name || "?")]);
  for (const o of S.E.music) if (t >= o.at && t < o.at + overDur(o)) names.push(["#5fd3b0", "♪ " + ((item(o.src) || {}).name || "?")]);
  const sig = names.map((n) => n[1]).join("|");
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = "";
  names.slice(0, 3).forEach(([c, n]) => {
    const p = el("span", "pill");
    const sw = el("i");
    sw.style.background = c;
    p.append(sw, n);
    p.title = n;
    box.appendChild(p);
  });
}

/* ---------- captions: each clip's transcript, placed where the clip sits on the timeline ---------- */
async function ensureTranscripts() {
  for (const id of Object.keys(S.lib.items)) {
    const it = S.lib.items[id];
    if (it.transcript && it.status !== "deleted" && !S.tr[id] && !S.trLoading.has(id)) {
      S.trLoading.add(id);
      try {
        S.tr[id] = await (await fetch(fileUrl(it.transcript), { cache: "no-store" })).json();
        buildCaptions();
        renderTimeline();
        renderTranscript();
      } catch { /* not there yet */ } finally { S.trLoading.delete(id); }
    }
  }
}
/* ---------- auto-ducking (FilmCraft's Essential Sound ducking: audio-dsp/src/ducking.rs, ported) ----------
   The speech regions are the transcript's words on the timeline, gaps under DUCK_BRIDGE joined and blips under
   DUCK_MIN dropped; a music item with "duck": {"on": true, "amount": 12, "fade": 0.4} is pulled down by amount dB
   under each region, ramping over fade seconds either side. studio_server.py does the same for the export. */
const DUCK_BRIDGE = 0.6, DUCK_MIN = 0.2;
function speechRegions() {
  const out = [];
  for (const w of S.words) {
    const last = out[out.length - 1];
    if (last && w.start - last[1] < DUCK_BRIDGE) last[1] = Math.max(last[1], w.end);
    else out.push([w.start, w.end]);
  }
  return out.filter(([a, b]) => b - a >= DUCK_MIN);
}
// keyframes [t, dB offset] for one music item (0 = its own level), as duck_keyframes builds them
function duckKeys(o) {
  const d = o.duck;
  if (!d || !d.on) return [];
  const fade = Math.max(+d.fade || 0.4, 1e-3), down = -Math.abs(+d.amount || 12);
  const c0 = o.at, c1 = o.at + overDur(o);
  const groups = [];
  for (const r of S.speech || []) {
    if (r[1] <= c0 || r[0] >= c1) continue;
    const g = groups[groups.length - 1];
    if (g && r[0] - fade <= g[1] + fade) g[1] = Math.max(g[1], r[1]); else groups.push([r[0], r[1]]);
  }
  const out = [];
  const push = (t, v) => {
    if (t < c0 || t > c1) return;
    const last = out[out.length - 1];
    if (last && t <= last[0] + 1e-9) last[1] = v; else out.push([t, v]);
  };
  const dn = (a, t) => down * clamp((t - (a - fade)) / fade, 0, 1);
  const up = (b, t) => down + -down * clamp((t - b) / fade, 0, 1);
  for (const [a, b] of groups) {
    if (a - fade >= c0) push(a - fade, 0); else push(c0, dn(a, c0));
    push(Math.max(a, c0), down);
    if (b < c1) { push(b, down); if (b + fade <= c1) push(b + fade, 0); else push(c1, up(b, c1)); } else push(c1, down);
  }
  return out;
}
function duckDb(o, t) {
  const k = o._keys || [];
  for (let j = 0; j + 1 < k.length; j++) {
    if (t >= k[j][0] && t < k[j + 1][0]) return k[j][1] + (k[j + 1][1] - k[j][1]) * (t - k[j][0]) / (k[j + 1][0] - k[j][0]);
  }
  return 0;
}
function refreshDucking() {
  S.speech = speechRegions();
  for (const o of S.E.music) Object.defineProperty(o, "_keys", { value: duckKeys(o), enumerable: false, configurable: true, writable: true });
}

function buildCaptions() {
  const words = [];
  for (const L of S.layout) {
    const tr = S.tr[L.c.src];
    if (!Array.isArray(tr)) continue;
    for (const w of tr) {
      const ts = tlOf(L, w.start);
      if (ts != null) {
        words.push({ text: w.text, start: ts, end: L.start + (Math.min(w.end, L.c.out) - L.c.in) / spd(L.c) });
      }
    }
  }
  S.words = words;
  const caps = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    caps.push({ id: "cap" + caps.length, start: cur[0].start, end: cur[cur.length - 1].end,
      text: cur.map((w) => w.text).join(" "), wordFrom: words.indexOf(cur[0]) });
    cur = [];
  };
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (cur.length && prev && w.start - prev.end > 1.5) flush();
    cur.push(w);
    if (/[.?!]["')\]]*$/.test(w.text)) flush();
  });
  flush();
  S.caps = caps;
  refreshDucking();
}
function renderTranscript() {
  const box = $("#transcript");
  box.innerHTML = "";
  S.wordEls = [];
  if (S.mode !== "edit") {
    box.appendChild(el("div", "inside-none", "The transcript follows the timeline in Edit mode."));
    return;
  }
  if (!S.caps.length) {
    box.appendChild(el("div", "inside-none", S.layout.length ? "Transcribing… (it appears here when ready)" : "Nothing on the timeline yet."));
    return;
  }
  for (const c of S.caps) {
    const p = el("p");
    const ts = el("span", "ts", fmt(c.start));
    ts.onclick = () => seek(c.start);
    p.appendChild(ts);
    for (let i = c.wordFrom; i < S.words.length && S.words[i].start < c.end + 1e-6; i++) {
      const w = el("span", "w", S.words[i].text);
      w.dataset.i = i;
      S.wordEls[i] = w;
      p.append(w, " ");
    }
    box.appendChild(p);
  }
  box.onclick = (e) => {
    const w = e.target.closest(".w");
    if (w) seek(S.words[+w.dataset.i].start);
  };
  S.wordIdx = -2;
}
function highlightWord(t, playing) {
  if (!S.words.length || !S.wordEls || !S.wordEls.length) return;
  let lo = 0, hi = S.words.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (S.words[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (idx >= 0 && t > S.words[idx].end + 0.6) idx = -1;
  if (idx === S.wordIdx) return;
  S.wordEls[S.wordIdx]?.classList.remove("now");
  S.wordIdx = idx;
  const w = S.wordEls[idx];
  if (!w) return;
  w.classList.add("now");
  if (playing && !$("#tab-transcript").classList.contains("hidden")) {
    const box = $("#tab-transcript");
    const r = w.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (r.top < b.top + 20 || r.bottom > b.bottom - 20) box.scrollTop += r.top - b.top - b.height / 3;
  }
}

/* ---------- timeline drawing ---------- */
const tlScroll = $("#tlScroll");
const tlContent = $("#tlContent");
function lanesNow() {
  if (S.mode === "render") return [{ key: "notes", label: "Requests" }];
  return [
    { key: "main", label: "Video", track: true },
    { key: "broll", label: "B-roll", track: true },
    ...(S.E && S.E.broll.some(isSet) ? [{ key: "sets", label: "Sets", track: true }] : []),
    { key: "text", label: "Text", track: true },
    { key: "music", label: "Music", track: true },
    // sound effects are music entries (sfx: true) on a lane of their own, so a short hit isn't hidden under the bed
    ...(S.E && S.E.music.some((o) => o.sfx) ? [{ key: "sfx", label: "Sounds", track: true }] : []),
    { key: "captions", label: "Captions" },
    { key: "notes", label: "Requests" },
  ];
}
function fitPps() {
  return Math.max(4, (tlScroll.clientWidth - 24) / Math.max(tlDuration(), 1));
}
const MAX_PPS = 800;  // about 27 px a frame at 30 fps: even a one-frame clip is easy to grab
function setZoom(pps, keepTime) {
  S.pps = clamp(pps, fitPps(), MAX_PPS);
  S.fitted = S.pps <= fitPps() + 0.01;
  renderTimeline();
  if (keepTime != null) tlScroll.scrollLeft = keepTime * S.pps - tlScroll.clientWidth / 2;
}
// the zoom slider runs on a log scale from "the whole video" (0) to frame level (1000)
function zoomToSlider() {
  const f = fitPps();
  return f >= MAX_PPS ? 0 : Math.round(1000 * Math.log(S.pps / f) / Math.log(MAX_PPS / f));
}
const sliderToPps = (v) => fitPps() * Math.pow(MAX_PPS / fitPps(), v / 1000);
function zoomFit() { setZoom(fitPps()); tlScroll.scrollLeft = 0; }
// show timeline seconds t0..t1 across most of the view
function zoomToRange(t0, t1) {
  const span = Math.max(t1 - t0, 0.1);
  setZoom((tlScroll.clientWidth - 24) * 0.6 / span);
  tlScroll.scrollLeft = ((t0 + t1) / 2) * S.pps - tlScroll.clientWidth / 2;
}
// Z: the selected clip fills the middle of the timeline; with nothing selected, 10 s around the playhead
function zoomToSel() {
  let r = null;
  if (S.sel && S.sel.track === "main") {
    const L = S.layout.find((x) => x.c.id === S.sel.id);
    if (L) r = [L.start, L.end];
  } else {
    const o = findSel();
    if (o && o.at != null) r = [o.at, o.at + overDur(o)];
  }
  if (!r) r = [now() - 5, now() + 5];
  zoomToRange(r[0], r[1]);
  appActivity("timeline", "Zoomed to " + (S.sel ? "the selected clip" : "the playhead"), "debug");
}
const timeAtX = (clientX) => (clientX - tlContent.getBoundingClientRect().left) / S.pps;

function noteTime(n) {
  // a request made on the timeline follows its moment when clips move: its source frame, mapped to where it is now
  if (n.on === "edit" && n.anchor) {
    for (const L of S.layout) {
      const tt = L.c.src === n.anchor.src ? tlOf(L, n.anchor.t) : null;
      if (tt != null) return tt;
    }
  }
  return n.from;
}
const notesHere = () => S.doc.notes.filter((n) => (n.on || "edit") === (S.mode === "edit" ? "edit" : S.render));

function tiles(box, it, srcFrom, widthPx, h, rate = 1) {
  const st = it && it.strip;
  if (!st) return;
  const tw = st.w * h / st.h;
  const wrap = el("div", "tiles");
  const n = Math.min(400, Math.ceil(widthPx / tw));
  for (let k = 0; k < n; k++) {
    const x = k * tw;
    const srcT = srcFrom + (x / S.pps) * rate;
    const idx = clamp(Math.floor(srcT / st.step), 0, st.n - 1);
    const d = el("div");
    d.style.left = x + "px";
    d.style.width = tw + "px";
    d.style.backgroundImage = "url(" + fileUrl(st.file) + ")";
    d.style.backgroundSize = st.n * tw + "px " + h + "px";
    d.style.backgroundPosition = -idx * tw + "px 0";
    wrap.appendChild(d);
  }
  box.appendChild(wrap);
}
// the sound's shape: 100 peaks a second per import (made by the server, fetched once)
function waveform(box, src, srcFrom, widthPx, h, rate = 1, cls = "wave") {
  const wv = S.waves[src];
  if (wv === undefined) { loadWave(src); return; }
  if (!wv || widthPx < 2) return;
  const cv = el("canvas", cls);
  const W = Math.min(4000, Math.ceil(widthPx));
  cv.width = W;
  cv.height = h;
  const g = cv.getContext("2d");
  g.fillStyle = cls === "wave" ? "rgba(140,220,255,.75)" : "rgba(150,255,210,.8)";
  const mid = h / 2;
  for (let x = 0; x < W; x++) {
    const t0 = srcFrom + (x / S.pps) * rate, t1 = srcFrom + ((x + 1) / S.pps) * rate;
    let m = 0;
    for (let k = Math.floor(t0 * 100); k <= Math.floor(t1 * 100) && k < wv.length; k++) if (k >= 0 && wv[k] > m) m = wv[k];
    const a = (m / 255) * mid;
    if (a > 0.3) g.fillRect(x, mid - a, 1, 2 * a);
  }
  box.appendChild(cv);
}
async function loadWave(src) {
  if (S.waveLoading.has(src)) return;
  S.waveLoading.add(src);
  try {
    const res = await fetch("/api/wave?id=" + encodeURIComponent(src), { cache: "no-store" });
    S.waves[src] = res.ok ? await res.json() : null;
    renderTimeline();
  } catch { S.waves[src] = null; } finally { S.waveLoading.delete(src); }
}
function clipEl(track, o, left, width, h, L) {
  const it = track === "text" ? null : item(o.src);
  const tpl = isTemplate(o);
  const gone = !!(it && it.status === "deleted");
  const c = el("div", "clip " + track + (track === "text" || ready(it) || tpl ? "" : " pending") + (tpl ? " tpl" : "") + (gone ? " gone" : ""));
  c.dataset.track = track;
  c.dataset.id = o.id;
  c.style.left = left + "px";
  // a short clip is drawn at least 6 px wide (on top of its neighbour) so it can still be clicked when zoomed out
  c.style.width = Math.max(6, width - 1) + "px";
  if (width < 24) c.classList.add(width < 12 ? "tiny" : "narrow");
  const rate = track === "main" ? spd(o) : 1;
  if (track === "main") c.style.borderTop = "3px solid " + colorFor(o.src);
  if (track === "text") {
    c.appendChild(el("div", "cname", o.text || "(empty)"));
    c.classList.add("tx-" + (o.style || "title"));
  } else if (gone) {
    c.title = it.name + " was deleted when you cleaned up the project. Put another clip in its place to export this timeline again.";
    c.appendChild(el("div", "cname", "Media deleted: " + it.name));
  } else if (tpl) {
    c.appendChild(el("div", "cname", (o.set ? "▣ Set: " : "▢ " + (BROLL_KINDS[o.kind] ? BROLL_KINDS[o.kind] + ": " : "")) + (o.text || "B-roll to source") +
      "  ·  " + (o.out - o.in).toFixed(1) + " s"));
  } else {
    if (it && it.kind === "image") c.style.background = "#000 url(" + fileUrl(it.file) + ") left center / auto 100% repeat-x";
    else if (track !== "music") tiles(c, it, o.in, width, track === "main" ? h - 26 : h - 8, rate);
    const vo = track === "main" ? effVoice(o) : null;
    if (vo) waveform(c, vo.src, (o.in - (+vo.at || 0)) / rate, width, 16, 1, "wave");    // the re-recorded voice's shape
    else if (it && it.has_audio && (track === "main" || track === "music")) waveform(c, o.src, o.in, width, track === "main" ? 16 : h - 8, rate, track === "main" ? "wave" : "wave music");
    const dur = (track === "main" ? clipLen(o) : o.out - o.in).toFixed(1);
    const bits = [];
    if (track === "main" && spd(o) !== 1) bits.push(spd(o) + "×");
    if (track === "main" && o.mute) bits.push("muted");
    else if (track === "main" && +o.volume) bits.push((o.volume > 0 ? "+" : "") + o.volume + " dB");
    if (track === "music") bits.push((o.gain ?? -18) + " dB");
    c.appendChild(el("div", "cname", (keyOf(o) ? "▣ " : "") + (vo ? "🎙 " : "") + (o.zoom ? "⤢ " : "") + (!isPlainLook(o.color) ? "◐ " : "") +
      (it ? it.name : "missing") + "  ·  " + dur + " s" + (bits.length ? "  ·  " + bits.join(" · ") : "")));
  }
  // fades as wedges, the transition and sound split as badges at the clip's start
  if (track === "main" && L) {
    const fin = Math.max(+o.fadeIn || 0, L.trans && isDip(L.trans.type) ? L.trans.dur / 2 : 0);
    const nx = S.layout[L.i + 1];
    const fout = Math.max(+o.fadeOut || 0, nx && nx.trans && isDip(nx.trans.type) ? nx.trans.dur / 2 : 0);
    if (fin > 0) { const f = el("div", "fade in"); f.style.width = fin * S.pps + "px"; c.appendChild(f); }
    if (fout > 0) { const f = el("div", "fade out"); f.style.width = fout * S.pps + "px"; c.appendChild(f); }
    if (L.trans) {
      const b = el("div", "tbadge", L.trans.type === "dip" ? "■" : L.trans.type === "dipwhite" ? "□" : "⧓");
      b.title = TRANSITIONS[L.trans.type][0] + " " + L.trans.dur + " s";
      c.appendChild(b);
    }
    if (L.split) {
      const b = el("div", "tbadge split", L.split > 0 ? "J" : "L");
      b.title = (L.split > 0 ? "J-cut: this sound starts " : "L-cut: the last sound carries on ") + Math.abs(L.split) + " s";
      c.appendChild(b);
    }
  }
  c.append(el("div", "h l"), el("div", "h r"));
  if (S.sel && S.sel.track === track && S.sel.id === o.id) c.classList.add("sel");
  if (track === "broll" && o.found) c.classList.add("found");  // a B-roll Claude found, waiting for Keep / Swap
  c.title = (track === "text" ? "Text: " + (o.text || "") : tpl ? "B-roll to source: " + (o.text || "") +
    "\nSelect it, then “Fill with this” on footage in Media" : o.found ? "Suggested B-roll: " + (o.found.for || "") +
    "\nFrom " + foundSource(o.found) + "\nSelect it to keep, swap or remove it" : (it ? it.name : "missing file")) +
    "\nDrag to " + (track === "main" ? "reorder" : "move") + ", drag an edge to trim, double-click to edit";
  return c;
}
function renderTimeline() {
  if (!S.E) return;
  renderVersionBar();
  if (!S.pps || S.fitted) S.pps = fitPps();
  const zr = $("#zoomRange");
  if (zr && document.activeElement !== zr) zr.value = zoomToSlider();
  const D = tlDuration();
  const W = Math.ceil(Math.max(D, 1) * S.pps) + 24;
  tlContent.style.width = W + "px";
  // ruler
  const ruler = $("#ruler");
  ruler.innerHTML = "";
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  const step = steps.find((s) => s * S.pps >= 64) || 300;
  const minor = step / 5;
  for (let t = 0; t <= D + 1e-6; t += minor) {
    const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    const tk = el("div", "tick" + (major ? "" : " minor"), major ? fmt(t).replace(/\.0$/, "") : "");
    tk.style.left = t * S.pps + "px";
    ruler.appendChild(tk);
  }
  if (S.mode === "edit") {
    for (const m of S.E.markers) {
      const mk = el("div", "rmark" + (m.note ? " has-note" : ""));
      mk.style.left = m.t * S.pps + "px";
      mk.style.setProperty("--mc", markerColor(m));
      mk.title = (m.label || "Marker") + " · " + fmt(m.t) + (m.note ? "\n" + m.note : "") +
        "\nClick to open its note · drag to move it · right-click the ruler to add one";
      mk.dataset.t = m.t;
      mk.dataset.id = m.id;
      if (m.label) mk.appendChild(el("span", "rmark-label", m.label));
      ruler.appendChild(mk);
    }
  }
  const labels = $("#laneLabels");
  const lanesEl = $("#lanes");
  labels.innerHTML = "";
  lanesEl.innerHTML = "";
  const sp = el("div");
  sp.style.height = "24px";
  labels.appendChild(sp);
  for (const lane of lanesNow()) {
    let h = LANE_H[lane.key];
    let noteRows = 1;
    let noteItems = [];
    if (lane.key === "notes") {
      const rowEnds = [];
      noteItems = notesHere().slice().sort((a, b) => noteTime(a) - noteTime(b)).map((n) => {
        const start = noteTime(n);
        const end = n.to != null && n.to > n.from ? start + (n.to - n.from) : start + 0.6;
        let row = rowEnds.findIndex((e) => e <= start);
        if (row < 0) row = rowEnds.length;
        rowEnds[row] = end;
        return { n, start, end, row: Math.min(row, 3) };
      });
      noteRows = clamp(rowEnds.length, 1, 4);
      h = noteRows * 17 + 7;
    }
    const lab = el("div", lane.track ? "track-label" : null, lane.label);
    lab.style.height = h + "px";
    labels.appendChild(lab);
    const row = el("div", "lane" + (lane.track ? " track" : ""));
    row.style.height = h + "px";
    row.dataset.lane = lane.key;
    if (lane.key === "main") {
      for (const L of S.layout) row.appendChild(clipEl("main", L.c, L.start * S.pps, (L.end - L.start) * S.pps, h, L));
      if (!S.layout.length) row.appendChild(el("div", "ghost-hint", "Import a video (or use “+ Timeline” in Media) to start"));
    } else if (lane.key === "sets") {
      // green screen backgrounds suggested for whole sections: B-roll entries, drawn on their own lane
      for (const o of S.E.broll.filter(isSet)) row.appendChild(clipEl("broll", o, o.at * S.pps, overDur(o) * S.pps, h));
    } else if (lane.key === "sfx") {
      for (const o of S.E.music.filter((x) => x.sfx)) { const c = clipEl("music", o, o.at * S.pps, overDur(o) * S.pps, h); c.classList.add("sfx"); row.appendChild(c); }
    } else if (lane.key === "broll" || lane.key === "music" || lane.key === "text") {
      const list = lane.key === "broll" ? S.E.broll.filter((o) => !isSet(o)) : lane.key === "music" ? S.E.music.filter((o) => !o.sfx) : trackList(lane.key);
      for (const o of list) row.appendChild(clipEl(lane.key, o, o.at * S.pps, overDur(o) * S.pps, h));
      if (!list.length) {
        row.appendChild(el("div", "ghost-hint", lane.key === "broll"
          ? "Put a clip or image over the picture: “B-roll here” in Media (your sound keeps playing)"
          : lane.key === "text" ? "Titles, lower thirds and captions: T at the playhead, or the Text tab"
            : "Music under everything: “Music here” in Media or the Library"));
      }
    } else if (lane.key === "captions") {
      S.caps.forEach((c, i) => {
        const b = el("div", "item");
        b.style.left = c.start * S.pps + "px";
        b.style.width = Math.max(4, (c.end - c.start) * S.pps - 1) + "px";
        b.style.top = "4px";
        b.style.background = "var(--c-caption)";
        if ((c.end - c.start) * S.pps > 26) b.textContent = c.text;
        b.title = c.text;
        b.dataset.cap = i;
        row.appendChild(b);
      });
    } else if (lane.key === "notes") {
      for (const x of noteItems) {
        const cl = claudeNoteState(x.n.id);
        const b = el("div", "item note-item" + (x.n.status === "done" ? " done" : "") + (cl ? " cl-" + cl : ""));
        b.style.left = x.start * S.pps + "px";
        b.style.width = Math.max(4, (x.end - x.start) * S.pps - 1) + "px";
        b.style.top = 4 + x.row * 17 + "px";
        b.style.background = "var(--c-note)";
        if ((x.end - x.start) * S.pps > 26) b.textContent = x.n.text;
        b.title = (x.n.text || "(request)") + (cl ? "\n" + CLAUDE_NOTE_TEXT[cl] : "");
        b.dataset.note = x.n.id;
        row.appendChild(b);
      }
    }
    lanesEl.appendChild(row);
  }
  // each marker as a faint line down through the lanes, in its colour
  if (S.mode === "edit") for (const m of S.E.markers) {
    const ln = el("div", "mline");
    ln.style.left = m.t * S.pps + "px";
    ln.style.setProperty("--mc", markerColor(m));
    lanesEl.appendChild(ln);
  }
  tick(true);
}

/* ---------- timeline interaction ---------- */
function startScrub(e) {
  e.preventDefault();
  const was = isPlaying();
  if (was) pause();
  let pending = null, raf = 0;
  const apply = () => { raf = 0; if (pending != null) seek(pending); };
  const move = (ev) => { pending = clamp(timeAtX(ev.clientX), 0, tlDuration()); if (!raf) raf = requestAnimationFrame(apply); };
  const up = () => {
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
    if (was) play();
  };
  move(e);
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
}
function snapTime(t, exclude) {
  const cands = [S.t, 0, S.duration];
  for (const L of S.layout) cands.push(L.start);
  for (const tr of ["broll", "music", "text"]) for (const o of trackList(tr)) if (o !== exclude) cands.push(o.at, o.at + overDur(o));
  for (const m of S.E.markers) cands.push(m.t);
  let best = null;
  for (const c of cands) if (Math.abs(c - t) * S.pps <= SNAP_PX && (best == null || Math.abs(c - t) < Math.abs(best - t))) best = c;
  return best;
}
function showSnap(t) {
  const m = $("#snapMark");
  if (t == null) return m.classList.add("hidden");
  m.style.left = t * S.pps + "px";
  m.classList.remove("hidden");
}
function clipMouseDown(e, c) {
  e.preventDefault();
  e.stopPropagation();
  const track = c.dataset.track;
  const o = trackList(track).find((x) => x.id === c.dataset.id);
  if (!o) return;
  select(track, o.id);
  const handle = e.target.classList.contains("l") ? "l" : e.target.classList.contains("r") ? "r" : null;
  const before = snapshot();
  const orig = { ...o };
  const it = item(o.src);
  const free = track === "text" || (it && it.kind === "image");
  const srcMax = !free && it && it.duration ? it.duration : Infinity;
  const x0 = e.clientX;
  let moved = false, insertAt = null;
  const wasPlaying = S.playing;
  if (wasPlaying) pause();
  const idx = S.E.main.indexOf(o);

  const move = (ev) => {
    const dx = ev.clientX - x0;
    if (!moved && Math.abs(dx) < 4) return;
    moved = true;
    const dt = dx / S.pps;
    if (track === "main" && !handle) {
      // reorder: the clip follows the mouse, a marker shows where it lands
      c.classList.add("dragging");
      c.style.transform = "translateX(" + dx + "px)";
      const tx = timeAtX(ev.clientX);
      // positions as if the dragged clip were lifted out; it lands before the first clip whose middle is right of the mouse
      let k = 0, pos = 0, acc = 0;
      for (const L of S.layout) {
        if (L.c === o) continue;
        const d = L.end - L.start;
        if (tx > acc + d / 2) { k++; pos = acc + d; }
        acc += d;
      }
      insertAt = k;
      const mk = $("#insertMark");
      mk.style.left = pos * S.pps + "px";
      mk.style.top = 24 + "px";
      mk.style.height = LANE_H.main + "px";
      mk.classList.remove("hidden");
      return;
    }
    if (track === "main") {
      const r = spd(o);                                  // the edge moves through the source at the clip's speed
      if (handle === "r") o.out = round3(clamp(orig.out + dt * r, orig.in + MIN_CLIP, srcMax));
      else o.in = round3(clamp(orig.in + dt * r, 0, orig.out - MIN_CLIP));
      relayout();
      renderTimeline();
      const L = S.layout[idx];
      seek(handle === "r" ? L.end - 1 / S.fps : L.start);
    } else {
      const dur0 = orig.out - orig.in;
      if (!handle) {
        let at = Math.max(0, orig.at + dt);
        const s1 = snapTime(at, o), s2 = snapTime(at + dur0, o);
        if (s1 != null && (s2 == null || Math.abs(s1 - at) <= Math.abs(s2 - at - dur0))) { at = s1; showSnap(s1); }
        else if (s2 != null) { at = s2 - dur0; showSnap(s2); } else showSnap(null);
        o.at = round3(Math.max(0, at));
      } else if (handle === "l") {
        let d = clamp(dt, -Math.min(orig.at, free ? Infinity : orig.in), dur0 - MIN_CLIP);
        const s = snapTime(orig.at + d, o);
        if (s != null) { d = clamp(s - orig.at, -Math.min(orig.at, free ? Infinity : orig.in), dur0 - MIN_CLIP); showSnap(s); } else showSnap(null);
        o.at = round3(orig.at + d);
        o.in = round3(orig.in + d);
        if (free) { o.in = 0; o.out = round3(orig.out - d - orig.in); }
      } else {
        let end = orig.at + clamp(dur0 + dt, MIN_CLIP, srcMax - orig.in);
        const s = snapTime(end, o);
        if (s != null && s - orig.at >= MIN_CLIP && s - orig.at <= srcMax - orig.in) { end = s; showSnap(s); } else showSnap(null);
        o.out = round3(orig.in + (end - orig.at));
      }
      renderTimeline();
      seek(handle === "r" ? o.at + overDur(o) - 1 / S.fps : o.at);
    }
  };
  const up = () => {
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
    $("#insertMark").classList.add("hidden");
    showSnap(null);
    if (track === "main" && !handle && moved) {
      c.classList.remove("dragging");
      c.style.transform = "";
      if (insertAt != null && insertAt !== idx) {
        S.E.main.splice(idx, 1);
        S.E.main.splice(insertAt, 0, o);
        commit(before);
      } else renderTimeline();
      return;
    }
    if (moved) commit(before);
    else if (wasPlaying) play();
  };
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
}
function initTimeline() {
  $("#ruler").addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const mk = e.target.closest(".rmark");
    if (mk) { e.preventDefault(); return markerMouseDown(e, mk); }
    startScrub(e);
  });
  // right-click the ruler: a marker there, its note open to type into
  $("#ruler").addEventListener("contextmenu", (e) => {
    if (S.mode !== "edit") return;
    e.preventDefault();
    const mk = e.target.closest(".rmark");
    if (mk) return openMarkerNote(S.E.markers.find((m) => m.id === mk.dataset.id));
    addMarker(clamp(timeAtX(e.clientX), 0, tlDuration()), true);
  });
  $(".playhead .knob").addEventListener("mousedown", startScrub);
  $("#lanes").addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const c = e.target.closest(".clip");
    if (c && S.mode === "edit") return clipMouseDown(e, c);
    const b = e.target.closest(".item");
    if (b) return;
    select(null);
    startScrub(e);
  });
  $("#lanes").addEventListener("click", (e) => {
    const b = e.target.closest(".item");
    if (!b) return;
    if (b.dataset.note) {
      const n = S.doc.notes.find((x) => x.id === b.dataset.note);
      if (n) { seek(noteTime(n)); showTab("notes"); flashNote(n.id); }
    } else if (b.dataset.cap != null) seek(S.caps[+b.dataset.cap].start);
  });
  $("#lanes").addEventListener("dblclick", (e) => {
    const c = e.target.closest(".clip");
    if (c) { select(c.dataset.track, c.dataset.id); showTab("clip"); }
  });
  $("#zoomIn").onclick = () => setZoom(S.pps * 1.6, now());
  $("#zoomOut").onclick = () => setZoom(S.pps / 1.6, now());
  $("#zoomFit").onclick = zoomFit;
  $("#zoomClip").onclick = zoomToSel;
  $("#zoomRange").addEventListener("input", (e) => {
    // keep the moment in the middle of the view where it is
    const mid = (tlScroll.scrollLeft + tlScroll.clientWidth / 2) / S.pps;
    setZoom(sliderToPps(+e.target.value));
    tlScroll.scrollLeft = mid * S.pps - tlScroll.clientWidth / 2;
  });
  tlScroll.addEventListener("wheel", (e) => {
    if (e.ctrlKey || e.altKey) {
      // Ctrl + scroll (a trackpad pinch arrives as this too) or Alt + scroll: zoom about the mouse, smoothly
      e.preventDefault();
      const t = timeAtX(e.clientX);
      const x = e.clientX - tlScroll.getBoundingClientRect().left;
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : 1);
      setZoom(S.pps * Math.exp(-clamp(dy, -300, 300) * 0.0022));
      tlScroll.scrollLeft = t * S.pps - x;
      return;
    }
    // plain scroll moves along the timeline when it's zoomed in (it can't scroll up and down anyway)
    if (tlScroll.scrollWidth > tlScroll.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      tlScroll.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 33 : 1);
    }
  }, { passive: false });
  $("#splitBtn").onclick = split;
  $("#deleteBtn").onclick = deleteSel;
  let gainBefore = null;
  $("#gainRange").addEventListener("input", (e) => {
    const o = findSel();
    if (!o || S.sel.track !== "music") return;
    if (gainBefore == null) gainBefore = snapshot();
    o.gain = +e.target.value;
    $("#gainVal").textContent = o.gain + " dB";
    syncOverlays(S.t, false);
  });
  $("#gainRange").addEventListener("change", () => { if (gainBefore != null) { const b = gainBefore; gainBefore = null; commit(b); } });
  addEventListener("resize", () => { fitScreen(); if (S.fitted) setZoom(fitPps()); syncText(now()); });
}

/* ---------- media bin ---------- */
function usedIds() {
  const u = new Set();
  for (const tr of ["main", "broll", "music"]) for (const o of trackList(tr)) if (o.src) u.add(o.src);
  return u;
}
function renderBin() {
  const box = $("#bin");
  box.innerHTML = "";
  const ids = (S.lib.order || []).filter((id) => S.lib.items[id]);
  $("#mediaCount").textContent = ids.filter((id) => S.lib.items[id].status !== "deleted").length;
  for (const u of S.uploads) {
    const row = el("div", "mitem");
    const th = el("div", "mthumb", "↑");
    const body = el("div", "mbody");
    body.append(el("div", "mname", u.name), el("div", "mmeta", u.cancelling ? "Cancelling…" : "Uploading " + Math.round(u.progress * 100) + "%"));
    const bar = el("div", "mbar");
    const bi = el("i");
    bi.style.width = u.progress * 100 + "%";
    bar.appendChild(bi);
    body.appendChild(bar);
    const acts = el("div", "macts");
    const cx = el("button", null, "Cancel");
    cx.title = "Stop uploading this file (the file on your PC is not touched)";
    cx.disabled = !!u.cancelling;
    cx.onclick = () => { u.cancelling = true; if (u.xhr) u.xhr.abort(); renderBin(); };
    acts.appendChild(cx);
    body.appendChild(acts);
    row.append(th, body);
    box.appendChild(row);
  }
  if (!ids.length && !S.uploads.length) {
    const e = el("div", "empty");
    e.append("Nothing imported yet.", el("br"), "Drop videos, music or images anywhere in this window.");
    box.appendChild(e);
    return;
  }
  const used = usedIds();
  for (const id of ids.slice().reverse()) {
    const it = S.lib.items[id];
    const row = el("div", "mitem");
    const th = el("div", "mthumb" + (it.kind === "image" ? " img" : ""));
    if (it.kind === "image") th.style.backgroundImage = "url(" + fileUrl(it.file) + ")";
    else if (it.strip) {
      const st = it.strip;
      const k = Math.min(st.n - 1, Math.floor(st.n / 3));
      th.style.backgroundImage = "url(" + fileUrl(st.file) + ")";
      th.style.backgroundSize = st.n * (54 * st.w / st.h) + "px 54px";
      th.style.backgroundPosition = -k * (54 * st.w / st.h) + "px 0";
    } else th.textContent = it.kind === "audio" ? "♪" : "▶";
    if (it.duration) th.appendChild(el("span", "dur", fmt(it.duration).replace(/\.\d$/, "")));
    const body = el("div", "mbody");
    const nm = el("div", "mname", it.name);
    if (used.has(id)) nm.appendChild(el("span", "used", "on timeline"));
    body.appendChild(nm);
    const meta = [it.kind, it.width ? it.width + "×" + it.height : "", it.fps ? it.fps + " fps" : "", it.size ? fmtSize(it.size) : ""].filter(Boolean).join(" · ");
    if (it.status === "deleted") {
      if (!used.has(id)) continue;                 // cleaned up and no longer on the timeline: nothing to show
      row.classList.add("gone");
      body.appendChild(el("div", "mmeta err", "Deleted (cleaned up). Still on the timeline: replace its clips to export again."));
      row.append(th, body);
      box.appendChild(row);
      continue;
    } else if (it.status === "error") {
      body.appendChild(el("div", "mmeta err", "Could not prepare: " + (it.message || "error")));
    } else if (it.status !== "ready") {
      // a queued import waits for the job in front of it (one job runs at a time): say which, so 0% doesn't look stuck
      const job = (S.jobs || []).find((j) => j.item === id && j.kind === "prepare" && (j.status === "queued" || j.status === "running"));
      const ahead = job && job.status === "queued" && (S.jobs || []).find((j) => j.status === "running");
      body.appendChild(el("div", "mmeta", ahead ? "Waiting for " + ahead.label + " to finish (" + Math.round((ahead.progress || 0) * 100) + "%)…"
        : "Preparing a smooth-playback copy… " + Math.round((it.progress || 0) * 100) + "%"));
      const bar = el("div", "mbar");
      const bi = el("i");
      bi.style.width = (it.progress || 0) * 100 + "%";
      bar.appendChild(bi);
      body.appendChild(bar);
    } else {
      let tr = "";
      if (it.transcript_status === "running" || it.transcript_status === "queued") tr = " · transcribing " + Math.round((it.transcript_progress || 0) * 100) + "%";
      else if (it.transcript_status === "ready") tr = " · transcript ✓";
      else if (it.transcript_status === "error") tr = " · no transcript";
      body.appendChild(el("div", "mmeta", meta + tr + (it.from_library ? " · from your library" : "")));
    }
    const acts = el("div", "macts");
    const btn = (label, title, fn, on = true) => {
      const b = el("button", null, label);
      b.title = title;
      b.disabled = !on;
      b.onclick = fn;
      acts.appendChild(b);
    };
    const ok = ready(it);
    if (it.kind === "video") {
      btn("+ Timeline", "Add to the end of the timeline", () => addToTimeline(id, "end"), ok);
      btn("Insert here", "Insert at the playhead (splits the clip there)", () => addToTimeline(id, "playhead"), ok && S.layout.length > 0);
      btn("B-roll here", "Over the picture from the playhead; your sound keeps playing", () => addOverlay(id, "broll"), ok && S.layout.length > 0);
    }
    if (it.kind === "image") btn("B-roll here", "Show this image over the picture from the playhead", () => addOverlay(id, "broll"), ok && S.layout.length > 0);
    if (it.kind === "audio") btn("Music here", "Music from the playhead, mixed under", () => addOverlay(id, "music"), ok && S.layout.length > 0);
    const tplSel = S.mode === "edit" && S.sel && S.sel.track === "broll" && isTemplate(findSel()) ? findSel() : null;
    if (tplSel && (it.kind === "video" || it.kind === "image")) {
      if (tplSel.kind === "greenscreen") btn("Put behind you", "Key out your green screen over the placeholder's time and put this behind you: " +
        (tplSel.text || ""), () => fillPlaceholder(tplSel, id), ok);
      else btn("Fill with this", "Put this in the selected B-roll placeholder: " + (tplSel.text || ""), () => fillPlaceholder(tplSel, id), ok);
    }
    const keyed = S.mode === "edit" && selectedMainClip() && keyOf(selectedMainClip());
    if (keyed && (it.kind === "image" || it.kind === "video") && id !== selectedMainClip().src) {
      btn("Background", "Put you in front of this (the selected clip's green screen)",
        () => { setKey(selectedMainClip(), { bg: { src: id, in: 0 } }, true); showTab("key"); }, ok);
    }
    if (it.status === "error") btn("Retry", "Try preparing it again", () => retry(id));
    if (it.status !== "ready") btn(it.status === "error" ? "Remove" : "Cancel", "Stop importing this and take it out of the project " +
      "(the file you imported it from is not touched)", () => cancelImport(id));
    if (it.transcript_status === "error") btn("Retry transcript", "Try the transcript again", () => retry(id));
    body.appendChild(acts);
    row.append(th, body);
    box.appendChild(row);
  }
}
async function cancelImport(id) {
  const it = S.lib.items[id];
  if (!it || !confirm("Cancel importing " + it.name + "?\n\nIt's taken out of this project. The file you imported it from is not touched.")) return;
  let out = {};
  try {
    out = await (await fetch("/api/import-cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) })).json();
  } catch { out = { error: "server not reachable" }; }
  if (out.error) return setSaveState("Could not cancel: " + out.error, "err");
  appActivity("import", "Cancelled the import of " + it.name, "warn");
  delete S.lib.items[id];
  S.lib.order = (S.lib.order || []).filter((x) => x !== id);
  S.autoAdd = S.autoAdd.filter((x) => x !== id);
  renderBin();
  setSaveState("Import cancelled: " + it.name, "ok");
}
async function retry(id) {
  await fetch("/api/retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
  refreshLibrary();
}
function uploadFile(file, to, noteId, onProgress, holder) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (holder) holder.xhr = xhr;                // holder.xhr.abort() cancels the upload
    xhr.onabort = () => { const e = new Error("cancelled"); e.cancelled = true; reject(e); };
    xhr.open("POST", "/api/import?to=" + to + "&name=" + encodeURIComponent(file.name) + (noteId ? "&note=" + encodeURIComponent(noteId) : ""));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let out = {};
      try { out = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 200) resolve(out); else reject(new Error(out.error || xhr.statusText));
    };
    xhr.onerror = () => reject(new Error("server not reachable"));
    xhr.send(file);
  });
}
async function importFiles(list) {
  const files = Array.from(list || []);
  if (!files.length) return;
  if (!S.project) {
    // no project open: start one named after the first file
    const name = files[0].name.replace(/\.[^.]+$/, "");
    const res = await fetch("/api/new", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
    if (!res.ok) return setSaveState("Could not start a project", "err");
    $("#picker").classList.add("hidden");
    await loadProject();
  }
  showTab("media");
  const autoAdd = S.E.main.length === 0;      // the first videos into an empty project go straight onto the timeline
  let cancelled = 0;
  for (const f of files) {
    const u = { name: f.name, progress: 0 };
    S.uploads.push(u);
    renderBin();
    try {
      const it = await uploadFile(f, "source", null, (p) => { u.progress = p; renderBin(); }, u);
      S.lib.items[it.id] = it;
      (S.lib.order = S.lib.order || []).push(it.id);
      if (autoAdd && it.kind === "video") S.autoAdd.push(it.id);
    } catch (err) {
      if (err.cancelled) { cancelled++; appActivity("import", "Cancelled uploading " + f.name, "warn"); }
      else setSaveState("Import failed: " + err.message, "err");
    } finally {
      S.uploads.splice(S.uploads.indexOf(u), 1);
      renderBin();
    }
  }
  const sent = files.length - cancelled;
  if (sent) setSaveState("Imported: preparing " + sent + " file" + (sent === 1 ? "" : "s") + (cancelled ? " (" + cancelled + " cancelled)" : ""), "ok");
  else setSaveState("Upload cancelled", "ok");
}
async function refreshLibrary() {
  try {
    S.lib = await (await fetch("/api/library", { cache: "no-store" })).json();
  } catch { return; }
  // auto-added imports land on the timeline in import order, as each one is ready
  while (S.autoAdd.length) {
    const it = item(S.autoAdd[0]);
    if (!it || it.status === "error") { S.autoAdd.shift(); continue; }
    if (!ready(it)) break;
    S.autoAdd.shift();
    const before = snapshot();
    S.E.main.push(newClip(it));
    commit(before);
  }
  // pieces used from the Library go in where he asked once they're ready (assets.js)
  if (typeof assetsPlacePending === "function") assetsPlacePending();
  // a source's playback copy can change (retry): drop its players so they reload
  for (const [src, arr] of S.pool) {
    const it = item(src);
    if (it && arr[0] && !arr[0].src.endsWith(playUrl(it))) { arr.forEach((v) => v && v.remove()); S.pool.delete(src); }
  }
  renderBin();
  renderTimeline();
  ensureTranscripts();
  applyProposals();
}

/* ---------- versions (Claude's renders + exports) ---------- */
function renderRenders() {
  const box = $("#rendersList");
  box.innerHTML = "";
  if (S.project && !$("#tab-renders").classList.contains("hidden") && Date.now() - (S.histAt || 0) > 10000) {
    S.histAt = Date.now();
    renderHistory($("#historyList"));
  }
  $("#rendersCount").textContent = S.renders.length;
  if (!S.renders.length) {
    const e = el("div", "empty");
    e.append("No versions yet.", el("br"), "Export renders the timeline here; versions Claude makes appear here too.");
    box.appendChild(e);
    return;
  }
  for (const r of S.renders) {
    const row = el("div", "rend" + (S.mode === "render" && S.render === r.file ? " on" : ""));
    row.dataset.file = r.file;
    const info = el("div");
    info.append(el("div", "rname", r.name), el("div", "rmeta", fmtSize(r.size) + " · " + ago(r.mtime)));
    const kind = el("span", "rkind " + r.kind, r.kind === "render" ? "by Claude" : "export");
    const fold = el("button", "mini", "Folder");
    fold.title = "Show in Explorer";
    fold.onclick = (e) => { e.stopPropagation(); reveal(r.file); };
    const ed = el("button", "mini", editingVersion() === r.file ? "Editing" : "Edit this");
    ed.title = "Make this version your timeline, to trim it, add to it and make requests on it (your timeline is kept: Back to your timeline)";
    ed.disabled = editingVersion() === r.file;
    ed.onclick = (e) => { e.stopPropagation(); editVersion(r); };
    row.append(info, kind, ed, fold);
    row.onclick = () => setMode("render", r.file);
    box.appendChild(row);
  }
}
/* ---------- editing a version: it becomes the timeline (one clip, its own size); the cut it came from is kept ---------- */
const editingVersion = () => (S.E && S.E.from_version && S.E.from_version.file) || null;
function editVersion(r) {
  if (!S.project) return;
  modal("Edit " + r.name + "?", [
    el("p", null, "This version becomes your timeline: one clip of the whole video, exported at its own size. You can trim it, " +
      "add B-roll, sounds and text on top, and make requests on it."),
    el("p", "key-hint", "Its captions and graphics are part of the picture now. To change those, ask Claude: it rebuilds the version from " +
      (r.source ? "the composition it was made from" : "the composition it was made from, if it can find it") + " and makes a new one."),
    el("p", "key-hint", "Your current timeline is kept: Back to your timeline (on the timeline bar) puts it back.")],
  [["Cancel", "ghost"], ["Edit this version", "accent", async () => {
    closeModal();
    try {
      await Promise.all([saveEdit(), saveNotes()]);
      const res = await fetch("/api/version-edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: r.file }) });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || res.statusText);
      location.reload();
    } catch (e) { setSaveState("Couldn't open the version: " + e.message, "err"); }
  }]]);
}
async function versionBack() {
  try {
    await saveEdit();
    const res = await fetch("/api/version-back", { method: "POST" });
    const j = await res.json();
    if (!res.ok || j.error) throw new Error(j.error || res.statusText);
    location.reload();
  } catch (e) { setSaveState("Couldn't go back: " + e.message, "err"); }
}
function renderVersionBar() {
  const bar = $("#versionBar");
  if (!bar) return;
  const v = S.E && S.E.from_version;
  bar.classList.toggle("hidden", !v);
  if (!v) return;
  bar.innerHTML = "";
  bar.append(el("span", null, "Editing version "), el("b", null, v.name || v.file));
  if (v.timeline) {
    const b = el("button", "mini", "Back to your timeline");
    b.title = "The timeline these versions were made from (this version's edits stay in history)";
    b.onclick = versionBack;
    bar.appendChild(b);
  }
}
function reveal(file) {
  fetch("/api/reveal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file }) });
}

/* ---------- export ---------- */
function exportDialog() {
  if (!S.E.main.length) return modal("Nothing to export", [el("p", null, "Put a clip on the timeline first.")], [["OK", "accent"]]);
  const o = S.E.export || (S.E.export = { height: 720, fps: 30, loudnorm: true });
  const radios = (name, opts, cur) => {
    const row = el("div", "row");
    for (const [v, label] of opts) {
      const l = el("label");
      const r = el("input");
      r.type = "radio";
      r.name = name;
      r.value = v;
      r.checked = String(cur) === String(v);
      l.append(r, label);
      row.appendChild(l);
    }
    return row;
  };
  const first = item(S.layout[0].c.src) || {};
  const grid = el("div", "export-opts");
  const ln = el("input");
  ln.type = "checkbox";
  ln.checked = o.loudnorm !== false;
  const lnl = el("label");
  lnl.append(ln, "YouTube loudness (−14 LUFS)");
  const lnRow = el("div", "row");
  lnRow.appendChild(lnl);
  grid.append(el("label", null, "Size"), radios("h", [[720, "720p"], [1080, "1080p"], ["source", "Source (" + (first.height || "?") + "p)"]], o.height),
    el("label", null, "Frame rate"), radios("fps", [[30, "30 fps"], [60, "60 fps"], ["", "Source (" + (first.fps || "?") + ")"]], o.fps || ""),
    el("label", null, "Sound"), lnRow);
  modal("Export the timeline", [el("p", null, "Renders " + fmt(S.duration) + " in full quality from your original files into exports/. " +
    "You can keep editing while it runs."), grid],
  [["Cancel", "ghost"], ["For Premiere / Resolve (.xml)", "ghost", exportXml], ["Export", "accent", async () => {
    const h = $('input[name="h"]:checked').value;
    const f = $('input[name="fps"]:checked').value;
    S.E.export = { height: h === "source" ? "source" : +h, fps: f ? +f : null, loudnorm: ln.checked };
    closeModal();
    await saveEdit();
    const res = await fetch("/api/export", { method: "POST" });
    const job = await res.json();
    if (!res.ok) return setSaveState("Export failed: " + (job.error || res.statusText), "err");
    S.seenJobs.delete(job.id);
    rememberExport(job.id);
    setSaveState("Export started", "ok");
    poll();
  }]]);
}

// the timeline for Premiere Pro or DaVinci Resolve (Final Cut Pro 7 XML; interchange.py says what carries over)
async function exportXml() {
  closeModal();
  await saveEdit();
  const res = await fetch("/api/export-xml", { method: "POST" });
  const r = await res.json();
  if (!res.ok) return setSaveState("Could not export: " + (r.error || res.statusText), "err");
  const f = el("button", "btn ghost small", "Show in folder");
  f.onclick = () => reveal(r.file);
  modal("Timeline exported for Premiere / Resolve", [
    el("p", null, r.file + " (" + r.clips + " clips, " + fmt(r.duration) + "). Premiere: File > Import, pick the .xml. " +
      "Resolve: File > Import > Timeline. Keep the project's source/ folder where it is: the XML points at those files."),
    ...(r.luts.length ? [el("p", null, r.luts.length + " colour grade" + (r.luts.length === 1 ? "" : "s") + " saved as .cube next to it.")] : []),
    ...r.notes.map((n) => el("p", "ins-note", n)), f], [["Close", "accent"]]);
}

/* ---------- jobs, polling ---------- */
function renderJobs() {
  const box = $("#jobsState");
  box.innerHTML = "";
  const active = S.jobs.filter((j) => j.status === "running" || j.status === "queued");
  if (!active.length) return;
  const run = active.find((j) => j.status === "running") || active[0];
  box.append(run.label + (run.message && run.kind !== "transcribe" ? " · " + run.message : ""));
  const bar = el("span", "bar");
  const bi = el("i");
  bi.style.width = Math.round((run.progress || 0) * 100) + "%";
  bar.appendChild(bi);
  box.appendChild(bar);
  if (active.length > 1) box.append(" +" + (active.length - 1));
  box.title = active.map((j) => j.label + " (" + j.status + ")").join("\n");
}
function banner(nodes) {
  const b = $("#banner");
  b.innerHTML = "";
  b.append(...nodes);
  const x = el("button", "btn ghost small", "Dismiss");
  x.onclick = () => b.classList.add("hidden");
  b.append(x);
  b.classList.remove("hidden");
}
async function poll() {
  let st;
  try {
    st = await (await fetch("/api/state", { cache: "no-store" })).json();
  } catch {
    S.offline = true;
    return setSaveState("Server not reachable", "err");
  }
  if (S.offline) { S.offline = false; setSaveState("Reconnected", "ok"); }
  S.jobs = st.jobs || [];
  renderJobs();
  if (typeof shortsPoll === "function") shortsPoll(S.jobs);   // shorts.js: the Shorts tab's jobs
  if (S.jobs.some((j) => j.kind === "prepare" && j.status === "queued")) renderBin();   // "Waiting for …" keeps its % current
  stylesPoll(st.style_jobs || []);
  S.claude = st.claude || null;
  renderClaude(S.claude);
  if (typeof stylesClaude === "function") stylesClaude(st.claude_live || []);
  if (typeof lessonsPoll === "function") { lessonsPoll(st.lesson_jobs || []); lessonsClaude(st.claude_live || []); }
  for (const j of S.jobs) {
    if (j.status !== "done" && j.status !== "error") continue;
    if (S.seenJobs.has(j.id)) continue;
    S.seenJobs.add(j.id);
    if (j.kind === "export" && j.status === "done" && j.result) {
      const w = el("button", "btn accent small", "Watch");
      w.onclick = () => { $("#banner").classList.add("hidden"); setMode("render", j.result.file); };
      const f = el("button", "btn ghost small", "Show in folder");
      f.onclick = () => reveal(j.result.file);
      const cu = el("button", "btn ghost small", "Clean up project");
      cu.title = "Pick imported files this project doesn't need any more";
      cu.onclick = () => { $("#banner").classList.add("hidden"); openCleanup(j.result.file); };
      banner(["Export finished: " + j.result.file.split("/").pop(), w, f, cu]);
      exportFinished(j);
    } else if (j.kind === "export" && j.status === "error") {
      banner(["Export failed: " + j.message]);
    }
  }
  // versions: a new one from Claude gets a banner
  const known = new Set((S.renders || []).map((r) => r.file + r.mtime));
  S.renders = st.renders || [];
  if (S.seenRenders != null) {
    const fresh = S.renders.find((r) => r.kind === "render" && !known.has(r.file + r.mtime)
      && !(typeof saOwnFile === "function" && saOwnFile(r.file)));   // a Short from the Shorts tab has its own banner
    if (fresh) {
      const w = el("button", "btn accent small", "Watch");
      w.onclick = () => { $("#banner").classList.add("hidden"); setMode("render", fresh.file); };
      banner(["Claude made a new version: " + fresh.name, w]);
    }
  }
  S.seenRenders = true;
  renderRenders();
  if (st.library_mtime !== S.knownLibMtime) {
    S.knownLibMtime = st.library_mtime;
    refreshLibrary();
  }
  if (st.edit_mtime !== S.knownEditMtime && !S.editDirty && !S.editSaving) {
    // someone else (Claude Code) changed the timeline: take it, and keep ours one undo away
    S.knownEditMtime = st.edit_mtime;
    try {
      const doc = await (await fetch("/api/edit", { cache: "no-store" })).json();
      const body = (d) => JSON.stringify(["main", "broll", "music", "text", "markers"].map((k) => d[k] || []));
      if (!S.editDirty && !S.editSaving) S.editRev = doc.rev;
      if (!S.editDirty && !S.editSaving && body(doc) !== body(S.E)) {
        S.undo.push(snapshot());
        S.redo = [];
        S.E = normEdit(doc);
        afterEdit(false);
        const u = el("button", "btn ghost small", "Undo it");
        u.onclick = () => { $("#banner").classList.add("hidden"); undo(); };
        banner(["The timeline was changed outside the app (Claude Code). Your version is one undo away.", u]);
      }
    } catch { /* try again next poll */ }
  }
  if (st.notes_mtime !== S.knownNotesMtime && !S.dirty && !S.saving) {
    S.knownNotesMtime = st.notes_mtime;
    try {
      const doc = await (await fetch("/api/notes", { cache: "no-store" })).json();
      if (!S.dirty && !S.saving) { S.doc = doc; S.notesRev = doc.rev; renderTimeline(); renderNotes(); maybeReviewProposals(); }
    } catch { /* next poll */ }
  }
}
function normEdit(doc) {
  doc = doc && typeof doc === "object" ? doc : {};
  for (const k of ["main", "broll", "music", "text", "markers"]) if (!Array.isArray(doc[k])) doc[k] = [];
  if (!doc.version) doc.version = 1;
  return doc;
}

/* ---------- requests for Claude (notes) ---------- */
function renderTagChips() {
  const box = $("#tagChips");
  box.innerHTML = "";
  for (const tag of TAGS) {
    const b = el("button", "chip" + (S.composer.tags.has(tag) ? " on" : ""), tag);
    b.type = "button";
    b.onclick = () => {
      if (S.composer.tags.has(tag)) S.composer.tags.delete(tag); else S.composer.tags.add(tag);
      lockComposer();
      renderTagChips();
    };
    box.appendChild(b);
  }
}
function renderAbout() {
  const box = $("#attachBox");
  box.innerHTML = "";
  const o = S.mode === "edit" ? findSel() : null;
  if (!o) return;
  const it = item(o.src);
  const lab = el("label");
  const r = el("input");
  r.type = "checkbox";
  r.checked = S.composer.about;
  r.onchange = () => { S.composer.about = r.checked; lockComposer(); renderAbout(); };
  const sw = el("i");
  sw.style.background = S.sel.track === "main" ? colorFor(o.src) : "#b9a3ff";
  lab.append(r, sw, el("span", "lane-name", { main: "Clip", broll: "B-roll", music: "Music", text: "Text" }[S.sel.track]), it ? it.name : S.sel.track === "text" ? String(o.text || "").replace(/\n/g, " ").slice(0, 40) : "?");
  box.appendChild(lab);
  box.appendChild(el("div", "lbl", "Tick to make this request about the selected clip."));
}
function lockComposer() {
  if (S.composer.locked) return;
  S.composer.locked = true;
  S.composer.from = round3(now());
  $("#noteFrom").value = fmt(S.composer.from);
}
function resetComposer() {
  S.composer.files.forEach((f) => f.url && URL.revokeObjectURL(f.url));
  S.composer = { locked: false, from: round3(now()), tags: new Set(), about: false, files: [], links: [], frame: null };
  renderPendingFiles();
  renderPendingLinks();
  $("#linkRow").classList.add("hidden");
  ["#linkUrl", "#linkFrom", "#linkTo"].forEach((s) => ($(s).value = ""));
  $("#noteText").value = "";
  $("#noteTo").value = "";
  $("#noteFrom").value = fmt(S.composer.from);
  renderTagChips();
  renderAbout();
}
function startNote() {
  if (isPlaying()) pause();
  showTab("notes");
  lockComposer();
  renderAbout();
  $("#noteText").focus();
}
function anchorFor(t) {
  if (S.mode !== "edit") return null;
  const i = locate(t);
  if (i < 0) return null;
  const L = S.layout[i];
  return { src: L.c.src, t: round3(srcAt(L, t)) };
}
async function submitNote() {
  if (S.uploading) return;
  const text = $("#noteText").value.trim();
  if ($("#linkUrl").value.trim() && !addLinkFromRow()) return;
  if (!text && !S.composer.tags.size && !S.composer.files.length && !S.composer.links.length) return $("#noteText").focus();
  const from = S.composer.from;
  let to = parseTime($("#noteTo").value);
  if (to != null && to <= from) to = null;
  const maxId = S.doc.notes.reduce((m, n) => Math.max(m, parseInt(String(n.id).replace(/\D/g, "")) || 0), 0);
  const id = "r" + (maxId + 1);
  let media = [];
  if (S.composer.files.length) {
    try {
      media = await uploadAll(id, S.composer.files, renderPendingFiles);
    } catch (err) {
      setSaveState("Upload failed: " + err.message, "err");
      return renderPendingFiles();
    }
  }
  const o = S.composer.about && S.mode === "edit" ? findSel() : null;
  S.doc.notes.push({
    id, on: S.mode === "edit" ? "edit" : S.render,
    from: round3(from), to: to == null ? null : round3(to),
    anchor: anchorFor(from),
    tags: TAGS.filter((t) => S.composer.tags.has(t)), text,
    about: o ? { track: S.sel.track, id: o.id, src: o.src, name: (item(o.src) || {}).name } : null,
    status: "open", created: new Date().toISOString(), media, links: S.composer.links.slice(),
  });
  const frame = typeof frameForNote === "function" ? frameForNote(media) : null;
  if (frame) S.doc.notes[S.doc.notes.length - 1].frame = frame;
  if (S.doc.status === "approved") S.doc.status = "draft";
  resetComposer();
  $("#noteText").blur();
  notesChanged();
}
function initComposer() {
  renderTagChips();
  $("#composer").addEventListener("submit", (e) => { e.preventDefault(); submitNote(); });
  $("#noteText").addEventListener("input", lockComposer);
  $("#noteText").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitNote(); } });
  $("#noteFrom").addEventListener("focus", () => { lockComposer(); $("#noteFrom").select(); });
  $("#noteFrom").addEventListener("change", () => {
    const t = parseTime($("#noteFrom").value);
    if (t != null) { S.composer.from = round3(clamp(t, 0, tlDuration())); seek(S.composer.from); }
    $("#noteFrom").value = fmt(S.composer.from);
  });
  $("#noteTo").addEventListener("focus", lockComposer);
  $("#noteTo").addEventListener("change", () => { const t = parseTime($("#noteTo").value); $("#noteTo").value = t == null ? "" : fmt(t); });
  $("#toNow").onclick = () => { lockComposer(); $("#noteTo").value = fmt(now()); };
  $("#noteCancel").onclick = resetComposer;
  $("#attachBtn").onclick = () => $("#fileInput").click();
  $("#frameBtn").onclick = () => typeof openFrameEditor === "function" && openFrameEditor();
  $("#fileInput").onchange = (e) => { addPendingFiles(e.target.files); e.target.value = ""; };
  $("#linkBtn").onclick = () => { lockComposer(); $("#linkRow").classList.remove("hidden"); $("#linkUrl").focus(); };
  $("#linkAdd").onclick = addLinkFromRow;
  ["#linkUrl", "#linkFrom", "#linkTo"].forEach((s) => $(s).addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); addLinkFromRow(); }
  }));
}
function renderNotes() {
  const list = $("#notesList");
  list.innerHTML = "";
  const open = S.doc.notes.filter((n) => n.status !== "done").length;
  $("#notesCount").textContent = open;
  const here = notesHere();
  const shown = here.filter((n) => S.filter === "all" || (S.filter === "done" ? n.status === "done" : n.status !== "done"))
    .sort((a, b) => noteTime(a) - noteTime(b));
  if (!shown.length) {
    const li = el("li", "empty");
    if (S.filter === "open") {
      li.append(here.length ? "No open requests." : "Nothing for Claude yet.", el("br"),
        "Press ", el("kbd", null, "N"), " at a moment and say what should change; then ", el("b", null, "Ask Claude"), ".");
    } else li.textContent = "Nothing here.";
    list.appendChild(li);
  }
  for (const n of shown) {
    const li = el("li", "note" + (n.status === "done" ? " done" : ""));
    li.dataset.id = n.id;
    const top = el("div", "note-top");
    const t0 = noteTime(n);
    top.appendChild(el("span", "note-time", fmt(t0) + (n.to != null ? " – " + fmt(t0 + n.to - n.from) : "")));
    const tags = el("div", "note-tags");
    (n.tags || []).forEach((t) => tags.appendChild(el("span", null, t)));
    top.appendChild(tags);
    const acts = el("div", "note-actions");
    const done = el("button", null, n.status === "done" ? "Reopen" : "Done");
    done.onclick = (e) => {
      e.stopPropagation();
      n.status = n.status === "done" ? "open" : "done";
      if (n.status === "done") n.done_at = new Date().toISOString(); else delete n.done_at;
      notesChanged();
    };
    const add = el("button", null, "+ File");
    add.title = "Attach files to this request";
    add.onclick = (e) => { e.stopPropagation(); S.fileTargetNote = n; $("#noteFileInput").click(); };
    const del = el("button", "del", "Delete");
    del.onclick = (e) => {
      e.stopPropagation();
      if (!confirm("Delete this request?\n\n" + (n.text || ""))) return;
      S.doc.notes = S.doc.notes.filter((x) => x !== n);
      notesChanged();
    };
    acts.append(add, done, del);
    top.appendChild(acts);
    li.appendChild(top);
    if (n.text) li.appendChild(el("div", "note-text", n.text));
    if (n.about) li.appendChild(el("div", "note-att", "About: " + ({ main: "clip", broll: "B-roll", music: "music" }[n.about.track] || "") + " " + (n.about.name || "")));
    if (n.frame) {
      const fa = el("div", "note-att", "Edited frame: " + (n.frame.changes && n.frame.changes.length ? n.frame.changes.join("; ") : "as it is"));
      li.appendChild(fa);
    }
    if (n.reply) li.appendChild(el("div", "note-att", "Claude: " + n.reply));
    if (n.proposal && n.proposal.file) {
      const p = n.proposal;
      const row = el("div", "note-att note-prop", { pending: "Claude's clip is waiting for you: ", importing: "Putting Claude's clip on the timeline…",
        used: "Claude's clip is on the timeline. ", changes: "You asked for changes to Claude's clip. " }[p.status] || "");
      const act = (text, cls, fn) => { const b = el("button", "btn small " + cls, text); b.onclick = (e) => { e.stopPropagation(); fn(); }; row.appendChild(b); };
      if (p.status === "pending") act("▶ Review", "accent", () => reviewProposal(n));
      if (p.status === "used") act("Put the original back", "ghost", () => restoreOriginal(n));
      li.appendChild(row);
    }
    if (n.media && n.media.length) {
      const files = el("div", "files");
      n.media.forEach((m) => files.appendChild(mediaChip(m)));
      li.appendChild(files);
    }
    if (n.links && n.links.length) {
      const links = el("div", "files");
      n.links.forEach((l, i) => links.appendChild(linkChip(l, () => { n.links.splice(i, 1); notesChanged(); })));
      li.appendChild(links);
    }
    li.onclick = () => seek(noteTime(n));
    list.appendChild(li);
  }
  markClaudeNotes();
}
function renderNotesLive(t) {
  $$("#notesList .note").forEach((li) => {
    const n = S.doc.notes.find((x) => x.id === li.dataset.id);
    if (!n) return;
    const s = noteTime(n);
    const end = n.to != null ? s + n.to - n.from : s + 0.6;
    li.classList.toggle("live", t >= s - 0.05 && t < end);
  });
}
function flashNote(id) {
  const li = $(`#notesList .note[data-id="${CSS.escape(id)}"]`);
  if (li) li.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/* ---------- Claude's clips waiting for approval ----------
   For an effect the timeline can't do (an animation on one clip), Claude renders just that clip and leaves it on the
   request as n.proposal = {file: "renders/….mp4", clip: "<main clip id>", status: "pending"} (CLAUDE.md). A preview
   opens; Use it imports the file (status "importing", item) and, once it's ready, it takes the clip's place on the
   timeline (status "used"). The clip keeps what it was in c.was, so Put the original back can undo it any time. */
// what the rendered clip already has baked in (or can't use: it has no footage beyond its ends)
const BAKED = ["key", "grade", "color", "zoom", "speed", "split"];
const proposalClip = (p) => p && S.E.main.find((c) => c.id === p.clip);
function maybeReviewProposals() {
  if (!$("#modal").classList.contains("hidden")) return;
  const n = S.doc.notes.find((x) => x.proposal && x.proposal.status === "pending" && !S.seenProposals.has(x.id));
  if (!n) return;
  S.seenProposals.add(n.id);
  reviewProposal(n);
}
function reviewProposal(n) {
  const p = n.proposal;
  const c = proposalClip(p);
  const L = c && S.layout.find((x) => x.c === c);
  const v = el("video", "sty-video");
  v.src = fileUrl(p.file);
  v.controls = true;
  v.autoplay = true;
  v.loop = true;
  const say = el("p", null, c ? "Claude made this for the clip at " + fmt(L ? L.start : 0) + (item(c.src) ? " (" + item(c.src).name + ")" : "") +
    ". Use it to put it in that clip's place on the timeline." : "The clip it was made for isn't on the timeline any more.");
  const body = [v, say];
  if (n.text) body.push(el("p", "dim", "You asked: " + n.text));
  if (n.reply) body.push(el("p", "dim", "Claude: " + n.reply));
  const stop = () => { v.pause(); v.removeAttribute("src"); v.load(); };
  modal("Claude's clip: use it?", body, [
    ["Later", "ghost", () => { stop(); closeModal(); }],
    ["Ask for changes", "ghost", () => {
      stop();
      closeModal();
      p.status = "changes";
      n.status = "open";
      delete n.done_at;
      notesChanged();
      showTab("notes");
      setFilter("open");
      flashNote(n.id);
      banner(["Say what to change in the request (it's open again), then Ask Claude."]);
    }],
    ["Use it", "accent", () => { stop(); closeModal(); if (c) acceptProposal(n); }],
  ]);
}
async function acceptProposal(n) {
  const p = n.proposal;
  try {
    const res = await fetch("/api/proposal-import", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file: p.file }) });
    const it = await res.json();
    if (!res.ok || it.error) throw new Error(it.error || res.statusText);
    p.status = "importing";
    p.item = it.id;
    notesChanged();
    banner(["Getting Claude's clip ready: it goes on the timeline in a moment."]);
    refreshLibrary();
  } catch (err) {
    banner(["Couldn't use Claude's clip: " + err.message]);
  }
}
// called whenever the library changes: an approved clip that's now ready takes its clip's place
function applyProposals() {
  for (const n of S.doc.notes) {
    const p = n.proposal;
    if (!p || p.status !== "importing") continue;
    const it = item(p.item);
    if (!it || it.status === "error") { p.status = "pending"; notesChanged(); banner(["Claude's clip couldn't be imported: " + ((it && it.message) || "it's missing")]); continue; }
    if (!ready(it)) continue;
    const c = proposalClip(p);
    if (!c) { p.status = "pending"; notesChanged(); banner(["The clip Claude's version was made for isn't on the timeline any more."]); continue; }
    const before = snapshot();
    c.was = { src: c.src, in: c.in, out: c.out };
    for (const k of BAKED) if (c[k] !== undefined) { c.was[k] = c[k]; delete c[k]; }
    c.src = it.id;
    c.in = 0;
    c.out = round3(it.duration);
    commit(before);
    p.status = "used";
    p.used_at = new Date().toISOString();
    notesChanged();
    const u = el("button", "btn ghost small", "Undo it");
    u.onclick = () => { $("#banner").classList.add("hidden"); undo(); };
    banner(["Claude's clip is on the timeline in place of the old one.", u]);
  }
}
function restoreOriginal(n) {
  const c = proposalClip(n.proposal);
  if (!c || !c.was) return banner(["That clip isn't on the timeline any more."]);
  const before = snapshot();
  const was = c.was;
  delete c.was;
  for (const k of BAKED) delete c[k];
  Object.assign(c, was);
  commit(before);
  n.proposal.status = "pending";
  notesChanged();
}
function setFilter(f) {
  S.filter = f;
  $$("#noteFilter button").forEach((b) => b.classList.toggle("on", b.dataset.f === f));
  renderNotes();
}
function notesChanged() {
  renderTimeline();
  renderNotes();
  scheduleNotesSave();
}
function scheduleNotesSave() {
  S.dirty = true;
  S.notesGen = (S.notesGen || 0) + 1;
  setSaveState("Saving…");
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(saveNotes, 200);
}
// like the timeline: requests you add while Claude marks others done are merged request by request, not overwritten
async function saveNotes() {
  clearTimeout(S.saveTimer);
  S.dirty = true;
  if (S.saving) { S.saveTimer = setTimeout(saveNotes, 150); return; }
  S.saving = true;
  const gen = S.notesGen;
  try {
    const res = await fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: S.doc.status, notes: S.doc.notes, rev: S.notesRev }) });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || res.statusText);
    S.knownNotesMtime = out.state.notes_mtime;
    if (gen === S.notesGen) {
      if (out.merged) {
        S.doc = out.merged;
        renderTimeline(); renderNotes(); maybeReviewProposals();
      }
      S.notesRev = out.rev;
      S.dirty = false;
    } else if (!out.merged) S.notesRev = out.rev;
    setSaveState("Saved", "ok");
  } catch (err) {
    setSaveState("Not saved: " + err.message, "err");
  } finally {
    S.saving = false;
  }
}

/* ---------- attachments and links on requests ---------- */
function fileKind(type) {
  const k = (type || "").split("/")[0];
  return k === "image" || k === "video" || k === "audio" ? k : "file";
}
function thumbFor(kind, src, name) {
  if (kind === "image" && src) { const i = el("img", "thumb"); i.src = src; return i; }
  if (kind === "video" && src) {
    const v = el("video", "thumb");
    v.muted = true;
    v.preload = "metadata";
    v.src = src + "#t=0.5";
    return v;
  }
  const ext = (name.split(".").pop() || "").slice(0, 4).toUpperCase();
  return el("div", "thumb", kind === "audio" ? "♪ " + ext : ext || "FILE");
}
function mediaChip(m) {
  const a = el("a", "file");
  a.href = fileUrl(m.file);
  a.target = "_blank";
  a.title = m.path || m.file;
  a.onclick = (e) => e.stopPropagation();
  const info = el("div");
  info.append(el("div", "fname", m.name || m.file), el("div", "fmeta", m.kind + " · " + fmtSize(m.size || 0)));
  a.append(thumbFor(m.kind, a.href, m.name || m.file), info);
  return a;
}
function addPendingFiles(list) {
  const files = Array.from(list || []);
  if (!files.length) return;
  lockComposer();
  for (const f of files) {
    const kind = fileKind(f.type);
    S.composer.files.push({ file: f, kind, url: kind === "image" || kind === "video" ? URL.createObjectURL(f) : null, progress: 0 });
    S.composer.tags.add({ video: "B-roll", audio: "Music", image: "B-roll" }[kind] || "Effects");
  }
  renderTagChips();
  renderPendingFiles();
  showTab("notes");
  $("#noteText").focus();
}
function renderPendingFiles() {
  const box = $("#pendingFiles");
  box.innerHTML = "";
  // an edited frame (frame.js) shows as one row; its before and after pictures upload with the other files
  const fc = typeof frameChip === "function" ? frameChip() : null;
  if (fc) box.appendChild(fc);
  S.composer.files.forEach((p, i) => {
    if (p.frame) return;
    const d = el("div", "file");
    const info = el("div");
    info.append(el("div", "fname", p.file.name),
      el("div", "fmeta", p.kind + " · " + fmtSize(p.file.size) + (S.uploading ? " · " + Math.round(p.progress * 100) + "%" : "")));
    const x = el("button", "x", "×");
    x.type = "button";
    x.disabled = S.uploading;
    x.onclick = () => { if (p.url) URL.revokeObjectURL(p.url); S.composer.files.splice(i, 1); renderPendingFiles(); };
    d.append(thumbFor(p.kind, p.url, p.file.name), info, x);
    if (S.uploading) { const bar = el("div", "bar"); bar.style.width = p.progress * 100 + "%"; d.appendChild(bar); }
    box.appendChild(d);
  });
}
async function uploadAll(noteId, pending, rerender) {
  S.uploading = true;
  setSaveState("Uploading…");
  const out = [];
  try {
    for (const p of pending) {
      let last = 0;
      out.push(await uploadFile(p.file, "media", noteId, (f) => {
        p.progress = f;
        if (f - last > 0.03 || f === 1) { last = f; rerender(); }
      }));
    }
  } finally {
    S.uploading = false;
  }
  return out;
}
async function addFilesToNote(n, list) {
  const pending = Array.from(list || []).map((file) => ({ file, progress: 0 }));
  if (!pending.length || S.uploading) return;
  try {
    const media = await uploadAll(n.id, pending, () => {
      setSaveState("Uploading… " + Math.round(pending.reduce((a, p) => a + p.progress, 0) / pending.length * 100) + "%");
    });
    n.media = (n.media || []).concat(media);
    notesChanged();
  } catch (err) {
    setSaveState("Upload failed: " + err.message, "err");
  }
}
function ytTime(s) {
  if (/^\d+(\.\d+)?s?$/.test(s)) return parseFloat(s);
  const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m && m[0] ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
}
function parseLink(raw, fromStr, toStr) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "");
  let vid = null;
  if (host === "youtu.be") vid = u.pathname.slice(1).split("/")[0] || null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    vid = u.searchParams.get("v") || (u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/) || [])[1] || null;
  }
  let start = parseTime(fromStr), end = parseTime(toStr);
  if (start == null && vid && (u.searchParams.get("t") || u.searchParams.get("start"))) start = ytTime(u.searchParams.get("t") || u.searchParams.get("start"));
  if (start != null && end != null && end <= start) end = null;
  return { url: u.href, kind: vid ? "youtube" : "web", video_id: vid, start: start == null ? null : round3(start),
    end: end == null ? null : round3(end), use: "b-roll", added: new Date().toISOString() };
}
function linkChip(l, onRemove) {
  const a = el("a", "file link");
  a.href = l.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = l.url;
  a.onclick = (e) => e.stopPropagation();
  let th;
  if (l.kind === "youtube") {
    th = el("img", "thumb");
    th.alt = "";
    th.src = "https://i.ytimg.com/vi/" + encodeURIComponent(l.video_id) + "/mqdefault.jpg";
    th.onerror = () => th.replaceWith(el("div", "thumb yt", "▶ YT"));
  } else th = el("div", "thumb", "LINK");
  const info = el("div");
  const label = l.kind === "youtube" ? "YouTube · " + l.video_id : new URL(l.url).hostname.replace(/^www\./, "");
  const range = l.start == null && l.end == null ? "whole video" : "use " + (l.start != null ? fmt(l.start) : "start") + " – " + (l.end != null ? fmt(l.end) : "end");
  info.append(el("div", "fname", label), el("div", "fmeta", range + (l.note ? " · " + l.note : "")));
  if (l.note) a.title = l.url + "\n" + l.note;
  a.append(th, info);
  if (onRemove) {
    const x = el("button", "x", "×");
    x.type = "button";
    x.onclick = (e) => { e.preventDefault(); e.stopPropagation(); onRemove(); };
    a.appendChild(x);
  }
  return a;
}
function renderPendingLinks() {
  const box = $("#pendingLinks");
  box.innerHTML = "";
  S.composer.links.forEach((l, i) => box.appendChild(linkChip(l, () => { S.composer.links.splice(i, 1); renderPendingLinks(); })));
}
function addPendingLink(l) {
  lockComposer();
  S.composer.links.push(l);
  S.composer.tags.add("B-roll");
  renderTagChips();
  renderPendingLinks();
  showTab("notes");
}
function addLinkFromRow() {
  const l = parseLink($("#linkUrl").value, $("#linkFrom").value, $("#linkTo").value);
  if (!l) { setSaveState("That isn't a web link (it must start with http:// or https://)", "err"); $("#linkUrl").focus(); return false; }
  addPendingLink(l);
  ["#linkUrl", "#linkFrom", "#linkTo"].forEach((s) => ($(s).value = ""));
  $("#linkRow").classList.add("hidden");
  $("#noteText").focus();
  return true;
}

/* ---------- Ask Claude ---------- */
function sendToClaude() {
  const open = S.doc.notes.filter((n) => n.status !== "done").length;
  if (!open) {
    return modal("Nothing for Claude yet", [el("p", null, "Add a request first: press N at the moment something should change " +
      "(or anywhere, for the whole video: “add captions”, “tighten it to under 5 minutes”…).")], [["OK", "accent"]]);
  }
  S.doc.status = "changes";
  const sentence = "Edit Studio project \"" + S.project.name + "\" (" + S.project.folder + "): make the " + open +
    " open request" + (open === 1 ? "" : "s") + " in review-notes.json, following " + S.project.studio + "\\CLAUDE.md.";
  Promise.all([saveNotes(), saveEdit()]).then(() => startClaude({ kind: "requests" }, sentence,
    "Claude is on it: " + open + " request" + (open === 1 ? "" : "s")));
}
// Ask Claude starts Claude Code in the background (the server runs it); copying the sentence is the fallback
async function startClaude(body, sentence, okText) {
  let r;
  try {
    r = await (await fetch("/api/claude-ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  } catch (e) {
    r = { error: String(e) };
  }
  if (r.ready && r.run) {
    setSaveState(okText, "ok");
    if (body.kind === "requests") showTab("notes");
    return poll();
  }
  claudeNotReady(r, sentence);
}
function copyForClaude(sentence) {
  navigator.clipboard.writeText(sentence).then(() => { setSaveState("Copied: paste it into Claude Code", "ok"); closeModal(); });
}
function claudeNotReady(r, sentence) {
  const copy = ["Copy instead", "ghost", () => copyForClaude(sentence)];
  if (r.why === "signin") {
    return modal("Sign in to Claude Code once", [
      el("p", null, "To do requests on its own, the app starts Claude Code in the background, and Claude Code isn't signed in on this PC yet. " +
        "Sign in opens a window that takes you to claude.ai in your browser: sign in there, then close the window and press Ask Claude again."),
      el("p", "key-hint", "Or copy the request and paste it into Claude Code yourself, like before:"), el("div", "copybox", sentence)],
    [copy, ["Sign in", "accent", () => { fetch("/api/claude-signin", { method: "POST" }); closeModal(); setSaveState("Sign in in your browser, then press Ask Claude again", "ok"); }]]);
  }
  if (r.why === "missing") {
    return modal("Claude Code isn't installed", [
      el("p", null, "The app needs Claude Code (the claude command) to do requests on its own. Copy the request and paste it into Claude yourself:"),
      el("div", "copybox", sentence)], [["Close", "ghost"], ["Copy", "accent", () => copyForClaude(sentence)]]);
  }
  modal("Couldn't start Claude", [el("p", null, r.error || "Something went wrong (it's in the Live log)."), el("div", "copybox", sentence)],
    [["Close", "ghost"], ["Copy instead", "accent", () => copyForClaude(sentence)]]);
}
// what Claude is doing for this project: on the Ask Claude tab, and on the top button
function renderClaude(c) {
  const box = $("#claudeRun");
  if (!box) return;
  const live = (c && c.runs) || [];
  const work = live.find((r) => r.status === "running") || live[0];
  const last = c && c.last;
  const btn = $("#sendBtn");
  btn.classList.toggle("working", !!work);
  const left = work && work.progress ? etaText(work.progress) : "";
  btn.textContent = work ? (work.status === "running" ? "Claude is working…" + (left ? " " + left : "") : "Claude: waiting…") : "Ask Claude";
  markClaudeNotes();
  // a finished run gets a banner once, then stays on the tab until dismissed
  if (last && !S.seenRuns.has(last.id)) {
    S.seenRuns.add(last.id);
    if (S.runsPrimed) {
      const see = el("button", "btn accent small", "See");
      see.onclick = () => { $("#banner").classList.add("hidden"); showTab("notes"); };
      banner([last.status === "done" ? "Claude finished: " + last.label : last.status === "stopped" ? "Stopped Claude: " + last.label :
        "Claude ran into a problem: " + (last.error || last.label).slice(0, 160), see]);
    }
  }
  S.runsPrimed = true;
  box.innerHTML = "";
  const show = work || (last && !S.hiddenRuns.has(last.id) && (Date.now() / 1000 - last.finished) < 6 * 3600 ? last : null);
  box.classList.toggle("hidden", !show);
  if (!show) return;
  const r = show;
  box.className = "claude-run " + r.status;
  const head = el("div", "cr-head");
  if (r.status === "running" || r.status === "queued") head.appendChild(el("span", "cr-dot"));
  const since = r.started || r.asked;
  head.append(el("b", null, r.status === "running" ? "Claude is working" : r.status === "queued" ? "Waiting for Claude" :
    r.status === "done" ? "Claude finished" : r.status === "stopped" ? "Stopped" : "Claude ran into a problem"));
  box.append(head, el("div", "cr-sub", r.label + (r.choice ? " · " + r.choice : "") + (r.status === "running" ? " · " + mins((Date.now() / 1000) - since) :
    r.finished && r.started ? " · took " + mins(r.finished - r.started) : "")));
  const pg = (r.status === "running" || r.status === "queued") && r.progress;
  if (pg && r.status === "running") {
    // how far it's got: requests done of the run's, the one it's on, and about how long is left (from earlier runs)
    const bar = el("div", "cr-bar");
    const fill = el("i");
    const elapsed = Date.now() / 1000 - (r.started || Date.now() / 1000);
    const share = pg.done ? pg.done / pg.total : Math.min(0.9, elapsed / Math.max(1, elapsed + pg.eta));
    fill.style.width = Math.round(Math.max(0.03, share) * 100) + "%";
    bar.appendChild(fill);
    box.append(bar, el("div", "cr-prog", pg.done + " of " + pg.total + " request" + (pg.total === 1 ? "" : "s") + " done · " +
      (pg.late ? "taking longer than usual" : etaText(pg, true))));
    if (pg.on) {
      const n = S.doc.notes.find((x) => x.id === pg.on);
      const on = el("button", "cr-on linklike", "On: " + (pg.on_what || (n && n.text) || pg.on));
      on.title = "Jump to this request";
      on.onclick = () => { if (n) { seek(noteTime(n)); flashNote(n.id); } };
      box.appendChild(on);
    }
  }
  if (r.now) box.appendChild(el("div", "cr-now", r.now));
  if (r.status === "queued") box.appendChild(el("div", "cr-now dim", "It starts when Claude finishes what it's doing now" +
    (pg ? " (" + pg.total + " request" + (pg.total === 1 ? "" : "s") + ", " + etaText(pg, true).replace("left", "until it's done") + ")." : ".")));
  if (r.status === "done" && r.reply) {                   // Claude writes a little markdown: shown like Help's
    const reply = typeof helpBody === "function" ? helpBody(r.reply) : el("div", null, r.reply);
    reply.className = "cr-reply" + (typeof helpBody === "function" ? " md" : "");
    box.appendChild(reply);
  }
  if (r.status === "error" || (r.status === "stopped" && r.error !== "stopped")) box.appendChild(el("div", "cr-reply err", r.error));
  const foot = el("div", "cr-foot");
  const b = (text, cls, title, fn) => { const x = el("button", "btn small " + cls, text); x.title = title; x.onclick = fn; foot.appendChild(x); };
  b("Live log", "ghost", "Everything Claude does, step by step", () => openLog());
  if (r.status === "running" || r.status === "queued") {
    b("Stop", "ghost", "Stop Claude: what it already changed stays (Ctrl+Z undoes timeline changes)", () =>
      fetch("/api/claude-stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: r.id }) }).then(poll));
  } else {
    const signin = /signed in/i.test(r.error || "");
    if (signin) b("Sign in", "accent", "Sign in to Claude Code in your browser", () => fetch("/api/claude-signin", { method: "POST" }));
    if (r.session && !signin) b("Continue in Claude", "ghost", "Open this conversation in the Claude app to talk it through or ask for more", () =>
      fetch("/api/claude-open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: r.session }) }));
    b("Dismiss", "ghost", "Hide this until Claude's next run", () => { S.hiddenRuns.add(r.id); renderClaude(S.claude); });
  }
  box.appendChild(foot);
}
// "~4 min" / "about 4 min left": a guess from how long earlier runs took (studio_server.py run_progress)
function etaText(pg, long) {
  const s = Math.max(0, pg.eta || 0);
  const m = Math.round(s / 60);
  const t = s < 45 ? (long ? "almost done" : "") : s < 90 ? "1 min" : m + " min";
  if (!long) return t ? "~" + t : "";
  return s < 45 ? t : "about " + t + " left";
}
// each request's part in Claude's work, on the Requests lane and in the Ask Claude list: the one it's on, the others
// in this run, and ones waiting for the next run
function claudeNoteState(id) {
  const runs = (S.claude && S.claude.runs) || [];
  for (const r of runs) {
    const pg = r.progress || {};
    if (r.status === "running" && (r.notes || []).includes(id) && !(pg.done_ids || []).includes(id)) return pg.on === id ? "on" : "run";
    if (r.status === "queued" && (pg.ids || []).includes(id)) return "queued";
  }
  return "";
}
const CLAUDE_NOTE_TEXT = { on: "Claude is on this now", run: "Claude will do this in this run", queued: "Waiting for Claude's next run" };
function markClaudeNotes() {
  const work = ((S.claude && S.claude.runs) || []).find((r) => r.status === "running");
  const left = work && work.progress ? etaText(work.progress, true) : "";
  $$(".note-item[data-note]").forEach((b) => {
    const st = claudeNoteState(b.dataset.note);
    ["on", "run", "queued"].forEach((k) => b.classList.toggle("cl-" + k, st === k));
    const n = S.doc.notes.find((x) => x.id === b.dataset.note);
    b.title = (n && n.text || "(request)") + (st ? "\n" + CLAUDE_NOTE_TEXT[st] + (st !== "queued" && left ? " · " + left + " for the run" : "") : "");
  });
  $$("#notesList .note[data-id]").forEach((li) => {
    const st = claudeNoteState(li.dataset.id);
    let chip = li.querySelector(".note-claude");
    if (!st) { if (chip) chip.remove(); return; }
    if (!chip) { chip = el("span", "note-claude"); const tags = li.querySelector(".note-tags"); if (tags) tags.prepend(chip); else li.prepend(chip); }
    chip.className = "note-claude " + st;
    chip.textContent = { on: "Claude is on it", run: "In this run", queued: "Next run" }[st];
  });
}
// which Claude model and effort Ask Claude uses (kept by the server for every project; the next run uses it)
async function loadClaudePick() {
  try {
    renderClaudePick(await (await fetch("/api/claude-settings", { cache: "no-store" })).json());
  } catch { /* an older server without the setting: the row stays empty */ }
}
function renderClaudePick(s) {
  const box = $("#claudePick");
  if (!box || !s || !s.models) return;
  box.innerHTML = "";
  const hint = el("div", "cp-hint");
  const about = () => {
    const m = s.models.find((x) => x.id === s.model), f = s.efforts.find((x) => x.id === s.effort);
    hint.textContent = (m ? m.name + ": " + m.about : s.model) + (f && f.id ? " · " + f.name + " effort: " + f.about : "");
  };
  const pick = (label, key, list) => {
    const lab = el("label", "cp-field", label + " ");
    const sel = el("select");
    sel.id = "claude" + key[0].toUpperCase() + key.slice(1);
    for (const o of list) {
      const opt = el("option", null, o.name);
      opt.value = o.id;
      opt.title = o.about;
      sel.appendChild(opt);
    }
    // a full model name set by hand (not one of the choices) still shows
    if (!list.some((o) => o.id === s[key])) { const opt = el("option", null, s[key]); opt.value = s[key]; sel.appendChild(opt); }
    sel.value = s[key];
    sel.onchange = async () => {
      const before = s[key];
      s[key] = sel.value;
      about();
      try {
        const res = await fetch("/api/claude-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [key]: sel.value }) });
        const j = await res.json();
        if (!res.ok || j.error) throw new Error(j.error || res.status);
        Object.assign(s, j);
        setSaveState("Ask Claude will use " + (s.models.find((x) => x.id === s.model) || { name: s.model }).name +
          (s.effort ? ", " + s.effort.replace("xhigh", "extra high") + " effort" : ""), "ok");
        appActivity("claude", "Chose " + label.toLowerCase() + ": " + sel.value, "info");
      } catch (e) {
        s[key] = before;
        sel.value = before;
        about();
        setSaveState("Couldn't change the " + label.toLowerCase() + ": " + e.message, "err");
      }
    };
    lab.appendChild(sel);
    return lab;
  };
  box.append(el("span", "cp-title", "Claude"), pick("Model", "model", s.models), pick("Effort", "effort", s.efforts), hint);
  about();
}
const mins = (s) => s < 60 ? Math.round(s) + " s" : Math.floor(s / 60) + " min " + String(Math.round(s % 60)).padStart(2, "0") + " s";

/* ---------- modal, tabs, save state ---------- */
function modal(title, bodyNodes, buttons) {
  $("#modalTitle").textContent = title;
  const body = $("#modalBody");
  body.innerHTML = "";
  bodyNodes.forEach((n) => body.appendChild(n));
  const foot = $("#modalFoot");
  foot.innerHTML = "";
  buttons.forEach(([label, cls, fn]) => {
    const b = el("button", "btn " + cls, label);
    b.onclick = () => { if (fn) fn(); else closeModal(); };
    foot.appendChild(b);
  });
  $("#modal").classList.remove("hidden");
}
const closeModal = () => $("#modal").classList.add("hidden");
function setSaveState(text, cls) {
  const s = $("#saveState");
  s.textContent = text;
  s.className = "save-state " + (cls || "");
}
function showTab(name) {
  $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  ["media", "assets", "clip", "notes", "renders", "shorts", "transcript", "key", "styles"].forEach((t) => $("#tab-" + t).classList.toggle("hidden", t !== name));
  if (name === "shorts" && typeof loadShorts === "function") loadShorts();   // shorts.js
  if (name === "styles") { if (typeof LS !== "undefined" && LS.view === "lessons") loadLessons(); else loadStyles(); }
  if (name === "assets") loadAssets();
  if (name === "notes" && typeof loadGuides === "function") loadGuides();
  if (name === "transcript") { S.wordIdx = -2; tick(true); }
  if (name === "renders" && S.project) renderHistory($("#historyList"));
}

/* ---------- drop, paste, keys ---------- */
function initDrops() {
  $("#noteFileInput").onchange = (e) => {
    if (S.fileTargetNote) addFilesToNote(S.fileTargetNote, e.target.files);
    S.fileTargetNote = null;
    e.target.value = "";
  };
  const zone = $("#dropzone");
  let depth = 0;
  const types = (e) => Array.from((e.dataTransfer && e.dataTransfer.types) || []);
  const hasFiles = (e) => types(e).includes("Files");
  // files dropped on the request panel attach to a request; anywhere else they are imported
  const toNotes = (e) => !!(e.target.closest && e.target.closest("#tab-notes")) && !$("#tab-notes").classList.contains("hidden");
  // and on the Styles tab they become a style's reference videos
  const toStyle = (e) => !!(e.target.closest && e.target.closest("#tab-styles")) && !$("#tab-styles").classList.contains("hidden");
  // and on the Library tab they go into the library (every project), not this project
  const toAssets = (e) => !!(e.target.closest && e.target.closest("#tab-assets")) && !$("#tab-assets").classList.contains("hidden");
  addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; depth++; zone.classList.remove("hidden"); });
  addEventListener("dragleave", (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; zone.classList.add("hidden"); } });
  addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const n = toNotes(e);
    if (typeof FR !== "undefined" && FR.open) {
      $("#dropTitle").textContent = "Drop to add to the frame";
      $("#dropHint").textContent = "pictures and videos go on it to place; sounds go with the request";
      return;
    }
    if (toAssets(e)) {
      $("#dropTitle").textContent = "Drop to add to your library";
      $("#dropHint").textContent = "sound effects, music, B-roll, reaction pictures: reusable in every project";
      return;
    }
    if (toStyle(e) && typeof LS !== "undefined" && LS.view === "lessons") {
      $("#dropTitle").textContent = "Drop to learn what it teaches";
      $("#dropHint").textContent = "a tutorial video for this lesson (studied only, never put on the timeline)";
      return;
    }
    if (toStyle(e)) {
      $("#dropTitle").textContent = "Drop to study how it's edited";
      $("#dropHint").textContent = "a reference video for this style (studied only, never put on the timeline)";
      return;
    }
    $("#dropTitle").textContent = n ? "Drop to attach to a request" : "Drop to import";
    $("#dropHint").textContent = n ? "a reference for Claude (not added to the timeline)"
      : S.project ? "into " + S.project.name + (S.E && !S.E.main.length ? " (videos go straight onto the timeline)" : "")
        : "and start a new project with it";
  });
  addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.add("hidden");
    if (typeof FR !== "undefined" && FR.open) addFrameMedia(e.dataTransfer.files);
    else if (toAssets(e)) addAssets(e.dataTransfer.files);
    else if (toStyle(e) && typeof LS !== "undefined" && LS.view === "lessons") addLessonVideos(e.dataTransfer.files);
    else if (toStyle(e)) addReferences(e.dataTransfer.files);
    else if (toNotes(e) && S.project) { pause(); addPendingFiles(e.dataTransfer.files); }
    else importFiles(e.dataTransfer.files);
  });
  addEventListener("paste", (e) => {
    const files = Array.from((e.clipboardData && e.clipboardData.files) || []);
    const inComposer = e.target.closest && e.target.closest("#composer");
    if (!files.length && typeof FR !== "undefined" && FR.open) {
      // a link pasted on the Edit frame (not into one of its boxes) goes into its reference-video form
      const txt = ((e.clipboardData && e.clipboardData.getData("text")) || "").trim();
      const u = FR.root && FR.root.querySelector(".frame-linkform .lf-url");
      if (u && e.target.tagName !== "INPUT" && /^https?:\/\/\S+$/i.test(txt)) { e.preventDefault(); u.value = txt; u.focus(); }
      return;
    }
    if (!files.length) {
      const txt = ((e.clipboardData && e.clipboardData.getData("text")) || "").trim();
      const tag = (e.target.tagName || "").toLowerCase();
      if (/^https?:\/\/\S+$/i.test(txt) && !(e.target.closest && e.target.closest("#linkRow, .modal-card")) && (tag !== "input" || !inComposer)) {
        const l = parseLink(txt);
        if (l && S.project) { e.preventDefault(); addPendingLink(l); }
      }
      return;
    }
    e.preventDefault();
    if (typeof FR !== "undefined" && FR.open) addFrameMedia(files);
    else if (inComposer) addPendingFiles(files); else importFiles(files);
  });
}
function initKeys() {
  addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable;
    if (e.key === "Escape") {
      if (!$("#modal").classList.contains("hidden")) return closeModal();
      if (!$("#picker").classList.contains("hidden") && !$("#pickerClose").classList.contains("hidden")) return $("#picker").classList.add("hidden");
      if (typing) { e.target.blur(); if (e.target.id === "noteText" && !e.target.value.trim()) resetComposer(); return; }
      return select(null);
    }
    if (typing || !S.E) return;
    if (!$("#modal").classList.contains("hidden")) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); return redo(); }
    if (mod && (e.key === "b" || e.key === "B")) { e.preventDefault(); return split(); }
    if (mod && (e.key === "d" || e.key === "D")) { e.preventDefault(); return dissolveNearest(); }
    if (mod || e.altKey) return;
    const frame = 1 / (S.fps || 30);
    switch (e.key) {
      case " ": e.preventDefault(); togglePlay(); break;
      case "j": case "J": seek(now() - 5); break;
      case "l": case "L": seek(now() + 5); break;
      case "k": case "K": pause(); break;
      case "ArrowLeft": e.preventDefault(); pause(); seek(now() - (e.shiftKey ? 1 : frame)); break;
      case "ArrowRight": e.preventDefault(); pause(); seek(now() + (e.shiftKey ? 1 : frame)); break;
      case "Home": seek(0); break;
      case "End": seek(tlDuration()); break;
      case "s": case "S": if (S.mode === "edit") split(); break;
      case "q": case "Q": rippleTrim("start"); break;
      case "w": case "W": rippleTrim("end"); break;
      case "m": case "M": e.preventDefault(); addMarker(); break;
      case "t": case "T": addText("title"); break;
      case "?": shortcutsSheet(); break;
      case "ArrowUp": e.preventDefault(); pause(); jumpEdit(-1); break;
      case "ArrowDown": e.preventDefault(); pause(); jumpEdit(1); break;
      case "Delete": case "Backspace": if (S.mode === "edit") { e.preventDefault(); deleteSel(); } break;
      case "n": case "N": e.preventDefault(); startNote(); break;
      case "f": case "F": e.preventDefault(); showTab("notes"); if (typeof openFrameEditor === "function") openFrameEditor(); break;
      case "+": case "=": setZoom(S.pps * 1.6, now()); break;
      case "-": case "_": setZoom(S.pps / 1.6, now()); break;
      case "z": case "Z": if (e.shiftKey) zoomFit(); else zoomToSel(); break;
      default: return;
    }
  });
  addEventListener("keyup", (e) => { if (e.key === " " && e.target.tagName === "BUTTON") e.preventDefault(); });
}

/* ---------- projects ---------- */
async function showPicker(required) {
  const box = $("#pickerList");
  box.innerHTML = "";
  $("#pickerClose").classList.toggle("hidden", !!required);
  const cp = $("#closeProjectBtn");
  cp.classList.toggle("hidden", !S.project);
  if (S.project) cp.title = "Close " + S.project.name + ": nothing open until you pick a project (everything is saved)";
  $("#picker").classList.remove("hidden");
  setTimeout(() => $("#newName").focus(), 30);
  let data;
  try {
    data = await (await fetch("/api/projects", { cache: "no-store" })).json();
  } catch (err) {
    box.appendChild(el("div", "picker-empty", "Could not reach Edit Studio's server: " + err.message));
    return;
  }
  $("#pickerSub").textContent = data.root;
  if (!data.projects.length) {
    box.appendChild(el("div", "picker-empty", "No projects yet. Name one above, or drop a video into this window."));
    return;
  }
  for (const p of data.projects) {
    const b = el("button", "proj" + (p.name === data.current ? " current" : ""));
    const info = el("div");
    info.append(el("div", "pname", p.name), el("div", "pmeta", [
      p.clips ? p.clips + " clip" + (p.clips === 1 ? "" : "s") + " · " + fmt(p.length).replace(/\.\d$/, "") : "empty timeline",
      p.imports + " import" + (p.imports === 1 ? "" : "s"), p.renders ? p.renders + " version" + (p.renders === 1 ? "" : "s") : "",
      ago(p.updated), p.name === data.current ? "open now" : ""].filter(Boolean).join(" · ")));
    const badge = el("span", "pbadge" + (p.open_notes ? " open" : ""), p.open_notes ? p.open_notes + " for Claude" : "");
    if (!p.open_notes) badge.classList.add("hidden");
    b.append(info, badge);
    b.onclick = () => openProject(p.name);
    box.appendChild(b);
  }
}
async function openProject(name) {
  if (S.project && name === S.project.name) return $("#picker").classList.add("hidden");
  if (S.editDirty) await saveEdit();
  if (S.dirty) await saveNotes();
  const res = await fetch("/api/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
  if (res.ok) location.reload();
  else $("#pickerSub").textContent = "Could not open " + name + ": " + ((await res.json()).error || res.statusText);
}
// nothing open: everything is saved first, then the app shows the project list (and starts on it next time)
async function closeProject() {
  pause();
  if (S.editDirty) await saveEdit();
  if (S.dirty) await saveNotes();
  const res = await fetch("/api/close", { method: "POST" });
  if (res.ok) location.reload();
  else $("#pickerSub").textContent = "Could not close the project: " + res.statusText;
}
async function newProject(name) {
  const res = await fetch("/api/new", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
  if (res.ok) location.reload();
}

/* ---------- boot ---------- */
async function loadProject() {
  const p = await (await fetch("/api/project", { cache: "no-store" })).json();
  if (p.pick) {
    $("#projectName").textContent = "No project";
    return showPicker(true);
  }
  S.project = p;
  S.lib = p.library;
  S.E = normEdit(p.edit);
  S.editRev = p.edit && p.edit.rev;
  S.doc = p.notes;
  S.notesRev = p.notes && p.notes.rev;
  S.renders = p.state.renders || [];
  S.knownEditMtime = p.state.edit_mtime;
  S.knownNotesMtime = p.state.notes_mtime;
  S.knownLibMtime = p.state.library_mtime;
  S.jobs = p.state.jobs || [];
  S.seenRenders = true;
  for (const j of S.jobs) if (j.status === "done" || j.status === "error") S.seenJobs.add(j.id);
  document.title = p.name + " · Edit Studio";
  $("#projectName").textContent = p.name;
  $("#projectName").title = p.folder;
  relayout();
  buildCaptions();
  S.pps = 0;
  renderBin();
  renderTimeline();
  renderNotes();
  renderRenders();
  renderTranscript();
  renderJobs();
  updateUndo();
  resetComposer();
  if (typeof loadGuides === "function") { GD.open = false; loadGuides(); }   // guides.js: the styles and lessons this edit uses
  if (typeof maybeStartTour === "function") maybeStartTour();   // help.js (absent if an older server is still running)
  afterEdit(false);
  ensureTranscripts();
  setSaveState("Ready", "ok");
  applyProposals();
  maybeReviewProposals();
  if (!S.pollTimer) S.pollTimer = setInterval(poll, 1500);
  if (!S.presets) fetch("/api/presets").then((r) => r.json()).then((j) => { S.presets = j.presets; renderInspector(); }).catch(() => {});
}
async function boot() {
  mainBox = el("div", "layer");
  overBox = el("div", "layer");
  $("#program").append(mainBox, overBox);
  initKey();
  const blk = el("div");
  blk.id = "blackLayer";
  $("#program").insertBefore(blk, overBox);
  const gone = el("div", "hidden");
  gone.id = "goneLayer";
  $("#program").insertBefore(gone, overBox);
  initText();
  $("#textBtn").onclick = () => addText("title");
  $("#keysBtn").onclick = shortcutsSheet;
  $("#keyBtn").onclick = () => showTab("key");
  $("#cleanupBtn").onclick = () => openCleanup(null);
  $("#projectName").onclick = () => showPicker(false);
  $("#pickerClose").onclick = () => $("#picker").classList.add("hidden");
  $("#closeProjectBtn").onclick = closeProject;
  $("#pickerNew").addEventListener("submit", (e) => { e.preventDefault(); newProject($("#newName").value.trim() || "New project"); });
  $("#bigPlay").onclick = togglePlay;
  $("#playBtn").onclick = togglePlay;
  $("#screen").addEventListener("click", (e) => { if (!e.target.closest("#emptyScreen")) togglePlay(); });
  $("#back5").onclick = () => seek(now() - 5);
  $("#fwd5").onclick = () => seek(now() + 5);
  $("#framePrev").onclick = () => { pause(); seek(now() - 1 / (S.fps || 30)); };
  $("#frameNext").onclick = () => { pause(); seek(now() + 1 / (S.fps || 30)); };
  $("#speed").onchange = () => { vR.playbackRate = speed(); if (S.curEl) S.curEl.playbackRate = speed(); };
  $$("#modeToggle button").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  $$(".tabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  $$("#noteFilter button").forEach((b) => (b.onclick = () => setFilter(b.dataset.f)));
  $("#undoBtn").onclick = undo;
  $("#redoBtn").onclick = redo;
  $("#sendBtn").onclick = () => S.project && sendToClaude();
  $("#exportBtn").onclick = () => S.project && exportDialog();
  $("#importBtn").onclick = () => $("#importInput").click();
  $("#emptyImport").onclick = () => $("#importInput").click();
  $("#importInput").onchange = (e) => { importFiles(e.target.files); e.target.value = ""; };
  $("#modal").addEventListener("mousedown", (e) => { if (e.target.id === "modal") closeModal(); });
  document.addEventListener("mouseup", (e) => { const b = e.target.closest && e.target.closest("button"); if (b) b.blur(); });
  vR.addEventListener("loadedmetadata", () => { fitScreen(); S.pps = 0; renderTimeline(); });
  vR.addEventListener("ended", () => tick(true));
  initDrops();
  initTimeline();
  initComposer();
  loadClaudePick();
  initKeys();
  requestAnimationFrame(loop);
  try {
    await loadProject();
  } catch (err) {
    document.body.textContent = "Could not reach Edit Studio's server: " + err.message;
  }
}

// every script (key.js, engine.js, inspector.js, text.js) is loaded by then
document.addEventListener("DOMContentLoaded", boot);
