/* Edit Studio: help. The Help panel (F1, the ? at the top) reads its topics from help.md, searches them, and "Show me"
   opens the right tab and points at the control. The ? at the end of the side tabs opens the topic for the tab you're
   on. The tour walks a new user through the main parts once, and can be replayed from Help. */
"use strict";

const HELP = { topics: [], open: false, topic: null, query: "" };
// the topic each side tab's ? opens
const TAB_HELP = { media: "import", assets: "library", clip: "cliptab", notes: "claude", renders: "versions", shorts: "shorts", transcript: "transcript", key: "greenscreen", styles: "styles" };

async function loadHelp() {
  if (HELP.topics.length) return;
  let md = "";
  try { md = await (await fetch("/help.md", { cache: "no-store" })).text(); } catch { return; }
  md = md.replace(/<!--[\s\S]*?-->/g, "");
  for (const part of md.split(/\n(?=## )/).slice(1)) {
    const lines = part.split(/\r?\n/);
    const m = lines[0].match(/^##\s*([\w-]+)\s*\|\s*(.+)$/);
    if (!m) continue;
    const t = { id: m[1], title: m[2].trim(), tab: null, show: null, keywords: "", body: [] };
    let i = 1;
    for (; i < lines.length; i++) {
      const kv = lines[i].match(/^(tab|show|keywords):\s*(.*)$/);
      if (!kv) break;
      t[kv[1]] = kv[2].trim();
    }
    t.body = lines.slice(i).join("\n").trim();
    t.text = (t.title + " " + t.keywords + " " + t.body).toLowerCase();
    HELP.topics.push(t);
  }
}
const helpTopic = (id) => HELP.topics.find((t) => t.id === id) || null;

/* ---------- the panel ---------- */
function helpPanel() {
  let p = $("#helpPanel");
  if (p) return p;
  p = el("aside", "help-panel hidden");
  p.id = "helpPanel";
  p.setAttribute("aria-label", "Help");
  document.body.appendChild(p);
  return p;
}
async function openHelp(id) {
  await loadHelp();
  HELP.open = true;
  HELP.topic = id && helpTopic(id) ? id : null;
  if (!HELP.topic) HELP.query = "";
  renderHelp();
  helpPanel().classList.remove("hidden");
  if (!HELP.topic) setTimeout(() => { const s = $("#helpSearch"); if (s) s.focus(); }, 30);
}
function closeHelp() {
  HELP.open = false;
  helpPanel().classList.add("hidden");
}
function toggleHelp() { if (HELP.open) closeHelp(); else openHelp(); }

function renderHelp() {
  const p = helpPanel();
  p.innerHTML = "";
  const head = el("div", "help-head");
  head.appendChild(el("b", null, "Help"));
  head.appendChild(el("div", "spacer"));
  const x = el("button", "icon help-x", "×");
  x.title = "Close (Esc)";
  x.onclick = closeHelp;
  head.appendChild(x);
  p.appendChild(head);
  const t = HELP.topic && helpTopic(HELP.topic);
  if (t) return renderHelpTopic(p, t);

  const search = el("input", "help-search");
  search.id = "helpSearch";
  search.placeholder = "What do you want to do?  e.g. captions, music, undo";
  search.value = HELP.query;
  const list = el("div", "help-list");
  const fill = () => {
    HELP.query = search.value;
    list.innerHTML = "";
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = HELP.topics
      .map((tp) => ({ tp, score: words.reduce((s, w) => s + (tp.title.toLowerCase().includes(w) ? 3 : 0) + (tp.keywords.toLowerCase().includes(w) ? 2 : 0) + (tp.text.includes(w) ? 1 : 0), 0) }))
      .filter((h) => !words.length || words.every((w) => h.tp.text.includes(w)))
      .sort((a, b) => b.score - a.score);
    for (const { tp } of hits) {
      const b = el("button", "help-item", tp.title);
      b.onclick = () => { HELP.topic = tp.id; renderHelp(); };
      list.appendChild(b);
    }
    if (!hits.length) list.appendChild(el("p", "key-hint", "Nothing about that yet. Try another word, or ask Claude in the Claude tab."));
  };
  search.oninput = fill;
  search.onkeydown = (e) => {
    if (e.key === "Enter") { const first = list.querySelector(".help-item"); if (first) first.click(); }
    if (e.key === "Escape") { e.stopPropagation(); closeHelp(); }
  };
  p.appendChild(search);
  const tour = el("button", "btn ghost small help-tour", "▶ Take the tour");
  tour.title = "A one-minute walk through the main parts of the app";
  tour.onclick = () => { closeHelp(); startTour(); };
  p.appendChild(tour);
  p.appendChild(list);
  fill();
  const trouble = el("div", "help-trouble");
  trouble.appendChild(el("span", null, "Something not working?"));
  const rep = el("button", "btn ghost small", "Copy error report");
  rep.title = "Everything that went wrong, ready to paste to Claude Code";
  rep.onclick = () => { closeHelp(); errorReport(); };
  trouble.appendChild(rep);
  if (typeof openLog === "function") {
    const lg = el("button", "btn ghost small", "Live log");
    lg.title = "Watch everything the app, the server and Claude are doing, as it happens";
    lg.onclick = openLog;
    trouble.appendChild(lg);
  }
  p.appendChild(trouble);
  if (typeof updateRow === "function") p.appendChild(updateRow());
}

function renderHelpTopic(p, t) {
  const back = el("button", "linklike help-back", "‹ All topics");
  back.onclick = () => { HELP.topic = null; renderHelp(); };
  p.appendChild(back);
  p.appendChild(el("h3", "help-title", t.title));
  if (t.show || t.tab) {
    const sm = el("button", "btn accent small", "Show me");
    sm.title = "Open the right place and point at it";
    sm.onclick = () => showMe(t);
    p.appendChild(sm);
  }
  p.appendChild(helpBody(t.body));
}

// the topic's markdown, lightly: steps, bullets, paragraphs, **bold**, `keys`, [[links]]
function helpBody(md) {
  const box = el("div", "help-body");
  let list = null, para = null;
  const inline = (node, text) => {
    for (const part of text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[\[[\w-]+\]\])/)) {
      if (!part) continue;
      if (part.startsWith("**")) node.appendChild(el("b", null, part.slice(2, -2)));
      else if (part.startsWith("`")) node.appendChild(el("kbd", null, part.slice(1, -1)));
      else if (part.startsWith("[[")) {
        const id = part.slice(2, -2), tp = helpTopic(id);
        const a = el("button", "linklike", tp ? tp.title : id);
        a.onclick = () => { HELP.topic = id; renderHelp(); };
        node.appendChild(a);
      } else node.appendChild(document.createTextNode(part));
    }
  };
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    const step = line.match(/^\d+\.\s+(.*)$/), bullet = line.match(/^[-*]\s+(.*)$/);
    if (step || bullet) {
      para = null;
      const tag = step ? "ol" : "ul";
      if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag); box.appendChild(list); }
      const li = el("li");
      inline(li, (step || bullet)[1]);
      list.appendChild(li);
    } else if (!line) {
      para = null;
      if (list && list.tagName === "UL") list = null;     // numbered steps carry on across a blank line or a bullet list
    } else if (list && raw.startsWith("  ")) {
      inline(list.lastChild, " " + line);
    } else {
      if (!para) { para = el("p"); box.appendChild(para); list = null; } else para.appendChild(document.createTextNode(" "));
      inline(para, line);
    }
  }
  return box;
}

