/* The Shorts tab (Short analyzer): goes through the video and suggests the best moments for vertical Shorts, then
   makes one. Finding them: POST /api/shorts-find (studio_server.py shorts_find: Claude plans each as an edit list of whole
   sentences, or a quick guess of single stretches), kept in the project's shorts.json. Making one: POST /api/short-make (short_make: that stretch as a little
   edit list as a little timeline of its own: lines from anywhere in the timeline or the unused takes, punch-ins,
   cutaways, music and sound effects from the project, captions, cropped to 9:16) renders into renders/, so it is also
   under Versions. Thumbnail (POST /api/short-thumbs, short_thumbs + thumbnails.py) picks its best frames and sets
   the hook on them, into renders/thumbnails/; Revise (POST /api/thumb-revise, thumb_revise) has Claude change one's
   recipe the way Alex asks, a new version beside the others. Each card copies its title and its description with hashtags for the
   upload (Write a description: POST /api/short-describe, for one found without them). Everything here is prefixed sa / SA (the app's scripts share one scope). */
const SA = { doc: null, loaded: false, sig: "", seen: null, preview: null, timer: 0, error: "", thumbSel: {}, thumbPlain: {}, thumbText: {}, thumbVer: {}, thumbAsk: {} };
const SA_KINDS = ["shorts", "short", "thumb", "describe", "thumbrev"];
const SA_OPTS = "es-shorts-options";
const SA_SCORES = [["hook", "Hook"], ["complete", "Complete"], ["payoff", "Payoff"], ["energy", "Energy"]];

function saOpts() {
  const d = { size: "1080", captions: true, hook: true, count: "0" };
  try { return Object.assign(d, JSON.parse(localStorage.getItem(SA_OPTS) || "{}")); } catch { return d; }
}
function saSetOpt(k, v) {
  const o = saOpts();
  o[k] = v;
  try { localStorage.setItem(SA_OPTS, JSON.stringify(o)); } catch { /* private window: just this session */ }
}
const saVisible = () => !$("#tab-shorts").classList.contains("hidden");
const saJobs = () => (S.jobs || []).filter((j) => SA_KINDS.includes(j.kind));
const saActive = (j) => j.status === "running" || j.status === "queued";
// a render the Shorts tab made (app.js leaves its "Claude made a new version" banner to ours)
const saOwnFile = (file) => (S.jobs || []).some((j) => j.kind === "short" && j.args_file === file);

async function saPost(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

async function loadShorts() {
  if (!S.project) return;
  try {
    const r = await fetch("/api/shorts", { cache: "no-store" });
    if (r.status === 404) throw new Error("Edit Studio needs a restart to use Shorts: click Restart now on the update banner, or close it and open it again.");
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.statusText);
    SA.doc = d;
    SA.error = "";
  } catch (e) {
    SA.error = e.message;
  }
  SA.loaded = true;
  renderShorts();
}

// from poll(): the jobs bar's shorts jobs keep the cards current; a finished one reloads the list or offers to watch
function shortsPoll(jobs) {
  const mine = (jobs || []).filter((j) => SA_KINDS.includes(j.kind));
  if (SA.seen == null) {                                    // what had already finished when the app opened
    SA.seen = new Set(mine.filter((j) => !saActive(j)).map((j) => j.id));
  }
  for (const j of mine) {
    if (saActive(j) || SA.seen.has(j.id)) continue;
    SA.seen.add(j.id);
    if (j.kind === "shorts" && j.status === "done") {
      loadShorts();
      setSaveState("Found " + ((j.result && j.result.count) || 0) + " Shorts", "ok");
    } else if (j.kind === "shorts" && j.status === "error") {
      banner(["Finding Shorts didn't work: " + j.message]);
    } else if (j.kind === "short" && j.status === "done" && j.result) {
      loadShorts();
      setSaveState("Short ready", "ok");
      const w = el("button", "btn accent small", "Watch");
      w.onclick = () => { $("#banner").classList.add("hidden"); setMode("render", j.result.file); };
      const f = el("button", "btn ghost small", "Show in folder");
      f.onclick = () => reveal(j.result.file);
      banner(["Your Short is ready: " + j.result.file.split("/").pop() + " (" + fmt(j.result.duration) + ", also under Versions)", w, f]);
    } else if (j.kind === "short" && j.status === "error") {
      banner(["Making the Short didn't work: " + j.message]);
    } else if (j.kind === "thumb" && j.status === "done") {
      if (j.result) SA.thumbSel[j.result.short] = 0;
      loadShorts();
      setSaveState("Thumbnails ready: pick one on its Short", "ok");
    } else if (j.kind === "thumb" && j.status === "error") {
      banner(["Making the thumbnails didn't work: " + j.message]);
    } else if (j.kind === "thumbrev" && j.status === "done" && j.result) {
      delete SA.thumbVer[j.result.short + ":" + j.result.n];   // show the new version
      SA.thumbSel[j.result.short] = j.result.n;
      loadShorts();
      setSaveState("New version" + (j.result.note ? ": " + j.result.note : ""), "ok");
    } else if (j.kind === "thumbrev" && j.status === "error") {
      banner(["The thumbnail revision didn't work: " + j.message]);
    } else if (j.kind === "describe" && j.status === "done") {
      loadShorts();
      setSaveState("Description written", "ok");
    } else if (j.kind === "describe" && j.status === "error") {
      banner(["Writing the description didn't work: " + j.message]);
    }
  }
  const sig = mine.map((j) => j.id + j.status + Math.round((j.progress || 0) * 50) + (j.message || "")).join("|");
  if (sig !== SA.sig) {
    SA.sig = sig;
    if (saVisible()) renderShorts();
  }
}

