/* Edit Studio: Edit frame, a mock-up attached to a request. It takes the frame at the request's time apart into what
   is on screen (the picture, or the green-screen background and the presenter cut out of it, each B-roll, each text),
   lets Alex drag, resize, rotate and remove them, and add boxes for "put something here". The request then carries a
   before and an after PNG (in media/) and "frame": {t, size, layers: [{name, kind, ref, before, after, removed}],
   changes: [...]}. Alex can also add his own pictures or videos to it (kind "media", placed like any piece) and sounds
   (kind "sound", no place), each with a label; they upload with the request and the layer's "file" names them.
   He can change which piece is in front (z_before is a captured piece's place in the original stack) and add
   reference videos with a time span ("links", also on the request as links with use "reference"), and draw arrows
   (kind "arrow", "from" and "to" as fractions of the frame, a label for what it means: a move, a direction), and add
   his own text (kind "newtext": "text", "style" (a timeline text style), "color", a label for when and how it shows), with every box as {x, y, w, h, rot}: the centre and size as fractions of the frame, rot in degrees
   clockwise. Claude reads it as the exact layout wanted (CLAUDE.md, "Edit frame"). Loaded after app.js. */
"use strict";

const FR = { open: false, W: 1280, H: 720, layers: [], links: [], sel: null, t: 0, root: null, stage: null, scale: 1, nBox: 0, nAdd: 0 };
// pieces Alex added (a marked spot, his own picture or video, a sound, his own text) rather than ones taken off the frame
const addedLayer = (l) => l.kind === "box" || l.kind === "media" || l.kind === "sound" || l.kind === "arrow" || l.kind === "newtext";
// text he adds: his words in one of the timeline's text styles and a colour, drawn exactly as the timeline draws text
const FRAME_TEXT_COLORS = [["#ffffff", "White"], ["#ffd400", "Yellow"], ["#e0566f", "Pink"], ["#670115", "Burgundy"], ["#5fd3b0", "Mint"], ["#000000", "Black"]];
const textLayerCanvas = (l) => textCanvas({ text: l.text || " ", style: l.style, color: l.color }, FR.H);

/* ---------- capturing the frame as layers ---------- */
const frameCanvas = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const mediaSize = (x) => [x.videoWidth || x.naturalWidth || x.width || 0, x.videoHeight || x.naturalHeight || x.height || 0];
function drawFit(g, x, W, H, cover) {
  const [w, h] = mediaSize(x);
  if (!w || !h) return null;
  const s = cover ? Math.max(W / w, H / h) : Math.min(W / w, H / h);
  const r = { x: (W - w * s) / 2, y: (H - h * s) / 2, w: w * s, h: h * s };
  g.drawImage(x, r.x, r.y, r.w, r.h);
  return r;
}
// waits until the paused player shows the frame at t (videos seeked and decoded, the WebGL layer redrawn)
async function settleFrame(t) {
  pause();
  seek(t);
  const vids = () => {
    if (S.mode === "render") return [vR];
    const L = S.layout[S.cur];
    const bg = L && bgEl(L.c);
    return [S.curEl, bg, ...[...S.over.values()].filter((x) => x.classList && x.classList.contains("on"))]
      .filter((v) => v && v.tagName === "VIDEO");
  };
  const t0 = performance.now();
  while (performance.now() - t0 < 4000) {
    if (vids().every((v) => !v.seeking && v.readyState >= 2)) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
}
// the presenter cut out of a green-screen clip (the same key as the player, worked out once on the CPU), cropped to him
function keyedCutout(v, k, W, H) {
  const cv = frameCanvas(W, H), g = cv.getContext("2d", { willReadFrequently: true });
  const [vw, vh] = mediaSize(v);
  const ar = vw / vh, car = W / H;
  const fw = ar > car ? 1 : ar / car, fh = ar > car ? car / ar : 1;
  const [s, fx, fy] = fgPlace(k);
  const w2 = fw * s * W, h2 = fh * s * H, x0 = fx * (W - w2), y0 = fy * (H - h2);
  g.drawImage(v, x0, y0, w2, h2);
  const img = g.getImageData(0, 0, W, H), d = img.data;
  const col = k.color || KEY_DEFAULT.color;
  const cc = (r, gg, b) => [0.8784 * (-0.1146 * r - 0.3854 * gg + 0.5 * b), 0.8784 * (0.5 * r - 0.4542 * gg - 0.0458 * b)];
  const kc = cc(col[0] / 255, col[1] / 255, col[2] / 255);
  const sim = k.similarity ?? KEY_DEFAULT.similarity, blend = k.blend ?? KEY_DEFAULT.blend, spill = k.spill ?? KEY_DEFAULT.spill;
  const cr = k.crop || [0, 0, 0, 0], green = col[2] <= col[1];
  let bx0 = W, by0 = H, bx1 = -1, by1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const u = (x - x0) / w2, vv = (y - y0) / h2;
      let a = 0;
      if (u >= cr[0] && u <= 1 - cr[2] && vv >= cr[1] && vv <= 1 - cr[3] && u >= 0 && u <= 1 && vv >= 0 && vv <= 1) {
        const r = d[o] / 255, gg = d[o + 1] / 255, b = d[o + 2] / 255;
        const c = cc(r, gg, b);
        const dist = Math.hypot(c[0] - kc[0], c[1] - kc[1]) / Math.SQRT2;
        a = blend > 0.0001 ? clamp((dist - sim) / blend, 0, 1) : dist > sim ? 1 : 0;
        if (green) { const sp = Math.max(gg - (r + b) / 2, 0); d[o + 1] = (gg - sp * spill) * 255; }
        else { const sp = Math.max(b - (r + gg) / 2, 0); d[o + 2] = (b - sp * spill) * 255; }
      }
      d[o + 3] = a * 255;
      if (a > 0.5) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
    }
  }
  if (bx1 < 0) return null;
  g.putImageData(img, 0, 0);
  const out = frameCanvas(bx1 - bx0 + 1, by1 - by0 + 1);
  out.getContext("2d").drawImage(cv, bx0, by0, out.width, out.height, 0, 0, out.width, out.height);
  return { canvas: out, box: { x: bx0, y: by0, w: out.width, h: out.height } };
}
// a text item drawn the way the player shows it (text.js presets), placed where the player has it on screen
function textCanvas(x, H) {
  const st = TEXT_STYLES[x.style] || TEXT_STYLES.title;
  const style = TEXT_STYLES[x.style] ? x.style : "title";
  const size = st.size * H, lh = size * 1.15;
  const font = (style === "lower" ? 600 : 700) + " " + size + "px \"Segoe UI\", system-ui, sans-serif";
  const lines = String(x.text || "").split("\n");
  const m = frameCanvas(1, 1).getContext("2d");
  m.font = font;
  const padX = style === "lower" ? 0.55 * size : 0.1 * size, padY = style === "lower" ? 0.22 * size : 0.1 * size;
  const wMax = Math.max(1, ...lines.map((l) => m.measureText(l).width));
  const cv = frameCanvas(wMax + padX * 2, lines.length * lh + padY * 2);
  const g = cv.getContext("2d");
  g.font = font;
  g.textBaseline = "middle";
  lines.forEach((l, i) => {
    const lw = m.measureText(l).width;
    const left = style === "lower" ? padX : (cv.width - lw) / 2;
    const cy = padY + i * lh + lh / 2;
    if (style === "lower") { g.fillStyle = "rgba(0,0,0,.62)"; g.fillRect(left - padX, cy - lh / 2, lw + padX * 2, lh); }
    else { g.lineJoin = "round"; g.lineWidth = Math.max(1, 0.0045 * H) * 2; g.strokeStyle = "#000"; g.strokeText(l, left, cy); }
    g.fillStyle = x.color || "#fff";
    g.fillText(l, left, cy);
  });
  return cv;
}
function placeholderCanvas(o, W, H) {
  const cv = frameCanvas(W, H), g = cv.getContext("2d");
  g.fillStyle = "#000";
  g.fillRect(0, 0, W, H);
  g.textAlign = "center";
  g.fillStyle = "#9aa0a6";
  g.font = "600 " + 0.03 * H + "px \"Segoe UI\", sans-serif";
  g.fillText("B-ROLL TO SOURCE" + (BROLL_KINDS[o.kind] ? " · " + BROLL_KINDS[o.kind].toUpperCase() : ""), W / 2, H * 0.44);
  g.fillStyle = "#fff";
  g.font = "600 " + 0.05 * H + "px \"Segoe UI\", sans-serif";
  g.fillText(String(o.text || "B-roll").slice(0, 60), W / 2, H * 0.53);
  return cv;
}
async function captureLayers(t) {
  const layers = [];
  const ar = ($("#screen").clientWidth || 16) / ($("#screen").clientHeight || 9);
  const W = 1280, H = Math.round(W / ar);
  FR.W = W; FR.H = H;
  const full = { x: W / 2, y: H / 2, w: W, h: H, rot: 0 };
  const add = (o) => layers.push(Object.assign({ removed: false, z0: layers.length }, o, { before: Object.assign({}, o.box), box: Object.assign({}, o.box) }));
  if (S.mode === "render") {
    const cv = frameCanvas(W, H);
    drawFit(cv.getContext("2d"), vR, W, H, false);
    add({ name: "The version's picture", kind: "picture", ref: { version: S.render }, canvas: cv, box: full });
    return layers;
  }
  const L = S.layout[S.cur];
  if (L && S.curEl) {
    const c = L.c, k = keyOf(c), it = item(c.src);
    if (k) {
      const bg = bgEl(c);
      if (bg && mediaSize(bg)[0]) {
        const cv = frameCanvas(W, H);
        drawFit(cv.getContext("2d"), bg, W, H, true);
        add({ name: "Background: " + ((item(k.bg.src) || {}).name || "picture"), kind: "background", ref: { track: "main", id: c.id, field: "key.bg", src: k.bg.src }, canvas: cv, box: full });
      }
      const cut = keyedCutout(S.curEl, k, W, H);
      if (cut) add({ name: "You (green screen)", kind: "presenter", ref: { track: "main", id: c.id, src: c.src, field: "key.fg" }, canvas: cut.canvas,
        box: { x: cut.box.x + cut.box.w / 2, y: cut.box.y + cut.box.h / 2, w: cut.box.w, h: cut.box.h, rot: 0 } });
    } else {
      // the graded picture when the WebGL layer draws it, else the video itself; then the clip's zoom, as the player has it
      const src = fxOn(c) && K.canvas && !K.canvas.classList.contains("hidden") ? K.canvas : S.curEl;
      const cv = frameCanvas(W, H), g = cv.getContext("2d");
      const z = c.zoom, kz = L.len > 0 ? clamp((S.t - L.start) / L.len, 0, 1) : 0;
      const s = z ? (+z.from || 1) + ((+z.to || 1) - (+z.from || 1)) * kz : 1;
      const ox = (z && z.x != null ? z.x : 0.5) * W, oy = (z && z.y != null ? z.y : 0.5) * H;
      g.translate(ox, oy); g.scale(s, s); g.translate(-ox, -oy);
      if (src === K.canvas) g.drawImage(src, 0, 0, W, H); else drawFit(g, src, W, H, false);
      add({ name: "Clip: " + ((it || {}).name || c.src), kind: "picture", ref: { track: "main", id: c.id, src: c.src }, canvas: cv, box: full });
    }
  }
  for (const o of S.E.broll) {
    const x = S.over.get(o.id);
    if (!x || !x.classList.contains("on")) continue;
    let cv;
    if (x.tagName === "DIV") cv = placeholderCanvas(o, W, H);
    else { cv = frameCanvas(W, H); if (!drawFit(cv.getContext("2d"), x, W, H, true)) continue; }
    add({ name: (o.template && !item(o.src) ? "Placeholder: " + (o.text || "B-roll") : "B-roll: " + ((item(o.src) || {}).name || o.src)),
      kind: "broll", ref: { track: "broll", id: o.id, src: o.src || null }, canvas: cv, box: full });
  }
  const scr = $("#screen").getBoundingClientRect(), sx = W / scr.width, sy = H / scr.height;
  const live = S.E.text.filter((x) => S.t >= x.at && S.t < x.at + (x.out - x.in));
  const spans = $$(".text-layer .tx span");
  live.forEach((x, i) => {
    const cv = textCanvas(x, H);
    const sp = spans[i];
    let cx = W / 2, cy = H / 2;
    if (sp) { const r = sp.getBoundingClientRect(); cx = (r.left - scr.left + r.width / 2) * sx; cy = (r.top - scr.top + r.height / 2) * sy; }
    if (x.style === "lower" && sp) cx = (sp.getBoundingClientRect().left - scr.left) * sx + cv.width / 2;
    add({ name: (TEXT_STYLES[x.style] || TEXT_STYLES.title).label + ": " + String(x.text || "").replace(/\n/g, " ").slice(0, 40),
      kind: "text", ref: { track: "text", id: x.id }, canvas: cv, box: { x: cx, y: cy, w: cv.width, h: cv.height, rot: 0 } });
  });
  return layers;
}

