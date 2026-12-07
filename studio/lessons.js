/* Edit Studio: Lessons (the Styles tab's second view). A lesson is what a tutorial video teaches: the server transcribes
   it and takes frames from the whole video (studio_server.py lesson_job), Claude Code studies both and writes the
   rules (lesson.json) and LESSON.md, and a project can follow a lesson (Claude edits by its rules) or be checked
   against it (a scorecard, and a request for each rule the video misses). Tutorial footage is only studied. */
"use strict";

const LS = { list: [], open: null, loaded: false, jobsKey: "", view: "styles", claude: [], claudeKey: "", uploading: null };
const lessonById = (id) => LS.list.find((l) => l.id === id) || null;
const lessonPost = (url, body) => fetch(url, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
const mss = (t) => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const lessonUrl = (l, rel) => "/l/" + encodeURIComponent(l.id) + "/" + rel.split("/").map(encodeURIComponent).join("/");

function setStyView(v) {
  LS.view = v;
  $$("#styMode button").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  $("#stylesPanel").classList.toggle("hidden", v !== "styles");
  $("#lessonsPanel").classList.toggle("hidden", v !== "lessons");
  if (v === "lessons") loadLessons(); else loadStyles();
}

async function loadLessons() {
  try {
    const j = await (await fetch("/api/lessons", { cache: "no-store" })).json();
    if (j.error) return;
    LS.list = j.lessons || [];
    LS.loaded = true;
  } catch {
    return;
  }
  if (!lessonById(LS.open)) LS.open = LS.list.length ? LS.list[0].id : null;
  renderLessons();
}
// from poll(): refresh while a tutorial is being downloaded or studied, and once more when it finishes
function lessonsPoll(jobs) {
  const key = jobs.map((j) => j.id + j.status + Math.round((j.progress || 0) * 20) + (j.args_video || "")).join(",");
  if (key === LS.jobsKey) return;
  LS.jobsKey = key;
  if (LS.loaded || jobs.length) loadLessons();
}
// Claude's lesson studies, and request runs (a "Check my video" ends in one): reload when one ends
function lessonsClaude(live) {
  const mine = live.filter((r) => r.kind === "lesson" || r.kind === "requests");
  const key = mine.map((r) => r.id + r.status).join(",");
  if (key === LS.claudeKey) return;
  const ended = LS.claude.some((r) => !mine.find((m) => m.id === r.id));
  LS.claude = mine;
  LS.claudeKey = key;
  if (ended && LS.loaded) loadLessons();
  else if (LS.view === "lessons" && LS.loaded) renderLessons();
}

function newLesson() {
  const inp = el("input", "ins-text");
  inp.placeholder = "e.g. Good YouTube Shorts, Hooks that keep people watching";
  inp.style.minHeight = "0";
  const go = async () => {
    const name = inp.value.trim();
    if (!name) return inp.focus();
    const r = await lessonPost("/api/lesson-new", { name });
    if (r.error) return setSaveState("Could not make the lesson: " + r.error, "err");
    closeModal();
    LS.open = r.id;
    await loadLessons();
  };
  inp.onkeydown = (e) => { if (e.key === "Enter") go(); };
  modal("New lesson", [el("p", null, "Name it after what the tutorial teaches. Then add the tutorial video (a file or a YouTube link)."), inp],
    [["Cancel", "ghost"], ["Create", "accent", go]]);
  setTimeout(() => inp.focus(), 30);
}

async function addLessonVideos(files) {
  const l = lessonById(LS.open);
  files = Array.from(files || []).filter((f) => /^video\//.test(f.type) || /\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(f.name));
  if (!l) return setSaveState("Make a lesson first (+ New lesson), then add its tutorial", "err");
  if (!files.length) return setSaveState("Lessons learn from videos: drop an .mp4, .mov, .mkv or .webm", "err");
  showTab("styles");
  if (LS.view !== "lessons") setStyView("lessons");
  for (const f of files) {
    LS.uploading = { name: f.name, p: 0 };
    renderLessons();
    await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/lesson-import?lesson=" + encodeURIComponent(l.id) + "&name=" + encodeURIComponent(f.name));
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { LS.uploading.p = e.loaded / e.total; renderLessons(); } };
      xhr.onload = () => { if (xhr.status !== 200) setSaveState("Could not add " + f.name, "err"); resolve(); };
      xhr.onerror = () => { setSaveState("Server not reachable", "err"); resolve(); };
      xhr.send(f);
    });
  }
  LS.uploading = null;
  appActivity("lesson", "Added " + files.length + " video" + (files.length === 1 ? "" : "s") + " to the lesson " + l.name);
  await loadLessons();
}