/* ---------- preview: plays the Short's pieces in their order. Lines from the timeline play on the player; a line
   from an unused take plays its browser copy on the card. (Cutaways, captions and the crop are only in the made Short.) */
function saSteps(x) {
  const out = [];
  const pieces = x.pieces && x.pieces.length ? x.pieces : [{ kind: "timeline", segs: [[x.start, x.end]] }];
  pieces.forEach((pc, n) => (pc.segs || []).forEach(([a, e]) => out.push({ n, kind: pc.kind, src: pc.src, a, e })));
  return out;
}
function saPreview(x) {
  if (SA.preview && SA.preview.id === x.id) return saStopPreview(true);
  saStopPreview(false);
  SA.preview = { id: x.id, steps: saSteps(x), k: -1, piece: -1 };
  saNextStep();
  SA.timer = setInterval(saPreviewTick, 60);
}
// one video element, moved into the playing card on each render (moved in the same task, so it keeps playing)
function saPreviewVideo() {
  if (!SA.pv) { SA.pv = document.createElement("video"); SA.pv.className = "sa-pv"; SA.pv.playsInline = true; }
  return SA.pv;
}
function saNextStep() {
  const P = SA.preview;
  if (!P) return;
  P.k += 1;
  const st = P.steps[P.k];
  if (!st) return saStopPreview(true);
  const changed = st.n !== P.piece;
  P.piece = st.n;
  if (st.kind === "source") {
    const it = item(st.src);
    if (!it || !playUrl(it)) return saNextStep();          // that take is gone: skip it
    if (S.mode === "edit" && isPlaying()) pause();
    P.src = playUrl(it);
    renderShorts();
    const v = saPreviewVideo();
    if (v.getAttribute("src") !== P.src) v.src = P.src;
    const go = () => { v.currentTime = st.a; v.play().catch(() => {}); };
    if (v.readyState >= 1) go(); else v.onloadedmetadata = go;
  } else {
    if (S.mode !== "edit") setMode("edit");
    P.src = null;
    seek(st.a);
    play();
    if (changed) renderShorts();
  }
}
function saPreviewTick() {
  const P = SA.preview;
  if (!P) return clearInterval(SA.timer);
  const st = P.steps[P.k];
  if (!st) return saStopPreview(true);
  if (st.kind === "source") {
    const v = saPreviewVideo();
    if (v.currentTime >= st.e - 0.03 || v.ended) { v.pause(); saNextStep(); }
  } else if (S.mode !== "edit") {
    saStopPreview(true);
  } else if (now() >= st.e - 0.03) {
    saNextStep();
  } else if (!isPlaying() && now() > st.a + 0.1) {         // paused by hand: stop following
    saStopPreview(false);
  }
}
function saStopPreview(doPause) {
  clearInterval(SA.timer);
  if (SA.pv) SA.pv.pause();
  if (SA.preview && doPause && S.mode === "edit" && isPlaying()) pause();
  const had = !!SA.preview;
  SA.preview = null;
  if (had) renderShorts();
}

