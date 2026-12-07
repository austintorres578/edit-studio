/* Edit Studio: green screen. A clip on the Video track can carry
     "key": {"on": true, "color": [r, g, b], "similarity": 0.12, "blend": 0.06, "spill": 0.6,
             "crop": [left, top, right, bottom], "bg": {"src": "<library id>", "in": 0} | null}
   The player keys it live with WebGL (the same maths as the export's ffmpeg chromakey + despill, BT.709 chroma), with the
   background filling the frame behind you. The same WebGL layer draws every graded clip: its colour grade as a 3D LUT
   (the server bakes it from grade.py, the same LUT the export uses) and its vignette.
   Loaded before app.js; app.js calls initKey(), renderKey() and renderKeyPanel(). */
"use strict";

const KEY_DEFAULT = { on: true, color: [0, 177, 64], similarity: 0.12, blend: 0.06, spill: 0.6, crop: [0, 0, 0, 0], bg: null };
const K = { gl: null, canvas: null, prog: null, loc: {}, tfg: null, tbg: null, bgEls: new Map(), picking: false, before: null };
const keyOf = (c) => (c && c.key && c.key.on ? c.key : null);

const KEY_VS = "attribute vec2 p; varying vec2 uv; void main(){ uv = (p + 1.0) * 0.5; gl_Position = vec4(p, 0.0, 1.0); }";
const KEY_FS = `precision mediump float;
varying vec2 uv;
uniform sampler2D fg, bg, lut;
uniform vec4 fgRect, crop, vig;
uniform vec2 bgOff, bgSc;
uniform vec3 keyc;
uniform float sim, blend, spill, aspect;
uniform int hasBg, chan, keyOn, lutOn;
vec3 lut3(vec3 c) {   // a 33-point 3D LUT stored as 33 tiles (blue) of red x green, trilinear
  float n = 33.0;
  float b = clamp(c.b, 0.0, 1.0) * (n - 1.0);
  float b0 = floor(b), b1 = min(b0 + 1.0, n - 1.0);
  float x = clamp(c.r, 0.0, 1.0) * (n - 1.0) + 0.5, y = (clamp(c.g, 0.0, 1.0) * (n - 1.0) + 0.5) / n;
  vec3 a = texture2D(lut, vec2((b0 * n + x) / (n * n), y)).rgb;
  vec3 d = texture2D(lut, vec2((b1 * n + x) / (n * n), y)).rgb;
  return mix(a, d, b - b0);
}
vec2 cbcr(vec3 c) {   // BT.709 limited-range chroma, 0..1 units (as ffmpeg chromakey sees an HD frame)
  return 0.8784 * vec2(-0.1146 * c.r - 0.3854 * c.g + 0.5 * c.b, 0.5 * c.r - 0.4542 * c.g - 0.0458 * c.b);
}
void main() {
  vec3 back = hasBg == 1 ? texture2D(bg, bgOff + uv * bgSc).rgb : vec3(0.0);
  vec2 f = (uv - fgRect.xy) / (fgRect.zw - fgRect.xy);
  vec3 col = back;
  if (f.x >= 0.0 && f.y >= 0.0 && f.x <= 1.0 && f.y <= 1.0) {
    vec3 c = texture2D(fg, f).rgb;
    float a = 1.0;
    if (keyOn == 1) {
      float d = length(cbcr(c) - cbcr(keyc)) / 1.41421356;
      a = blend > 0.0001 ? clamp((d - sim) / blend, 0.0, 1.0) : (d > sim ? 1.0 : 0.0);
      if (f.x < crop.x || f.x > 1.0 - crop.z || f.y < crop.w || f.y > 1.0 - crop.y) a = 0.0;
      if (chan == 1) { float s = max(c.g - (c.r + c.b) * 0.5, 0.0); c.g -= s * spill; }
      else { float s = max(c.b - (c.r + c.g) * 0.5, 0.0); c.b -= s * spill; }
    }
    col = mix(back, c, a);
  }
  if (lutOn == 1) col = lut3(col);
  if (abs(vig.x) > 0.0001) {   // FilmCraft's vignette: amount, midpoint, roundness, feather
    float nx = (uv.x - 0.5) * 2.0 * pow(aspect, clamp(vig.z, -1.0, 1.0)), ny = (uv.y - 0.5) * 2.0;
    float e = clamp((length(vec2(nx, ny)) / 1.41421356 - vig.y * 0.9) / (max(vig.w, 0.01) * 0.9), 0.0, 1.0);
    float k = 1.0 + vig.x * 0.2 * e * e * (3.0 - 2.0 * e);
    col = vig.x < 0.0 ? col * max(k, 0.0) : col + (1.0 - col) * (k - 1.0);
  }
  gl_FragColor = vec4(col, 1.0);
}`;