/* ---------- show me: open the tab, point at the control ---------- */
function showMe(t) {
  if (t.tab) {
    if (S.mode !== "edit" && typeof setMode === "function") setMode("edit");
    showTab(t.tab);
  }
  const target = t.show ? document.querySelector(t.show) : t.tab ? document.querySelector('.tabs button[data-tab="' + t.tab + '"]') : null;
  if (!target || !target.getClientRects().length) return setSaveState("Open a project first: that part of the app is inside one", "err");
  if (innerWidth < 900) closeHelp();               // too narrow for the panel and the app side by side
  pointAt(target);
}
function pointAt(target) {
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
  const r = target.getBoundingClientRect();
  const ring = el("div", "help-ring");
  Object.assign(ring.style, { left: r.left - 6 + "px", top: r.top - 6 + "px", width: r.width + 12 + "px", height: r.height + 12 + "px" });
  document.body.appendChild(ring);
  setTimeout(() => ring.remove(), 2600);
}

/* ---------- the ? on the side tabs and the top bar ---------- */
function initHelp() {
  const tabs = $(".tabs");
  if (tabs && !$("#tabHelp")) {
    const q = el("button", "tab-help", "?");
    q.id = "tabHelp";
    q.title = "Help with this tab";
    q.onclick = () => {
      const on = $(".tabs button.on");
      const tab = on && on.dataset.tab;
      openHelp(tab === "styles" && typeof LS !== "undefined" && LS.view === "lessons" ? "lessons" : TAB_HELP[tab] || null);
    };
    tabs.appendChild(q);
  }
  const top = $("#sendBtn");
  if (top && !$("#helpBtn")) {
    const h = el("button", "btn ghost help-btn", "?");
    h.id = "helpBtn";
    h.title = "Help (F1): how to do things, and the tour";
    h.onclick = toggleHelp;
    top.parentNode.insertBefore(h, top);
  }
  addEventListener("keydown", (e) => {
    if (e.key === "F1") { e.preventDefault(); toggleHelp(); return; }
    if (e.key === "Escape" && TOUR.on) { e.preventDefault(); e.stopImmediatePropagation(); endTour(); return; }
    if (e.key === "Escape" && HELP.open && $("#modal").classList.contains("hidden")) {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag !== "input" && tag !== "textarea") { e.stopImmediatePropagation(); closeHelp(); }
    }
    if (TOUR.on) {                                    // the tour has the keyboard: nothing reaches the editor
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") tourStep(TOUR.i + 1);
      if (e.key === "ArrowLeft") tourStep(TOUR.i - 1);
    }
  }, true);
}