async function saFind(quick) {
  const o = saOpts();
  const focus = ($("#saFocus") && $("#saFocus").value.trim()) || "";
  saSetOpt("focus", focus);
  try {
    const j = await saPost("/api/shorts-find", { count: parseInt(o.count, 10) || 0, focus, quick: !!quick });
    S.jobs = (S.jobs || []).filter((x) => x.id !== j.id).concat([j]);
    renderShorts();
    renderJobs();
  } catch (e) { setSaveState("Couldn't start: " + e.message, "err"); }
}

async function saMake(x) {
  const o = saOpts();
  try {
    const j = await saPost("/api/short-make", { id: x.id, size: o.size, captions: !!o.captions, hook: !!o.hook });
    S.jobs = (S.jobs || []).filter((q) => q.id !== j.id).concat([j]);
    setSaveState("Making the Short: follow it on its card", "ok");
    renderShorts();
    renderJobs();
  } catch (e) { setSaveState("Couldn't make it: " + e.message, "err"); }
}

async function saThumbs(x) {
  try {
    const body = { id: x.id };
    if (SA.thumbText[x.id] != null) body.text = SA.thumbText[x.id];
    const j = await saPost("/api/short-thumbs", body);
    S.jobs = (S.jobs || []).filter((q) => q.id !== j.id).concat([j]);
    setSaveState("Looking for the best frames: follow it on its card", "ok");
    renderShorts();
    renderJobs();
  } catch (e) { setSaveState("Couldn't start: " + e.message, "err"); }
}

