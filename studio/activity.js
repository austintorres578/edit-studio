/* Edit Studio: the app's side of the live log (Log button, /log). What Alex clicks and presses, what every edit did
   to the timeline, undo and redo, tab and mode changes and the app's own messages go to the server's activity feed,
   next to the server's imports, jobs and saves and the changes Claude Code makes. */
"use strict";

const ACT = { q: [], timer: null };

function appActivity(cat, msg, level = "info", detail = "") {
  ACT.q.push({ cat, msg: String(msg).slice(0, 600), level, detail: detail ? String(detail).slice(0, 4000) : "" });
  if (!ACT.timer) ACT.timer = setTimeout(flushActivity, 500);
}
function flushActivity() {
  ACT.timer = null;
  const events = ACT.q.splice(0, 50);
  if (!events.length) return;
  _fetch("/api/activity", { method: "POST", body: JSON.stringify({ events }) }).catch(() => {});
  if (ACT.q.length) ACT.timer = setTimeout(flushActivity, 500);
}
addEventListener("pagehide", () => {
  ACT.q.push({ cat: "app", msg: "App window closed or reloaded", level: "info" });
  try { navigator.sendBeacon("/api/activity", new Blob([JSON.stringify({ events: ACT.q.splice(0) })], { type: "application/json" })); } catch {}
});

// what an edit did: per track, clips added, removed and changed (and which settings)
function describeEdit(beforeJSON, after) {
  let a;
  try { a = JSON.parse(beforeJSON); } catch { return ["Timeline changed", ""]; }
  const tracks = [["main", "clip", "clips"], ["broll", "B-roll", "B-roll"], ["music", "music", "music"], ["text", "text", "text"], ["markers", "marker", "markers"]];
  const parts = [], lines = [];
  for (const [tr, one, many] of tracks) {
    const la = (a[tr] || []).filter((x) => x && typeof x === "object"), lb = (after[tr] || []).filter((x) => x && typeof x === "object");
    const A = new Map(la.map((x) => [x.id, x])), B = new Map(lb.map((x) => [x.id, x]));
    const name = (x, list) => {
      const label = String(x.text || x.label || ((S.lib.items || {})[x.src] || {}).name || x.id).replace(/\n/g, " ").slice(0, 50);
      return tr === "main" ? one + " " + (list.indexOf(x) + 1) + " (" + label + ")" : one + " “" + label + "”";
    };
    const added = [...B.keys()].filter((k) => !A.has(k)), removed = [...A.keys()].filter((k) => !B.has(k));
    const changed = [...B.keys()].filter((k) => A.has(k) && JSON.stringify(A.get(k)) !== JSON.stringify(B.get(k)));
    const bits = [];
    if (added.length) { bits.push("+" + added.length); added.forEach((k) => lines.push("added " + name(B.get(k), lb))); }
    if (removed.length) { bits.push("−" + removed.length); removed.forEach((k) => lines.push("removed " + name(A.get(k), la))); }
    if (changed.length) {
      bits.push(changed.length + " changed");
      for (const k of changed) {
        const x = A.get(k), y = B.get(k);
        const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((f) => JSON.stringify(x[f]) !== JSON.stringify(y[f]));
        lines.push(name(y, lb) + ": " + keys.map((f) => f + " " + short(x[f]) + " → " + short(y[f])).join(", "));
      }
    }
    if (tr === "main" && !added.length && !removed.length && la.map((x) => x.id).join() !== lb.map((x) => x.id).join()) bits.push("reordered");
    if (bits.length) parts.push(many + " " + bits.join(", ") + " (" + lb.length + " now)");
  }
  return [parts.join("; ") || "no visible change", lines.slice(0, 60).join("\n")];
}
function short(v) {
  if (v === undefined) return "—";
  if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
  const s = JSON.stringify(v);
  return s.length > 60 ? s.slice(0, 57) + "…" : s;
}

/* ---------- hooks into the app ---------- */
const _commit = commit;
commit = function (before) {
  let d = null;
  try { d = describeEdit(before, S.E); } catch {}
  _commit(before);
  if (d) appActivity("edit", "Edit: " + d[0], "info", d[1]);
};
const _undo = undo, _redo = redo;
undo = function () { const n = S.undo.length; _undo(); if (n) appActivity("edit", "Undo"); };
redo = function () { const n = S.redo.length; _redo(); if (n) appActivity("edit", "Redo"); };
const _showTab = showTab;
showTab = function (name) {
  const was = $(".tabs button.on");
  _showTab(name);
  if (!was || was.dataset.tab !== name) appActivity("view", "Opened the " + (($('.tabs button[data-tab="' + name + '"]') || {}).firstChild || { textContent: name }).textContent.trim() + " tab", "debug");
};
if (typeof setMode === "function") {
  const _setMode = setMode;
  setMode = function (mode, file) {
    _setMode(mode, file);
    appActivity("view", mode === "render" ? "Watching " + (file || "a version") : "Back to the timeline");
  };
}
const _setSaveStateAct = setSaveState;
setSaveState = function (text, cls) {
  _setSaveStateAct(text, cls);
  if (cls === "ok" && !/^(Saved|Saving|Undone|Redone)/.test(text)) appActivity("status", text);   // errors are logged by report.js
};

addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("button, .clip, .item, .proj, .help-item");
  if (!b) return;
  let label = (b.getAttribute("title") || b.textContent || b.id || "").trim().replace(/\s+/g, " ");
  if (b.classList.contains("clip")) label = "clip " + label.split(/\n| · /)[0];
  if (label) appActivity("click", "Clicked “" + label.slice(0, 90) + "”");
}, true);

const KEY_NAMES = { " ": "Play / pause", s: "Split", S: "Split", q: "Trim start to playhead", w: "Trim end to playhead", Delete: "Delete",
  Backspace: "Delete", t: "Add text", m: "Add marker (note)", n: "New request", j: "Back 5 s", l: "Forward 5 s", k: "Pause", "?": "Shortcuts", F1: "Help" };
addEventListener("keydown", (e) => {
  const tag = (e.target.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  const name = mod ? ({ z: e.shiftKey ? "Redo" : "Undo", Z: "Redo", y: "Redo", b: "Split", d: "Dissolve at the nearest cut" })[k] : KEY_NAMES[k];
  if (name) appActivity("key", "Pressed " + (mod ? "Ctrl+" : "") + (k === " " ? "Space" : k.length === 1 ? k.toUpperCase() : k) + ": " + name, "debug");
}, true);

document.addEventListener("DOMContentLoaded", () => {
  appActivity("app", "App opened" + (document.title.includes("·") ? ": " + document.title.split("·")[0].trim() : ""));
  const top = $("#sendBtn");
  if (top && !$("#logBtn")) {
    const b = el("button", "btn ghost log-btn", "Log");
    b.id = "logBtn";
    b.title = "Live log: everything the app, the server and Claude are doing (opens in its own window)";
    b.onclick = openLog;
    top.parentNode.insertBefore(b, top);
  }
});
function openLog() {
  const w = window.open("/log", "editstudio-log", "popup,width=860,height=900");
  if (w) w.focus();
}