/* ---------- the tour ---------- */
const TOUR = { on: false, i: 0, box: null };
const TOUR_KEY = "editstudio.tour.v1";
const TOUR_STEPS = [
  { sel: "#player", title: "Your video", text: "This plays your timeline. Space plays and pauses; J and L skip 5 seconds; the arrow keys step one frame." },
  { sel: "#tab-media", tab: "media", title: "Import", text: "Drop videos, music and images anywhere in the window. When a file is ready, its card has + Timeline, B-roll here and Music here." },
  { sel: "#tab-assets", tab: "assets", title: "Your library", text: "Sound effects, music, B-roll and reaction pictures you reuse go here once. In any project, Sound here, Music here or B-roll here puts one at the playhead." },
  { sel: "#timeline", title: "The timeline", text: "Click a clip to select it, drag it to reorder, drag an edge to trim. S splits at the playhead, Delete removes a clip and the gap closes. Ctrl+Z undoes anything." },
  { sel: '.tabs button[data-tab="clip"]', tab: "clip", title: "The Clip tab", text: "Whatever you selected: speed, sound, fades and transitions, zoom, colour, text. With nothing selected: captions and markers." },
  { sel: "#sendBtn", title: "Ask Claude", text: "For anything bigger, press N at the moment and write what should change (\"tighten the pauses\", \"add captions\"). Ask Claude starts Claude Code on all of them in the background." },
  { sel: '.tabs button[data-tab="shorts"]', tab: "shorts", title: "Shorts", text: "Find Shorts picks the best moments of your video for vertical Shorts. Preview one on the player, then Make this Short renders it 9:16 with captions." },
  { sel: '.tabs button[data-tab="styles"]', tab: "styles", title: "Styles", text: "Drop in videos from a creator you like: the app learns how they edit and can edit yours the same way." },
  { sel: "#exportBtn", title: "Export", text: "Renders the finished MP4 for YouTube, or saves the timeline for Premiere or Resolve." },
  { sel: "#helpBtn", title: "Help is always here", text: "Click ? or press F1 to search how to do something, with Show me to point at it. You can take this tour again from there." },
];
function tourSeen() { try { return !!localStorage.getItem(TOUR_KEY); } catch { return true; } }
function tourDone() { try { localStorage.setItem(TOUR_KEY, new Date().toISOString()); } catch {} }
// the first time a project is open in this app
function maybeStartTour() {
  if (tourSeen() || TOUR.on) return;
  setTimeout(() => { if (S.project && $("#picker").classList.contains("hidden")) startTour(); }, 900);
}
function startTour() {
  closeHelp();
  if (typeof pause === "function") pause();
  TOUR.on = true;
  TOUR.box = el("div", "tour");
  TOUR.box.appendChild(el("div", "tour-spot"));
  TOUR.box.appendChild(el("div", "tour-card"));
  document.body.appendChild(TOUR.box);
  addEventListener("resize", tourPlace);
  tourStep(0);
}
function endTour() {
  TOUR.on = false;
  tourDone();
  removeEventListener("resize", tourPlace);
  if (TOUR.box) TOUR.box.remove();
  TOUR.box = null;
  showTab("media");
}
function tourStep(i) {
  if (i >= TOUR_STEPS.length) return endTour();
  TOUR.i = Math.max(0, i);
  const s = TOUR_STEPS[TOUR.i];
  if (s.tab) showTab(s.tab);
  const card = TOUR.box.querySelector(".tour-card");
  card.innerHTML = "";
  card.appendChild(el("div", "tour-count", TOUR.i + 1 + " of " + TOUR_STEPS.length));
  card.appendChild(el("h3", null, s.title));
  card.appendChild(el("p", null, s.text));
  const foot = el("div", "tour-foot");
  const skip = el("button", "linklike", "Skip the tour");
  skip.onclick = endTour;
  foot.appendChild(skip);
  foot.appendChild(el("div", "spacer"));
  if (TOUR.i > 0) { const b = el("button", "btn ghost small", "Back"); b.onclick = () => tourStep(TOUR.i - 1); foot.appendChild(b); }
  const last = TOUR.i === TOUR_STEPS.length - 1;
  const n = el("button", "btn accent small", last ? "Done" : "Next");
  n.onclick = () => tourStep(TOUR.i + 1);
  foot.appendChild(n);
  card.appendChild(foot);
  tourPlace();
}
function tourPlace() {
  if (!TOUR.on || !TOUR.box) return;
  const s = TOUR_STEPS[TOUR.i];
  const t = document.querySelector(s.sel);
  const spot = TOUR.box.querySelector(".tour-spot"), card = TOUR.box.querySelector(".tour-card");
  if (!t || !t.getClientRects().length) {           // not on screen (no project, a hidden button): a centred card
    Object.assign(spot.style, { left: "50%", top: "50%", width: "0px", height: "0px" });
    Object.assign(card.style, { left: Math.max(16, (innerWidth - card.offsetWidth) / 2) + "px", top: Math.max(16, (innerHeight - card.offsetHeight) / 2) + "px" });
    return;
  }
  const r = t.getBoundingClientRect(), pad = 6;
  Object.assign(spot.style, { left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" });
  const cw = card.offsetWidth, ch = card.offsetHeight, gap = 14;
  // beside the target where there's room: below, above, left, right, else over its middle
  const spots = [
    [r.left, r.bottom + gap, r.bottom + gap + ch <= innerHeight],
    [r.left, r.top - gap - ch, r.top - gap - ch >= 0],
    [r.left - gap - cw, r.top, r.left - gap - cw >= 0],
    [r.right + gap, r.top, r.right + gap + cw <= innerWidth],
    [r.left + r.width / 2 - cw / 2, r.top + r.height / 2 - ch / 2, true],
  ];
  const [x, y] = spots.find((p) => p[2]);
  card.style.left = clamp(x, 16, innerWidth - cw - 16) + "px";
  card.style.top = clamp(y, 16, innerHeight - ch - 16) + "px";
}

document.addEventListener("DOMContentLoaded", initHelp);
