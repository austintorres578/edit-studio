/* Edit Studio: the live log window (/log). Polls the server's activity feed every second and shows it as it happens:
   what Alex does in the app, what the server does, background jobs with their progress, and Claude Code's changes. */
"use strict";

const $ = (s) => document.querySelector(s);
const L = { boot: null, last: 0, events: [], paused: false, follow: true, unseen: 0, src: new Set(["app", "server", "job", "claude"]),
  detail: false, problems: false, query: "", clearedAt: 0, offline: false };
const MAX = 4000;
const SOURCE_NAMES = { app: "App", server: "Server", job: "Job", claude: "Claude" };

const two = (n) => String(n).padStart(2, "0");
const clock = (t) => { const d = new Date(t * 1000); return two(d.getHours()) + ":" + two(d.getMinutes()) + ":" + two(d.getSeconds()); };

function visible(e) {
  if (e.seq <= L.clearedAt) return false;
  if (!L.src.has(e.source)) return false;
  if (L.problems && e.level !== "warn" && e.level !== "error") return false;
  if (!L.detail && e.level === "debug") return false;
  if (L.query) {
    const hay = (e.msg + " " + (e.detail || "") + " " + e.cat + " " + e.source).toLowerCase();
    if (!L.query.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

function rowFor(e) {
  const r = document.createElement("div");
  r.className = "row " + e.level + (e.source === "claude" ? " claude" : "") + (e.old ? " old" : "") + (e.detail ? " has" : "");
  r.dataset.src = e.source;
  const t = document.createElement("span"); t.className = "t"; t.textContent = clock(e.t);
  t.title = new Date(e.t * 1000).toLocaleString();
  const s = document.createElement("span"); s.className = "s"; s.textContent = SOURCE_NAMES[e.source] || e.source;
  const m = document.createElement("span"); m.className = "m";
  const c = document.createElement("span"); c.className = "cat"; c.textContent = e.cat;
  m.append(c, document.createTextNode(e.msg));
  if (e.detail) { const more = document.createElement("span"); more.className = "more"; more.textContent = "▸ details"; m.appendChild(more); }
  r.append(t, s, m);
  if (e.detail) {
    r.onclick = () => {
      const open = r.querySelector(".d");
      if (open) { open.remove(); r.querySelector(".more").textContent = "▸ details"; return; }
      const d = document.createElement("div"); d.className = "d"; d.textContent = e.detail;
      r.appendChild(d);
      r.querySelector(".more").textContent = "▾ details";
    };
  }
  return r;
}

function render() {
  const list = $("#list");
  list.innerHTML = "";
  const shown = L.events.filter(visible);
  if (!shown.length) {
    const msg = L.events.length ? "Nothing matches the filters." : "Nothing yet: use the app and it shows up here as it happens.";
    list.innerHTML = '<div class="empty"></div>';
    list.firstChild.textContent = msg;
    return;
  }
  const frag = document.createDocumentFragment();
  let wasOld = shown[0].old;
  if (wasOld) frag.appendChild(divider("Earlier (before this start)"));
  for (const e of shown) {
    if (wasOld && !e.old) { frag.appendChild(divider("This session")); wasOld = false; }
    frag.appendChild(rowFor(e));
  }
  list.appendChild(frag);
  toBottom();
}
function divider(text) { const d = document.createElement("div"); d.className = "divider"; d.textContent = text; return d; }

function append(evs) {
  const list = $("#list");
  if (list.querySelector(".empty")) return render();
  const near = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  let added = 0;
  for (const e of evs) {
    if (!visible(e)) continue;
    list.appendChild(rowFor(e));
    added++;
  }
  while (list.children.length > MAX) list.removeChild(list.firstChild);
  if (!added) return;
  if (!L.paused && (near || L.follow)) toBottom();
  else { L.unseen += added; $("#newpill").textContent = L.unseen + " new line" + (L.unseen === 1 ? "" : "s") + " ↓"; $("#newpill").classList.remove("hidden"); }
}
function toBottom() {
  const list = $("#list");
  list.scrollTop = list.scrollHeight;
  L.unseen = 0;
  $("#newpill").classList.add("hidden");
}

function renderJobs(jobs) {
  const box = $("#jobs");
  box.innerHTML = "";
  for (const j of jobs) {
    const row = document.createElement("div"); row.className = "job";
    const what = document.createElement("div"); what.className = "what"; what.textContent = j.label;
    if (j.message || j.status === "queued") { const s = document.createElement("small"); s.textContent = j.status === "queued" ? "waiting" : j.message; what.appendChild(s); }
    const bar = document.createElement("div"); bar.className = "bar";
    const i = document.createElement("i"); i.style.width = Math.round((j.progress || 0) * 100) + "%"; bar.appendChild(i);
    const pct = document.createElement("div"); pct.className = "pct"; pct.textContent = Math.round((j.progress || 0) * 100) + "%";
    row.append(what, bar, pct);
    box.appendChild(row);
  }
}

async function poll() {
  let j;
  try {
    const res = await fetch("/api/activity?after=" + L.last + "&boot=" + (L.boot || ""), { cache: "no-store" });
    j = await res.json();
  } catch {
    if (!L.offline) { L.offline = true; setLive(); }
    return setTimeout(poll, 2000);
  }
  if (L.offline) { L.offline = false; setLive(); }
  if (j.boot !== L.boot) {                                     // first load, or the server restarted: start over
    L.boot = j.boot;
    L.events = j.events;
    L.clearedAt = 0;
    render();
  } else if (j.events.length) {
    L.events.push(...j.events);
    if (L.events.length > MAX) L.events.splice(0, L.events.length - MAX);
    append(j.events);
  }
  L.last = j.last;
  L.file = j.file;
  renderJobs(j.jobs || []);
  $("#meta").textContent = (j.project ? "Project: " + j.project : "No project open") + " · server started " + j.server.started;
  document.title = (j.jobs && j.jobs.length ? "(" + j.jobs.length + " running) " : "") + "Edit Studio log";
  setTimeout(poll, 1000);
}
function setLive() {
  const l = $("#live");
  l.className = "live" + (L.offline ? " off" : L.paused ? " paused" : "");
  l.textContent = L.offline ? "Edit Studio isn't running (retrying)" : L.paused ? "Paused" : "Live";
}

/* ---------- the toolbar ---------- */
document.querySelectorAll(".chip[data-src]").forEach((b) => (b.onclick = () => {
  const s = b.dataset.src;
  if (L.src.has(s)) L.src.delete(s); else L.src.add(s);
  b.classList.toggle("on", L.src.has(s));
  render();
}));
$("#detail").onclick = () => { L.detail = !L.detail; $("#detail").classList.toggle("on", L.detail); render(); };
$("#errorsOnly").onclick = () => { L.problems = !L.problems; $("#errorsOnly").classList.toggle("on", L.problems); render(); };
$("#search").oninput = () => { L.query = $("#search").value.trim().toLowerCase(); render(); };
$("#pause").onclick = () => {
  L.paused = !L.paused;
  $("#pause").textContent = L.paused ? "Follow" : "Pause";
  setLive();
  if (!L.paused) toBottom();
};
$("#clear").onclick = () => { L.clearedAt = L.last; render(); };
$("#copy").onclick = () => {
  const text = L.events.filter(visible).map((e) => new Date(e.t * 1000).toLocaleTimeString() + "  " + (SOURCE_NAMES[e.source] || e.source) +
    "  [" + e.cat + "] " + e.msg + (e.detail ? "\n      " + e.detail.replace(/\n/g, "\n      ") : "")).join("\n");
  navigator.clipboard.writeText(text).then(() => { const b = $("#copy"); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); });
};
$("#file").onclick = () => fetch("/api/reveal-activity", { method: "POST" });
$("#newpill").onclick = () => { L.follow = true; toBottom(); };
$("#list").addEventListener("scroll", () => {
  const list = $("#list");
  L.follow = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  if (L.follow) { L.unseen = 0; $("#newpill").classList.add("hidden"); }
});
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "f") { e.preventDefault(); $("#search").focus(); }
  if (e.key === "Escape" && document.activeElement === $("#search")) { $("#search").value = ""; L.query = ""; render(); }
});

poll();