function saCopy(text, what) {
  const ok = () => setSaveState(what + " copied: paste it into YouTube", "ok");
  const old = () => {                                       // the clipboard API refused (window not focused): the old way
    const ta = el("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(ta);
    ta.select();
    let done = false;
    try { done = document.execCommand("copy"); } catch { /* not allowed either */ }
    ta.remove();
    if (done) ok(); else setSaveState("Couldn't copy: select it and press Ctrl+C", "err");
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, old); else old();
}
const saDescText = (x) => [x.description || "", (x.hashtags || []).join(" ")].filter(Boolean).join("\n\n");

async function saDescribe(x) {
  try {
    const j = await saPost("/api/short-describe", { id: x.id });
    S.jobs = (S.jobs || []).filter((q) => q.id !== j.id).concat([j]);
    renderShorts();
    renderJobs();
  } catch (e) { setSaveState("Couldn't start: " + e.message, "err"); }
}

// the words for the upload: the title and the description with its hashtags, each a click to copy
function saUpload(x, job) {
  const box = el("div", "sa-yt");
  const head = el("div", "sa-yt-head");
  head.appendChild(el("span", "sa-lbl", "For the upload"));
  head.appendChild(el("div", "spacer"));
  const ct = el("button", "mini", "Copy title");
  ct.title = x.title || "";
  ct.onclick = () => saCopy(x.title || "", "Title");
  head.appendChild(ct);
  if (x.description) {
    const cd = el("button", "mini", "Copy description");
    cd.title = "The description and its hashtags";
    cd.onclick = () => saCopy(saDescText(x), "Description");
    head.appendChild(cd);
  }
  box.appendChild(head);
  if (job) {
    box.appendChild(saBar(job));
  } else if (x.description) {
    box.appendChild(el("div", "sa-desc", x.description));
    if ((x.hashtags || []).length) box.appendChild(el("div", "sa-tags", x.hashtags.join(" ")));
  } else {
    const w = el("button", "linklike", "Write a description and hashtags");
    w.title = "Claude writes them from what's said in this Short (found before descriptions, or by a quick guess)";
    w.onclick = () => saDescribe(x);
    box.appendChild(w);
  }
  return box;
}

async function saRetext(x, text) {
  try {
    const r = await saPost("/api/short-thumbs", { id: x.id, retext: true, text });
    x.thumbs = r.thumbs;
    delete SA.thumbText[x.id];
    setSaveState(text ? "Thumbnail text changed" : "Thumbnail text taken off", "ok");
    renderShorts();
  } catch (e) { setSaveState("Couldn't change it: " + e.message, "err"); }
}

// a pick's versions: the original (0), then each revision Alex asked for
function saVersions(th, q) {
  return [{ file: th.text ? q.file : q.clean, orig: true }].concat(q.revs || []);
}

async function saRevise(x, n, v, ask) {
  if (!ask) return setSaveState("Say what to change first", "err");
  try {
    const j = await saPost("/api/thumb-revise", { id: x.id, n, v, ask });
    delete SA.thumbAsk[x.id];
    S.jobs = (S.jobs || []).filter((q) => q.id !== j.id).concat([j]);
    setSaveState("Claude is revising it: about half a minute", "ok");
    renderShorts();
    renderJobs();
  } catch (e) { setSaveState("Couldn't start: " + e.message, "err"); }
}

// the thumbnails made for a Short: the picks side by side, the chosen one big with its versions, its words, and
// a box to ask for a change
function saThumbBox(x, job) {
  const th = x.thumbs;
  const box = el("div", "sa-thumbs");
  if (job) { box.appendChild(saBar(job)); return box; }
  const list = (th && th.list) || [];
  if (!list.length) return null;
  const v = "?v=" + encodeURIComponent(th.made || "");
  const sel = Math.min(SA.thumbSel[x.id] || 0, list.length - 1);
  const plain = !!SA.thumbPlain[x.id] || !th.text;
  const shown = (n) => {                                    // which version of pick n is showing (the newest unless picked)
    const k = SA.thumbVer[x.id + ":" + n];
    const last = saVersions(th, list[n]).length - 1;
    return k == null || k > last ? last : k;
  };
  const fileOf = (n) => {
    const k = shown(n);
    return k === 0 && plain ? list[n].clean : saVersions(th, list[n])[k].file;
  };
  const pic = (n) => fileUrl(fileOf(n)) + v;
  const big = el("img", "sa-thumb-big");
  big.src = pic(sel);
  big.alt = "Thumbnail " + (sel + 1);
  big.title = "Open it full size";
  big.onclick = () => window.open(pic(sel), "_blank");
  const side = el("div", "sa-thumb-side");
  const row = el("div", "sa-thumb-row");
  list.forEach((q, n) => {
    const b = el("button", "sa-thumb-pick" + (n === sel ? " on" : ""));
    const im = el("img");
    im.src = pic(n);
    im.alt = "Thumbnail " + (n + 1);
    b.appendChild(im);
    b.title = "At " + fmt(q.t) + " in the Short · " + q.why;
    b.onclick = () => { SA.thumbSel[x.id] = n; renderShorts(); };
    row.appendChild(b);
  });
  side.appendChild(row);
  const q = list[sel];
  const vs = saVersions(th, q);
  const k = shown(sel);
  side.appendChild(el("div", "sa-why", (sel === 0 ? "Best pick" : "Pick " + (sel + 1)) + " · " + fmt(q.t) + " in · " + q.why));
  if (vs.length > 1) {                                       // its versions: the original and each revision
    const vr = el("div", "sa-vers");
    vs.forEach((r, i) => {
      const b = el("button", "mini" + (i === k ? " on" : ""), i ? "Rev " + i : "Original");
      b.title = i ? "You asked: " + r.ask : "The thumbnail as it was first made";
      b.onclick = () => { SA.thumbVer[x.id + ":" + sel] = i; renderShorts(); };
      vr.appendChild(b);
    });
    side.appendChild(vr);
    if (k > 0) side.appendChild(el("div", "sa-why", "You asked: “" + vs[k].ask + "”" + (vs[k].note ? " · " + vs[k].note : "")));
  }
  const revJob = saJobs().find((j) => j.kind === "thumbrev" && j.args_short === x.id && saActive(j));
  if (revJob) {
    side.appendChild(saBar(revJob));
  } else {
    const ask = el("textarea", "sa-ask");
    ask.rows = 2;
    ask.placeholder = "Ask for a change, e.g. bigger words at the bottom, circle the phone, the moment I laugh";
    ask.value = SA.thumbAsk[x.id] || "";
    ask.oninput = () => { SA.thumbAsk[x.id] = ask.value; };
    ask.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saRevise(x, sel, k, ask.value.trim()); } };
    side.appendChild(ask);
    const rb = el("div", "sa-thumb-btns");
    const go = el("button", "btn accent small", "Revise");
    go.title = "Claude looks at this version and makes a new one the way you asked (" + (k ? "Rev " + k : "the original") + " stays)";
    go.onclick = () => saRevise(x, sel, k, ask.value.trim());
    rb.appendChild(go);
    side.appendChild(rb);
  }
  const tx = el("input", "sa-focus");
  tx.placeholder = "Words on it (empty = none)";
  tx.value = SA.thumbText[x.id] != null ? SA.thumbText[x.id] : (th.text || "");
  tx.oninput = () => { SA.thumbText[x.id] = tx.value; };
  tx.onkeydown = (e) => { if (e.key === "Enter") saRetext(x, tx.value.trim()); };
  side.appendChild(tx);
  const btns = el("div", "sa-thumb-btns");
  const up = el("button", "mini", "Change words");
  up.title = "Put these words on the 4 originals, on the same frames (Enter does it too). Revisions keep theirs";
  up.onclick = () => saRetext(x, tx.value.trim());
  btns.appendChild(up);
  if (th.text && k === 0) {
    const pl = el("button", "mini", plain ? "With words" : "Without words");
    pl.onclick = () => { SA.thumbPlain[x.id] = !plain; renderShorts(); };
    btns.appendChild(pl);
  }
  const sh = el("button", "mini", "Show in folder");
  sh.title = "The JPG to upload as the Short's thumbnail (1080 × 1920)";
  sh.onclick = () => reveal(fileOf(sel));
  btns.appendChild(sh);
  side.appendChild(btns);
  box.append(big, side);
  return box;
}