function addLessonLink(l) {
  const inp = el("input", "ins-text");
  inp.placeholder = "https://www.youtube.com/watch?v=…";
  inp.style.minHeight = "0";
  const go = async () => {
    const r = await lessonPost("/api/lesson-link", { lesson: l.id, url: inp.value.trim() });
    if (r.error) return setSaveState(r.error, "err");
    closeModal();
    appActivity("lesson", "Downloading a tutorial for " + l.name + ": " + inp.value.trim());
    loadLessons();
  };
  inp.onkeydown = (e) => { if (e.key === "Enter") go(); };
  modal("Add a tutorial from a link", [el("p", null, "Paste a YouTube (or other video) link. Edit Studio downloads it (720p) into the lesson's folder, then studies it."), inp],
    [["Cancel", "ghost"], ["Add", "accent", go]]);
  setTimeout(() => inp.focus(), 30);
}

/* ---------- the panel ---------- */
function renderLessons() {
  const box = $("#lessonsPanel");
  if (!box || LS.view !== "lessons") return;
  box.innerHTML = "";
  const head = el("div", "sty-head");
  const pick = el("select");
  for (const l of LS.list) { const o = el("option", null, l.name); o.value = l.id; pick.appendChild(o); }
  pick.value = LS.open || "";
  pick.onchange = () => { LS.open = pick.value; renderLessons(); };
  const nb = el("button", "btn accent small", "+ New lesson");
  nb.onclick = newLesson;
  if (LS.list.length) head.appendChild(pick);
  head.appendChild(nb);
  box.appendChild(head);
  const l = lessonById(LS.open);
  if (!l) {
    box.appendChild(el("p", "key-hint", "A lesson is what a tutorial teaches. Make one, add the tutorial (a file or a YouTube link), and " +
      "Edit Studio transcribes it and takes frames from it; then Claude turns the advice into rules. Tick a lesson for an edit " +
      "(Claude edits by its rules) or check a video against it. The tutorial is only studied: none of it goes into your edit."));
    return;
  }
  if (S.project && typeof useBox === "function") box.appendChild(useBox("lesson", l));

  // the tutorials
  sect(box, "Tutorial videos");
  const list = el("div", "sty-refs");
  for (const v of l.videos) list.appendChild(lessonVideoRow(l, v));
  if (LS.uploading) list.appendChild(el("div", "sty-ref busy", "Adding " + LS.uploading.name + "… " + Math.round(LS.uploading.p * 100) + "%"));
  if (!l.videos.length && !LS.uploading) list.appendChild(el("p", "key-hint", "Drop the tutorial video here, + Add video, or + Add from a link."));
  box.appendChild(list);
  const row = el("div", "ins-btns");
  const add = el("button", "btn ghost small", "+ Add video");
  const fin = el("input");
  fin.type = "file"; fin.multiple = true; fin.accept = "video/*,.mkv,.mov,.m4v"; fin.hidden = true;
  fin.onchange = () => { addLessonVideos(fin.files); fin.value = ""; };
  add.onclick = () => fin.click();
  const link = el("button", "btn ghost small", "+ Add from a link");
  link.onclick = () => addLessonLink(l);
  const fold = el("button", "btn ghost small", "Open folder");
  fold.onclick = () => lessonPost("/api/lesson-reveal", { lesson: l.id });
  const del = el("button", "btn ghost small sty-del", "Delete lesson");
  del.title = "Delete this lesson: its tutorial copies, transcripts and Claude's rules go to the Recycle Bin";
  del.onclick = () => deleteLesson(l);
  row.append(add, fin, link, fold, del);
  box.appendChild(row);

  // what it teaches
  const rules = (l.doc && l.doc.rules) || [];
  const ready = l.videos.some((v) => v.status === "ready");
  if (ready || rules.length || l.study) {
    sect(box, "What it teaches");
    if (rules.length) box.appendChild(rulesView(l, rules));
    else if (l.study) box.appendChild(studyView(l.study));
    else box.appendChild(el("p", "key-hint", "The tutorial is transcribed and its frames are taken. Claude reads all of it (what's said and " +
      "what's shown on screen) and writes the rules it teaches, each with why, and how Edit Studio does it."));
    const busy = LS.claude.find((r) => r.kind === "lesson" && r.project === l.id);
    const study = el("button", "btn ghost small", busy ? (busy.status === "running" ? "Claude is studying it…" : "Claude: waiting…") :
      rules.length || l.study ? "Ask Claude to study it again" : "Ask Claude to study it");
    study.disabled = !!busy || !ready;
    if (busy && busy.now) study.title = busy.now;
    study.onclick = () => askClaudeLesson(l);
    const btns = el("div", "ins-btns");
    btns.appendChild(study);
    if (l.study && rules.length) {
      const read = el("button", "btn ghost small", "Read the write-up");
      read.onclick = () => modal(l.name, [studyView(l.study)], [["Close", "accent"]]);
      btns.appendChild(read);
    }
    box.appendChild(btns);
  }

  if (S.project && (rules.length || l.study)) usePanel(box, l, rules);
}

