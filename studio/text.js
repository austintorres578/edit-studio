/* Edit Studio: text on the picture. edit.json "text": [{id, at, in: 0, out: <seconds on screen>, text, style, color}]
   Styles are presets sized to the frame's height; the export draws the same presets with ASS subtitles (libass), so
   position and size match the preview. "auto": true marks captions made from the transcript. */
"use strict";

const TEXT_STYLES = {
  title: { label: "Title", size: 0.085, hint: "big, centred" },
  lower: { label: "Lower third", size: 0.048, hint: "name or label, bottom left on a dark bar" },
  caption: { label: "Caption", size: 0.06, hint: "bottom centre, outlined" },
  top: { label: "Top line", size: 0.055, hint: "top centre, outlined" },
};
// not a style to pick: the bottom-left credit on B-roll from someone else's video (see brollCreditTexts)
const CREDIT_STYLE = { size: 20 / 720 };   // Press Start 2P on a burgundy chip (app.css .tx-credit, studio_server.py credit_ass)
const TEXT_DEFAULTS = { title: "Your title", lower: "Name · what they do", caption: "Caption text", top: "Top line" };
let textLayer = null;

function initText() {
  textLayer = el("div", "text-layer");
  $("#program").appendChild(textLayer);
}
// a B-roll clip of someone else's video carries its on-screen credit ("found"/"source" .on_screen): it shows bottom
// left for exactly as long as that clip is on screen, so it follows the clip when it moves, is trimmed or swapped.
// The export draws the same (studio_server.py, the "credit" text style).
const brollOnScreen = (o) => { const f = o.found || o.source; return f && !f.hide_credit && typeof f.on_screen === "string" ? f.on_screen.trim() : ""; };
function brollCreditTexts(t) {
  return (S.E.broll || []).filter((o) => (o.src || (o.template && !o.set)) && t >= o.at && t < o.at + (o.out - o.in))
    .slice(-1)                                       // only the clip on top is showing
    .filter((o) => o.src && !o.template && brollOnScreen(o))
    .map((o) => ({ id: "cr-" + o.id, text: brollOnScreen(o), style: "credit" }));
}
function syncText(t) {
  if (!textLayer || !S.E) return;
  const H = $("#screen").clientHeight || 1;
  const live = S.mode === "edit" ? S.E.text.filter((x) => t >= x.at && t < x.at + (x.out - x.in)).concat(brollCreditTexts(t)) : [];
  const sig = live.map((x) => [x.id, x.text, x.style, x.color, x.left].join("·")).join("|") + "|" + H;
  if (textLayer.dataset.sig === sig) return;
  textLayer.dataset.sig = sig;
  textLayer.innerHTML = "";
  for (const x of live) {
    const st = x.style === "credit" ? CREDIT_STYLE : TEXT_STYLES[x.style] || TEXT_STYLES.title;
    const d = el("div", "tx tx-" + (TEXT_STYLES[x.style] || x.style === "credit" ? x.style : "title"));
    const span = el("span", null, x.text || "");
    d.style.fontSize = st.size * H + "px";
    span.style.setProperty("--stroke", Math.max(1, 0.0045 * H) + "px");
    if (x.color) span.style.color = x.color;
    // a lower third moved right ("left": share of the width, e.g. beside a presenter in the corner)
    if (x.style === "lower" && typeof x.left === "number") d.style.left = clamp(x.left, 0, 0.8) * 100 + "%";
    d.appendChild(span);
    textLayer.appendChild(d);
  }
}
function addText(style, text, at, dur) {
  if (S.mode !== "edit") return;
  const before = snapshot();
  const o = { id: uid("t"), at: round3(at == null ? S.t : at), in: 0, out: dur || (style === "caption" ? 2.5 : 4),
    text: text || TEXT_DEFAULTS[style] || "Text", style };
  S.E.text.push(o);
  S.sel = { track: "text", id: o.id };
  commit(before);
  showTab("clip");
  setTimeout(() => { const ta = $("#inspector textarea"); if (ta) { ta.focus(); ta.select(); } }, 30);
}
// captions from the transcript: up to 4 words or 1.8 s, a new one at sentence ends and pauses.
// opts (a style's captions): words per caption, style, inside: true when the caller makes the undo step
function autoCaptions(opts = {}) {
  if (!S.words.length) return setSaveState("No transcript yet: it appears a little after importing", "err");
  const maxW = opts.words || 4, maxT = maxW <= 2 ? 1.0 : maxW >= 6 ? 2.6 : 1.8;
  const before = opts.inside ? null : snapshot();
  S.E.text = S.E.text.filter((x) => !x.auto);
  let cur = [];
  const out = [];
  const flush = () => {
    if (!cur.length) return;
    out.push({ at: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(" ") });
    cur = [];
  };
  S.words.forEach((w, i) => {
    const prev = S.words[i - 1];
    if (cur.length && (cur.length >= maxW || w.end - cur[0].start > maxT || (prev && w.start - prev.end > 0.5))) flush();
    cur.push(w);
    if (/[.?!]["')\]]*$/.test(w.text)) flush();
  });
  flush();
  out.forEach((c, k) => {
    const next = out[k + 1];
    const end = Math.min(next ? next.at : c.end + 0.6, c.end + 0.4);
    S.E.text.push({ id: uid("t"), at: round3(c.at), in: 0, out: round3(Math.max(0.3, end - c.at)), text: c.text,
      style: opts.style || "caption", auto: true });
  });
  if (opts.inside) return out.length;
  commit(before);
  setSaveState(out.length + " captions added from the transcript", "ok");
}
function removeAutoCaptions() {
  const before = snapshot();
  const n = S.E.text.length;
  S.E.text = S.E.text.filter((x) => !x.auto);
  if (S.E.text.length !== n) commit(before);
}