async function saStop(j) {
  try { await saPost("/api/job-stop", { id: j.id }); } catch (e) { setSaveState("Couldn't stop it: " + e.message, "err"); }
}

function saBar(j) {
  const box = el("div", "sa-job");
  const top = el("div", "sa-job-top");
  top.appendChild(el("span", null, (j.status === "queued" ? "Waiting its turn" : j.message || "Working") + "…"));
  const stop = el("button", "mini", "Stop");
  stop.onclick = () => saStop(j);
  top.appendChild(stop);
  box.appendChild(top);
  const bar = el("div", "sa-bar");
  const i = el("i");
  i.style.width = Math.round((j.progress || 0) * 100) + "%";
  bar.appendChild(i);
  box.appendChild(bar);
  return box;
}

function renderShorts() {
  const box = $("#shortsPanel");
  if (!box) return;
  box.innerHTML = "";
  if (!S.project) return;
  const o = saOpts();
  const d = SA.doc || {};
  const jobs = saJobs();
  const finding = jobs.find((j) => j.kind === "shorts" && saActive(j));

  // what it does, and Find
  const head = el("div", "sa-head");
  head.appendChild(el("p", "sa-intro", "Goes through your whole video, including takes you didn't use, and plans the best vertical Shorts: " +
    "a hook in the first seconds (it can come from later on), one complete thought, a payoff, cut tight. Make this Short builds one " +
    "as a 9:16 video with captions, punch-ins, cutaways and music, using only what's in this project."));
  const focus = el("input", "sa-focus");
  focus.id = "saFocus";
  focus.placeholder = "Look for… (optional), e.g. the funniest bits, the big reveal";
  focus.value = o.focus || "";
  focus.onkeydown = (e) => { if (e.key === "Enter" && !finding) saFind(false); };
  head.appendChild(focus);
  const row = el("div", "sa-row");
  const cl = el("label", "sa-lbl", "How many ");
  const cnt = el("select");
  [["0", "Auto"], ["3", "3"], ["5", "5"], ["8", "8"]].forEach(([v, t]) => { const op = el("option", null, t); op.value = v; cnt.appendChild(op); });
  cnt.value = String(o.count || "0");
  cnt.onchange = () => saSetOpt("count", cnt.value);
  cl.appendChild(cnt);
  row.appendChild(cl);
  row.appendChild(el("div", "spacer"));
  const find = el("button", "btn accent small", d.shorts && d.shorts.length ? "Find again" : "Find Shorts");
  find.disabled = !!finding;
  find.title = "Claude (" + (d.claude_choice || "the model chosen in the Claude tab") + ") reads what's said and picks the moments";
  find.onclick = () => saFind(false);
  row.appendChild(find);
  head.appendChild(row);
  if (finding) head.appendChild(saBar(finding));
  box.appendChild(head);

  if (SA.error) { box.appendChild(el("p", "ins-note", SA.error)); return; }
  if (!SA.loaded) { box.appendChild(el("p", "sa-empty", "Loading…")); return; }

  const list = d.shorts || [];
  if (!list.length) {
    if (!finding) {
      box.appendChild(el("p", "sa-empty", "No Shorts found yet. Click Find Shorts: it reads the transcript (and how loud each moment " +
        "is), so it works once your video is on the timeline and its transcript is done."));
      const q = el("button", "linklike", "Or make a quick guess without Claude");
      q.onclick = () => saFind(true);
      box.appendChild(q);
    }
    return;
  }

  // where these came from
  const st = el("div", "sa-status");
  st.appendChild(el("span", null, list.length + " found " + (d.by === "claude" ? "by Claude (" + d.model + ")" : "by a quick guess") +
    (d.analyzed ? " · " + ago(Date.parse(d.analyzed)) : "") + (d.focus ? " · looking for: " + d.focus : "")));
  box.appendChild(st);
  if (d.note) box.appendChild(el("p", "ins-note", d.note));
  if (d.stale) box.appendChild(el("p", "ins-note", "The timeline changed since these were found, so their lines may have moved: Preview to check, or Find again."));

  // how to make them
  const opts = el("div", "sa-opts");
  const sz = el("select");
  [["1080", "1080 × 1920"], ["720", "720 × 1280"]].forEach(([v, t]) => { const op = el("option", null, t); op.value = v; sz.appendChild(op); });
  sz.value = o.size;
  sz.onchange = () => saSetOpt("size", sz.value);
  sz.title = "The Short's size (9:16, 30 fps, -14 LUFS)";
  const capL = el("label", "sa-check");
  const cap = el("input");
  cap.type = "checkbox";
  cap.checked = !!o.captions;
  cap.onchange = () => saSetOpt("captions", cap.checked);
  capL.append(cap, " Captions");
  capL.title = "Big captions from the transcript, a few words at a time";
  const hkL = el("label", "sa-check");
  const hk = el("input");
  hk.type = "checkbox";
  hk.checked = !!o.hook;
  hk.onchange = () => saSetOpt("hook", hk.checked);
  hkL.append(hk, " Hook line");
  hkL.title = "The hook line on screen for the first seconds";
  opts.append(el("span", "sa-lbl", "Make at"), sz, capL, hkL);
  box.appendChild(opts);

  for (const x of list) box.appendChild(saCard(x, jobs));
  if ((d.earlier || []).length) {
    box.appendChild(el("div", "ins-sect", "Shorts you made earlier"));
    for (const x of d.earlier) box.appendChild(saCard(x, jobs, true));
  }
}