function lessonVideoRow(l, v) {
  const row = el("div", "sty-ref" + (v.status === "ready" ? "" : " busy"));
  const top = el("div", "sty-ref-top");
  top.appendChild(el("b", null, v.url ? "Link: " + v.name : v.name));
  const m = v.meta;
  const stat = v.status === "ready" && m ? mss(m.duration || 0) + " · " + (m.words || 0) + " words" + (m.sheets && m.sheets.files.length ? " · " + m.sheets.files.length + " frame sheets" : "")
    : v.status === "error" ? "couldn't study it: " + v.message
      : v.status === "stopped" ? "stopped: click Study again to finish it"
        : v.status === "new" || v.status === "queued" ? "waiting" : (v.message || "studying") + "… " + Math.round((v.progress || 0) * 100) + "%";
  top.appendChild(el("span", "sty-stat" + (v.status === "error" ? " err" : ""), stat));
  row.appendChild(top);
  const b = el("div", "ins-btns");
  const mk = (label, title, fn) => { const x = el("button", "mini", label); x.title = title; x.onclick = fn; b.appendChild(x); };
  if (v.file) mk("Watch", "Play the tutorial", () => watchLesson(l, v, 0));
  if (m && m.words) mk("Transcript", "Everything said, with times", async () => {
    const t = await (await fetch(lessonUrl(l, "analysis/" + v.name + "/transcript.txt"), { cache: "no-store" })).text();
    const pre = el("div", "ls-transcript");
    pre.textContent = t;
    modal(v.name + ": what's said", [pre], [["Close", "accent"]]);
  });
  if (m && m.sheets && m.sheets.files.length) mk("Frames", "Frames from the whole video, every " + m.sheets.every + " s", () => {
    const wrap = el("div", "sty-sheets");
    m.sheets.files.forEach((f) => { const i = el("img", "sty-sheet"); i.src = lessonUrl(l, "analysis/" + v.name + "/" + f); wrap.appendChild(i); });
    modal(v.name + ": a frame every " + m.sheets.every + " s", [wrap], [["Close", "accent"]]);
  });
  if ((v.status === "running" || v.status === "queued") && v.job) mk("Stop", "Stop studying this video", async (e) => {
    e.currentTarget.disabled = true;
    await lessonPost("/api/job-stop", { id: v.job });
    loadLessons();
  });
  if (v.file && (v.status === "error" || v.status === "ready" || v.status === "stopped")) mk("Study again", "Transcribe it and take its frames again", async () => {
    const r = await lessonPost("/api/lesson-analyze", { lesson: l.id, video: v.file.split("/").pop() });
    if (r.error) setSaveState(r.error, "err");
    loadLessons();
  });
  if (v.file) mk("Remove", "Take it out of this lesson (deletes the copy in the lesson's folder)", () => {
    modal("Remove " + v.name + "?", [el("p", null, "The copy in this lesson's folder, its transcript and frames are deleted. The original file isn't touched, and the rules Claude already wrote stay.")],
      [["Cancel", "ghost"], ["Remove", "accent", async () => {
        closeModal();
        await lessonPost("/api/lesson-remove-video", { lesson: l.id, video: v.file.split("/").pop() });
        loadLessons();
      }]]);
  });
  row.appendChild(b);
  return row;
}

