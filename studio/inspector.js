/* Edit Studio: the Clip tab (inspector) for whatever is selected on the timeline, plus markers, ripple trims to the
   playhead and the shortcuts sheet. Sliders change the picture live; letting go makes it one undo step. */
"use strict";

const IN = { before: null };
// a live change (slider being dragged): applied and shown now, committed by liveDone()
function liveSet(fn, timing) {
  if (!IN.before) IN.before = snapshot();
  fn();
  if (timing) { relayout(); buildCaptions(); renderTimeline(); }
  seek(S.t);
}
function liveDone() {
  if (!IN.before) return;
  const b = IN.before;
  IN.before = null;
  commit(b);
}
// a one-click change: one undo step now
function setNow(fn) {
  const b = IN.before || snapshot();
  IN.before = null;
  fn();
  commit(b);
}

/* ---------- small controls ---------- */
function sect(box, title) {
  box.appendChild(el("div", "ins-sect", title));
}
function slider(box, label, min, max, step, get, set, opts = {}) {
  const r = el("div", "ins-row");
  const inp = el("input");
  inp.type = "range";
  inp.min = min; inp.max = max; inp.step = step;
  inp.value = get();
  const show = opts.fmt || ((v) => (+v).toFixed(2));
  const out = el("span", "ins-val", show(get()));
  inp.oninput = () => { liveSet(() => set(+inp.value), opts.timing); out.textContent = show(+inp.value); };
  inp.onchange = liveDone;
  const lb = el("span", "ins-lbl", label);
  if (opts.title) lb.title = opts.title;
  r.append(lb, inp, out);
  box.appendChild(r);
  return r;
}
function choice(box, label, options, value, onPick) {
  const r = el("div", "ins-row");
  const s = el("select");
  for (const [v, t] of options) { const o = el("option", null, t); o.value = v; s.appendChild(o); }
  s.value = value;
  s.onchange = () => onPick(s.value);
  r.append(el("span", "ins-lbl", label), s);
  box.appendChild(r);
  return s;
}
function buttons(box, list) {
  const r = el("div", "ins-btns");
  for (const [label, title, fn] of list) {
    const b = el("button", "mini", label);
    b.title = title || "";
    b.onclick = fn;
    r.appendChild(b);
  }
  box.appendChild(r);
}

/* ---------- the Clip tab ---------- */
function renderInspector() {
  const box = $("#inspector");
  if (!box || IN.before) return;               // not while a slider is being dragged
  // a text box marked data-keep (the replace-with box) keeps the cursor through the redraw, so his typing
  // doesn't fall through to the timeline's shortcuts when an edit (or Claude) redraws the panel
  const f = document.activeElement;
  const keep = f && box.contains(f) && f.dataset.keep ? { key: f.dataset.keep, a: f.selectionStart, b: f.selectionEnd } : null;
  box.innerHTML = "";
  drawInspector(box);
  if (keep) {
    const t = [...box.querySelectorAll("[data-keep]")].find((x) => x.dataset.keep === keep.key);
    if (t) { t.focus(); t.setSelectionRange(keep.a, keep.b); }
  }
}
function drawInspector(box) {
  const o = S.mode === "edit" ? findSel() : null;
  if (!o) return toolsPanel(box);
  if (S.sel.track === "main") return clipPanel(box, o);
  if (S.sel.track === "text") return textPanel(box, o);
  return overlayPanel(box, o, S.sel.track);
}
function clipPanel(box, c) {
  const L = S.layout.find((l) => l.c === c);
  const it = item(c.src) || {};
  box.appendChild(el("div", "ins-title", it.name || "clip"));
  box.appendChild(el("div", "ins-meta", L ? fmt(L.start) + " – " + fmt(L.end) + " on the timeline · " + L.len.toFixed(1) + " s" : ""));

  sect(box, "Speed");
  choice(box, "Speed", [[0.25, "0.25× (slow motion)"], [0.5, "0.5×"], [0.75, "0.75×"], [1, "1× normal"], [1.25, "1.25×"],
    [1.5, "1.5×"], [2, "2×"], [3, "3×"], [4, "4× (fast)"]], String(spd(c)),
  (v) => setNow(() => { if (+v === 1) delete c.speed; else c.speed = +v; }));

  sect(box, "Sound");
  slider(box, "Volume", -30, 12, 0.5, () => +c.volume || 0, (v) => { if (v) c.volume = v; else delete c.volume; },
    { fmt: (v) => (v > 0 ? "+" : "") + (+v).toFixed(1) + " dB" });
  const mr = el("label", "ins-check");
  const mute = el("input");
  mute.type = "checkbox";
  mute.checked = !!c.mute;
  mute.onchange = () => setNow(() => { if (mute.checked) c.mute = true; else delete c.mute; });
  mr.append(mute, "Mute this clip");
  box.appendChild(mr);
  const cr = el("label", "ins-check");
  const clean = el("input");
  clean.type = "checkbox";
  clean.checked = !!c.clean;
  clean.onchange = () => setNow(() => { if (clean.checked) c.clean = true; else delete c.clean; });
  cr.append(clean, "Clean up voice (rumble, background noise, level)");
  cr.title = "High-pass at 80 Hz, noise reduction and gentle compression. The preview approximates it; the export does it fully.";
  box.appendChild(cr);
  buttons(box, [
    ["Match loudness", "Measure this clip and set its volume so it plays at −16 LUFS", () => matchLoudness([c])],
    ["Match all clips", "Every clip on the Video track to −16 LUFS, so nothing jumps in level", () => matchLoudness(S.E.main.slice())],
  ]);
  if (typeof voiceSection === "function") voiceSection(box, c);   // re-record the voice (voice.js; an older server doesn't serve it)

  sect(box, "Fades (to and from black)");
  slider(box, "Fade in", 0, 3, 0.05, () => +c.fadeIn || 0, (v) => { if (v) c.fadeIn = v; else delete c.fadeIn; },
    { fmt: (v) => (+v).toFixed(2) + " s", timing: true });
  slider(box, "Fade out", 0, 3, 0.05, () => +c.fadeOut || 0, (v) => { if (v) c.fadeOut = v; else delete c.fadeOut; },
    { fmt: (v) => (+v).toFixed(2) + " s", timing: true });

  if (L && L.i > 0) {
    sect(box, "Into this clip");
    const tr = c.trans || {};
    choice(box, "Transition", [["", "Cut"]].concat(Object.entries(TRANSITIONS).map(([k, v]) => [k, v[0]])), tr.type || "",
      (v) => setNow(() => { if (v) c.trans = { type: v, dur: tr.dur || (isDip(v) ? 0.8 : 0.5) }; else delete c.trans; }));
    if (c.trans) {
      slider(box, "Length", 0.1, 2, 0.05, () => +c.trans.dur || 0.5, (v) => { c.trans.dur = v; },
        { fmt: (v) => (+v).toFixed(2) + " s", timing: true });
      if (L.trans && L.trans.dur < (+c.trans.dur || 0.5) - 0.01) {
        box.appendChild(el("div", "ins-note", "Limited to " + L.trans.dur.toFixed(2) + " s: half of the shorter clip."));
      }
    }
    const sp = +c.split || 0;
    choice(box, "Sound edit", [["", "Together (sound cuts with the picture)"], ["j", "J-cut: this sound starts early"],
      ["l", "L-cut: the last sound carries on"]], sp > 0 ? "j" : sp < 0 ? "l" : "",
    (v) => setNow(() => { if (!v) delete c.split; else c.split = (v === "j" ? 1 : -1) * Math.abs(sp || 1); }));
    if (sp) {
      slider(box, sp > 0 ? "Starts early" : "Carries on", 0.1, 3, 0.05, () => Math.abs(sp), (v) => { c.split = Math.sign(sp) * v; },
        { fmt: (v) => (+v).toFixed(2) + " s", timing: true });
      if (Math.abs(L.split) < Math.abs(sp) - 0.01) {
        box.appendChild(el("div", "ins-note", L.split
          ? "Limited to " + Math.abs(L.split).toFixed(2) + " s by the footage there is." : sp > 0
            ? "Needs footage before this clip's start: trim its start later first." : "Needs footage after the last clip's end: trim it shorter first."));
      }
      if (L.trans && !isDip(L.trans.type)) box.appendChild(el("div", "ins-note", "Not used together with an overlapping transition."));
    }
  }

  sect(box, "Zoom (punch-in, slow push)");
  const z = c.zoom || null;
  buttons(box, [
    ["None", "No zoom", () => setNow(() => delete c.zoom)],
    ["Punch in", "Closer for the whole clip (emphasis)", () => setNow(() => { c.zoom = { from: 1.15, to: 1.15, x: 0.5, y: 0.35 }; })],
    ["Slow push in", "Creeps closer over the clip", () => setNow(() => { c.zoom = { from: 1, to: 1.12, x: 0.5, y: 0.35 }; })],
    ["Slow pull out", "Starts close, eases back", () => setNow(() => { c.zoom = { from: 1.12, to: 1, x: 0.5, y: 0.35 }; })],
  ]);
  if (z) {
    slider(box, "Start", 1, 2, 0.01, () => +z.from || 1, (v) => { c.zoom.from = v; }, { fmt: (v) => (+v).toFixed(2) + "×" });
    slider(box, "End", 1, 2, 0.01, () => +z.to || 1, (v) => { c.zoom.to = v; }, { fmt: (v) => (+v).toFixed(2) + "×" });
    slider(box, "Focus ↔", 0, 1, 0.01, () => (z.x == null ? 0.5 : +z.x), (v) => { c.zoom.x = v; }, { fmt: (v) => Math.round(v * 100) + "%" });
    slider(box, "Focus ↕", 0, 1, 0.01, () => (z.y == null ? 0.5 : +z.y), (v) => { c.zoom.y = v; }, { fmt: (v) => Math.round(v * 100) + "%" });
  }

  gradePanel(box, c);

  sect(box, "More");
  buttons(box, [
    ["▣ Green screen…", "Remove a green screen and choose a background", () => showTab("key")],
    ["Split at playhead (S)", "", split],
    ["Delete (Del)", "", deleteSel],
  ]);
}
function textPanel(box, o) {
  box.appendChild(el("div", "ins-title", "Text"));
  box.appendChild(el("div", "ins-meta", fmt(o.at) + " – " + fmt(o.at + o.out - o.in) + (o.auto ? " · auto caption" : "")));
  const ta = el("textarea", "ins-text");
  ta.value = o.text || "";
  ta.rows = 3;
  ta.oninput = () => liveSet(() => { o.text = ta.value; delete o.auto; }, false);
  ta.onchange = () => { liveDone(); };
  ta.addEventListener("blur", liveDone);
  box.appendChild(ta);
  choice(box, "Style", Object.entries(TEXT_STYLES).map(([k, v]) => [k, v.label + " (" + v.hint + ")"]), o.style || "title",
    (v) => setNow(() => { o.style = v; }));
  const r = el("div", "ins-row");
  const cin = el("input");
  cin.type = "color";
  cin.value = o.color || "#ffffff";
  cin.oninput = () => liveSet(() => { o.color = cin.value; }, false);
  cin.onchange = liveDone;
  r.append(el("span", "ins-lbl", "Colour"), cin);
  box.appendChild(r);
  slider(box, "On screen", 0.3, 15, 0.1, () => o.out - o.in, (v) => { o.out = o.in + v; }, { fmt: (v) => (+v).toFixed(1) + " s", timing: true });
  buttons(box, [["Delete (Del)", "", deleteSel]]);
}
function placeholderPanel(box, o) {
  box.appendChild(el("div", "ins-title", "B-roll placeholder"));
  box.appendChild(el("div", "ins-meta", fmt(o.at) + " – " + fmt(o.at + overDur(o)) + " · " + overDur(o).toFixed(1) + " s"));
  const ta = el("textarea", "ins-text");
  ta.value = o.text || "";
  ta.placeholder = "The shot to find or film, e.g. “Close-up: PS Vita OLED screen, a game running”";
  ta.oninput = () => liveSet(() => { o.text = ta.value; });
  ta.onchange = liveDone;
  box.appendChild(ta);
  if (!o.set) choice(box, "Kind", [["", "Any"]].concat(Object.entries(BROLL_KINDS)), o.kind || "",
    (v) => setNow(() => { if (v) o.kind = v; else delete o.kind; }));
  if (o.kind === "greenscreen") {
    const sr = el("label", "ins-check");
    const sc = el("input");
    sc.type = "checkbox";
    sc.checked = !!o.set;
    sc.onchange = () => setNow(() => { if (sc.checked) o.set = true; else delete o.set; });
    sr.append(sc, "A set: your background for this whole section");
    box.appendChild(sr);
    const cur = o.frame ? FG_PLACES.findIndex(([, p]) => Math.abs(p.scale - o.frame.scale) < 0.05 && Math.abs(p.x - (o.frame.x ?? 0.5)) < 0.1) : -1;
    choice(box, "You", [["", "As you are (full frame)"]].concat(FG_PLACES.slice(1).map(([n], i) => [String(i + 1), n])), cur > 0 ? String(cur) : "",
      (v) => setNow(() => { if (v) o.frame = Object.assign({}, FG_PLACES[+v][1]); else delete o.frame; }));
  }
  if (o.kind === "greenscreen") box.appendChild(el("div", "ins-note dim", "Green screen: find just the picture. Filling it keys out your " +
    "green screen for this stretch and puts the picture behind you (Media > Put behind you)."));
  slider(box, "On screen", 0.5, 15, 0.1, () => o.out - o.in, (v) => { o.out = o.in + v; }, { fmt: (v) => (+v).toFixed(1) + " s", timing: true });
  box.appendChild(el("div", "ins-note dim", "Plays as a black card with this text until you fill it. To fill it: import the footage, " +
    "keep this selected, and click “Fill with this” on it in Media."));
  buttons(box, [["Find it for me…", "Claude looks for this shot (your Library, free stock, free-licence photos, official trailers) and puts it here for you to keep or swap", () => findBrollDialog(o)],
    ["Fill from Media…", "Open the Media tab", () => showTab("media")], ["Shot list", "Every placeholder with its time, to go and find them", brollShotList],
    ["Split at playhead (S)", "", split], ["Delete (Del)", "", deleteSel]]);
}

