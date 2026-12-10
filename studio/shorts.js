/* The Shorts tab (Short analyzer): goes through the video and suggests the best moments for vertical Shorts, then
   makes one. Finding them: POST /api/shorts-find (studio_server.py shorts_find: Claude picks whole sentences, or a quick
   guess), kept in the project's shorts.json. Making one: POST /api/short-make (short_make: that stretch as a little
   timeline of its own, cutaways from the same video, captions, cropped to 9:16) renders into renders/, so it is also
   under Versions. Everything here is prefixed sa / SA (the app's scripts share one scope). */
const SA = { doc: null, loaded: false, sig: "", seen: null, preview: null, timer: 0, error: "" };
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
const saJobs = () => (S.jobs || []).filter((j) => j.kind === "shorts" || j.kind === "short");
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
  const mine = (jobs || []).filter((j) => j.kind === "shorts" || j.kind === "short");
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
    }
  }
  const sig = mine.map((j) => j.id + j.status + Math.round((j.progress || 0) * 50) + (j.message || "")).join("|");
  if (sig !== SA.sig) {
    SA.sig = sig;
    if (saVisible()) renderShorts();
  }
}

/* ---------- preview on the player: plays the Short's stretch of the timeline, stops at its end ---------- */
function saPreview(x) {
  if (SA.preview && SA.preview.id === x.id) return saStopPreview(true);
  if (S.mode !== "edit") setMode("edit");
  saStopPreview(false);
  SA.preview = { id: x.id, start: x.start, end: x.end };
  seek(x.start);
  play();
  SA.timer = setInterval(() => {
    if (!SA.preview) return;
    if (S.mode !== "edit" || now() >= SA.preview.end - 0.02) saStopPreview(true);
    else if (!isPlaying()) { SA.preview = null; clearInterval(SA.timer); renderShorts(); }
  }, 80);
  renderShorts();
}
function saStopPreview(doPause) {
  clearInterval(SA.timer);
  if (SA.preview && doPause && isPlaying()) pause();
  SA.preview = null;
  if (doPause) renderShorts();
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
  head.appendChild(el("p", "sa-intro", "Goes through your video and picks the moments that would make the best vertical Shorts: " +
    "a hook in the first seconds, one complete thought, a payoff. Make this Short turns one into a 9:16 video with captions, " +
    "using only what's in this video."));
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
  if (d.stale) box.appendChild(el("p", "ins-note", "The timeline changed since these were found, so their times may have moved: Preview to check, or Find again."));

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
  const span = el("button", "sa-span linklike", fmt(x.start) + " – " + fmt(x.end) + " · " + (x.len || x.end - x.start).toFixed(1) + " s");
  span.title = "Go there on the timeline";
  span.onclick = () => { if (S.mode !== "edit") setMode("edit"); pause(); seek(x.start); };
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
  if ((x.cutaways || []).length) {
    const cu = el("div", "sa-cuts");
    cu.appendChild(el("span", "sa-lbl", "Cutaways from this video: "));
    cu.append(x.cutaways.map((c) => c.name + " at " + fmt(c.at)).join(" · "));
    cu.title = x.cutaways.map((c) => c.name + (c.why ? ": " + c.why : "")).join("\n");
    card.appendChild(cu);
  }
  const btns = el("div", "sa-btns");
  const pv = el("button", "btn ghost small", SA.preview && SA.preview.id === x.id ? "■ Stop" : "▶ Preview");
  pv.title = "Play this stretch of your timeline";
  pv.onclick = () => saPreview(x);
  btns.appendChild(pv);
  btns.appendChild(el("div", "spacer"));
  const making = jobs.find((j) => j.kind === "short" && j.args_short === x.id && saActive(j));
  const mk = el("button", "btn accent small", (x.made || []).length ? "Make again" : "Make this Short");
  mk.disabled = !!making;
  mk.title = "Render it vertical (9:16) with captions, into Versions";
  mk.onclick = () => saMake(x);
  btns.appendChild(mk);
  card.appendChild(btns);
  if (making) card.appendChild(saBar(making));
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
