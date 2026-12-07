/* Edit Studio: problems. Every error the app sees (a failed request, a script error, a red message) goes into
   studio-errors.log through the server; "Copy error report" gathers it all into one text to paste to Claude Code.
   It also notices when the server is older than the code on disk (Edit Studio was updated while it was open) and
   offers to restart it. */
"use strict";

const DIAG = { errors: [], opened: new Date().toLocaleString(), lastAction: "", version: null, stale: false };
const _fetch = window.fetch.bind(window);

function logProblem(kind, message, detail) {
  const e = { t: new Date().toLocaleTimeString(), kind, message: String(message || "").slice(0, 600), detail: detail ? String(detail).slice(0, 3000) : "" };
  DIAG.errors.push(e);
  if (DIAG.errors.length > 60) DIAG.errors.shift();
  _fetch("/api/client-log", { method: "POST", body: JSON.stringify(e) }).catch(() => {});
}

// what Alex last clicked, so a report says what he was doing
addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("button, [role=button], .clip, .item");
  if (!b) return;
  const label = (b.getAttribute("title") || b.textContent || b.id || b.className || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (label) DIAG.lastAction = "clicked “" + label + "”";
}, true);

addEventListener("error", (e) => {
  if (!e.message) return;                                   // a missing image or video: the request log has it
  logProblem("script", e.message, (e.filename || "").split("/").pop() + ":" + e.lineno + ":" + e.colno + (e.error && e.error.stack ? "\n" + e.error.stack : ""));
});
addEventListener("unhandledrejection", (e) => {
  const r = e.reason || {};
  logProblem("script", "unhandled: " + (r.message || r), r.stack || "");
});

// failed requests (what made "Could not close the project: Not Found")
window.fetch = async function (input, init) {
  const url = typeof input === "string" ? input : input.url;
  const method = ((init && init.method) || "GET").toUpperCase();
  try {
    const r = await _fetch(input, init);
    // 409 is "no project open" while the project list is up: expected, not a problem
    if (!r.ok && r.status !== 409) {
      let body = "";
      try { body = (await r.clone().text()).slice(0, 400); } catch {}
      logProblem("request", method + " " + url + " → " + r.status + " " + r.statusText, body);
      if (r.status === 404 && url.startsWith("/api/")) checkVersion(true);
    }
    return r;
  } catch (err) {
    if (!url.startsWith("/api/state")) logProblem("network", method + " " + url + " failed: " + err.message);
    throw err;
  }
};

// red messages in the top bar are problems too; clicking one opens the report
const _setSaveState = setSaveState;
setSaveState = function (text, cls) {
  _setSaveState(text, cls);
  const s = $("#saveState");
  if (cls === "err") {
    if (text !== "Server not reachable") logProblem("message", text);
    s.title = "Click for an error report to give Claude";
    s.style.cursor = "pointer";
  } else {
    s.title = "";
    s.style.cursor = "";
  }
};

async function errorReport() {
  const box = el("textarea", "ins-text report-text");
  box.readOnly = true;
  box.value = "Gathering…";
  const reveal = el("button", "btn ghost small", "Show log file");
  reveal.onclick = () => _fetch("/api/reveal-log", { method: "POST" });
  modal("Error report", [
    el("p", null, "Copy this and paste it to Claude Code with a line about what you were doing. It has the app's errors, the server's log and versions: no video or personal files."),
    box, reveal],
  [["Close", "ghost"], ["Copy", "accent", () => {
    navigator.clipboard.writeText(box.value).then(() => { closeModal(); _setSaveState("Report copied: paste it to Claude Code", "ok"); });
  }]]);
  const client = { browser: navigator.userAgent, page: location.href, open: DIAG.opened, action: DIAG.lastAction, errors: DIAG.errors };
  try {
    const r = await (await _fetch("/api/report", { method: "POST", body: JSON.stringify(client) })).json();
    box.value = r.report;
  } catch {
    // the server is too old for reports, or not running: what the app knows
    box.value = ["Edit Studio problem report (app side only: the server did not answer /api/report)", "",
      "App: " + client.browser, "Open since: " + client.open, "What Alex was doing: " + (client.action || "?"),
      DIAG.stale ? "The server is OUT OF DATE (it started before the last update): close Edit Studio and open it again." : "", "",
      "App errors this session (" + DIAG.errors.length + "):"]
      .concat(DIAG.errors.map((e) => "  " + e.t + "  [" + e.kind + "] " + e.message + (e.detail ? "\n      " + e.detail.replace(/\n/g, "\n      ") : "")))
      .join("\n");
  }
  box.style.height = "300px";
}