/* ---------- Find B-roll: Claude finds footage and puts it on the timeline as suggestions (CLAUDE.md, Find B-roll) ---------- */
// a suggestion is a broll entry with "found": {for, from, url, title, by, licence, query, alts: [{src, in, out, from, url, title, by, licence}]}
const FOUND_FROM = { library: "your Library", pexels: "Pexels (free stock)", pixabay: "Pixabay (free stock)", youtube: "YouTube",
  wikimedia: "Wikimedia Commons", openverse: "Openverse", creator: "a YouTube creator" };
const FREE_SRC = "free-licence photos and clips (Wikimedia Commons, Openverse)";
const CREATOR_SRC = "other creators' YouTube videos (credit them on screen, bottom left)";
const YT_SRC = "official YouTube trailers / press footage";
// the places Claude looks when he doesn't get the window (Fill all, Replace with this): the window's last choice for creators
function defaultSources(keys) {
  let creators = true;
  try { creators = localStorage.getItem("findBrollCreators") !== "0"; } catch (e) { /* no storage: on */ }
  return ["my Library", YT_SRC].concat(creators ? [CREATOR_SRC] : [], [FREE_SRC], keys.pexels || keys.pixabay ? ["free stock (Pexels, Pixabay)"] : []);
}
// the credit lines the B-roll on the timeline needs (CC BY / BY-SA photos and clips), for the video's description
function brollCredits() {
  const seen = new Set(), out = [];
  for (const o of S.E ? S.E.broll : []) {
    const f = o.found || o.source;
    if (f && f.credit && f.credit_required !== false && !seen.has(f.credit)) { seen.add(f.credit); out.push(f.credit); }
  }
  return out;
}
function brollCreditsSheet() {
  const lines = brollCredits();
  const text = "B-roll credits:\n" + lines.map((l) => "• " + l).join("\n");
  const pre = el("pre", "copybox", text);
  modal("Credits for your description", [el("p", null, "The free-licence photos and clips need these credits, and so do clips from " +
    "other creators' videos (they're also credited on screen). Paste this into the YouTube description (suggestions you haven't kept yet are included too)."), pre],
  [["Close", "ghost"], ["Copy", "accent", () => navigator.clipboard.writeText(text).then(() => { setSaveState("Credits copied", "ok"); closeModal(); })]]);
}
function creditNote(card, f, o) {
  if (f.credit) card.appendChild(el("div", "ins-note", f.credit_required === false ? "Free to use, no credit needed (" + f.credit + ")"
    : "Needs this credit in your description: " + f.credit));
  if (typeof f.on_screen === "string") onScreenCredit(card, f, o);
}
// the credit drawn bottom left while this clip is on screen (someone else's video): he can reword it or turn it off
function onScreenCredit(card, f, o) {
  const k = o.found ? "found" : "source";
  const row = el("div", "ins-row");
  const cb = el("input");
  cb.type = "checkbox";
  cb.checked = !f.hide_credit;
  cb.title = "Show the credit in the bottom-left corner while this clip is on screen (preview and export)";
  cb.onchange = () => setNow(() => { if (cb.checked) delete o[k].hide_credit; else o[k].hide_credit = true; });
  const inp = el("input");
  inp.value = f.on_screen;
  inp.placeholder = "Footage: channel name";
  inp.dataset.keep = "oncredit-" + o.id;
  inp.disabled = !!f.hide_credit;
  inp.onchange = () => setNow(() => { o[k].on_screen = inp.value.trim() || f.on_screen; });
  row.append(cb, el("span", "lbl", "On-screen credit"), inp);
  card.appendChild(row);
  if (f.hide_credit) card.appendChild(el("div", "ins-note dim", "Not credited on screen: it's someone else's footage, so keep the credit in your description at least."));
}
const foundSource = (f) => (FOUND_FROM[f.from] || f.from || "?") + (f.title ? ": " + f.title : "") + (f.by ? " · " + f.by : "");
const foundList = () => (S.E ? S.E.broll.filter((b) => b.found).sort((a, b) => a.at - b.at) : []);
function foundPanel(box, o) {
  const f = o.found;
  const card = el("div", "found-card");
  card.append(el("div", "found-head", "Suggested B-roll" + (f.for ? ": " + f.for : "")),
    el("div", "ins-meta", "From " + foundSource(f)));
  if (f.licence) card.appendChild(el("div", "ins-note dim", f.licence));
  creditNote(card, f, o);
  if (f.url) {
    const a = el("a", "linklike", (f.from === "youtube" || f.from === "creator") ? "Watch the original" : "Open the source page");
    a.href = f.page || f.url;
    a.target = "_blank";
    a.rel = "noopener";
    card.appendChild(a);
  }
  const alts = (f.alts || []).length;
  buttons(card, [["Keep", "Keep this clip (the source stays noted on it)", () => keepFound(o, false)],
    ["Keep + add to Library", "Keep it and save it in your Library for other videos", () => keepFound(o, true)]]
    .concat(alts ? [["Swap (" + alts + " more)", "Try the next clip Claude found for this spot", () => swapFound(o)]] : [])
    .concat([["Remove", "Take it off the timeline", () => { setNow(() => { S.E.broll = S.E.broll.filter((b) => b !== o); }); appActivity("broll", "Removed a suggested B-roll at " + fmt(o.at), "info"); nextFound(); }]]));
  replaceBox(card, o);
  box.appendChild(card);
}
// "Replace it with…": he types exactly what should be there instead, and it becomes a request for Claude
// (CLAUDE.md, Find B-roll: Replace one clip). Claude keeps the spot (id, time, length) and finds that shot.
const openReplace = (o) => S.doc.notes.find((n) => n.status !== "done" && n.replace_broll && n.replace_broll.id === o.id);
function replaceBox(card, o) {
  const wrap = el("div", "replace-box");
  const asked = openReplace(o);
  if (asked) {
    wrap.appendChild(el("div", "ins-note", "Replacement asked for: “" + asked.replace_broll.with + "”"));
    const busy = S.claude && (S.claude.runs || []).length;
    buttons(wrap, [[busy ? "Claude is on it…" : "Ask Claude now", busy ? "Follow it on the Claude tab" : "Start Claude on your open requests",
      () => (busy ? showTab("notes") : sendToClaude())],
      ["Cancel", "Take this request back", () => {
        S.doc.notes = S.doc.notes.filter((n) => n !== asked);
        notesChanged();
        appActivity("broll", "Took back the replacement request for the B-roll at " + fmt(o.at), "info");
        renderInspector();
      }]]);
    card.appendChild(wrap);
    return;
  }
  wrap.appendChild(el("div", "found-head", "Not right? Say what you want here instead"));
  const ta = el("textarea", "replace-text");
  ta.rows = 2;
  ta.placeholder = "e.g. “a close-up of a purple Game Boy Color, someone pressing A” or “gameplay of the first level of Sonic 2”";
  // the panel is redrawn on every edit (Claude's too): what he's typing survives it (and renderInspector keeps the cursor)
  const drafts = S.replaceDrafts || (S.replaceDrafts = {});
  ta.value = drafts[o.id] || "";
  ta.dataset.keep = "replace-" + o.id;
  ta.oninput = () => { drafts[o.id] = ta.value; };
  let auto = false;
  try { auto = localStorage.getItem("findBrollAuto") === "1"; } catch (e) { /* no storage: review it */ }
  const al = el("label", "ins-check");
  const ac = el("input");
  ac.type = "checkbox";
  ac.checked = auto;
  al.append(ac, "Put it straight in (no review)");
  const go = (now) => {
    const want = ta.value.trim();
    if (!want) { ta.focus(); return setSaveState("Type what should go there instead", "err"); }
    try { localStorage.setItem("findBrollAuto", ac.checked ? "1" : "0"); } catch (e) { /* fine */ }
    delete drafts[o.id];
    ta.blur();
    requestReplaceBroll(o, want, ac.checked, now);
  };
  // Ctrl+Enter asks Claude straight away
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(true); } });
  wrap.append(ta, al);
  buttons(wrap, [["Replace with this (Ask Claude)", "Claude finds exactly this and puts it in this clip's place (Ctrl+Enter)", () => go(true)],
    ["Add as request", "Save it with your other requests, for the next time you press Ask Claude", () => go(false)]]);
  card.appendChild(wrap);
}
async function requestReplaceBroll(o, want, auto, now) {
  let keys = { pexels: false, pixabay: false };
  try { keys = await (await fetch("/api/broll-keys")).json(); } catch (e) { /* older server: no stock */ }
  const src = defaultSources(keys);
  const f = o.found || o.source || {};
  const it = item(o.src) || {};
  const was = f.from ? foundSource(f) : it.name || "this clip";
  const text = "Replace the B-roll at " + fmt(o.at) + " (" + o.id + ", " + overDur(o).toFixed(1) + " s, now " + was + ") with: “" + want + "”. " +
    "Keep its place and length. Look in: " + src.join(", ") + "." +
    (auto ? " Put it straight in (no review)." : " Put it in as a suggestion for me to keep or swap.") +
    " Follow CLAUDE.md (Find B-roll: Replace one clip).";
  const maxId = S.doc.notes.reduce((mx, n) => Math.max(mx, parseInt(String(n.id).replace(/\D/g, "")) || 0), 0);
  S.doc.notes.push({ id: "r" + (maxId + 1), on: "edit", from: round3(o.at), to: round3(o.at + overDur(o)), anchor: null, tags: ["B-roll"], text,
    about: { track: "broll", id: o.id, src: o.src || null, name: it.name || "B-roll" }, status: "open", created: new Date().toISOString(),
    media: [], links: [], replace_broll: { id: o.id, with: want, was, sources: src, auto: !!auto } });
  if (S.doc.status === "approved") S.doc.status = "draft";
  notesChanged();
  appActivity("broll", "Asked Claude to replace the B-roll at " + fmt(o.at) + " with: " + want, "info", { was, auto: !!auto });
  renderInspector();
  if (now) sendToClaude();
  else setSaveState("Request added: press Ask Claude when you're ready", "ok");
}
function keepFound(o, toLibrary) {
  const f = o.found;
  setNow(() => { o.source = Object.assign({}, f); delete o.source.alts; delete o.found; });
  appActivity("broll", "Kept the suggested B-roll at " + fmt(o.at) + (toLibrary ? " (and added it to the Library)" : ""), "info", { from: foundSource(f) });
  if (toLibrary) {
    const tags = [].concat(f.tags || [], String(f.for || f.query || "").split(/[,:]/)).map((t) => t.trim()).filter((t) => t && t.length < 40);
    fetch("/api/asset-from-project", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: o.src, category: "B-roll", tags }) })
      .then((r) => r.json()).then((r) => setSaveState(r.error ? "Could not add it to the Library: " + r.error : "Kept, and added to your Library", r.error ? "err" : "ok"))
      .catch((e) => setSaveState("Could not add it to the Library: " + e.message, "err"));
  } else setSaveState("Kept", "ok");
  nextFound();
}
// the next clip Claude found for this spot goes in; the one showing goes to the back of the line
// (works on a suggestion's "found" and on a clip that went straight in, whose "source" keeps its alts)
function swapFound(o) {
  const k = o.found ? "found" : "source";
  const f = o[k], a = f && (f.alts || [])[0];
  if (!a) return;
  const len = overDur(o);
  setNow(() => {
    const cur = { src: o.src, in: o.in, out: o.out, from: f.from, url: f.url, page: f.page, title: f.title, by: f.by, licence: f.licence,
      credit: f.credit, credit_required: f.credit_required, on_screen: f.on_screen, hide_credit: f.hide_credit };
    o.src = a.src;
    o.in = a.in;
    o.out = a.in + Math.min(len, Math.max(0.5, a.out - a.in));
    o[k] = Object.assign({}, f, { from: a.from, url: a.url, page: a.page, title: a.title, by: a.by, licence: a.licence,
      credit: a.credit, credit_required: a.credit_required, on_screen: a.on_screen, hide_credit: a.hide_credit, alts: f.alts.slice(1).concat([cur]) });
    if (!a.credit) { delete o[k].credit; delete o[k].credit_required; }
    if (typeof a.on_screen !== "string") delete o[k].on_screen;
    if (!a.hide_credit) delete o[k].hide_credit;
  });
  appActivity("broll", "Swapped the B-roll at " + fmt(o.at), "info", { now: foundSource(o[k]) });
}
// a found clip that went straight in (or was kept): where it came from, and Swap while it has alternatives
function sourcePanel(box, o) {
  const f = o.source;
  const card = el("div", "found-card kept");
  card.append(el("div", "ins-meta", "Found by Claude" + (f.for ? " for “" + f.for + "”" : "") + ", from " + foundSource(f)));
  if (f.licence) card.appendChild(el("div", "ins-note dim", f.licence));
  creditNote(card, f, o);
  if (f.url) {
    const a = el("a", "linklike", (f.from === "youtube" || f.from === "creator") ? "Watch the original" : "Open the source page");
    a.href = f.page || f.url; a.target = "_blank"; a.rel = "noopener";
    card.appendChild(a);
  }
  const alts = (f.alts || []).length;
  if (alts) buttons(card, [["Swap (" + alts + " more)", "Try the next clip Claude found for this spot", () => swapFound(o)]]);
  replaceBox(card, o);
  box.appendChild(card);
}
// after keeping or removing one: select the next suggestion so he can go through them in a row
function nextFound() {
  const n = foundList()[0];
  if (n) { select("broll", n.id); seek(n.at); showTab("clip"); setSaveState(foundList().length + " suggestion" + (foundList().length === 1 ? "" : "s") + " left", "ok"); }
  else select(null);
}
function keepAllFound() {
  const list = foundList();
  if (!list.length) return;
  setNow(() => list.forEach((o) => { o.source = Object.assign({}, o.found); delete o.source.alts; delete o.found; }));
  appActivity("broll", "Kept all " + list.length + " suggested B-roll", "info");
  setSaveState("Kept " + list.length + " B-roll", "ok");
}
// the window: which sources, how many, then a request for Claude (for one placeholder, or the whole video)
async function findBrollDialog(ph) {
  let keys = { pexels: false, pixabay: false };
  try { keys = await (await fetch("/api/broll-keys")).json(); } catch (e) { /* the server is older: no stock keys */ }
  const nTpl = placeholders().length;
  const check = (label, on, hint) => {
    const l = el("label", "ins-check");
    const c = el("input");
    c.type = "checkbox";
    c.checked = on;
    l.append(c, label);
    if (hint) l.appendChild(el("span", "dim", " " + hint));
    return [l, c];
  };
  const [libL, lib] = check("Your Library", true, "(what you've saved, used first)");
  const [stockL, stock] = check("Free stock video (Pexels, Pixabay)", true, keys.pexels || keys.pixabay ? "" : "(needs a free key, below)");
  const [freeL, free] = check("Free-licence photos and clips (Wikimedia Commons, Openverse)", true,
    "(no key needed; real hardware and places; most need a credit in your description)");
  const [ytL, yt] = check("Official trailers and press footage on YouTube", true, "(publishers' own channels; a few seconds each, muted)");
  let crPref = true;
  try { crPref = localStorage.getItem("findBrollCreators") !== "0"; } catch (e) { /* no storage: on */ }
  const [crL, cr] = check("Other creators' YouTube videos", crPref, "(reviews, gameplay channels…; a few seconds each, muted, credited bottom left)");
  const nodes = [el("p", null, ph ? "Claude looks for “" + (ph.text || "this shot") + "” and puts it on the placeholder for you to keep or swap."
    : "Claude reads what you say, picks the spots that need a picture, finds footage for each and puts it on the B-roll track. " +
      "You go through them: Keep, Swap for another, or Remove."), libL, stockL, freeL, ytL, crL];
  const keyRow = el("div", "found-keys");
  const kp = el("input"); kp.placeholder = keys.pexels ? "Pexels key saved ✓ (paste to replace)" : "Pexels key (Pexels has paused new keys)";
  const kx = el("input"); kx.placeholder = keys.pixabay ? "Pixabay key saved ✓ (paste to replace)" : "Pixabay key (free at pixabay.com/api/docs)";
  keyRow.append(kp, kx);
  nodes.push(keyRow);
  let howMany = null, fillTpl = null;
  if (!ph) {
    const r = el("div", "ins-row");
    howMany = el("select");
    [["", "Wherever it needs it"], ["3", "About 3"], ["5", "About 5"], ["8", "About 8"], ["12", "About 12"]].forEach(([v, t]) => {
      const op = el("option", null, t); op.value = v; howMany.appendChild(op);
    });
    r.append(el("span", "lbl", "How many"), howMany);
    nodes.push(r);
    if (nTpl) { const [l, c] = check("Fill my " + nTpl + " placeholder" + (nTpl === 1 ? "" : "s") + " too", true); fillTpl = c; nodes.push(l); }
  }
  // straight in: no review, each clip goes in as kept (Swap still works on it later)
  let autoPref = false;
  try { autoPref = localStorage.getItem("findBrollAuto") === "1"; } catch (e) { /* no storage: ask for review */ }
  const [autoL, auto] = check("Put them straight in (no review)", autoPref, "(you can still Swap any of them later)");
  nodes.push(autoL);
  nodes.push(el("p", "key-hint", "Stock clips are free to use. Free-licence photos (made into clips with a slow move) and clips allow " +
    "use in a monetised video, but most need a credit line: Credits for your description collects them. Official YouTube clips come " +
    "without their sound, but they're still someone else's footage: keep the ones you're happy to use in your video. Clips from other " +
    "creators show “Footage: <channel>” in the bottom-left corner and go in Credits for your description; a credit isn't permission, " +
    "so a creator can still claim or strike it."));
  modal(ph ? "Find this B-roll" : "Find B-roll for me", nodes, [["Cancel", "ghost"], ["Ask Claude", "accent", async () => {
    if (kp.value.trim() || kx.value.trim()) {
      try { await fetch("/api/broll-keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pexels: kp.value.trim(), pixabay: kx.value.trim() }) }); } catch (e) { /* noted below */ }
    }
    const src = [lib.checked && "my Library", stock.checked && "free stock (Pexels, Pixabay)", free.checked && FREE_SRC,
      yt.checked && YT_SRC, cr.checked && CREATOR_SRC].filter(Boolean);
    if (!src.length) return setSaveState("Tick at least one place to look", "err");
    try { localStorage.setItem("findBrollAuto", auto.checked ? "1" : "0"); localStorage.setItem("findBrollCreators", cr.checked ? "1" : "0"); } catch (e) { /* fine */ }
    closeModal();
    requestFindBroll({ ph, src, count: howMany && howMany.value ? +howMany.value : null, auto: auto.checked,
      fill: ph ? [ph] : fillTpl && fillTpl.checked ? placeholders() : [], whole: !ph });
  }]]);
}
// the request for Claude (CLAUDE.md, Find B-roll), then Ask Claude
function requestFindBroll({ ph, src, count, auto, fill, whole }) {
  const how = auto ? " Put them straight in (no review): I'll swap any I don't like." : " Put them on the timeline as suggestions for me to keep or swap.";
  const text = (ph ? "Find B-roll for the placeholder at " + fmt(ph.at) + " (" + ph.id + "): “" + (ph.text || "") + "”."
    : whole ? "Find B-roll for this video" + (count ? ": about " + count + " clips" : "") + (fill.length ? ", and fill my B-roll placeholders" : "") + "."
    : "Fill my " + fill.length + " B-roll placeholder" + (fill.length === 1 ? "" : "s") + " with real footage (only those, no new spots).") +
    " Look in: " + src.join(", ") + "." + how + " Follow CLAUDE.md (Find B-roll).";
  const maxId = S.doc.notes.reduce((mx, n) => Math.max(mx, parseInt(String(n.id).replace(/\D/g, "")) || 0), 0);
  S.doc.notes.push({ id: "r" + (maxId + 1), on: "edit", from: ph ? round3(ph.at) : 0, to: ph ? round3(ph.at + overDur(ph)) : null, anchor: null, tags: ["B-roll"], text,
    about: ph ? { track: "broll", id: ph.id, src: null, name: "B-roll placeholder" } : null, status: "open", created: new Date().toISOString(), media: [], links: [],
    find_broll: { sources: src, count: whole ? count : null, placeholders: fill.map((p) => p.id), only_placeholders: !whole, auto: !!auto } });
  if (S.doc.status === "approved") S.doc.status = "draft";
  notesChanged();
  appActivity("broll", ph ? "Asked Claude to find B-roll for the placeholder at " + fmt(ph.at) : whole ? "Asked Claude to find B-roll for the video"
    : "Asked Claude to fill " + fill.length + " B-roll placeholders", "info", { sources: src, auto: !!auto });
  sendToClaude();
}
// one click: every blank placeholder filled and put straight in, from everywhere it can look
async function fillAllPlaceholders() {
  const fill = placeholders().filter((p) => !p.set);
  if (!fill.length) return setSaveState("No blank B-roll placeholders to fill", "err");
  let keys = { pexels: false, pixabay: false };
  try { keys = await (await fetch("/api/broll-keys")).json(); } catch (e) { /* older server: no stock */ }
  requestFindBroll({ src: defaultSources(keys), count: null, auto: true, fill, whole: false });
}
function overlayPanel(box, o, track) {
  if (track === "broll" && isTemplate(o)) return placeholderPanel(box, o);
  if (track === "broll" && o.found) foundPanel(box, o);
  else if (track === "broll" && o.source && o.source.from) sourcePanel(box, o);
  const it = item(o.src) || {};
  box.appendChild(el("div", "ins-title", (track === "music" ? "Music · " : "B-roll · ") + (it.name || "")));
  box.appendChild(el("div", "ins-meta", fmt(o.at) + " – " + fmt(o.at + overDur(o)) + " · " + overDur(o).toFixed(1) + " s"));
  if (track === "music") {
    slider(box, "Volume", -40, 0, 1, () => o.gain ?? -18, (v) => { o.gain = v; }, { fmt: (v) => v + " dB" });
    box.appendChild(el("div", "ins-note", "Music fades in and out over a second by itself. −18 dB sits under speech."));
    sect(box, "Auto-duck under speech");
    const dr = el("label", "ins-check");
    const dk = el("input");
    dk.type = "checkbox";
    dk.checked = !!(o.duck && o.duck.on);
    dk.onchange = () => setNow(() => { o.duck = Object.assign({ amount: 12, fade: 0.4 }, o.duck || {}, { on: dk.checked }); });
    dr.append(dk, "Lower the music while someone talks");
    box.appendChild(dr);
    if (o.duck && o.duck.on) {
      slider(box, "Lower by", 3, 30, 1, () => +o.duck.amount || 12, (v) => { o.duck.amount = v; }, { fmt: (v) => v + " dB", timing: true });
      slider(box, "Ramp", 0.1, 2, 0.05, () => +o.duck.fade || 0.4, (v) => { o.duck.fade = v; }, { fmt: (v) => (+v).toFixed(2) + " s", timing: true });
      const n = (S.speech || []).filter((r) => r[1] > o.at && r[0] < o.at + overDur(o)).length;
      box.appendChild(el("div", "ins-note dim", n ? n + " speech stretches under this music (from the transcript)."
        : "No speech found under it yet: the transcript appears a little after importing."));
    }
  } else {
    box.appendChild(el("div", "ins-note", "B-roll covers the picture; the sound under it keeps playing. Drag its edges to time it."));
  }
  buttons(box, [["Split at playhead (S)", "", split], ["Delete (Del)", "", deleteSel]]);
}
function toolsPanel(box) {
  box.appendChild(el("div", "ins-meta", "Click a clip, text or music on the timeline to change it here."));
  sect(box, "Add text at the playhead");
  buttons(box, Object.entries(TEXT_STYLES).map(([k, v]) => [v.label, v.hint, () => addText(k)]));
  sect(box, "Green screen");
  buttons(box, [["Where should I be? (Ask Claude)", "Claude plans a background for each section of the video and how you sit in the frame: they show on a Sets lane",
    () => { askGreenScreenPlan(); setSaveState("Request added: Ask Claude to plan your green screen backgrounds", "ok"); }]]);
  sect(box, "B-roll");
  const nFound = foundList().length;
  buttons(box, [["Find B-roll for me…", "Claude picks the spots that need a picture and finds footage for them (your Library, free stock, free-licence photos, official trailers, other creators' videos credited on screen)", () => findBrollDialog()]]
    .concat(nFound ? [["Review suggestions (" + nFound + ")", "Go through the B-roll Claude found: Keep, Swap or Remove", nextFound],
      ["Keep all", "Keep every suggested B-roll as it is", keepAllFound]] : []));
  const nCred = S.E ? brollCredits().length : 0;
  if (nCred) buttons(box, [["Credits for your description (" + nCred + ")", "The credit lines your free-licence B-roll needs, to paste into the YouTube description", brollCreditsSheet]]);
  const nTpl = S.E ? placeholders().length : 0;
  const nBlank = S.E ? placeholders().filter((p) => !p.set).length : 0;
  if (nBlank) buttons(box, [["Fill all " + nBlank + " placeholder" + (nBlank === 1 ? "" : "s") + " for me", "Claude finds footage for every blank B-roll placeholder and puts it straight in (no review; Swap any you don't like)", fillAllPlaceholders]]);
  buttons(box, [["+ Placeholder at the playhead", "A black card saying what B-roll goes here, to source later", () => addPlaceholder()]]
    .concat(nTpl ? [["Shot list (" + nTpl + ")", "Every placeholder with its time, to go and find them", brollShotList]] : []));
  sect(box, "Captions");
  const hasAuto = S.E && S.E.text.some((x) => x.auto);
  buttons(box, [["Auto captions from the transcript", "Burned-in captions, a few words at a time", autoCaptions]].concat(
    hasAuto ? [["Remove auto captions", "", removeAutoCaptions]] : []));
  buttons(box, [
    ["Export captions (.srt)", "Captions as a subtitle file for YouTube (instead of, or as well as, burning them in)", () => exportCaptions("srt")],
    ["(.vtt)", "WebVTT subtitles", () => exportCaptions("vtt")],
  ]);
  sect(box, "Markers");
  buttons(box, [["Add marker (M)", "Mark this moment and write a note on it", () => addMarker()], ["YouTube chapters", "Turn the markers into chapters for the description", youtubeChapters]]);
  const list = el("div", "ins-markers");
  for (const m of (S.E ? S.E.markers : []).slice().sort((a, b) => a.t - b.t)) {
    const r = el("div", "ins-marker");
    const dot = el("i", "mdot");
    dot.style.background = markerColor(m);
    const go = el("button", "linklike", fmt(m.t));
    go.title = "Jump here and open its note";
    go.onclick = () => { seek(m.t); openMarkerNote(m); };
    const name = el("input");
    name.value = m.label || "";
    name.placeholder = "label";
    name.onchange = () => setNow(() => { m.label = name.value.trim(); });
    const x = el("button", "mini", "×");
    x.onclick = () => setNow(() => { S.E.markers = S.E.markers.filter((y) => y !== m); });
    r.append(dot, go, name, x);
    list.appendChild(r);
    if (m.note) {
      const n = el("div", "ins-mnote", m.note);
      n.title = "Click to edit the note";
      n.onclick = () => { seek(m.t); openMarkerNote(m); };
      list.appendChild(n);
    }
  }
  box.appendChild(list);
  sect(box, "Keyboard");
  buttons(box, [["Shortcuts (?)", "", shortcutsSheet]]);
}

/* ---------- markers, ripple trims, transitions by key ---------- */
// a marker is {id, t, label, note, color}: the label shows on the ruler (and titles a YouTube chapter), the note is his
const MARKER_COLORS = [["#ffe58a", "Yellow"], ["#ff8a8a", "Red"], ["#8ad4ff", "Blue"], ["#9be89b", "Green"], ["#d6a8ff", "Purple"], ["#ffb36b", "Orange"]];
const markerColor = (m) => m.color || MARKER_COLORS[0][0];
// M: a marker at the playhead (its note opens when paused, so he can type straight away); right-click the ruler: there
function addMarker(t, open) {
  if (S.mode !== "edit") return;
  t = round3(t == null ? S.t : t);
  const m = { id: uid("k"), t, label: "", note: "" };
  setNow(() => S.E.markers.push(m));
  setSaveState("Marker at " + fmt(t), "ok");
  appActivity("marker", "Added a marker at " + fmt(t), "info");
  if (open || !isPlaying()) openMarkerNote(m);
}
// on the ruler: a click opens the marker's note (and jumps there), a drag moves it
function markerMouseDown(e, mk) {
  const m = S.E.markers.find((x) => x.id === mk.dataset.id);
  if (!m) return;
  const before = snapshot(), x0 = e.clientX, t0 = m.t;
  let moved = false;
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 4) return;
    if (!moved) closeMarkerNote();
    moved = true;
    m.t = round3(clamp(t0 + (ev.clientX - x0) / S.pps, 0, tlDuration()));
    mk.style.left = m.t * S.pps + "px";
    const ln = [...$("#lanes").querySelectorAll(".mline")][S.E.markers.indexOf(m)];
    if (ln) ln.style.left = mk.style.left;
  };
  const up = () => {
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
    if (moved) { commit(before); setSaveState("Marker moved to " + fmt(m.t), "ok"); }
    else { seek(m.t); openMarkerNote(m); }
  };
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
}
// the note card under a marker's flag: its label, the note, a colour, jump / delete
function openMarkerNote(m) {
  closeMarkerNote();
  if (!m || S.mode !== "edit") return;
  const card = el("div", "mnote");
  card.dataset.id = m.id;
  const head = el("div", "mnote-head");
  const go = el("button", "linklike", fmt(m.t));
  go.title = "Jump to this marker";
  go.onclick = () => seek(m.t);
  const del = el("button", "mini", "Delete");
  del.onclick = () => { closeMarkerNote(); setNow(() => { S.E.markers = S.E.markers.filter((y) => y.id !== m.id); }); appActivity("marker", "Removed the marker at " + fmt(m.t), "info"); };
  const x = el("button", "mini", "×");
  x.title = "Close (Esc)";
  x.onclick = closeMarkerNote;
  head.append(el("span", "lbl", "Marker"), go, el("span", "grow"), del, x);
  const label = el("input");
  label.value = m.label || "";
  label.placeholder = "Label (shows on the timeline; a chapter title)";
  label.maxLength = 80;
  const note = el("textarea");
  note.value = m.note || "";
  note.rows = 4;
  note.placeholder = "Your note: what to fix, an idea, a B-roll to find…";
  // typing saves when he leaves the box (one undo step per box)
  const save = (k, v) => { const cur = S.E.markers.find((y) => y.id === m.id); if (cur && (cur[k] || "") !== v) setNow(() => { cur[k] = v; }); };
  label.onchange = () => save("label", label.value.trim());
  note.onchange = () => save("note", note.value.trim());
  label.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); note.focus(); } });
  const colors = el("div", "mnote-colors");
  for (const [c, n] of MARKER_COLORS) {
    const sw = el("button", "sw" + (markerColor(m) === c ? " on" : ""));
    sw.style.background = c;
    sw.title = n;
    sw.onclick = () => {
      save("label", label.value.trim()); save("note", note.value.trim());
      const cur = S.E.markers.find((y) => y.id === m.id);
      if (cur) setNow(() => { cur.color = c; });
      colors.querySelectorAll(".sw").forEach((s) => s.classList.toggle("on", s === sw));
    };
    colors.appendChild(sw);
  }
  card.append(head, label, note, colors);
  card.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); save("label", label.value.trim()); save("note", note.value.trim()); closeMarkerNote(); }
    e.stopPropagation(); // his typing is not a shortcut
  });
  document.body.appendChild(card);
  placeMarkerNote(card, m);
  requestAnimationFrame(() => card.isConnected && placeMarkerNote(card, m));  // again once laid out
  (m.label ? note : label).focus();
  card._outside = (e) => { if (!card.contains(e.target) && !e.target.closest(".rmark")) { label.onchange(); note.onchange(); closeMarkerNote(); } };
  setTimeout(() => addEventListener("mousedown", card._outside, true), 0);
}
function placeMarkerNote(card, m) {
  const r = $("#ruler").getBoundingClientRect();
  const x = r.left + m.t * S.pps;  // the ruler scrolls with the timeline, so its left edge already moved
  const w = 300;
  card.style.left = clamp(x - 20, 8, innerWidth - w - 8) + "px";
  const below = r.bottom + 6, h = card.offsetHeight || 220;
  card.style.top = (below + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : below) + "px";
}
function closeMarkerNote() {
  const card = document.querySelector(".mnote");
  if (!card) return;
  removeEventListener("mousedown", card._outside, true);
  card.remove();
}
// Q / W: cut the clip under the playhead from its start / to its end, closing the gap (Premiere's ripple trim)
function rippleTrim(which) {
  if (S.mode !== "edit") return;
  const i = locate(S.t);
  if (i < 0) return;
  const L = S.layout[i];
  if (S.t - L.start < MIN_CLIP || L.end - S.t < MIN_CLIP) return;
  const at = round3(srcAt(L, S.t));
  setNow(() => { if (which === "start") L.c.in = at; else L.c.out = at; });
  seek(which === "start" ? S.layout[i].start : S.layout[i].end - 0.001);
}
// Ctrl+D: a cross dissolve at the edit point nearest the playhead
function dissolveNearest() {
  if (S.layout.length < 2) return;
  let best = 1;
  for (let i = 1; i < S.layout.length; i++) if (Math.abs(S.layout[i].start - S.t) < Math.abs(S.layout[best].start - S.t)) best = i;
  setNow(() => { S.E.main[best].trans = { type: "dissolve", dur: 0.5 }; });
  setSaveState("Cross dissolve into clip " + (best + 1), "ok");
}
// ↑ / ↓: the previous / next edit point or marker
function jumpEdit(dir) {
  const pts = new Set([0, S.duration]);
  for (const L of S.layout) pts.add(round3(L.start));
  for (const m of S.E.markers) pts.add(round3(m.t));
  const sorted = [...pts].sort((a, b) => a - b);
  const t = S.t;
  const next = dir > 0 ? sorted.find((p) => p > t + 0.01) : sorted.reverse().find((p) => p < t - 0.01);
  if (next != null) seek(next);
}
function shortcutsSheet() {
  const rows = [
    ["Space", "Play / pause"], ["J / L", "Back / forward 5 s"], ["K", "Pause"], ["← / →", "One frame (Shift: one second)"],
    ["↑ / ↓", "Previous / next edit point or marker"], ["Home / End", "Start / end"],
    ["S  or  Ctrl+B", "Split at the playhead"], ["Q / W", "Ripple trim: cut the clip's start / end to the playhead"],
    ["Delete", "Delete the selected clip (the gap closes)"], ["Ctrl+D", "Cross dissolve at the nearest edit point"],
    ["T", "Add a title at the playhead"], ["M", "Add a marker and write a note on it (right-click the ruler: a marker there)"], ["N", "New request for Claude"], ["F", "Edit the frame for a request (move, resize, rotate what's on it)"],
    ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo"], ["+ / −", "Zoom the timeline (Ctrl + scroll: zoom where the mouse is; scroll: move along)"],
    ["Z / Shift+Z", "Zoom to the selected clip (or the playhead) / show the whole video"],
    ["1 / 2", "Re-record the voice, comparing: hear the original / the new take (Space plays the clip, Esc closes)"],
    ["Right-click", "A block on the timeline: its quick menu (re-record, mute, speed, keep / swap B-roll…); empty space: add something there"], ["?", "This sheet"], ["F1", "Help: how to do things, and the tour"],
  ];
  const t = el("table", "keys");
  for (const [k, d] of rows) { const tr = el("tr"); tr.append(el("td", "k", k), el("td", null, d)); t.appendChild(tr); }
  modal("Keyboard shortcuts", [t], [["Close", "accent"]]);
}