function initKey() {
  K.canvas = el("canvas", "keylayer hidden");
  $("#program").insertBefore(K.canvas, overBox);
  const gl = (K.gl = K.canvas.getContext("webgl", { premultipliedAlpha: false, preserveDrawingBuffer: true }));
  if (!gl) return;
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = (K.prog = gl.createProgram());
  gl.attachShader(p, sh(gl.VERTEX_SHADER, KEY_VS));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, KEY_FS));
  gl.linkProgram(p);
  gl.useProgram(p);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const ap = gl.getAttribLocation(p, "p");
  gl.enableVertexAttribArray(ap);
  gl.vertexAttribPointer(ap, 2, gl.FLOAT, false, 0, 0);
  for (const n of ["fg", "bg", "lut", "fgRect", "crop", "vig", "bgOff", "bgSc", "keyc", "sim", "blend", "spill", "aspect", "hasBg",
    "chan", "keyOn", "lutOn"]) K.loc[n] = gl.getUniformLocation(p, n);
  const tex = (unit) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  };
  K.tfg = tex(0);
  K.tbg = tex(1);
  K.tlut = tex(2);
  gl.uniform1i(K.loc.fg, 0);
  gl.uniform1i(K.loc.bg, 1);
  gl.uniform1i(K.loc.lut, 2);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  $("#screen").addEventListener("click", pickClick, true);
}

// the background's element for a keyed clip (video backgrounds loop, starting at bg.in when the clip starts).
// One element per background file, shared by every clip that uses it: when the next clip carries on where the last
// one's background left off (bg.in continuous), it keeps playing straight through the cut instead of loading again.
function bgEl(c) {
  const k = keyOf(c);
  const it = k && k.bg && item(k.bg.src);
  if (!it) return null;
  let x = K.bgEls.get(it.id);
  if (!x && ready(it)) {
    if (it.kind === "image") { x = new Image(); x.src = fileUrl(it.file); }
    else { x = document.createElement("video"); x.muted = true; x.preload = "auto"; x.playsInline = true; x.src = playUrl(it); }
    x.dataset.src = it.id;
    K.bgEls.set(it.id, x);
  }
  return x;
}
function smallStill(img) {
  const w = img.naturalWidth, h = img.naturalHeight, s = Math.min(1, 1920 / w);
  if (s >= 1) return img;
  if (img._small) return img._small;
  const cv = document.createElement("canvas");
  cv.width = Math.round(w * s); cv.height = Math.round(h * s);
  cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
  return (img._small = cv);
}
function syncBg(x, c, L, t, playing) {
  const k = keyOf(c);
  if (!x || x.tagName !== "VIDEO" || !k || !k.bg) return;
  const it = item(k.bg.src);
  const span = Math.max(0.1, (it.duration || 1) - (k.bg.in || 0));
  const target = (k.bg.in || 0) + ((t - L.start) % span);
  if (Math.abs(x.currentTime - target) > 0.3 || (!playing && Math.abs(x.currentTime - target) > 0.04)) x.currentTime = target;
  x.playbackRate = speed();
  if (playing && x.paused) x.play().catch(() => {});
  if (!playing && !x.paused) x.pause();
}