/* ---------- an out-of-date server ---------- */
async function checkVersion(fromError) {
  let v = null;
  try {
    const r = await _fetch("/api/version", { cache: "no-store" });
    v = r.ok ? await r.json() : { old: true };
  } catch { return; }
  DIAG.version = v;
  const stale = v.old || v.code !== v.current;
  if (!stale || DIAG.stale) return;
  DIAG.stale = true;
  const msg = el("span", null, v.old
    ? "Edit Studio was updated while it was open, so some things won't work. Close Edit Studio and open it again to finish updating."
    : "Edit Studio was updated while it was open. Restart it to finish updating (your work is saved).");
  const nodes = [msg];
  if (!v.old) {
    const b = el("button", "btn accent small", "Restart now");
    b.onclick = () => restartServer(b);
    nodes.push(b);
  }
  banner(nodes);
  if (fromError) logProblem("update", "the server is older than the code on disk" + (v.old ? " (no /api/version)" : ""));
}
async function restartServer(btn) {
  btn.disabled = true;
  btn.textContent = "Restarting…";
  if (S.editDirty) await saveEdit();
  if (S.dirty) await saveNotes();
  let old = DIAG.version || {};                           // which server is running now, to see the new one come up
  try { old = await (await _fetch("/api/version", { cache: "no-store" })).json(); } catch {}
  const r = await _fetch("/api/restart", { method: "POST" }).then((x) => x.json()).catch(() => ({ error: "the server didn't answer" }));
  if (r.error) { btn.disabled = false; btn.textContent = "Restart now"; return _setSaveState("Could not restart: " + r.error, "err"); }
  for (let i = 0; i < 80; i++) {                          // up to 20 s for the new copy to come up
    await new Promise((res) => setTimeout(res, 250));
    try {
      const v = await (await _fetch("/api/version", { cache: "no-store" })).json();
      if (v.boot ? v.boot !== old.boot : v.code !== old.code) return location.reload();
    } catch {}
  }
  btn.textContent = "Close and reopen Edit Studio";
  _setSaveState("The server didn't come back: close Edit Studio and open it again", "err");
}