/* ---------- colour grade (FilmCraft's Lumetri engine, ported in grade.py) ---------- */
const LOOKS = ["None", "Teal & Orange", "Warm Film", "Cool Blue", "Bleach Bypass", "Faded Matte", "Monochrome", "Golden Hour", "Night"];
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const rgb2hex = (c) => "#" + c.map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0")).join("");
function gradePanel(box, c) {
  sect(box, "Colour grade");
  const g = () => (c.grade || (c.grade = {}));
  const setG = (k, v, dflt) => {
    if (v === dflt || v == null) { if (c.grade) delete c.grade[k]; } else g()[k] = v;
    if (c.grade && !Object.keys(c.grade).length) delete c.grade;
  };
  const getG = (k, d) => (c.grade && c.grade[k] != null ? c.grade[k] : d);
  const presets = S.presets || [];
  choice(box, "Preset", [["", "Choose a look…"]].concat(presets.map((p, i) => [String(i), p.folder + " · " + p.name])), "",
    (v) => {
      if (v === "") return;
      setNow(() => {
        const vig = c.grade && c.grade.vignette;
        c.grade = JSON.parse(JSON.stringify(presets[+v].grade));
        if (vig) c.grade.vignette = vig;
        delete c.color;
      });
    });
  buttons(box, [
    ["Reset", "Back to the original colour", () => setNow(() => { delete c.grade; delete c.color; })],
    ["Copy grade", "Remember this clip's colour grade", () => { S.gradeClip = JSON.parse(JSON.stringify(c.grade || {})); setSaveState("Grade copied", "ok"); }],
    ["Paste grade", "Give this clip the copied grade", () => { if (S.gradeClip) setNow(() => { c.grade = JSON.parse(JSON.stringify(S.gradeClip)); delete c.color; }); }],
    ["Same on this video's clips", "Every clip from the same file gets this grade", () => setNow(() => {
      for (const x of S.E.main) if (x !== c && x.src === c.src) { x.grade = JSON.parse(JSON.stringify(c.grade || {})); delete x.color; }
    })],
  ]);
  const int = (v) => Math.round(v);
  const sl = (label, k, min, max, step, dflt, fmtf, title) => slider(box, label, min, max, step, () => getG(k, dflt), (v) => setG(k, v, dflt),
    { fmt: fmtf || ((v) => (v > 0 && min < 0 ? "+" : "") + int(v)), title });
  box.appendChild(el("div", "ins-sub", "Basic"));
  sl("Temperature", "temperature", -100, 100, 1, 0, null, "Cool (−) to warm (+)");
  sl("Tint", "tint", -100, 100, 1, 0, null, "Green (−) to magenta (+)");
  sl("Exposure", "exposure", -3, 3, 0.05, 0, (v) => (v > 0 ? "+" : "") + (+v).toFixed(2) + " stops");
  sl("Contrast", "contrast", -100, 100, 1, 0);
  sl("Highlights", "highlights", -100, 100, 1, 0, null, "Pull bright areas down (−) or up (+)");
  sl("Shadows", "shadows", -100, 100, 1, 0, null, "Open up (+) or deepen (−) the dark areas");
  sl("Whites", "whites", -100, 100, 1, 0);
  sl("Blacks", "blacks", -100, 100, 1, 0);
  sl("Saturation", "saturation", 0, 200, 1, 100, (v) => int(v) + "%");
  box.appendChild(el("div", "ins-sub", "Creative"));
  choice(box, "Look", LOOKS.map((n, i) => [String(i), n]), String(getG("look", 0)), (v) => setNow(() => setG("look", +v, 0)));
  if (getG("look", 0)) sl("Intensity", "look_intensity", 0, 200, 1, 100, (v) => int(v) + "%");
  sl("Faded film", "faded", 0, 100, 1, 0, null, "Lifted blacks, softer contrast");
  sl("Vibrance", "vibrance", -100, 100, 1, 0, null, "Saturates the muted colours more than the strong ones (skin stays natural)");
  for (const [label, k] of [["Shadow tint", "shadow_tint"], ["Highlight tint", "highlight_tint"]]) {
    const r = el("div", "ins-row");
    const cin = el("input");
    cin.type = "color";
    cin.value = rgb2hex(getG(k, [0.5, 0.5, 0.5]));
    cin.oninput = () => liveSet(() => setG(k, hex2rgb(cin.value), null), false);
    cin.onchange = liveDone;
    const x = el("button", "mini", "×");
    x.title = "No tint";
    x.onclick = () => setNow(() => setG(k, null, null));
    r.append(el("span", "ins-lbl", label), cin, x);
    box.appendChild(r);
  }
  box.appendChild(el("div", "ins-sub", "Colour wheels (hue · amount)"));
  for (const [label, k] of [["Shadows", "wheel_shadows"], ["Midtones", "wheel_midtones"], ["Highlights", "wheel_highlights"]]) {
    const w = () => getG(k, [0, 0]);
    slider(box, label + " hue", 0, 360, 1, () => w()[0], (v) => setG(k, [v, w()[1]], null), { fmt: (v) => int(v) + "°" });
    slider(box, label + " amt", 0, 1, 0.01, () => w()[1], (v) => setG(k, [w()[0], v], null), { fmt: (v) => Math.round(v * 100) + "%" });
  }
  box.appendChild(el("div", "ins-sub", "Vignette"));
  const vg = () => getG("vignette", [0, 50, 0, 50]);
  const setV = (i, v) => { const a = vg().slice(); a[i] = v; setG("vignette", Math.abs(a[0]) < 1e-4 ? null : a, null); };
  slider(box, "Amount", -3, 3, 0.05, () => vg()[0], (v) => setV(0, v), { fmt: (v) => (v > 0 ? "+" : "") + (+v).toFixed(2), title: "Darken (−) or lighten (+) the edges" });
  slider(box, "Midpoint", 0, 100, 1, () => vg()[1], (v) => setV(1, v), { fmt: int });
  slider(box, "Roundness", -100, 100, 1, () => vg()[2], (v) => setV(2, v), { fmt: int });
  slider(box, "Feather", 0, 100, 1, () => vg()[3], (v) => setV(3, v), { fmt: int });
  box.appendChild(el("div", "ins-sub", "Scopes (the picture as it is now)"));
  const sc = el("div", "scopes");
  const wf = el("canvas", "scope wf");
  wf.width = 256; wf.height = 128;
  wf.title = "Waveform: brightness (bottom black, top white) across the picture";
  const vs = el("canvas", "scope vs");
  vs.width = 128; vs.height = 128;
  vs.title = "Vectorscope: colour direction and strength (skin sits on the line towards upper left)";
  sc.append(wf, vs);
  box.appendChild(sc);
  box.appendChild(el("div", "ins-note dim", "Grade engine and looks ported from FilmCraft (MIT / Apache-2.0)."));
}