function watchLesson(l, v, t) {
  const vid = el("video");
  vid.src = lessonUrl(l, v.file);
  vid.controls = true; vid.autoplay = true; vid.className = "sty-video";
  vid.addEventListener("loadedmetadata", () => { if (t) vid.currentTime = t; }, { once: true });
  pause();
  modal(v.name, [vid], [["Close", "accent", () => { vid.pause(); closeModal(); }]]);
}

// the rules, by topic: each with why, how Edit Studio does it (hover), and where in the tutorial it's taught
function rulesView(l, rules) {
  const wrap = el("div", "ls-rules");
  if (l.doc.summary) wrap.appendChild(el("p", "ls-summary", l.doc.summary));
  const topics = [];
  for (const r of rules) { const t = r.topic || "Rules"; if (!topics.includes(t)) topics.push(t); }
  const first = l.videos.find((v) => v.status === "ready" && v.file);
  for (const t of topics) {
    wrap.appendChild(el("div", "sty-h", t));
    const ul = el("ul", "ls-list");
    for (const r of rules.filter((x) => (x.topic || "Rules") === t)) {
      const li = el("li", "ls-rule" + (r.kind === "advice" ? " advice" : ""));
      li.appendChild(el("div", "ls-text", r.rule));
      if (r.why) li.appendChild(el("div", "ls-why", r.why));
      const meta = el("div", "ls-meta");
      if (r.kind === "advice") meta.appendChild(el("span", "ls-badge", "Advice for you"));
      if (r.how) { const h = el("span", "ls-how", "How in Edit Studio"); h.title = r.how; meta.appendChild(h); }
      for (const at of (r.at || []).slice(0, 3)) {
        const a = el("button", "linklike ls-at", mss(at));
        a.title = "Watch the tutorial where it says this";
        a.disabled = !first;
        a.onclick = () => watchLesson(l, first, Math.max(0, at - 1));
        meta.appendChild(a);
      }
      if (meta.childNodes.length) li.appendChild(meta);
      ul.appendChild(li);
    }
    wrap.appendChild(ul);
  }
  return wrap;
}

/* ---------- using it in the open project ---------- */
function usePanel(box, l, rules) {
  sect(box, "Check " + S.project.name + " against it");
  const checking = S.doc.notes.find((n) => n.lesson_check === l.id && n.status !== "done");
  const go = el("button", "btn accent small", checking ? "Check waiting for Claude…" : l.check ? "Check my video again" : "Check my video against it");
  go.title = "Claude goes through this video rule by rule, gives it a score, and adds a request for each rule it misses (you pick which to do)";
  go.disabled = !!checking || !rules.length;
  go.onclick = () => checkAgainstLesson(l);
  box.appendChild(go);
  if (!rules.length) box.appendChild(el("p", "key-hint", "Study it again to get the rules list: the check goes through it rule by rule."));
  if (l.check) box.appendChild(scorecard(l, rules));
}