/* ---------- the grade: the LUT the server bakes from grade.py ---------- */
const GRADE_KEYS = ["temperature", "tint", "exposure", "contrast", "highlights", "shadows", "whites", "blacks", "vibrance", "faded", "look"];
function gradeOn(c) {
  if (!c) return false;
  const g = c.grade || {};
  const plain = GRADE_KEYS.every((k) => !+g[k]) && (g.saturation == null || +g.saturation === 100) &&
    !["shadow_tint", "highlight_tint"].some((k) => (g[k] || []).some((x) => Math.abs(x - 0.5) > 1e-4)) &&
    !["wheel_shadows", "wheel_midtones", "wheel_highlights"].some((k) => g[k] && +g[k][1] > 1e-5);
  return !plain || !isPlainLook(c.color);
}
const vignetteOf = (c) => (c && c.grade && c.grade.vignette && Math.abs(+c.grade.vignette[0]) > 1e-4 ? c.grade.vignette : null);
const fxOn = (c) => !!(keyOf(c) || gradeOn(c) || vignetteOf(c));
function lutFor(c) {
  const key = JSON.stringify({ grade: c.grade || {}, color: c.color || {} });
  if (K.lutKey === key) return K.lutReady;
  if (K.lutWant !== key) {
    K.lutWant = key;
    clearTimeout(K.lutTimer);
    K.lutTimer = setTimeout(() => {
      const img = new Image();
      img.onload = () => {
        if (K.lutWant !== key) return;
        const gl = K.gl;
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, K.tlut);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        K.lutKey = key;
        K.lutReady = true;
      };
      img.src = "/api/lut?g=" + encodeURIComponent(key);
    }, K.lutKey ? 90 : 0);
  }
  return K.lutReady && K.lutKey != null;             // the previous grade shows until the new LUT arrives
}

// draws the clip on top through WebGL when it has a green screen, a grade or a vignette (called every frame)
function renderKey() {
  if (!K.gl) return;
  const i = S.mode === "edit" ? locate(now()) : -1;
  const L = i >= 0 ? S.layout[i] : null;
  const k = L && keyOf(L.c);
  const v = S.curEl;
  const bgSrc = k && k.bg ? k.bg.src : null;
  for (const [src, x] of K.bgEls) if (src !== bgSrc) { if (x.tagName === "VIDEO" && !x.paused) x.pause(); }
  if (!L || !fxOn(L.c) || !v || S.cur !== i) { K.canvas.classList.add("hidden"); return; }
  K.canvas.classList.remove("hidden");
  const gl = K.gl;
  const box = $("#screen").getBoundingClientRect();
  const W = Math.min(1920, Math.round(box.width * (window.devicePixelRatio || 1)));
  const H = Math.round(W * box.height / Math.max(1, box.width));
  if (K.canvas.width !== W || K.canvas.height !== H) { K.canvas.width = W; K.canvas.height = H; }
  gl.viewport(0, 0, W, H);
  if (v.readyState < 2 || !v.videoWidth) return;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, K.tfg);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
  // the picture fits inside the frame (letterboxed), the background fills it
  const ar = v.videoWidth / v.videoHeight, car = W / H;
  const fw = ar > car ? 1 : ar / car, fh = ar > car ? car / ar : 1;
  // you, sized and placed over the background (key.fg; full frame by default). uv runs bottom-up, fg.y top-down
  const [s, fx, fy] = fgPlace(k);
  const w2 = fw * s, h2 = fh * s, x0 = fx * (1 - w2), y0 = (1 - fy) * (1 - h2);
  gl.uniform4f(K.loc.fgRect, x0, y0, x0 + w2, y0 + h2);
  gl.uniform1i(K.loc.keyOn, k ? 1 : 0);
  if (k) {
    const cr = k.crop || [0, 0, 0, 0];
    gl.uniform4f(K.loc.crop, cr[0], cr[1], cr[2], cr[3]);
    const col = k.color || KEY_DEFAULT.color;
    gl.uniform3f(K.loc.keyc, col[0] / 255, col[1] / 255, col[2] / 255);
    gl.uniform1f(K.loc.sim, k.similarity ?? KEY_DEFAULT.similarity);
    gl.uniform1f(K.loc.blend, k.blend ?? KEY_DEFAULT.blend);
    gl.uniform1f(K.loc.spill, k.spill ?? KEY_DEFAULT.spill);
    gl.uniform1i(K.loc.chan, col[2] > col[1] ? 2 : 1);
  }
  gl.uniform1i(K.loc.lutOn, gradeOn(L.c) && lutFor(L.c) ? 1 : 0);
  const vg = vignetteOf(L.c);
  gl.uniform4f(K.loc.vig, vg ? +vg[0] : 0, vg ? (vg[1] ?? 50) / 100 : 0.5, vg ? (vg[2] ?? 0) / 100 : 0, vg ? (vg[3] ?? 50) / 100 : 0.5);
  gl.uniform1f(K.loc.aspect, W / H);
  const x = bgEl(L.c);
  syncBg(x, L.c, L, now(), isPlaying());
  const bw = x ? x.videoWidth || x.naturalWidth : 0, bh = x ? x.videoHeight || x.naturalHeight : 0;
  const bgOk = x && bw && (x.tagName === "IMG" ? x.complete : x.readyState >= 2);
  // while a video background seeks (a cut to a clip whose background starts somewhere else), keep its last frame
  // on screen instead of flashing black
  const held = !bgOk && x && x.tagName === "VIDEO" && K.tbgVid === x;
  gl.uniform1i(K.loc.hasBg, bgOk || held ? 1 : 0);
  if (!bgOk && !held) K.tbgVid = null;
  if (bgOk) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, K.tbg);
    // a still only needs uploading once (a big photo re-uploaded every frame makes playback choppy), at most 1920 wide
    if (x.tagName !== "IMG") { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, x); K.tbgFor = null; K.tbgVid = x; }
    else if (K.tbgFor !== x) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, smallStill(x)); K.tbgFor = x; K.tbgVid = null; }
    const bar = bw / bh;              // cover: crop the background's long side to the frame's shape
    const sx = bar > car ? car / bar : 1, sy = bar > car ? 1 : bar / car;
    gl.uniform2f(K.loc.bgSc, sx, sy);
    gl.uniform2f(K.loc.bgOff, (1 - sx) / 2, (1 - sy) / 2);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/* ---------- picking the key colour ---------- */