// waveform and vectorscope of what the player shows, a few times a second while the Clip tab is open
let scopeTick = 0;
function drawScopes() {
  const wf = $("#inspector canvas.wf"), vs = $("#inspector canvas.vs");
  if (!wf || !vs || $("#tab-clip").classList.contains("hidden")) return;
  const t = performance.now();
  if (t - scopeTick < 200) return;
  scopeTick = t;
  const src = K.canvas && !K.canvas.classList.contains("hidden") ? K.canvas : S.curEl;
  if (!src || (src.tagName === "VIDEO" && src.readyState < 2)) return;
  const w = 160, h = 90;
  const tmp = drawScopes.tmp || (drawScopes.tmp = document.createElement("canvas"));
  tmp.width = w; tmp.height = h;
  const tg = tmp.getContext("2d", { willReadFrequently: true });
  try { tg.drawImage(src, 0, 0, w, h); } catch { return; }
  const d = tg.getImageData(0, 0, w, h).data;
  const g1 = wf.getContext("2d"), g2 = vs.getContext("2d");
  const W1 = g1.createImageData(256, 128), V1 = g2.createImageData(128, 128);
  const acc = new Uint16Array(256 * 128), vac = new Uint16Array(128 * 128);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
      const l = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      const cx = Math.floor(x * 256 / w), cy = 127 - Math.round(l * 127);
      acc[cy * 256 + cx]++;
      const cb = -0.1146 * r - 0.3854 * gg + 0.5 * b, cr = 0.5 * r - 0.4542 * gg - 0.0458 * b;
      const vx = Math.round(64 + cb * 120), vy = Math.round(64 - cr * 120);
      if (vx >= 0 && vx < 128 && vy >= 0 && vy < 128) vac[vy * 128 + vx]++;
    }
  }
  for (let k = 0; k < acc.length; k++) {
    const v = Math.min(255, acc[k] * 60);
    W1.data[k * 4] = v * 0.4; W1.data[k * 4 + 1] = v; W1.data[k * 4 + 2] = v * 0.6; W1.data[k * 4 + 3] = 255;
  }
  for (let k = 0; k < vac.length; k++) {
    const v = Math.min(255, vac[k] * 40);
    V1.data[k * 4] = v * 0.8; V1.data[k * 4 + 1] = v; V1.data[k * 4 + 2] = v; V1.data[k * 4 + 3] = 255;
  }
  g1.putImageData(W1, 0, 0);
  g2.putImageData(V1, 0, 0);
  // guides: 0 / 50 / 100 % on the waveform; the skin-tone line and the circle on the vectorscope
  g1.strokeStyle = "rgba(255,255,255,.18)";
  for (const y of [0.5, 64, 127.5]) { g1.beginPath(); g1.moveTo(0, y); g1.lineTo(256, y); g1.stroke(); }
  g2.strokeStyle = "rgba(255,255,255,.18)";
  g2.beginPath(); g2.arc(64, 64, 60, 0, Math.PI * 2); g2.stroke();
  g2.strokeStyle = "rgba(255,190,140,.45)";
  g2.beginPath(); g2.moveTo(64, 64); g2.lineTo(64 - 60 * Math.cos(Math.PI * 33 / 180), 64 - 60 * Math.sin(Math.PI * 33 / 180)); g2.stroke();
}