function saCard(x, jobs, earlier) {
  const card = el("div", "sa-card" + (SA.preview && SA.preview.id === x.id ? " playing" : "") + (earlier ? " earlier" : ""));
  const top = el("div", "sa-top");
  const score = el("span", "sa-score" + (x.score >= 80 ? " hi" : x.score >= 60 ? " mid" : ""), String(x.score));
  score.title = "How likely it is to do well as a Short (0-100)";
  const tt = el("div", "sa-tt");
  tt.appendChild(el("b", "sa-title", x.title || "Short"));
  const pcs = x.pieces || [];
  const len = x.len || (x.end - x.start) || 0;
  const span = el("button", "sa-span linklike", (pcs.length > 1 ? pcs.length + " pieces · " : x.start != null ? fmt(x.start) + " – " + fmt(x.end) + " · " : "") +
    len.toFixed(1) + " s");
  const t0 = x.start != null ? x.start : null;
  span.title = t0 != null ? "Go to its first line from the timeline" : "Its lines all come from unused takes";
  span.onclick = () => { if (t0 == null) return; if (S.mode !== "edit") setMode("edit"); pause(); seek(t0); };
  tt.appendChild(span);
  top.append(score, tt);
  card.appendChild(top);
  if (x.hook) card.appendChild(el("div", "sa-hook", "“" + x.hook + "”"));
  if (x.why) card.appendChild(el("div", "sa-why", x.why));
  const sc = x.scores || {};
  if (SA_SCORES.some(([k]) => sc[k] != null)) {
    const bars = el("div", "sa-scores");
    for (const [k, label] of SA_SCORES) {
      if (sc[k] == null) continue;
      const b = el("div", "sa-sc");
      b.appendChild(el("span", null, label));
      const m = el("span", "sa-meter");
      const i = el("i");
      i.style.width = Math.round(clamp(sc[k], 0, 10) * 10) + "%";
      m.appendChild(i);
      b.appendChild(m);
      b.title = label + ": " + sc[k] + " of 10";
      bars.appendChild(b);
    }
    card.appendChild(bars);
  }
  if (x.text) {
    const det = el("details", "sa-text");
    det.appendChild(el("summary", null, "What's said"));
    det.appendChild(el("div", null, x.text));
    card.appendChild(det);
  }
  if (!earlier || x.description) {
    const describing = !earlier && jobs.find((j) => j.kind === "describe" && j.args_short === x.id && saActive(j));
    card.appendChild(saUpload(x, describing));
  }
  if (pcs.length > 1 || pcs.some((q) => q.kind === "source")) {   // how it's put together
    const ol = el("ol", "sa-pieces");
    const playing = SA.preview && SA.preview.id === x.id ? SA.preview.piece : -1;
    pcs.forEach((q, n) => {
      const li = el("li", n === playing ? "on" : null);
      const b = el("button", "linklike", q.label || "Piece " + (n + 1));
      if (q.kind === "timeline") {
        b.title = "Go there on the timeline";
        b.onclick = () => { if (S.mode !== "edit") setMode("edit"); pause(); seek(q.segs[0][0]); };
      } else {
        b.title = "From " + (q.name || "an unused take") + ": not on your timeline";
        b.disabled = true;
      }
      li.appendChild(b);
      li.appendChild(el("span", "sa-plen", " " + (q.len || 0).toFixed(1) + " s"));
      if (q.text) li.title = q.text;
      ol.appendChild(li);
    });
    card.appendChild(ol);
  }
  if (SA.preview && SA.preview.id === x.id && SA.preview.src) {
    card.appendChild(saPreviewVideo());
  }
  const extras = [];
  if ((x.cutaways || []).length) extras.push(x.cutaways.map((c) => c.name + " at " + fmt(c.t != null ? c.t : c.at - (x.start || 0))).join(" · "));
  if (x.music) extras.push("music: " + x.music.name);
  if ((x.sfx || []).length) extras.push(x.sfx.length + " sound effect" + (x.sfx.length === 1 ? "" : "s") + " (" + x.sfx.map((f) => f.name).join(", ") + ")");
  if (extras.length) {
    const cu = el("div", "sa-cuts");
    cu.appendChild(el("span", "sa-lbl", "Over it: "));
    cu.append(extras.join(" · "));
    cu.title = (x.cutaways || []).map((c) => c.name + (c.why ? ": " + c.why : "")).join("\n");
    card.appendChild(cu);
  }
  const btns = el("div", "sa-btns");
  const pv = el("button", "btn ghost small", SA.preview && SA.preview.id === x.id ? "■ Stop" : "▶ Preview");
  pv.title = "Play its lines in order (the made Short adds the cutaways, captions and crop)";
  pv.onclick = () => saPreview(x);
  btns.appendChild(pv);
  btns.appendChild(el("div", "spacer"));
  const thumbing = !earlier && jobs.find((j) => j.kind === "thumb" && j.args_short === x.id && saActive(j));
  if (!earlier) {
    const has = x.thumbs && x.thumbs.list && x.thumbs.list.length;
    const tb = el("button", "btn ghost small", "Thumbnail");
    tb.disabled = !!thumbing;
    tb.title = has ? "Look for the best frames again (replaces the thumbnails below)"
      : "Finds the best frames inside this Short (your face, sharp, a big moment) and puts its hook on them, 1080 × 1920";
    tb.onclick = () => saThumbs(x);
    btns.appendChild(tb);
  }
  const making = jobs.find((j) => j.kind === "short" && j.args_short === x.id && saActive(j));
  const mk = el("button", "btn accent small", (x.made || []).length ? "Make again" : "Make this Short");
  mk.disabled = !!making;
  mk.title = "Render it vertical (9:16) with captions, into Versions";
  mk.onclick = () => saMake(x);
  btns.appendChild(mk);
  card.appendChild(btns);
  if (making) card.appendChild(saBar(making));
  const tbox = earlier ? null : saThumbBox(x, thumbing);
  if (tbox) card.appendChild(tbox);
  for (const f of x.made || []) {
    const r = (S.renders || []).find((v) => v.file === f);
    if (!r) continue;                                   // deleted from renders/ since
    const m = el("div", "sa-made");
    m.appendChild(el("span", null, "✓ " + f.split("/").pop()));
    const w = el("button", "mini", "Watch");
    w.onclick = () => setMode("render", f);
    const sh = el("button", "mini", "Show");
    sh.title = "Show in folder";
    sh.onclick = () => reveal(f);
    m.append(w, sh);
    card.appendChild(m);
  }
  return card;
}