// How far the screen colour's tint is from grey (the shader's units). Black, white and grey sit this far from the key,
// so "Remove" has to stay well under it or dark clothes and hair key out too (a dimly lit green is only ~0.1 from grey).
function keyReach(col) {
  const [r, g, b] = col.map((x) => x / 255);
  const cb = 0.8784 * (-0.1146 * r - 0.3854 * g + 0.5 * b), cr = 0.8784 * (0.5 * r - 0.4542 * g - 0.0458 * b);
  return Math.hypot(cb, cr) / Math.SQRT2;
}
// colour plus the strength and edge that fit it
// key.fg: {scale 0.2..1, x 0..1 (left..right), y 0..1 (top..bottom)} where you sit in the frame. x and y run -1..2 so
// you can sit against an edge even when you stand off-centre in the footage (beyond 0..1 the picture goes past the frame)
const FG_PLACES = [["Full frame", { scale: 1, x: 0.5, y: 0.5 }], ["Left third", { scale: 0.62, x: 0, y: 1 }],
  ["Right third", { scale: 0.62, x: 1, y: 1 }], ["Small, bottom right", { scale: 0.42, x: 1, y: 1 }], ["Small, bottom left", { scale: 0.42, x: 0, y: 1 }]];
function fgPlace(k) {
  const f = (k && k.fg) || {};
  return [clamp(+f.scale || 1, 0.2, 1), f.x == null ? 0.5 : clamp(+f.x, -1, 2), f.y == null ? 0.5 : clamp(+f.y, -1, 2)];
}
function keyFor(col) {
  const m = keyReach(col);
  return { color: col, similarity: +(0.5 * m).toFixed(3), blend: +(0.22 * m).toFixed(3) };
}
function frameSample(v, w) {
  const h = Math.round(w * v.videoHeight / v.videoWidth);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(v, 0, 0, w, h);
  return { g, w, h };
}
// the screen's colour: the median of the clearly green (or blue) pixels in the current frame
function autoColor(v) {
  if (!v || v.readyState < 2) return null;
  const { g, w, h } = frameSample(v, 160);
  const d = g.getImageData(0, 0, w, h).data;
  const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  for (const ch of [1, 2]) {
    const rs = [], gs = [], bs = [];
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], gg = d[i + 1], b = d[i + 2];
      const main = ch === 1 ? gg : b, o = ch === 1 ? Math.max(r, b) : Math.max(r, gg);
      if (main > 40 && main > 1.25 * o) { rs.push(r); gs.push(gg); bs.push(b); }
    }
    if (rs.length > d.length / 4 * 0.05) return [med(rs), med(gs), med(bs)];
  }
  return null;
}
// The cloth's edges: columns and rows that are mostly screen colour (judged on the top half, above the person's
// shoulders). Everything outside, pulled in 1.5% more, is cropped. The bottom stays: the person usually reaches it.
function autoCrop(v, k) {
  if (!v || v.readyState < 2) return null;
  const { g, w, h } = frameSample(v, 192);
  const d = g.getImageData(0, 0, w, h).data;
  // screen = clearly that colour (green well above red and blue); white or beige walls are not, however close in tint
  const blue = k.color[2] > k.color[1];
  const isKey = (x, y) => {
    const i = (y * w + x) * 4;
    const r = d[i], gg = d[i + 1], bb = d[i + 2];
    const main = blue ? bb : gg, other = blue ? Math.max(r, gg) : Math.max(r, bb);
    return main > 30 && main > 1.2 * other;
  };
  const top = Math.round(h * 0.5);
  const colFrac = [];
  for (let x = 0; x < w; x++) { let n = 0; for (let y = 0; y < top; y++) n += isKey(x, y); colFrac.push(n / top); }
  const xs = colFrac.map((f, x) => (f > 0.45 ? x : -1)).filter((x) => x >= 0);
  if (xs.length < w * 0.15) return null;
  const x0 = xs[0], x1 = xs[xs.length - 1];
  let y0 = 0;
  for (let y = 0; y < top; y++) {
    let n = 0;
    for (let x = x0; x <= x1; x++) n += isKey(x, y);
    if (n / (x1 - x0 + 1) > 0.5) { y0 = y; break; }
  }
  const pad = 0.015;
  const f = (x) => +clamp(x, 0, 0.45).toFixed(3);
  return [f(x0 / w + pad), f(y0 / h + 2.5 * pad), f(1 - (x1 + 1) / w + pad), 0];   // clips and clamps sit on the top edge
}
function autoAll(c) {
  const col = autoColor(S.curEl);
  if (!col) return setSaveState("Couldn't find a green or blue screen in this frame", "err");
  const k = Object.assign({}, KEY_DEFAULT, c.key || {}, keyFor(col));
  const crop = autoCrop(S.curEl, k);
  setKey(c, Object.assign(keyFor(col), crop ? { crop } : {}), true);
  setSaveState("Found the screen" + (crop ? " and cropped to the cloth" : ""), "ok");
}
function pickClick(e) {
  if (!K.picking) return;
  e.stopPropagation();
  e.preventDefault();
  K.picking = false;
  $("#screen").classList.remove("picking");
  const v = S.curEl;
  const c = selectedMainClip();
  if (!v || !c || v.readyState < 2) return;
  const r = $("#screen").getBoundingClientRect();
  const ar = v.videoWidth / v.videoHeight, car = r.width / r.height;
  const fw = ar > car ? r.width : r.height * ar, fh = ar > car ? r.width / ar : r.height;
  const fx = (e.clientX - r.left - (r.width - fw) / 2) / fw, fy = (e.clientY - r.top - (r.height - fh) / 2) / fh;
  if (fx < 0 || fy < 0 || fx > 1 || fy > 1) return;
  const { g, w, h } = frameSample(v, 320);
  const px = g.getImageData(clamp(Math.round(fx * w) - 2, 0, w - 5), clamp(Math.round(fy * h) - 2, 0, h - 5), 5, 5).data;
  const sum = [0, 0, 0];
  for (let i = 0; i < px.length; i += 4) { sum[0] += px[i]; sum[1] += px[i + 1]; sum[2] += px[i + 2]; }
  setKey(c, keyFor(sum.map((s) => Math.round(s / 25))), true);
}