/* ---------- loudness, captions, chapters, history ---------- */
async function matchLoudness(clips) {
  const before = snapshot();
  let n = 0;
  for (const c of clips) {
    const it = item(c.src);
    if (!it || !it.has_audio) continue;
    setSaveState("Measuring loudness " + (n + 1) + " of " + clips.length + "…");
    try {
      const r = await (await fetch("/api/loudness", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ src: c.src, in: c.in, out: c.out }) })).json();
      if (r.lufs == null || r.lufs < -70) continue;      // silence: nothing to match
      const v = Math.round(clamp(-16 - r.lufs, -30, 12) * 2) / 2;
      if (v) c.volume = v; else delete c.volume;
      n++;
    } catch { /* skip this one */ }
  }
  if (n) commit(before);
  setSaveState(n ? n + " clip" + (n === 1 ? "" : "s") + " set to −16 LUFS" : "Nothing to measure", n ? "ok" : "err");
}
function captionCues() {
  let cues = S.E.text.filter((x) => x.style === "caption").map((x) => [x.at, x.at + x.out - x.in, x.text]);
  if (!cues.length) {                                      // no caption items: the transcript, a few words at a time
    let cur = [];
    const flush = () => { if (cur.length) cues.push([cur[0].start, cur[cur.length - 1].end + 0.2, cur.map((w) => w.text).join(" ")]); cur = []; };
    S.words.forEach((w, i) => {
      const prev = S.words[i - 1];
      if (cur.length && (cur.length >= 7 || w.end - cur[0].start > 3 || (prev && w.start - prev.end > 0.6))) flush();
      cur.push(w);
      if (/[.?!]["')\]]*$/.test(w.text)) flush();
    });
    flush();
  }
  cues.sort((a, b) => a[0] - b[0]);
  cues.forEach((c, i) => { if (cues[i + 1] && c[1] > cues[i + 1][0] - 0.02) c[1] = Math.max(c[0] + 0.1, cues[i + 1][0] - 0.02); });
  return cues;                                             // never overlapping: players stack overlapping cues
}
async function exportCaptions(kind) {
  const cues = captionCues();
  if (!cues.length) return setSaveState("No captions or transcript yet", "err");
  const ts = (t, sep) => {
    const ms = Math.round(Math.max(0, t) * 1000);
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    return [h, m, s].map((x) => String(x).padStart(2, "0")).join(":") + sep + String(ms % 1000).padStart(3, "0");
  };
  const body = kind === "vtt"
    ? "WEBVTT\n\n" + cues.map(([a, b, t]) => ts(a, ".") + " --> " + ts(b, ".") + "\n" + t).join("\n\n") + "\n"
    : cues.map(([a, b, t], i) => (i + 1) + "\n" + ts(a, ",") + " --> " + ts(b, ",") + "\n" + t).join("\n\n") + "\n";
  const r = await (await fetch("/api/save-text", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: S.project.name + "-captions." + kind, text: body }) })).json();
  const f = el("button", "btn ghost small", "Show in folder");
  f.onclick = () => reveal(r.file);
  banner([cues.length + " captions saved to " + r.file + ". Upload it on YouTube under Subtitles.", f]);
}
function youtubeChapters() {
  const ms = S.E.markers.slice().sort((a, b) => a.t - b.t);
  const pts = ms.map((m) => [m.t, m.label || "Chapter"]);
  if (!pts.length || pts[0][0] > 0.5) pts.unshift([0, "Intro"]);
  else pts[0][0] = 0;
  const stamp = (t) => { const s = Math.floor(t); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
  const text = pts.map(([t, l]) => stamp(t) + " " + l).join("\n");
  const warn = [];
  if (pts.length < 3) warn.push("YouTube needs at least 3 chapters (add markers with M).");
  pts.forEach(([t], i) => { const end = i + 1 < pts.length ? pts[i + 1][0] : S.duration; if (end - t < 10) warn.push("“" + pts[i][1] + "” is under 10 s; YouTube needs 10 s or more."); });
  if (ms.some((m) => !m.label)) warn.push("Name your markers (Clip tab with nothing selected) so the chapters have titles.");
  const box = el("div", "copybox", text);
  box.style.whiteSpace = "pre";
  modal("YouTube chapters", [el("p", null, "Paste into the video's description. Made from your markers; the first chapter must be 0:00."),
    box].concat(warn.map((w) => el("p", "ins-note", w))),
  [["Close", "ghost"], ["Copy", "accent", () => navigator.clipboard.writeText(text).then(() => { setSaveState("Chapters copied", "ok"); closeModal(); })]]);
}
async function renderHistory(box) {
  let data;
  try { data = await (await fetch("/api/history", { cache: "no-store" })).json(); } catch { return; }
  box.innerHTML = "";
  if (!data.versions.length) { box.appendChild(el("div", "ins-meta", "Saved every couple of minutes while you edit.")); return; }
  for (const v of data.versions.slice(0, 20)) {
    const r = el("div", "hist");
    r.append(el("span", null, ago(v.mtime) + " · " + v.clips + " clip" + (v.clips === 1 ? "" : "s")));
    const b = el("button", "mini", "Restore");
    b.title = "Put the timeline back to this version (your current one stays one undo away)";
    b.onclick = async () => {
      const doc = await (await fetch(fileUrl(v.file), { cache: "no-store" })).json();
      const before = snapshot();
      S.E = normEdit(doc);
      commit(before);
      setSaveState("Timeline restored (undo to go back)", "ok");
    };
    r.appendChild(b);
    box.appendChild(r);
  }
}

/* ---------- right-click quick menu on the timeline ----------
   Right-click any block (clip, B-roll, music, sound effect, text, a request or a caption) for its common actions; right-click
   empty lane space to add something at that moment. Every item calls the same code the Clip tab's buttons do. */
const QM = { el: null, btns: [], idx: -1, off: null };
function closeQuickMenu() {
  if (!QM.el) return;
  QM.el.remove();
  QM.el = null;
  QM.btns = [];
  if (QM.off) QM.off();
  QM.off = null;
}
// items: {label, key, hint, fn, check, disabled, danger}, "-" for a line, {row, opts: [[label, fn, on]]} for a row of chips
function quickMenu(x, y, title, items) {
  closeQuickMenu();
  const m = el("div", "ctx-menu");
  m.id = "ctxMenu";
  m.setAttribute("role", "menu");
  if (title) m.appendChild(el("div", "ctx-title", title));
  const run = (fn) => { closeQuickMenu(); try { fn(); } catch (err) { setSaveState("That didn't work: " + err.message, "err"); throw err; } };
  const isLine = (n) => !n || n.classList.contains("ctx-sep") || n.classList.contains("ctx-title");
  for (const it of items) {
    if (!it) continue;
    if (it === "-") { if (!isLine(m.lastChild)) m.appendChild(el("div", "ctx-sep")); continue; }
    if (it.row) {
      const r = el("div", "ctx-row");
      r.appendChild(el("span", "ctx-row-lbl", it.row));
      for (const [lab, fn, on] of it.opts) {
        const b = el("button", "ctx-chip" + (on ? " on" : ""), lab);
        b.onclick = () => run(fn);
        r.appendChild(b);
      }
      m.appendChild(r);
      continue;
    }
    const b = el("button", "ctx-item" + (it.danger ? " danger" : ""));
    b.setAttribute("role", "menuitem");
    b.append(el("span", "ctx-check", it.check ? "✓" : ""), el("span", "ctx-lbl", it.label), el("span", "ctx-key", it.key || ""));
    if (it.hint) b.title = it.hint;
    b.disabled = !!it.disabled;
    b.onclick = () => run(it.fn);
    b.onmouseenter = () => qmFocus(QM.btns.indexOf(b));
    QM.btns.push(b);
    m.appendChild(b);
  }
  while (m.lastChild && m.lastChild.classList.contains("ctx-sep")) m.lastChild.remove();
  document.body.appendChild(m);
  QM.el = m;
  QM.idx = -1;
  // inside the window: flip left / up when it would run off the edge
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(4, x + r.width > innerWidth - 4 ? x - r.width : x) + "px";
  m.style.top = Math.max(4, y + r.height > innerHeight - 4 ? Math.max(4, innerHeight - 4 - r.height) : y) + "px";
  const down = (e) => { if (!m.contains(e.target)) closeQuickMenu(); };
  const key = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); return closeQuickMenu(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); e.stopImmediatePropagation();
      const n = QM.btns.length;
      let i = QM.idx;
      for (let k = 0; k < n; k++) { i = (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n; if (!QM.btns[i].disabled) break; }
      return qmFocus(i);
    }
    if (e.key === "Enter" && QM.btns[QM.idx]) { e.preventDefault(); e.stopImmediatePropagation(); return QM.btns[QM.idx].click(); }
    closeQuickMenu();                                // any other key: the menu goes and the key does its usual thing
  };
  const away = () => closeQuickMenu();
  addEventListener("mousedown", down, true);
  addEventListener("keydown", key, true);
  addEventListener("resize", away);
  addEventListener("blur", away);
  tlScroll.addEventListener("scroll", away);
  QM.off = () => {
    removeEventListener("mousedown", down, true);
    removeEventListener("keydown", key, true);
    removeEventListener("resize", away);
    removeEventListener("blur", away);
    tlScroll.removeEventListener("scroll", away);
  };
}
function qmFocus(i) {
  QM.btns.forEach((b, k) => b.classList.toggle("hover", k === i));
  QM.idx = i;
  if (QM.btns[i]) QM.btns[i].focus({ preventScroll: true });
}
// the Clip tab, with one of its boxes focused (the text, the description, "Not right? Say what you want here instead")
function qmFocusIn(sel) {
  showTab("clip");
  setTimeout(() => {
    const ta = $("#inspector " + sel);
    if (!ta) return;
    ta.scrollIntoView({ block: "center" });
    ta.focus();
    if (ta.select && sel !== ".replace-text") ta.select();
  }, 40);
}
const qmName = (o, track) => {
  if (track === "text") return "Text: " + String(o.text || "").replace(/\n/g, " ").slice(0, 32);
  if (track === "broll" && isTemplate(o)) return (o.set ? "Set: " : "Placeholder: ") + String(o.text || "").slice(0, 32);
  const nm = (item(o.src) || {}).name || "clip";
  return (track === "music" ? (o.sfx ? "Sound effect · " : "Music · ") : track === "broll" ? "B-roll · " : "") + nm;
};
function blockMenu(track, id, t) {
  const o = trackList(track).find((x) => x.id === id);
  if (!o) return null;
  select(track, o.id);
  const splitHere = { label: "Split here", key: "S", hint: "Cut it in two where you right-clicked", fn: () => { seek(t); select(track, o.id); split(); } };
  const zoomTo = { label: "Zoom to " + (track === "main" ? "this clip" : "it"), key: "Z", fn: zoomToSel };
  const ask = { label: "Ask Claude about " + (track === "main" ? "this clip" : "this") + "…", key: "N", hint: "A request about this, for Claude", fn: startNote };
  const del = { label: "Delete", key: "Del", danger: true, fn: deleteSel };
  let items = [];
  if (track === "main") {
    const c = o, L = S.layout.find((l) => l.c === c);
    const v = c.voice && item(c.voice.src) ? c.voice : null, von = v && v.on !== false;
    if (typeof openVoice === "function") {
      items = v ? [
        { label: "Compare voices…", hint: "Hear the original and your re-recording on this clip and switch between them", fn: () => openVoice(c, "compare") },
        { label: "Record the voice again…", fn: () => openVoice(c, "setup") },
        { label: von ? "Back to the original voice" : "Use my re-recording again", hint: "Your re-recording is kept either way", fn: () => {
          setNow(() => { if (von) c.voice.on = false; else delete c.voice.on; });
          appActivity("voice", (von ? "Back to the original voice on " : "Re-recorded voice back on ") + clipLabel(c), "info");
        } },
      ] : [{ label: "🎙 Re-record the voice…", hint: "Record yourself saying this clip again, then compare before you choose", fn: () => openVoice(c, "setup") }];
    }
    items.push(
      { label: "Mute", check: !!c.mute, fn: () => setNow(() => { if (c.mute) delete c.mute; else c.mute = true; }) },
      { label: "Clean up voice", check: !!c.clean, hint: "High-pass, noise reduction and gentle compression", fn: () => setNow(() => { if (c.clean) delete c.clean; else c.clean = true; }) },
      { label: "Match loudness", hint: "Set this clip's volume so it plays at −16 LUFS", fn: () => matchLoudness([c]) },
      "-",
      splitHere,
      { row: "Speed", opts: [0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => [s + "×", () => setNow(() => { if (s === 1) delete c.speed; else c.speed = s; }), spd(c) === s]) },
      L && L.i > 0 ? (c.trans
        ? { label: "Remove the transition into it", fn: () => setNow(() => { delete c.trans; }) }
        : { label: "Cross dissolve into it", hint: "Half a second, from the clip before", fn: () => setNow(() => { c.trans = { type: "dissolve", dur: 0.5 }; delete c.split; }) }) : null,
      c.zoom ? { label: "Remove the zoom", fn: () => setNow(() => { delete c.zoom; }) }
        : { label: "Punch in", hint: "Closer for the whole clip (hides a jump cut)", fn: () => setNow(() => { c.zoom = { from: 1.15, to: 1.15, x: 0.5, y: 0.35 }; }) },
      "-",
      { label: "Green screen…", fn: () => showTab("key") },
      { label: "Copy grade", fn: () => { S.gradeClip = JSON.parse(JSON.stringify(c.grade || {})); setSaveState("Grade copied", "ok"); } },
      { label: "Paste grade", disabled: !S.gradeClip, fn: () => setNow(() => { c.grade = JSON.parse(JSON.stringify(S.gradeClip)); delete c.color; }) },
      "-",
      zoomTo, ask,
      typeof openFrameEditor === "function" ? { label: "Edit the frame for Claude…", hint: "Move and resize what's on this frame to show the layout you want", fn: () => { seek(t); openFrameEditor(); } } : null,
      { label: "Clip settings", fn: () => showTab("clip") },
      "-", del);
  } else if (track === "broll") {
    const f = o.found || o.source || null, alts = f && f.alts ? f.alts.length : 0;
    const replace = { label: openReplace(o) ? "Replacement asked for…" : "Replace with something else…", hint: "Type exactly the shot you want here; Claude finds it",
      fn: () => qmFocusIn(".replace-text") };
    if (isTemplate(o)) {
      items.push(
        { label: "Find it for me…", hint: "Claude looks for this shot and puts it here", fn: () => findBrollDialog(o) },
        { label: "Fill from Media…", hint: "Keep this selected and click “Fill with this” on the footage", fn: () => showTab("media") },
        { label: "Edit the description", fn: () => qmFocusIn("textarea.ins-text") },
        { label: "Shot list", fn: brollShotList });
    } else if (o.found) {
      items.push(
        { label: "Keep", fn: () => keepFound(o, false) },
        { label: "Keep + add to Library", fn: () => keepFound(o, true) },
        alts ? { label: "Swap (" + alts + " more)", fn: () => swapFound(o) } : null,
        replace,
        { label: "Remove", fn: () => { setNow(() => { S.E.broll = S.E.broll.filter((b) => b !== o); }); appActivity("broll", "Removed a suggested B-roll at " + fmt(o.at), "info"); nextFound(); } });
    } else if (o.source && o.source.from) {
      items.push(alts ? { label: "Swap (" + alts + " more)", fn: () => swapFound(o) } : null, replace);
    }
    items.push("-", splitHere, zoomTo, ask, "-", del);
  } else if (track === "music") {
    const g = o.gain ?? -18;
    items.push(
      o.sfx ? null : { label: "Auto-duck under speech", check: !!(o.duck && o.duck.on), hint: "Lower the music while someone talks",
        fn: () => setNow(() => { o.duck = Object.assign({ amount: 12, fade: 0.4 }, o.duck || {}, { on: !(o.duck && o.duck.on) }); }) },
      { row: "Volume", opts: (o.sfx ? [-18, -12, -6, -3, 0] : [-24, -18, -12, -6, 0]).map((v) => [v + " dB", () => setNow(() => { o.gain = v; }), g === v]) },
      "-", splitHere, zoomTo, ask, "-", del);
  } else if (track === "text") {
    items.push(
      { label: "Edit the text", fn: () => qmFocusIn("textarea.ins-text") },
      { row: "Style", opts: Object.entries(TEXT_STYLES).map(([k, v]) => [v.label, () => setNow(() => { o.style = k; }), (o.style || "title") === k]) },
      "-", splitHere, zoomTo, "-", del);
  }
  return { title: qmName(o, track), items };
}
function noteMenu(id) {
  const n = S.doc.notes.find((x) => x.id === id);
  if (!n) return null;
  const done = n.status === "done";
  return { title: "Request: " + String(n.text || "(no text)").slice(0, 36), items: [
    { label: "Open in the Claude tab", fn: () => { seek(noteTime(n)); showTab("notes"); flashNote(n.id); } },
    { label: done ? "Reopen" : "Mark done", fn: () => {
      n.status = done ? "open" : "done";
      if (n.status === "done") n.done_at = new Date().toISOString(); else delete n.done_at;
      notesChanged();
    } },
    "-",
    { label: "Delete…", danger: true, fn: () => {
      if (!confirm("Delete this request?\n\n" + (n.text || ""))) return;
      S.doc.notes = S.doc.notes.filter((x) => x !== n);
      notesChanged();
    } },
  ] };
}
function capMenu(i) {
  const c = S.caps[i];
  if (!c) return null;
  return { title: "Caption: " + String(c.text || "").slice(0, 36), items: [
    { label: "Jump here", fn: () => seek(c.start) },
    { label: "Copy the words", fn: () => navigator.clipboard.writeText(c.text || "").then(() => setSaveState("Copied", "ok")) },
  ] };
}
// empty space on a lane: add something at that moment
function laneMenu(t) {
  if (S.mode !== "edit") return null;
  const onClip = locate(t) >= 0;
  return { title: "At " + fmt(t), items: [
    { row: "Add text", opts: Object.entries(TEXT_STYLES).map(([k, v]) => [v.label, () => addText(k, null, t)]) },
    S.layout.length ? { label: "Add a B-roll placeholder here", hint: "A black card saying what footage goes here, to source later", fn: () => addPlaceholder(null, t) } : null,
    { label: "Add a marker here", key: "M", fn: () => addMarker(t, true) },
    onClip ? { label: "Split the clip here", key: "S", fn: () => { select(null); seek(t); split(); } } : null,
    "-",
    { label: "Ask Claude about this moment…", key: "N", fn: () => { select(null); seek(t); startNote(); } },
    { label: "Fit the whole video", key: "Shift+Z", fn: zoomFit },
  ] };
}
function initQuickMenu() {
  const lanes = $("#lanes");
  if (!lanes || lanes.dataset.qm) return;
  lanes.dataset.qm = "1";
  lanes.addEventListener("contextmenu", (e) => {
    if (!S.E) return;
    e.preventDefault();
    if (isPlaying()) pause();
    const t = clamp(timeAtX(e.clientX), 0, tlDuration());
    const c = e.target.closest(".clip"), b = e.target.closest(".item");
    let menu = null;
    if (c && S.mode === "edit") menu = blockMenu(c.dataset.track, c.dataset.id, t);
    else if (b && b.dataset.note) menu = noteMenu(b.dataset.note);
    else if (b && b.dataset.cap != null) menu = capMenu(+b.dataset.cap);
    else if (!c && !b) menu = laneMenu(t);
    if (menu && menu.items.some(Boolean)) {
      quickMenu(e.clientX, e.clientY, menu.title, menu.items);
      appActivity("ui", "Opened the quick menu: " + menu.title, "debug");
    }
  });
}
document.addEventListener("DOMContentLoaded", initQuickMenu);
