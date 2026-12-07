const $ = (id) => document.getElementById(id);

const state = { info: null, kind: "video", job: null, poll: null };

// ---------- helpers ----------
function fmtTime(s) {
  if (s == null) return "";
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}
function fmtBytes(b) {
  if (b == null) return "";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i > 1 ? 1 : 0)} ${u[i]}`;
}
function fmtViews(n) {
  if (n == null) return "";
  return new Intl.NumberFormat("en", { notation: "compact" }).format(n) + " views";
}
function fmtDate(d) {
  if (!d || d.length !== 8) return "";
  return new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
function show(el, on = true) { el.hidden = !on; }
function setError(el, text) { el.textContent = text || ""; show(el, !!text); }
function busy(btn, on, label) {
  btn.disabled = on;
  if (on) { btn.dataset.label = btn.textContent; btn.innerHTML = `<span class="spinner"></span>${label}`; }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
}
async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: "The server didn't answer properly." }));
  if (!res.ok || data.error) throw new Error(data.error || `Error ${res.status}`);
  return data;
}
const isAudio = (name) => /\.(mp3|m4a|opus|ogg|wav|aac)$/i.test(name);
const fileUrl = (name, dl) => `/files/${encodeURIComponent(name)}${dl ? "?dl=1" : ""}`;

// ---------- 1. fetch video info ----------
$("urlForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = $("url").value.trim();
  if (!url) return;
  setError($("urlError"), "");
  busy($("fetchBtn"), true, "Looking…");
  try {
    const info = await api(`/api/info?url=${encodeURIComponent(url)}`);
    renderInfo(info);
  } catch (err) {
    setError($("urlError"), err.message);
    show($("videoCard"), false);
  } finally {
    busy($("fetchBtn"), false);
  }
});

$("url").addEventListener("paste", () => setTimeout(() => {
  if (/^https?:\/\//i.test($("url").value.trim())) $("urlForm").requestSubmit();
}, 0));

$("pasteBtn").addEventListener("click", async () => {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (!text) return;
    $("url").value = text;
    $("urlForm").requestSubmit();
  } catch {
    $("url").focus();
    setError($("urlError"), "Couldn't read the clipboard here. Press Ctrl+V in the box instead.");
  }
});

function renderInfo(info) {
  state.info = info;
  $("thumb").src = info.thumbnail || "";
  $("title").textContent = info.title || "Untitled";
  $("channel").textContent = [info.channel, fmtViews(info.views), fmtDate(info.upload_date)].filter(Boolean).join(" · ");
  $("duration").textContent = info.is_live ? "LIVE" : fmtTime(info.duration);
  show($("duration"), info.is_live || !!info.duration);

  const q = $("quality");
  q.innerHTML = "";
  const top = info.heights[0];
  q.add(new Option(top ? `Best available (${label(top)})` : "Best available", "best"));
  const steps = [2160, 1440, 1080, 720, 480, 360];
  steps.filter((h) => info.heights.some((x) => x >= h) && h !== top && h < (top || 0))
    .forEach((h) => q.add(new Option(label(h), h)));

  resetDownload();
  $("end").placeholder = info.duration ? `End ${fmtTime(info.duration)}` : "End (blank = to the end)";
  show($("videoCard"));
  $("videoCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function label(h) {
  return { 2160: "4K (2160p)", 1440: "1440p", 1080: "1080p HD", 720: "720p", 480: "480p", 360: "360p" }[h] || `${h}p`;
}

// ---------- 2. options ----------
$("kindSeg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-kind]");
  if (!b) return;
  state.kind = b.dataset.kind;
  $("kindSeg").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  show($("qualityField"), state.kind === "video");
});
$("clipToggle").addEventListener("change", (e) => {
  show($("clipFields"), e.target.checked);
  if (e.target.checked) $("start").focus();
});

// ---------- 3. download ----------
$("downloadBtn").addEventListener("click", async () => {
  if (!state.info) return;
  const clip = $("clipToggle").checked;
  const body = {
    url: state.info.url, title: state.info.title, kind: state.kind, quality: $("quality").value,
    start: clip ? $("start").value : "", end: clip ? $("end").value : "",
  };
  setError($("dlError"), "");
  show($("done"), false);
  busy($("downloadBtn"), true, "Downloading…");
  try {
    state.job = await api("/api/download", body);
    show($("progress"));
    updateProgress(state.job);
    state.poll = setInterval(pollJob, 500);
  } catch (err) {
    setError($("dlError"), err.message);
    busy($("downloadBtn"), false);
  }
});

async function pollJob() {
  try {
    const job = await api(`/api/job?id=${state.job.id}`);
    state.job = job;
    updateProgress(job);
    if (["done", "error", "cancelled"].includes(job.state)) finish(job);
  } catch (err) {
    finish({ state: "error", error: "Lost touch with the server: " + err.message });
  }
}

function updateProgress(job) {
  const bar = $("fill").parentElement;
  const known = job.percent != null;
  bar.classList.toggle("indeterminate", !known);
  $("fill").style.width = known ? `${Math.min(100, job.percent).toFixed(1)}%` : "";

  let text = "Starting…";
  if (job.state === "downloading" && known) {
    const part = state.kind === "video" && job.part > 1 ? " (audio)" : "";
    const bits = [`${job.percent.toFixed(0)}%${part}`];
    if (job.total) bits.push(`${fmtBytes(job.downloaded)} of ${fmtBytes(job.total)}`);
    if (job.speed) bits.push(`${fmtBytes(job.speed)}/s`);
    if (job.eta != null && job.percent < 100) bits.push(`${fmtTime(job.eta)} left`);
    if (job.percent >= 100) bits.push("finishing up…");
    text = bits.join(" · ");
  } else if (job.state === "downloading") {
    text = "Downloading…";
  }
  $("progressText").textContent = text;
}

function finish(job) {
  clearInterval(state.poll);
  state.poll = null;
  busy($("downloadBtn"), false);
  show($("progress"), false);
  if (job.state === "done") {
    showDone(job.file);
    loadFiles();
  } else if (job.state === "error") {
    setError($("dlError"), job.error || "The download failed.");
  }
}

$("cancelBtn").addEventListener("click", () => state.job && api("/api/cancel", { id: state.job.id }).catch(() => {}));

function showDone(name) {
  const p = $("player");
  p.innerHTML = "";
  const media = document.createElement(isAudio(name) ? "audio" : "video");
  media.controls = true;
  media.preload = "metadata";
  media.src = fileUrl(name);
  p.appendChild(media);
  $("doneName").textContent = name;
  $("saveLink").href = fileUrl(name, true);
  $("revealBtn").onclick = () => api("/api/reveal", { name }).catch(() => {});
  show($("done"));
}

function resetDownload() {
  if (state.poll) clearInterval(state.poll);
  state.poll = null;
  busy($("downloadBtn"), false);
  show($("progress"), false);
  show($("done"), false);
  setError($("dlError"), "");
  $("player").innerHTML = "";
}

// ---------- downloaded files ----------
async function loadFiles() {
  try {
    const { files, folder } = await api("/api/files");
    $("folderPath").textContent = folder;
    const list = $("fileList");
    list.innerHTML = "";
    files.forEach((f) => {
      const li = document.createElement("li");
      const ext = f.name.split(".").pop().toUpperCase();
      li.innerHTML = `<span class="ftype ${isAudio(f.name) ? "" : "video"}"></span><span class="fname"></span>
        <span class="fsize"></span><button class="ghost small" data-act="play">Play</button>
        <button class="ghost small" data-act="reveal">Show</button>`;
      li.querySelector(".ftype").textContent = ext;
      li.querySelector(".fname").textContent = f.name;
      li.querySelector(".fname").title = f.name;
      li.querySelector(".fsize").textContent = fmtBytes(f.size);
      li.querySelector('[data-act="play"]').onclick = () => window.open(fileUrl(f.name), "_blank");
      li.querySelector('[data-act="reveal"]').onclick = () => api("/api/reveal", { name: f.name }).catch(() => {});
      list.appendChild(li);
    });
    show($("noFiles"), files.length === 0);
  } catch { /* server stopped */ }
}

$("folderBtn").addEventListener("click", () => api("/api/reveal", {}).catch(() => {}));

$("quitBtn").addEventListener("click", async () => {
  if (!confirm("Stop the YT Extractor server? Start it again from its shortcut.")) return;
  await api("/api/quit", {}).catch(() => {});
  document.body.innerHTML = `<main style="text-align:center;padding-top:120px"><h1>Server stopped</h1>
    <p class="muted">Start YT Extractor again to use it. You can close this tab.</p></main>`;
});

loadFiles();
$("url").focus();