/* ---------- the editor ---------- */
async function openFrameEditor() {
  if (FR.open || !S.project) return;
  if (S.mode === "edit" && !S.layout.length) return setSaveState("Put something on the timeline first", "err");
  // the editor pins the request's time to the playhead; Cancel lets go of it again if the editor was what pinned it
  FR.pinned = !S.composer.locked;
  lockComposer();
  const t = S.composer.from;
  setSaveState("Taking the frame…");
  const prev = S.composer.frame;
  let layers;
  try {
    await settleFrame(t);
    if (prev && Math.abs(prev.t - t) < 0.001 && prev._layers) {
      // the frame already attached: carry on editing it
      layers = prev._layers.map((l) => Object.assign({}, l, { box: l.box && Object.assign({}, l.box) }, l.arrow ? { arrow: Object.assign({}, l.arrow) } : {}));
      FR.links = (prev._links || []).map((l) => Object.assign({}, l));
      FR.W = prev.size[0]; FR.H = prev.size[1];
    } else { layers = await captureLayers(t); FR.links = []; }
  } catch (err) {
    unpinComposer();
    return setSaveState("Could not take the frame: " + err.message, "err");
  }
  setSaveState("Ready", "ok");
  if (!layers.length) { unpinComposer(); return setSaveState("Nothing on screen at " + fmt(t), "err"); }
  FR.layers = layers;
  FR.t = t;
  FR.sel = null;
  FR.nBox = layers.filter((l) => l.kind === "box").length;
  FR.nAdd = layers.reduce((m, l) => Math.max(m, l.key ? +l.key.slice(1) : 0), 0);
  FR.nArrow = layers.filter((l) => l.kind === "arrow").length;
  FR.nText = layers.filter((l) => l.kind === "newtext").length;
  FR.arrowMode = false;
  buildFrameEditor();
  appActivity("frame", "Opened Edit frame at " + fmt(t), "info", { layers: layers.map((l) => l.name) });
}
function buildFrameEditor() {
  FR.open = true;
  const root = (FR.root = el("div", "frame-ed"));
  const card = el("div", "frame-card");
  const head = el("div", "frame-head");
  head.append(el("h3", null, "Edit frame · " + fmt(FR.t)),
    el("span", "hint", "Drag to move · corners resize (Shift: free) · top handle rotates (Shift: 15° steps) · snaps to the centre, edges and other pieces (Alt: no snapping) · + Arrow, then drag on the frame to draw one · Delete removes"));
  const body = el("div", "frame-body");
  const wrap = el("div", "frame-wrap");
  const stage = (FR.stage = el("div", "frame-stage"));
  wrap.appendChild(stage);
  const side = el("div", "frame-side");
  side.append(el("div", "lbl", "On screen (top first)"), el("ul", "frame-list"));
  const addBox = el("button", "btn ghost small", "+ Box");
  addBox.title = "Mark a spot: where something should go, or what it should cover";
  addBox.onclick = () => addFrameBox();
  const pick = el("input");
  pick.type = "file";
  pick.multiple = true;
  pick.hidden = true;
  pick.onchange = () => { addFrameMedia(pick.files); pick.value = ""; };
  const addPic = el("button", "btn ghost small", "+ Picture");
  addPic.title = "Add your own picture or video to the frame (a logo, a screenshot, B-roll) and place it where it goes";
  addPic.onclick = () => { pick.accept = "image/*,video/*"; pick.click(); };
  const addTxt = el("button", "btn ghost small", "+ Text");
  addTxt.title = "Add your own words to the frame (a title, a label, a caption) and place them where they go";
  addTxt.onclick = () => addFrameText();
  const addSnd = el("button", "btn ghost small", "+ Sound");
  addSnd.title = "Add a sound for Claude to use here (a sound effect, music) and say when it plays";
  addSnd.onclick = () => { pick.accept = "audio/*"; pick.click(); };
  const resetAll = el("button", "btn ghost small", "Reset all");
  resetAll.onclick = () => {
    FR.layers = FR.layers.filter((l) => !addedLayer(l)).sort((a, b) => a.z0 - b.z0);
    FR.layers.forEach((l) => { l.box = Object.assign({}, l.before); l.removed = false; });
    FR.sel = null; drawFrameEditor();
  };
  const tools = el("div", "frame-tools");
  const addArr = el("button", "btn ghost small frame-arrowbtn", "+ Arrow");
  addArr.title = "Draw an arrow: drag on the frame from where it starts to where it points (a move, a direction, \"this goes there\")";
  addArr.onclick = () => { FR.arrowMode = !FR.arrowMode; drawFrameEditor(); };
  tools.append(addBox, addArr, addTxt, addPic, addSnd, resetAll, pick);
  side.appendChild(tools);
  side.appendChild(el("div", "hint", "Or drop pictures, videos and sounds on the frame."));
  // the selected text's words, style and colour
  const tx = el("div", "frame-text hidden");
  const words = el("textarea");
  words.rows = 2;
  words.placeholder = "The words (Enter for a new line)";
  tx.append(el("span", "lbl", "Text"), words, el("div", "ft-styles"), el("div", "ft-colors"));
  side.appendChild(tx);
  const lab = el("label", "frame-label hidden");
  lab.append(el("span", "lbl", "Label"), el("input"));
  side.appendChild(lab);
  // reference videos: a link and the stretch of it to look at, and what to take from it
  const lf = el("div", "frame-linkform");
  const inp = (cls, ph, title) => { const i = el("input", cls); i.placeholder = ph; if (title) i.title = title; return i; };
  const url = inp("lf-url", "YouTube or video link (paste it)");
  const from = inp("lf-from", "from 1:02", "Where the part to look at starts (m:ss). A YouTube link's own &t= is used when this is empty");
  const to = inp("lf-to", "to 1:08", "Where it ends (m:ss), empty for a moment or the rest");
  const note = inp("lf-note", "what to take from it, e.g. \"how the title pops in\"");
  const times = el("div", "lf-times");
  times.append(from, to);
  const addL = el("button", "btn ghost small", "+ Add link");
  addL.onclick = addFrameLink;
  lf.append(el("div", "lbl", "Reference videos"), url, times, note, addL, el("ul", "frame-links"));
  side.appendChild(lf);
  body.append(wrap, side);
  const foot = el("div", "modal-foot");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.onclick = closeFrameEditor;
  const ok = el("button", "btn accent", "Attach to request");
  ok.onclick = attachFrame;
  foot.append(cancel, ok);
  card.append(head, body, foot);
  root.appendChild(card);
  root.addEventListener("mousedown", (e) => { if (e.target === root) closeFrameEditor(); });
  stage.addEventListener("pointerdown", (e) => { if (e.target === stage) { FR.sel = null; drawFrameEditor(); } });
  // drawing an arrow takes the next drag anywhere on the frame, over the pieces too
  stage.addEventListener("pointerdown", (e) => { if (FR.arrowMode && e.button === 0) { e.stopPropagation(); drawNewArrow(e); } }, true);
  document.body.appendChild(root);
  addEventListener("keydown", frameKeys, true);
  new ResizeObserver(() => FR.open && drawFrameEditor()).observe(wrap);
  requestAnimationFrame(drawFrameEditor);
}
function closeFrameEditor(attached) {
  if (!FR.open) return;
  FR.open = false;
  removeEventListener("keydown", frameKeys, true);
  FR.root.remove();
  FR.root = FR.stage = null;
  if (attached !== true) unpinComposer();
}
// cancelled: the request's time follows the playhead again, so the next Edit frame takes the frame he moved to
// (unless the request has something in it by now: words, files, links or an attached frame)
function unpinComposer() {
  if (!FR.pinned) return;
  FR.pinned = false;
  const c = S.composer;
  if (c.frame || c.files.length || c.links.length || $("#noteText").value.trim() || $("#noteTo").value.trim()) return;
  c.locked = false;
  c.from = round3(now());
  $("#noteFrom").value = fmt(c.from);
}
function frameKeys(e) {
  if (!FR.open) return;
  if (FR.root.classList.contains("busy")) { e.preventDefault(); e.stopPropagation(); return; }
  const typing = e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA";
  if (e.key === "Escape" && FR.arrowMode && !typing) { e.preventDefault(); e.stopPropagation(); FR.arrowMode = false; return drawFrameEditor(); }
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return typing ? e.target.blur() : closeFrameEditor(); }
  if (typing) {
    e.stopPropagation();
    if (e.key === "Enter" && e.target.closest(".frame-linkform")) { e.preventDefault(); addFrameLink(); }
    return;
  }
  e.stopPropagation();
  const l = FR.sel;
  if (!l) return;
  // Ctrl+] / Ctrl+[ bring forward / send backward, with Shift all the way (as in Figma)
  if ((e.ctrlKey || e.metaKey) && ["]", "[", "}", "{"].includes(e.key)) {
    e.preventDefault();
    const up = e.key === "]" || e.key === "}";
    return moveLayer(l, e.shiftKey || e.key === "}" || e.key === "{" ? (up ? Infinity : -Infinity) : up ? 1 : -1);
  }
  const step = e.shiftKey ? 10 : 1;
  const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (mv && l.arrow) {
    e.preventDefault(); const a = l.arrow; a.x1 += mv[0]; a.x2 += mv[0]; a.y1 += mv[1]; a.y2 += mv[1]; drawFrameEditor();
  } else if (mv) {
    e.preventDefault(); l.box.x += mv[0]; l.box.y += mv[1]; drawFrameEditor(); showGuides(l);
    clearTimeout(FR.guideT); FR.guideT = setTimeout(clearGuides, 900);
  }
  else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    if (addedLayer(l)) { FR.layers = FR.layers.filter((x) => x !== l); FR.sel = null; } else l.removed = !l.removed;
    drawFrameEditor();
  }
}
// order: FR.layers is bottom first. dir 1 / -1 swaps with the next piece on the frame above / below (sounds have no
// place in it), Infinity / -Infinity takes it to the top / bottom
function moveLayer(l, dir) {
  if (!l || !l.box) return;
  const L = FR.layers, i = L.indexOf(l);
  if (Math.abs(dir) === Infinity) { L.splice(i, 1); if (dir > 0) L.push(l); else L.unshift(l); }
  else {
    let j = i + dir;
    while (j >= 0 && j < L.length && !L[j].box) j += dir;
    if (j < 0 || j >= L.length) return;
    [L[i], L[j]] = [L[j], L[i]];
  }
  appActivity("frame", (dir > 0 ? "Brought " : "Sent ") + l.name + (dir > 0 ? " forward" : " backward"), "debug");
  drawFrameEditor();
}
// a captured piece is now in front of / behind pieces it wasn't before
function orderShift(l) {
  if (l.z0 == null) return { front: [], behind: [] };
  const at = (x) => FR.layers.indexOf(x), cap = FR.layers.filter((x) => x !== l && x.z0 != null && x.box);
  return { front: cap.filter((o) => o.z0 > l.z0 && at(o) < at(l)), behind: cap.filter((o) => o.z0 < l.z0 && at(o) > at(l)) };
}
const reordered = (l) => { const o = orderShift(l); return o.front.length + o.behind.length > 0; };
function addFrameLink() {
  const f = FR.root && FR.root.querySelector(".frame-linkform");
  if (!f) return;
  const v = (c) => f.querySelector("." + c).value;
  if (!v("lf-url").trim()) return f.querySelector(".lf-url").focus();
  const l = parseLink(v("lf-url"), v("lf-from"), v("lf-to"));
  if (!l) { setSaveState("That isn't a web link (it must start with http:// or https://)", "err"); return f.querySelector(".lf-url").focus(); }
  l.use = "reference";
  l.note = v("lf-note").trim();
  FR.links.push(l);
  f.querySelectorAll("input").forEach((i) => (i.value = ""));
  appActivity("frame", "Added a reference video to the frame", "info", { url: l.url, start: l.start, end: l.end });
  drawFrameEditor();
  f.querySelector(".lf-url").focus();
}
const linkRange = (l) => l.start == null && l.end == null ? "whole video" : (l.start != null ? fmt(l.start) : "start") + (l.end != null ? " – " + fmt(l.end) : l.start != null ? " on" : "");
const linkName = (l) => l.kind === "youtube" ? "YouTube · " + l.video_id : new URL(l.url).hostname.replace(/^www\./, "");
/* ---------- arrows: a line from one point to another with a head, on top of everything ---------- */
const SVGNS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
// the head's three corners for an arrow (frame pixels)
function arrowHead(a, size) {
  const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1), s = size || Math.max(18, FR.H * 0.038);
  const p = (d, t) => [a.x2 - s * Math.cos(ang + t) * d, a.y2 - s * Math.sin(ang + t) * d];
  return [[a.x2, a.y2], p(1, 0.45), p(1, -0.45)];
}
function arrowDir(a) {
  const ang = (Math.atan2(a.y2 - a.y1, a.x2 - a.x1) * 180) / Math.PI;
  const names = ["right", "down-right", "down", "down-left", "left", "up-left", "up", "up-right"];
  return names[((Math.round(ang / 45) % 8) + 8) % 8];
}
function drawArrows(stage, sc) {
  const arrows = FR.layers.filter((l) => l.kind === "arrow");
  const svg = svgEl("svg", { class: "frame-arrows", viewBox: "0 0 " + FR.W + " " + FR.H, width: FR.W * sc, height: FR.H * sc });
  const lw = Math.max(4, FR.H * 0.008);
  for (const l of arrows) {
    const a = l.arrow, g = svgEl("g", { class: "frame-arrow" + (l === FR.sel ? " sel" : "") });
    const mx = (a.x1 + a.x2) / 2, my = (a.y1 + a.y2) / 2;
    const end = arrowHead(a), hx = (end[1][0] + end[2][0]) / 2, hy = (end[1][1] + end[2][1]) / 2;
    const line = { x1: a.x1, y1: a.y1, x2: hx, y2: hy };
    g.append(
      svgEl("line", Object.assign({ class: "hit", "stroke-width": 26 / sc }, line)),
      svgEl("line", Object.assign({ class: "edge", "stroke-width": lw + 4 }, line)),
      svgEl("polygon", { class: "edge", points: end.map((q) => q.join(",")).join(" "), "stroke-width": 4 }),
      svgEl("line", Object.assign({ class: "body", "stroke-width": lw }, line)),
      svgEl("polygon", { class: "head", points: end.map((q) => q.join(",")).join(" ") }));
    if (l.label) { const t = svgEl("text", { x: mx, y: my - lw * 2.5, "font-size": FR.H * 0.034 }); t.textContent = l.label; g.appendChild(t); }
    g.addEventListener("pointerdown", (e) => startArrowDrag(e, l, "move"));
    if (l === FR.sel) {
      for (const end of ["from", "to"]) {
        const h = svgEl("circle", { class: "frame-arrow-h", cx: end === "from" ? a.x1 : a.x2, cy: end === "from" ? a.y1 : a.y2, r: 7 / sc, "stroke-width": 2 / sc });
        h.addEventListener("pointerdown", (e) => startArrowDrag(e, l, end));
        g.appendChild(h);
      }
    }
    svg.appendChild(g);
  }
  stage.classList.toggle("drawing", !!FR.arrowMode);
  const btn = FR.root.querySelector(".frame-arrowbtn");
  if (btn) { btn.textContent = FR.arrowMode ? "Drag on the frame…" : "+ Arrow"; btn.classList.toggle("on", !!FR.arrowMode); }
  stage.appendChild(svg);
}
function drawNewArrow(e) {
  e.preventDefault();
  const rect = FR.stage.getBoundingClientRect(), sc = FR.scale;
  const x = (e.clientX - rect.left) / sc, y = (e.clientY - rect.top) / sc;
  FR.nArrow = (FR.nArrow || 0) + 1;
  const l = { name: "Arrow " + FR.nArrow, kind: "arrow", label: "", ref: null, canvas: null, removed: false, before: null, box: null, arrow: { x1: x, y1: y, x2: x, y2: y } };
  FR.layers.push(l);
  FR.arrowMode = false;
  FR.sel = l;
  drawFrameEditor();
  startArrowDrag(e, l, "to", true);
}
// drags an end (snapping to the centre, edges and pieces like a piece does; Shift keeps it to 45° steps) or the whole arrow
function startArrowDrag(e, l, mode, isNew) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  if (FR.sel !== l) { FR.sel = l; drawFrameEditor(); }
  const rect = FR.stage.getBoundingClientRect(), sc = FR.scale;
  const P = (ev) => ({ x: (ev.clientX - rect.left) / sc, y: (ev.clientY - rect.top) / sc });
  const p0 = P(e), a0 = Object.assign({}, l.arrow), targets = snapTargets(l), thr = 6 / sc;
  const move = (ev) => {
    const p = P(ev), a = l.arrow;
    if (mode === "move") { const dx = p.x - p0.x, dy = p.y - p0.y; Object.assign(a, { x1: a0.x1 + dx, y1: a0.y1 + dy, x2: a0.x2 + dx, y2: a0.y2 + dy }); }
    else {
      const k = mode === "from" ? ["x1", "y1", "x2", "y2"] : ["x2", "y2", "x1", "y1"];
      let x = p.x, y = p.y;
      if (ev.shiftKey) {
        const ox = a0[k[2]], oy = a0[k[3]], ang = Math.round(Math.atan2(y - oy, x - ox) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(x - ox, y - oy);
        x = ox + len * Math.cos(ang); y = oy + len * Math.sin(ang);
      } else if (!ev.altKey) { x += snapShift([x], targets.x, thr); y += snapShift([y], targets.y, thr); }
      a[k[0]] = x; a[k[1]] = y;
      showGuides(l, { x, y, w: 0, h: 0, rot: 0 });
    }
    drawFrameEditor();
    if (mode !== "move") showGuides(l, { x: mode === "from" ? a.x1 : a.x2, y: mode === "from" ? a.y1 : a.y2, w: 0, h: 0, rot: 0 });
  };
  const up = () => {
    removeEventListener("pointermove", move); removeEventListener("pointerup", up);
    const a = l.arrow;
    // a click without a drag still gives an arrow to adjust
    if (isNew && Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 12) { a.x2 = Math.min(FR.W - 10, a.x1 + FR.W * 0.18); }
    clearGuides();
    drawFrameEditor();
    if (isNew) { appActivity("frame", "Drew an arrow on the frame", "info"); setTimeout(() => { const i = FR.root && FR.root.querySelector(".frame-label input"); if (i) i.focus(); }, 30); }
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}
function paintArrow(g, l) {
  const a = l.arrow, end = arrowHead(a), lw = Math.max(4, FR.H * 0.008);
  const hx = (end[1][0] + end[2][0]) / 2, hy = (end[1][1] + end[2][1]) / 2;
  const path = () => { g.beginPath(); g.moveTo(a.x1, a.y1); g.lineTo(hx, hy); };
  const head = () => { g.beginPath(); g.moveTo(...end[0]); g.lineTo(...end[1]); g.lineTo(...end[2]); g.closePath(); };
  g.save();
  g.lineCap = "round"; g.lineJoin = "round";
  g.strokeStyle = "rgba(0,0,0,.75)"; g.lineWidth = lw + 4; path(); g.stroke(); head(); g.lineWidth = 4; g.stroke();
  g.strokeStyle = "#ffd400"; g.lineWidth = lw; path(); g.stroke();
  g.fillStyle = "#ffd400"; head(); g.fill();
  if (l.label) {
    g.font = "700 " + FR.H * 0.034 + "px \"Segoe UI\", sans-serif";
    g.textAlign = "center"; g.textBaseline = "alphabetic";
    const x = (a.x1 + a.x2) / 2, y = (a.y1 + a.y2) / 2 - lw * 2.5;
    g.lineWidth = 5; g.strokeStyle = "rgba(0,0,0,.85)"; g.strokeText(l.label, x, y);
    g.fillStyle = "#ffd400"; g.fillText(l.label, x, y);
  }
  g.restore();
}
function addFrameText() {
  FR.nText = (FR.nText || 0) + 1;
  const l = { name: "Text " + FR.nText, kind: "newtext", text: "Your text", style: "title", color: "#ffffff", label: "", ref: null, removed: false, before: null };
  l.canvas = textLayerCanvas(l);
  const off = ((FR.nText - 1) % 5) * FR.H * 0.06;
  l.box = { x: FR.W / 2, y: FR.H * 0.3 + off, w: l.canvas.width, h: l.canvas.height, rot: 0 };
  FR.layers.push(l);
  FR.sel = l;
  appActivity("frame", "Added " + l.name + " to the frame", "info");
  drawFrameEditor();
  setTimeout(() => { const t = FR.root && FR.root.querySelector(".frame-text textarea"); if (t) { t.focus(); t.select(); } }, 30);
}
// new words, style or colour: drawn again at the size it has now (its width and height scale together)
function restyleText(l) {
  const s = l.box.w / l.canvas.width;
  l.canvas = textLayerCanvas(l);
  l.box.w = l.canvas.width * s;
  l.box.h = l.canvas.height * s;
  drawFrameEditor();
}
function addFrameBox() {
  FR.nBox++;
  const b = { x: FR.W / 2, y: FR.H / 2, w: FR.W * 0.3, h: FR.H * 0.3, rot: 0 };
  const l = { name: "Box " + FR.nBox, kind: "box", label: "", ref: null, canvas: null, removed: false, before: null, box: b };
  FR.layers.push(l);
  FR.sel = l;
  drawFrameEditor();
  setTimeout(() => { const i = FR.root && FR.root.querySelector(".frame-label input"); if (i) i.focus(); }, 30);
}
// pictures, videos and sounds Alex adds: a picture or video goes on the frame as a piece (fitted inside 40% of it,
// a little apart from the last one), a sound only in the list. The file uploads with the request when it's attached.
function loadFrameVisual(f, kind) {
  const url = URL.createObjectURL(f);
  return new Promise((ok, fail) => {
    const done = (x) => {
      const [w, h] = mediaSize(x), s = Math.min(1, 1280 / Math.max(w, h));
      const cv = frameCanvas(w * s, h * s);
      cv.getContext("2d").drawImage(x, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      ok(cv);
    };
    const bad = () => { URL.revokeObjectURL(url); fail(new Error("can't read " + f.name)); };
    if (kind === "image") { const i = new Image(); i.onload = () => done(i); i.onerror = bad; i.src = url; return; }
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.onloadedmetadata = () => { v.currentTime = Math.min(0.5, (v.duration || 0) / 2); };
    v.onseeked = () => done(v);
    v.onerror = bad;
    v.src = url;
  });
}
async function addFrameMedia(list) {
  if (!FR.open) return;
  let last = null;
  for (const f of Array.from(list || [])) {
    const kind = fileKind(f.type);
    const key = "a" + ++FR.nAdd;
    if (kind === "audio") {
      last = { name: "Sound: " + f.name, kind: "sound", key, file: f, fileKind: kind, label: "", ref: null, canvas: null, removed: false, before: null, box: null };
    } else if (kind === "image" || kind === "video") {
      let cv;
      try { cv = await loadFrameVisual(f, kind); } catch (err) { setSaveState("Could not add it: " + err.message, "err"); continue; }
      const s = Math.min((FR.W * 0.4) / cv.width, (FR.H * 0.4) / cv.height);
      const off = ((FR.nAdd - 1) % 5) * FR.H * 0.04;
      last = { name: (kind === "video" ? "Video: " : "Picture: ") + f.name, kind: "media", key, file: f, fileKind: kind, label: "", ref: null, canvas: cv, removed: false, before: null,
        box: { x: FR.W / 2 + off, y: FR.H / 2 + off, w: cv.width * s, h: cv.height * s, rot: 0 } };
    } else { setSaveState(f.name + ": only pictures, videos and sounds go on the frame", "err"); continue; }
    if (!FR.open) return;
    FR.layers.push(last);
    appActivity("frame", "Added " + last.name + " to the frame", "info");
  }
  if (!last || !FR.open) return;
  FR.sel = last;
  drawFrameEditor();
  setTimeout(() => { const i = FR.root && FR.root.querySelector(".frame-label input"); if (i) i.focus(); }, 30);
}
const moved = (l) => !!l.before && ["x", "y", "w", "h", "rot"].some((k) => Math.abs(l.box[k] - l.before[k]) > 0.5);
const changed = (l) => addedLayer(l) || l.removed || moved(l) || reordered(l);
function drawFrameEditor() {
  if (!FR.open) return;
  const stage = FR.stage;
  const wrap = stage.parentNode;
  const sw = Math.max(200, Math.min(wrap.clientWidth - 32, innerHeight * 0.72 * FR.W / FR.H));
  stage.style.width = sw + "px";
  stage.style.height = (sw * FR.H) / FR.W + "px";
  const sc = (FR.scale = sw / FR.W);
  stage.innerHTML = "";
  FR.layers.forEach((l, i) => {
    if (!l.box) return;
    if (moved(l) && !l.removed) stage.appendChild(frameGhost(l.before, sc));
    const d = el("div", "frame-el" + (l === FR.sel ? " sel" : "") + (l.removed ? " removed" : "") + (l.kind === "box" ? " box" : ""));
    d.style.zIndex = i + 1;
    placeEl(d, l.box, sc);
    if (l.canvas) { const c = l.canvas; c.className = "frame-img"; d.appendChild(c); }
    if (l.kind === "box") d.appendChild(el("span", "frame-boxlab", l.label || l.name));
    d.addEventListener("pointerdown", (e) => startFrameDrag(e, l, "move"));
    if (l.kind === "newtext") d.addEventListener("dblclick", () => { const t = FR.root.querySelector(".frame-text textarea"); if (t) { t.focus(); t.select(); } });
    if (l === FR.sel) {
      for (const c of ["nw", "ne", "sw", "se"]) {
        const h = el("div", "frame-h " + c);
        h.addEventListener("pointerdown", (e) => startFrameDrag(e, l, c));
        d.appendChild(h);
      }
      const r = el("div", "frame-rot");
      r.title = "Rotate";
      r.addEventListener("pointerdown", (e) => startFrameDrag(e, l, "rot"));
      d.appendChild(r);
    }
    stage.appendChild(d);
  });
  drawArrows(stage, sc);
  // the list beside it, top layer first
  const list = FR.root.querySelector(".frame-list");
  list.innerHTML = "";
  FR.layers.slice().reverse().forEach((l) => {
    const li = el("li", (l === FR.sel ? "sel" : "") + (l.removed ? " removed" : ""));
    const name = el("span", "nm", l.kind === "box" ? (l.label || l.name) : l.kind === "arrow" ? "➜ " + (l.label || l.name) : l.kind === "sound" ? "♪ " + l.file.name :
      l.kind === "newtext" ? textName(l) : l.name);
    li.title = l.name + (l.label && l.kind !== "box" ? "\n" + l.label : "");
    const st = el("span", "st", l.removed ? "removed" : l.key || l.kind === "newtext" ? "added" : changed(l) ? "changed" : "");
    const acts = el("span", "acts");
    if (l.box) {
      const vis = FR.layers.filter((x) => x.box);
      const fw = el("button", "mini", "▲"), bw = el("button", "mini", "▼");
      fw.title = "Bring forward (Ctrl+]; Ctrl+Shift+] to the front)";
      bw.title = "Send backward (Ctrl+[; Ctrl+Shift+[ to the back)";
      fw.disabled = vis[vis.length - 1] === l;
      bw.disabled = vis[0] === l;
      fw.onclick = (e) => { e.stopPropagation(); moveLayer(l, 1); };
      bw.onclick = (e) => { e.stopPropagation(); moveLayer(l, -1); };
      acts.append(fw, bw);
    }
    if (!addedLayer(l)) {
      const rm = el("button", "mini", l.removed ? "Keep" : "Remove");
      rm.title = l.removed ? "Bring it back" : "Mark it to come out of this frame";
      rm.onclick = (e) => { e.stopPropagation(); l.removed = !l.removed; drawFrameEditor(); };
      const rs = el("button", "mini", "Reset");
      rs.disabled = !moved(l) || l.removed;
      rs.onclick = (e) => { e.stopPropagation(); l.box = Object.assign({}, l.before); drawFrameEditor(); };
      acts.append(rs, rm);
    } else {
      const del = el("button", "mini", "Delete");
      del.onclick = (e) => { e.stopPropagation(); FR.layers = FR.layers.filter((x) => x !== l); if (FR.sel === l) FR.sel = null; drawFrameEditor(); };
      acts.appendChild(del);
    }
    li.append(name, st, acts);
    li.onclick = () => { FR.sel = l; drawFrameEditor(); };
    list.appendChild(li);
  });
  const ll = FR.root.querySelector(".frame-links");
  ll.innerHTML = "";
  FR.links.forEach((k, i) => {
    const li = el("li");
    const tx = el("span", "nm", linkName(k) + " · " + linkRange(k));
    li.title = k.url + (k.note ? "\n" + k.note : "");
    const x = el("button", "mini", "×");
    x.title = "Take this link off";
    x.onclick = () => { FR.links.splice(i, 1); drawFrameEditor(); };
    li.append(tx, x);
    if (k.note) li.appendChild(el("span", "lnote", k.note));
    ll.appendChild(li);
  });
  textControls();
  const lab = FR.root.querySelector(".frame-label");
  const inp = lab.querySelector("input");
  const labelled = FR.sel && addedLayer(FR.sel);
  lab.classList.toggle("hidden", !labelled);
  if (labelled) {
    if (document.activeElement !== inp) inp.value = FR.sel.label || "";
    const k = FR.sel.kind;
    lab.querySelector(".lbl").textContent = k === "box" ? "Box label" : k === "sound" ? "When it plays" : k === "arrow" ? "What the arrow means" : k === "newtext" ? "When and how it shows" : "What it's for";
    inp.placeholder = k === "box" ? "e.g. \"the logo goes here\"" : k === "sound" ? "e.g. \"a whoosh as I fly in\"" : k === "arrow" ? "e.g. \"I slide in from here\"" :
      k === "newtext" ? "e.g. \"pops in when I say decomp, 2 s\"" : "e.g. \"my logo, here the whole video\"";
    inp.oninput = () => {
      FR.sel.label = inp.value;
      const s = FR.stage.querySelector(".frame-el.sel .frame-boxlab");
      if (s) s.textContent = inp.value || FR.sel.name;
      const n = FR.root.querySelector(".frame-list li.sel .nm");
      if (n && FR.sel.kind === "box") n.textContent = inp.value || FR.sel.name;
      if (n && FR.sel.kind === "arrow") n.textContent = "➜ " + (inp.value || FR.sel.name);
      if (FR.sel.kind === "arrow") { FR.stage.querySelector(".frame-arrows").remove(); drawArrows(FR.stage, FR.scale); }
    };
  }
}
const textName = (l) => "T " + ((l.text || "").split("\n")[0] || l.name);
// the side panel for the selected text: its words, the timeline text style, a colour
function textControls() {
  const tx = FR.root.querySelector(".frame-text"), tl = FR.sel && FR.sel.kind === "newtext" ? FR.sel : null;
  tx.classList.toggle("hidden", !tl);
  if (!tl) return;
  const words = tx.querySelector("textarea");
  if (document.activeElement !== words) words.value = tl.text || "";
  words.oninput = () => {
    tl.text = words.value;
    restyleText(tl);
    const n = FR.root.querySelector(".frame-list li.sel .nm");
    if (n) n.textContent = textName(tl);
  };
  const styles = tx.querySelector(".ft-styles");
  styles.innerHTML = "";
  for (const [k, st] of Object.entries(TEXT_STYLES)) {
    const b = el("button", "chip" + (tl.style === k ? " on" : ""), st.label);
    b.type = "button";
    b.title = st.hint;
    b.onclick = () => { tl.style = k; restyleText(tl); };
    styles.appendChild(b);
  }
  const colors = tx.querySelector(".ft-colors");
  colors.innerHTML = "";
  for (const [c, name] of FRAME_TEXT_COLORS) {
    const b = el("button", "ft-swatch" + (tl.color === c ? " on" : ""));
    b.type = "button";
    b.title = name;
    b.style.background = c;
    b.onclick = () => { tl.color = c; restyleText(tl); };
    colors.appendChild(b);
  }
  const pick = el("input");
  pick.type = "color";
  pick.title = "Any colour";
  pick.value = /^#[0-9a-f]{6}$/i.test(tl.color) ? tl.color : "#ffffff";
  pick.onchange = () => { tl.color = pick.value; restyleText(tl); };
  colors.appendChild(pick);
}
function placeEl(d, b, sc) {
  d.style.left = (b.x - b.w / 2) * sc + "px";
  d.style.top = (b.y - b.h / 2) * sc + "px";
  d.style.width = b.w * sc + "px";
  d.style.height = b.h * sc + "px";
  d.style.transform = b.rot ? "rotate(" + b.rot + "deg)" : "";
}
function frameGhost(b, sc) {
  const g = el("div", "frame-ghost");
  placeEl(g, b, sc);
  return g;
}
/* ---------- guides: snapping to the frame's centre and edges and to the other pieces (like Figma) ---------- */
// a box's outline on screen (rotated boxes by the rectangle around them): left, centre, right / top, middle, bottom
function boxLines(b) {
  const r = (b.rot * Math.PI) / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  const hw = (b.w * c + b.h * s) / 2, hh = (b.w * s + b.h * c) / 2;
  return { x: [b.x - hw, b.x, b.x + hw], y: [b.y - hh, b.y, b.y + hh] };
}
// what a piece can line up with: the frame's edges and centre lines, and every other piece's edges and centre
function snapTargets(self) {
  const t = { x: [[0, "edge"], [FR.W / 2, "centre"], [FR.W, "edge"]], y: [[0, "edge"], [FR.H / 2, "centre"], [FR.H, "edge"]] };
  for (const l of FR.layers) {
    if (l === self || !l.box || l.removed) continue;
    const b = boxLines(l.box);
    b.x.forEach((v, i) => t.x.push([v, i === 1 ? "piece-centre" : "piece"]));
    b.y.forEach((v, i) => t.y.push([v, i === 1 ? "piece-centre" : "piece"]));
  }
  return t;
}
// the smallest shift (within thr) that puts one of the lines on a target, or 0
function snapShift(lines, targets, thr) {
  let best = null;
  for (const v of lines) for (const [tv] of targets) { const d = tv - v; if (Math.abs(d) <= thr && (best === null || Math.abs(d) < Math.abs(best))) best = d; }
  return best || 0;
}
// draws a line for every target the piece now sits exactly on
function showGuides(l, box) {
  clearGuides();
  box = box || (l && l.box);
  if (!box || !FR.stage) return;
  const sc = FR.scale, b = boxLines(box), t = snapTargets(l), seen = new Set();
  for (const ax of ["x", "y"]) {
    for (const v of b[ax]) {
      for (const [tv, kind] of t[ax]) {
        const k = ax + Math.round(tv);
        if (Math.abs(tv - v) > 0.5 || seen.has(k)) continue;
        seen.add(k);
        const g = el("div", "frame-guide " + ax + (kind === "centre" ? " centre" : ""));
        if (ax === "x") g.style.left = tv * sc + "px"; else g.style.top = tv * sc + "px";
        if (kind === "centre") g.title = "the frame's centre";
        FR.stage.appendChild(g);
      }
    }
  }
}
function clearGuides() { if (FR.stage) FR.stage.querySelectorAll(".frame-guide").forEach((g) => g.remove()); }
// pointer moves in frame pixels; resizing keeps the opposite corner where it is (in the box's own rotated frame)
function startFrameDrag(e, l, mode) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  if (FR.sel !== l) { FR.sel = l; drawFrameEditor(); }
  if (l.removed) return;
  const rect = FR.stage.getBoundingClientRect(), sc = FR.scale;
  const P = (ev) => ({ x: (ev.clientX - rect.left) / sc, y: (ev.clientY - rect.top) / sc });
  const p0 = P(e), b0 = Object.assign({}, l.box);
  const rad = (b0.rot * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const sgn = { nw: [-1, -1], ne: [1, -1], sw: [-1, 1], se: [1, 1] }[mode];
  const fixed = sgn && { x: b0.x - (sgn[0] * b0.w / 2) * cos + (sgn[1] * b0.h / 2) * sin, y: b0.y - (sgn[0] * b0.w / 2) * sin - (sgn[1] * b0.h / 2) * cos };
  const targets = snapTargets(l), thr = 6 / sc;
  const move = (ev) => {
    let p = P(ev);
    const snap = !ev.altKey;
    if (mode === "move") {
      l.box.x = b0.x + p.x - p0.x; l.box.y = b0.y + p.y - p0.y;
      if (snap) { const b = boxLines(l.box); l.box.x += snapShift(b.x, targets.x, thr); l.box.y += snapShift(b.y, targets.y, thr); }
    }
    else if (mode === "rot") {
      let a = (Math.atan2(p.y - b0.y, p.x - b0.x) * 180) / Math.PI + 90;
      a = ev.shiftKey ? Math.round(a / 15) * 15 : Math.abs(((a % 360) + 360) % 360) < 2 ? 0 : a;
      l.box.rot = Math.round((((a + 180) % 360 + 360) % 360 - 180) * 10) / 10;
    } else {
      // an upright piece's dragged corner snaps too (a stretched one exactly; one kept in shape on its main side)
      if (snap && !b0.rot) p = { x: p.x + snapShift([p.x], targets.x, thr), y: p.y + snapShift([p.y], targets.y, thr) };
      const dx = p.x - fixed.x, dy = p.y - fixed.y;
      const lx = (dx * cos + dy * sin) * sgn[0], ly = (-dx * sin + dy * cos) * sgn[1];
      let w = Math.max(12, lx), h = Math.max(12, ly);
      if (!ev.shiftKey && l.kind !== "box") { const s = Math.max(w / b0.w, h / b0.h); w = Math.max(12, b0.w * s); h = Math.max(12, b0.h * s); }
      l.box.w = w; l.box.h = h;
      l.box.x = fixed.x + (sgn[0] * w / 2) * cos - (sgn[1] * h / 2) * sin;
      l.box.y = fixed.y + (sgn[0] * w / 2) * sin + (sgn[1] * h / 2) * cos;
    }
    const d = FR.stage.querySelector(".frame-el.sel");
    if (d) placeEl(d, l.box, sc);
    if (mode === "rot") clearGuides(); else showGuides(l);
  };
  const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); drawFrameEditor(); };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}