function checkAgainstLesson(l) {
  if (!S.doc) return;
  const maxId = S.doc.notes.reduce((mx, n) => Math.max(mx, parseInt(String(n.id).replace(/\D/g, "")) || 0), 0);
  S.doc.notes.push({ id: "r" + (maxId + 1), on: "edit", from: 0, to: null, anchor: null, tags: ["Lesson"], about: null,
    text: "Check this video against the lesson \"" + l.name + "\" (" + l.folder + "\\lesson.json): score it rule by rule into " +
      "lesson-checks.json and add a request for each rule it misses, without making those changes. Follow CLAUDE.md (Lessons, " +
      "Check a project against a lesson).",
    status: "open", created: new Date().toISOString(), media: [], links: [], lesson_check: l.id });
  if (S.doc.status === "approved") S.doc.status = "draft";
  notesChanged();
  appActivity("lesson", "Asked Claude to check this video against the lesson " + l.name);
  renderLessons();
  sendToClaude();
}

function scorecard(l, rules) {
  const c = l.check;
  const wrap = el("div", "ls-score");
  const when = c.checked ? new Date(c.checked).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
  wrap.appendChild(el("div", "ls-score-head", (c.score || "") + (when ? "  ·  checked " + when : "")));
  const icon = { pass: "✓", fail: "✗", na: "–", advice: "i" };
  const ul = el("ul", "ls-list");
  for (const x of c.rules || []) {
    const rule = rules.find((r) => r.id === x.id);
    const li = el("li", "ls-check " + (x.status || ""));
    li.appendChild(el("span", "ls-icon", icon[x.status] || "?"));
    const body = el("div");
    body.appendChild(el("div", "ls-text", rule ? rule.rule : x.id));
    if (x.note) body.appendChild(el("div", "ls-why", x.note));
    const req = x.request && S.doc.notes.find((n) => n.id === x.request);
    if (req) {
      const a = el("button", "linklike", req.status === "done" ? "Request done ✓" : "Open its request");
      a.onclick = () => { showTab("notes"); if (typeof flashNote === "function") flashNote(req.id); };
      body.appendChild(a);
    }
    li.appendChild(body);
    ul.appendChild(li);
  }
  wrap.appendChild(ul);
  const open = (c.rules || []).filter((x) => x.request && S.doc.notes.find((n) => n.id === x.request && n.status !== "done"));
  if (open.length) {
    const ask = el("button", "btn ghost small", "Ask Claude to fix all " + open.length);
    ask.title = "Sends the open requests from this check (and any others you have) to Claude";
    ask.onclick = () => { showTab("notes"); sendToClaude(); };
    wrap.appendChild(ask);
  }
  return wrap;
}

async function askClaudeLesson(l) {
  const sentence = "Edit Studio lesson \"" + l.name + "\" (" + l.folder + "): study its tutorial videos and write LESSON.md and the rules in " +
    "lesson.json, following " + (S.project ? S.project.studio + "\\" : "") + "CLAUDE.md (Lessons).";
  startClaude({ kind: "lesson", lesson: l.id }, sentence, "Claude is studying " + l.name + " (follow it in the Live log)");
}

function deleteLesson(l) {
  const n = l.videos.filter((v) => v.file).length;
  modal("Delete " + l.name + "?", [el("p", null, "Its " + (n ? n + " tutorial video" + (n === 1 ? "" : "s") + " (the copies in the lesson's folder), " : "") +
    "transcripts, frames and Claude's rules go to the Recycle Bin, where you can restore them. Your original videos stay as they are.")],
  [["Cancel", "ghost"], ["Delete", "accent", async () => {
    closeModal();
    const r = await lessonPost("/api/lesson-delete", { lesson: l.id });
    if (r.error) return setSaveState("Could not delete the lesson: " + r.error, "err");
    LS.open = null;
    await loadLessons();
    setSaveState("Deleted " + l.name + " (it's in the Recycle Bin)", "ok");
  }]]);
}

document.addEventListener("DOMContentLoaded", () => {
  $$("#styMode button").forEach((b) => { b.onclick = () => setStyView(b.dataset.view); });
});