/* ---------- the Green screen panel ---------- */
function selectedMainClip() {
  return S.sel && S.sel.track === "main" ? S.E.main.find((c) => c.id === S.sel.id) : null;
}
// change a clip's key; commit=true makes it one undo step now, false applies live (a slider being dragged)
function setKey(c, fields, commitNow) {
  if (!K.before) K.before = snapshot();
  c.key = Object.assign({}, KEY_DEFAULT, c.key || {}, fields);
  if (commitNow) keyCommit();
}
function keyCommit() {
  if (!K.before) return;
  const b = K.before;
  K.before = null;
  commit(b);
}
function renderKeyPanel() {
  const box = $("#keyPanel");
  if (!box) return;
  const c = selectedMainClip();
  $("#keyBtn").disabled = !c;
  box.innerHTML = "";
  if (!c) {
    box.appendChild(el("div", "inside-none", "Select a clip on the Video track (click it) to remove its green screen and put you somewhere else."));
    return;
  }
  const it = item(c.src) || {};
  const k = c.key || null;
  const on = !!(k && k.on);
  const head = el("label", "key-on");
  const cb = el("input");
  cb.type = "checkbox";
  cb.checked = on;
  cb.onchange = () => {
    if (cb.checked && !(c.key && c.key.color)) {
      const L = S.layout[S.E.main.indexOf(c)];
      if (L && (now() < L.start || now() >= L.end)) seek(L.start + 0.05);
      setKey(c, Object.assign({ on: true }, keyFor(KEY_DEFAULT.color)), true);
      setTimeout(() => autoAll(c), 300);
    } else setKey(c, { on: cb.checked }, true);
  };
  head.append(cb, el("span", null, "Remove the green screen"));
  box.append(el("div", "key-clip", it.name || "clip"), head);
  if (!on) {
    box.appendChild(el("p", "key-hint", "Turn it on, then choose where you want to be: any image or video you import can be the background."));
    return;
  }
  // colour
  const row = el("div", "key-row");
  const sw = el("span", "key-swatch");
  sw.style.background = "rgb(" + k.color.join(",") + ")";
  const auto = el("button", "mini", "Auto");
  auto.title = "Find the screen's colour, set the strength to match, and crop to the edges of the cloth (current frame)";
  auto.onclick = () => {
    const i = S.E.main.indexOf(c);
    const L = S.layout[i];
    if (L && (now() < L.start || now() >= L.end)) seek(L.start + 0.05);
    setTimeout(() => autoAll(c), 150);
  };
  const pick = el("button", "mini", "Pick from picture");
  pick.title = "Then click the green screen in the player";
  pick.onclick = () => {
    const L = S.layout[S.E.main.indexOf(c)];
    if (L && (now() < L.start || now() >= L.end)) seek(L.start + 0.05);
    K.picking = true;
    $("#screen").classList.add("picking");
    setSaveState("Click the green screen in the player", "ok");
  };
  row.append(el("span", "key-lbl", "Screen colour"), sw, auto, pick);
  box.appendChild(row);
  const slider = (label, hint, key, min, max, step, idx) => {
    const r = el("div", "key-row");
    const inp = el("input");
    inp.type = "range";
    inp.min = min; inp.max = max; inp.step = step;
    const val = idx == null ? k[key] : (k.crop || [0, 0, 0, 0])[idx];
    inp.value = val;
    const out = el("span", "key-val", idx == null ? (+val).toFixed(3) : Math.round(val * 100) + "%");
    inp.oninput = () => {
      const v = +inp.value;
      if (idx == null) setKey(c, { [key]: v }, false);
      else { const cr = (c.key.crop || [0, 0, 0, 0]).slice(); cr[idx] = v; setKey(c, { crop: cr }, false); }
      out.textContent = idx == null ? v.toFixed(3) : Math.round(v * 100) + "%";
    };
    inp.onchange = keyCommit;
    const lb = el("span", "key-lbl", label);
    lb.title = hint;
    r.append(lb, inp, out);
    return r;
  };
  box.append(
    slider("Remove", "How much colour counts as the screen: raise it until the green is gone, lower it if you start to disappear. " +
      "Auto and Pick set it from your screen's colour.", "similarity", 0.005, 0.3, 0.001),
    slider("Soft edge", "How gradual the edge of you is (hair, motion blur)", "blend", 0, 0.15, 0.001),
    slider("Green spill", "Takes the green tint off your edges and skin", "spill", 0, 1, 0.05));
  box.appendChild(el("div", "key-sub", "Crop away what isn't green screen (walls, lights, the edge of the cloth)"));
  box.append(slider("Left", "", null, 0, 0.45, 0.005, 0), slider("Right", "", null, 0, 0.45, 0.005, 2),
    slider("Top", "", null, 0, 0.45, 0.005, 1), slider("Bottom", "", null, 0, 0.45, 0.005, 3));
  // where you sit in the frame
  box.appendChild(el("div", "key-sub", "You in the frame"));
  const pr = el("div", "ins-btns");
  for (const [label, f] of FG_PLACES) {
    const b = el("button", "mini", label);
    b.onclick = () => setKey(c, { fg: Object.assign({}, f) }, true);
    pr.appendChild(b);
  }
  box.appendChild(pr);
  const [fs, fx, fy] = fgPlace(k);
  const fgSlider = (label, field, min, max, val, show) => {
    const r = el("div", "key-row");
    const inp = el("input");
    inp.type = "range";
    inp.min = min; inp.max = max; inp.step = 0.01;
    inp.value = val;
    const out = el("span", "key-val", show(val));
    inp.oninput = () => {
      const [s0, x0, y0] = fgPlace(c.key);
      setKey(c, { fg: Object.assign({ scale: s0, x: x0, y: y0 }, { [field]: +inp.value }) }, false);
      out.textContent = show(+inp.value);
    };
    inp.onchange = keyCommit;
    r.append(el("span", "key-lbl", label), inp, out);
    return r;
  };
  const pct = (v) => Math.round(v * 100) + "%";
  box.append(fgSlider("Size", "scale", 0.2, 1, fs, pct), fgSlider("Left ↔ right", "x", -1, 2, fx, pct), fgSlider("Top ↕ bottom", "y", -1, 2, fy, pct));
  box.appendChild(el("p", "key-hint", "Smaller and to one side leaves the background to show what you're talking about (a chalkboard, a scene)."));
  // background
  box.appendChild(el("div", "key-sub", "Background: where you are"));
  const sel = el("select", "key-bg");
  const none = el("option", null, "None (black)");
  none.value = "";
  sel.appendChild(none);
  for (const id of S.lib.order || []) {
    const b = S.lib.items[id];
    if (!b || id === c.src || (b.kind !== "image" && b.kind !== "video")) continue;
    const o = el("option", null, (b.kind === "image" ? "🖼 " : "🎞 ") + b.name + (ready(b) ? "" : " (preparing…)"));
    o.value = id;
    o.disabled = !ready(b);
    sel.appendChild(o);
  }
  sel.value = (k.bg && k.bg.src) || "";
  sel.onchange = () => setKey(c, { bg: sel.value ? { src: sel.value, in: 0 } : null }, true);
  const imp = el("button", "mini", "+ Import a background");
  imp.onclick = () => $("#importInput").click();
  const brow = el("div", "key-row");
  brow.append(sel, imp);
  box.appendChild(brow);
  box.appendChild(el("p", "key-hint", "Tip: a background shot at the same height and light as you looks real; a slightly blurred one hides small edge flaws."));
  const ask = el("button", "btn ghost small", "Where should I be? (Ask Claude)");
  ask.title = "Claude plans a background for each section of the video, and how you sit in the frame";
  ask.onclick = () => { askGreenScreenPlan(); setSaveState("Request added: Ask Claude to plan your green screen backgrounds", "ok"); };
  box.appendChild(ask);
  const others = S.E.main.filter((x) => x !== c && x.src === c.src);
  if (others.length) {
    const all = el("button", "btn ghost small", "Use these settings on all " + (others.length + 1) + " clips from this video");
    all.onclick = () => {
      const b = snapshot();
      for (const x of others) x.key = JSON.parse(JSON.stringify(c.key));
      commit(b);
      setSaveState("Green screen applied to " + (others.length + 1) + " clips", "ok");
    };
    box.appendChild(all);
  }
}