/* ---------- the result: before and after pictures, and the layout as data ---------- */
function renderFramePng(which) {
  const cv = frameCanvas(FR.W, FR.H), g = cv.getContext("2d");
  g.fillStyle = "#000";
  g.fillRect(0, 0, FR.W, FR.H);
  for (const l of FR.layers) {
    const b = which === "before" ? l.before : l.removed ? null : l.box;
    if (!b) continue;
    g.save();
    g.translate(b.x, b.y);
    g.rotate((b.rot * Math.PI) / 180);
    if (l.canvas) g.drawImage(l.canvas, -b.w / 2, -b.h / 2, b.w, b.h);
    else {
      g.lineWidth = Math.max(3, FR.H / 180);
      g.setLineDash([FR.H / 40, FR.H / 80]);
      g.strokeStyle = "#e0566f";
      g.fillStyle = "rgba(224,86,111,.18)";
      g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
      g.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
      g.setLineDash([]);
      g.fillStyle = "#fff";
      g.font = "600 " + FR.H / 26 + "px \"Segoe UI\", sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(l.label || l.name, 0, 0, b.w * 0.92);
    }
    g.restore();
  }
  if (which === "after") FR.layers.filter((l) => l.kind === "arrow").forEach((l) => paintArrow(g, l));
  return new Promise((r) => cv.toBlob(r, "image/png"));
}
const fracBox = (b) => b && { x: round3(b.x / FR.W), y: round3(b.y / FR.H), w: round3(b.w / FR.W), h: round3(b.h / FR.H), rot: Math.round(b.rot * 10) / 10 };
function describeChange(l) {
  if (l.kind === "sound") return "Added sound “" + l.file.name + "”" + (l.label ? ": " + l.label : " (no note on when it plays)");
  const n = l.kind === "box" ? "Box" + (l.label ? " “" + l.label + "”" : "") : l.name;
  const pos = (b) => {
    const h = b.x < FR.W * 0.36 ? "left" : b.x > FR.W * 0.64 ? "right" : "centre";
    const v = b.y < FR.H * 0.36 ? "top" : b.y > FR.H * 0.64 ? "bottom" : "middle";
    return v === "middle" && h === "centre" ? "the centre" : v === "middle" ? "the middle " + h : v + " " + h;
  };
  const pc = (x) => Math.round(x * 100) + "%";
  if (l.kind === "arrow") {
    const a = l.arrow;
    return "Arrow" + (l.label ? " “" + l.label + "”" : "") + ": from " + pos({ x: a.x1, y: a.y1 }) + " to " + pos({ x: a.x2, y: a.y2 }) + ", pointing " + arrowDir(a);
  }
  const ord = orderShift(l), names = (a) => a.map((o) => o.name).join(", ");
  const above = FR.layers.slice(FR.layers.indexOf(l) + 1).filter((o) => o.box && !o.removed);
  const stack = (ord.front.length ? "; now in front of " + names(ord.front) : "") + (ord.behind.length ? "; now behind " + names(ord.behind) : "");
  if (l.kind === "media") return "Added " + (l.fileKind === "image" ? "picture" : "video") + " “" + l.file.name + "”" + (l.label ? " (" + l.label + ")" : "") + ": placed at " + pos(l.box) + ", " +
    pc(l.box.w / FR.W) + " of the width × " + pc(l.box.h / FR.H) + " of the height" + (Math.abs(l.box.rot) > 0.5 ? ", rotated " + Math.abs(l.box.rot) + "° " + (l.box.rot > 0 ? "clockwise" : "anticlockwise") : "") +
    (above.length ? "; behind " + names(above) : "; on top");
  if (l.kind === "newtext") return "Added text “" + (l.text || "").replace(/\n/g, " / ") + "” (" + ((TEXT_STYLES[l.style] || {}).label || l.style) + " style, " +
    (FRAME_TEXT_COLORS.find((c) => c[0] === l.color) || [0, l.color])[1] + ")" + (l.label ? " (" + l.label + ")" : "") + ": placed at " + pos(l.box) + ", " +
    pc(l.box.w / FR.W) + " of the width × " + pc(l.box.h / FR.H) + " of the height" +
    (Math.abs(l.box.rot) > 0.5 ? ", rotated " + Math.abs(l.box.rot) + "° " + (l.box.rot > 0 ? "clockwise" : "anticlockwise") : "") + (above.length ? "; behind " + names(above) : "");
  if (l.kind === "box") return n + ": marked at " + pos(l.box) + ", " + pc(l.box.w / FR.W) + " of the width × " + pc(l.box.h / FR.H) + " of the height";
  if (l.removed) return n + ": remove it from this frame";
  const a = l.before, b = l.box, out = [];
  const dx = (b.x - a.x) / FR.W, dy = (b.y - a.y) / FR.H;
  if (Math.abs(dx) > 0.005 || Math.abs(dy) > 0.005) {
    const dir = [Math.abs(dy) > 0.005 ? (dy < 0 ? "up " : "down ") + pc(Math.abs(dy)) : "", Math.abs(dx) > 0.005 ? (dx < 0 ? "left " : "right ") + pc(Math.abs(dx)) : ""].filter(Boolean).join(" and ");
    out.push("moved " + dir + " (to " + pos(b) + ")");
  }
  const sw = b.w / a.w, sh = b.h / a.h;
  if (Math.abs(sw - 1) > 0.01 || Math.abs(sh - 1) > 0.01) {
    out.push(Math.abs(sw - sh) < 0.01 ? (sw < 1 ? "shrunk" : "enlarged") + " to " + pc(sw) + " of its size" : "resized to " + pc(sw) + " wide × " + pc(sh) + " high (stretched)");
  }
  if (Math.abs(b.rot - a.rot) > 0.5) out.push("rotated " + Math.abs(b.rot) + "° " + (b.rot > 0 ? "clockwise" : "anticlockwise"));
  return n + ": " + out.join(", ") + (out.length ? stack : stack.replace(/^; n/, "N"));
}
async function attachFrame() {
  const ch = FR.layers.filter(changed);
  if (!ch.length && !FR.links.length && !confirm("Nothing is changed yet. Attach the frame as it is?")) return;
  // the layout is read now and the editor is locked while the pictures are made, so they always match
  const frame = {
    t: round3(FR.t), anchor: anchorFor(FR.t), size: [FR.W, FR.H],
    layers: FR.layers.map((l) => Object.assign({ name: l.kind === "box" ? l.label || l.name : l.name, kind: l.kind, ref: l.ref,
      before: fracBox(l.before), after: l.removed ? null : fracBox(l.box), removed: !!l.removed, changed: changed(l) },
      l.key ? { key: l.key, label: l.label || "" } : {},
      l.kind === "newtext" ? { text: l.text || "", style: l.style, color: l.color, label: l.label || "" } : {},
      l.kind === "arrow" ? { label: l.label || "", from: { x: round3(l.arrow.x1 / FR.W), y: round3(l.arrow.y1 / FR.H) }, to: { x: round3(l.arrow.x2 / FR.W), y: round3(l.arrow.y2 / FR.H) } } : {}, l.z0 != null && reordered(l) ? { z_before: l.z0 } : {})),
    changes: ch.map(describeChange).concat(FR.links.map((k) => "Reference video " + k.url + " (" + linkRange(k) + ")" + (k.note ? ": " + k.note : ""))),
    links: FR.links.map((k) => ({ url: k.url, kind: k.kind, video_id: k.video_id, start: k.start, end: k.end, note: k.note || "" })),
    _layers: FR.layers.map((l) => Object.assign({}, l, { box: l.box && Object.assign({}, l.box) }, l.arrow ? { arrow: Object.assign({}, l.arrow) } : {})),
    _links: FR.links.map((k) => Object.assign({}, k)),
  };
  FR.root.classList.add("busy");
  const ok = FR.root.querySelector(".modal-foot .accent");
  ok.textContent = "Attaching…";
  const stamp = fmt(FR.t).replace(/[:.]/g, "-");
  const [before, after] = await Promise.all([renderFramePng("before"), renderFramePng("after")]);
  // a frame already attached is replaced
  S.composer.files = S.composer.files.filter((p) => !p.frame);
  for (const [blob, nm] of [[before, "frame-" + stamp + "-before.png"], [after, "frame-" + stamp + "-after.png"]]) {
    const f = new File([blob], nm, { type: "image/png" });
    S.composer.files.push({ file: f, kind: "image", url: URL.createObjectURL(f), progress: 0, frame: nm.includes("-after") ? "after" : "before" });
  }
  // his own pictures, videos and sounds go up with it
  for (const l of FR.layers.filter((x) => x.file)) {
    S.composer.files.push({ file: l.file, kind: l.fileKind, url: l.fileKind === "audio" ? null : URL.createObjectURL(l.file), progress: 0, frame: "layer", frameKey: l.key });
    S.composer.tags.add(l.fileKind === "audio" ? "Audio" : "B-roll");
  }
  // the reference videos also show on the request as links (replacing the ones an earlier attach put there)
  S.composer.links = S.composer.links.filter((k) => !k.from_frame).concat(FR.links.map((k) => Object.assign({}, k, { from_frame: true })));
  S.composer.frame = frame;
  if (!S.composer.tags.size) S.composer.tags.add("Effects");
  appActivity("frame", "Attached an edited frame at " + fmt(FR.t), "info", { changes: S.composer.frame.changes });
  closeFrameEditor(true);
  renderTagChips();
  renderPendingFiles();
  renderPendingLinks();
  showTab("notes");
  const ta = $("#noteText");
  if (!ta.value.trim() && ch.length) ta.placeholder = "Say what the frame shows, e.g. \"make the B-roll a small box top right like this\"";
  ta.focus();
}
// the attached frame's row in the composer (re-open to change it, or take it off)
function frameChip() {
  const f = S.composer.frame;
  if (!f) return null;
  const d = el("div", "file frame-chip");
  const info = el("div");
  info.append(el("div", "fname", "Edited frame · " + fmt(f.t)),
    el("div", "fmeta", (f.changes.length ? f.changes.length + " change" + (f.changes.length === 1 ? "" : "s") : "no changes") + frameFilesNote(f)));
  const ed = el("button", "mini", "Edit");
  ed.type = "button";
  ed.disabled = S.uploading;
  ed.onclick = () => { if (Math.abs(S.composer.from - f.t) > 0.001) S.composer.from = f.t; openFrameEditor(); };
  const x = el("button", "x", "×");
  x.type = "button";
  x.disabled = S.uploading;
  x.onclick = () => { S.composer.files.filter((p) => p.frame).forEach((p) => p.url && URL.revokeObjectURL(p.url)); S.composer.files = S.composer.files.filter((p) => !p.frame); S.composer.links = S.composer.links.filter((k) => !k.from_frame); S.composer.frame = null; renderPendingFiles(); renderPendingLinks(); };
  const aft = S.composer.files.find((p) => p.frame === "after");
  d.append(aft ? thumbFor("image", aft.url, "") : el("div", "thumb", "✎"), info, ed, x);
  d.title = f.changes.join("\n");
  return d;
}
function frameFilesNote(f) {
  const n = (k) => f.layers.filter((l) => l.kind === k).length;
  const p = n("media"), s = n("sound"), t = n("newtext");
  const k = (f.links || []).length;
  return (p ? " · " + p + " picture" + (p === 1 ? "" : "s") : "") + (s ? " · " + s + " sound" + (s === 1 ? "" : "s") : "") +
    (t ? " · " + t + " text" + (t === 1 ? "" : "s") : "") +
    (k ? " · " + k + " reference video" + (k === 1 ? "" : "s") : "");
}
// the note's "frame" with the uploaded files' paths (called by submitNote; media[i] is S.composer.files[i] uploaded)
function frameForNote(media) {
  const f = S.composer.frame;
  if (!f) return null;
  const out = Object.assign({}, f);
  delete out._layers;
  delete out._links;
  const at = (fn) => { const i = S.composer.files.findIndex(fn); return (i >= 0 && media[i] && media[i].file) || null; };
  out.before_png = at((p) => p.frame === "before");
  out.after_png = at((p) => p.frame === "after");
  out.layers = f.layers.map((l) => {
    if (!l.key) return l;
    const o = Object.assign({}, l, { file: at((p) => p.frameKey === l.key) });
    delete o.key;
    return o;
  });
  return out;
}