/* ---------- updates from GitHub Releases (studio_update.py) ---------- */
const UPD = { last: null, offered: null, polling: false };
async function checkUpdate(force) {
  let u;
  try { u = await (await _fetch("/api/update" + (force ? "?check=1" : ""), { cache: "no-store" })).json(); } catch { return null; }
  if (!u || u.error && !u.current) return null;
  UPD.last = u;
  if (u.job && !u.job.done) { showUpdating(u.job); pollUpdate(); return u; }
  if (u.available && UPD.offered !== u.latest.version && !DIAG.stale && localStorage.getItem("es-update-undone") !== u.latest.version) {
    UPD.offered = u.latest.version;
    offerUpdate(u);
  }
  return u;
}
function offerUpdate(u) {
  const first = (u.latest.notes || "").split("\n").map((s) => s.trim()).find(Boolean) || "";
  const go = el("button", "btn accent small", "Update now");
  go.title = "Downloads " + u.latest.version + " and restarts Edit Studio. Your projects aren't touched.";
  go.onclick = () => installUpdate(go);
  const nodes = [el("span", null, "Edit Studio " + u.latest.version + " is out" + (first ? ": " + first.slice(0, 140) : "") + " (you have " + u.current + ")."), go];
  if (u.latest.notes && u.latest.notes.trim() !== first) {
    const what = el("button", "btn ghost small", "What's new");
    what.onclick = () => updateNotes(u);
    nodes.push(what);
  }
  banner(nodes);
}
function updateNotes(u) {
  const box = el("div", "update-notes");
  box.textContent = u.latest.notes;
  modal("What's new in " + u.latest.version, [box], [["Close", "ghost"], ["Update now", "accent", () => { closeModal(); installUpdate(null); }]]);
}
async function installUpdate(btn) {
  if (btn) { btn.disabled = true; btn.textContent = "Starting…"; }
  if (typeof S !== "undefined") {
    if (S.editDirty) await saveEdit();
    if (S.dirty) await saveNotes();
  }
  const r = await _fetch("/api/update/install", { method: "POST" }).then((x) => x.json()).catch(() => ({ error: "the server didn't answer" }));
  if (r.error) {
    if (btn) { btn.disabled = false; btn.textContent = "Update now"; }
    return _setSaveState("Could not update: " + r.error, "err");
  }
  showUpdating(r.job);
  pollUpdate();
}
function showUpdating(j) {
  const pct = j.pct && j.stage !== "Checking the new version" ? " " + j.pct + "%" : "";
  banner([el("span", null, "Updating Edit Studio to " + j.version + ": " + j.stage + pct + "…  (keep working; it restarts when done)")]);
}
async function pollUpdate() {
  if (UPD.polling) return;
  UPD.polling = true;
  try {
    for (;;) {
      await new Promise((res) => setTimeout(res, 800));
      let u;
      try { u = await (await _fetch("/api/update", { cache: "no-store" })).json(); } catch { continue; }
      const j = u.job;
      if (!j) return;
      if (!j.done) { showUpdating(j); continue; }
      if (j.ok) {
        DIAG.stale = true;                                // the files changed on purpose: no "updated while open" banner
        const b = el("button", "btn accent small", "Restart now");
        b.onclick = () => restartServer(b);
        banner([el("span", null, "Updated to " + j.version + ". Restarting Edit Studio…"), b]);
        restartServer(b);
      } else {
        const again = el("button", "btn ghost small", "Try again");
        again.onclick = () => installUpdate(again);
        banner([el("span", null, "The update didn't work, so nothing changed: " + j.error), again]);
      }
      return;
    }
  } finally { UPD.polling = false; }
}
async function undoUpdate(btn) {
  if (!confirm("Go back to " + UPD.last.undo + "? Edit Studio restarts (your projects aren't touched).")) return;
  btn.disabled = true;
  const r = await _fetch("/api/update/undo", { method: "POST" }).then((x) => x.json()).catch(() => ({ error: "the server didn't answer" }));
  if (r.error) { btn.disabled = false; return _setSaveState("Could not undo the update: " + r.error, "err"); }
  DIAG.stale = true;
  // don't offer straight back what was just undone (Help's Update now still can)
  if (UPD.last && UPD.last.latest) localStorage.setItem("es-update-undone", UPD.last.latest.version);
  const b = el("button", "btn accent small", "Restart now");
  b.onclick = () => restartServer(b);
  banner([el("span", null, "Back to " + r.version + ". Restarting Edit Studio…"), b]);
  restartServer(b);
}
// the line at the bottom of Help: which version this is, Check for updates, Undo
function updateRow() {
  const row = el("div", "help-trouble help-update");
  const text = el("span", null, "Edit Studio");
  row.appendChild(text);
  const fill = (u) => {
    while (row.children.length > 1) row.lastChild.remove();
    if (!u) { text.textContent = "Edit Studio"; return; }
    if (u.dev) { text.textContent = "Edit Studio (the development copy: it updates through git)"; return; }
    text.textContent = "Edit Studio " + u.current + (u.available ? " · " + u.latest.version + " is out" : u.checked ? " · up to date" : "");
    if (u.error && !u.available) text.title = u.error;
    const b = el("button", "btn ghost small", u.available ? "Update now" : "Check for updates");
    b.onclick = async () => {
      if (u.available) { closeHelp(); return installUpdate(null); }
      b.disabled = true; b.textContent = "Checking…";
      const n = await checkUpdate(true);
      fill(n);
      if (n && !n.available) _setSaveState(n.error ? n.error : "Edit Studio is up to date (" + n.current + ")", n.error ? "err" : "ok");
    };
    row.appendChild(b);
    if (u.undo) {
      const x = el("button", "btn ghost small", "Undo last update");
      x.title = "Go back to " + u.undo;
      x.onclick = () => undoUpdate(x);
      row.appendChild(x);
    }
  };
  fill(UPD.last);
  _fetch("/api/update", { cache: "no-store" }).then((r) => r.json()).then((u) => { UPD.last = u; fill(u); }).catch(() => {});
  return row;
}

document.addEventListener("DOMContentLoaded", () => {
  $("#saveState").addEventListener("click", () => { if ($("#saveState").classList.contains("err")) errorReport(); });
  checkVersion(false);
  setInterval(() => checkVersion(false), 120000);
  setTimeout(() => checkUpdate(false), 12000);            // after the server's own first check
  setInterval(() => checkUpdate(false), 30 * 60000);
});
