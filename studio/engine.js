/* Edit Studio playback engine: the timeline model and the program monitor that plays it.
   A main clip can carry (all optional, edit.json):
     speed (1)            playback speed; the clip lasts (out - in) / speed on the timeline
     volume (0, dB), mute sound level
     fadeIn, fadeOut (s)  from and to black (picture and sound)
     trans                {"type": <TRANSITIONS key>, "dur": s}: the transition INTO this clip. Every type but the dips
                          overlaps the two clips by dur (the timeline gets shorter by dur); a dip fades to black or
                          white and back (no overlap). The overlapping types are ffmpeg xfade's, drawn to match.
     split (s)            the sound edit at this clip's start: > 0 J-cut (its sound starts that early, under the previous
                          picture), < 0 L-cut (the previous clip's sound carries on that long over this picture)
     zoom                 {"from": 1, "to": 1.15, "x": 0.5, "y": 0.4}: scale over the clip about that point (punch-in
                          when from = to, a slow push or pull otherwise)
     color                {"brightness": 0, "contrast": 1, "saturation": 1, "warmth": 0}
     presenter            {"src", "at", "x", "y", "h", "key", "on"}: a keyed presenter in a corner (syncPresenter)
   The export (studio_server.py) follows exactly these rules. Loaded after app.js. */
"use strict";

// the transitions (from FilmCraft's list, the ones ffmpeg xfade renders): key -> [label, xfade name or null for a dip]
const TRANSITIONS = {
  dissolve: ["Cross dissolve", "fade"], dip: ["Dip to black", null], dipwhite: ["Dip to white", null],
  wipeleft: ["Wipe ←", "wipeleft"], wiperight: ["Wipe →", "wiperight"], wipeup: ["Wipe ↑", "wipeup"], wipedown: ["Wipe ↓", "wipedown"],
  slideleft: ["Push ←", "slideleft"], slideright: ["Push →", "slideright"], circleopen: ["Circle open", "circleopen"],
  zoomin: ["Zoom through", "zoomin"],
};
const isDip = (type) => type === "dip" || type === "dipwhite";
const spd = (c) => clamp(+c.speed || 1, 0.1, 8);
const clipLen = (c) => Math.max(0, (c.out - c.in) / spd(c));
// the transition into clip i, shortened to half of either neighbour
function transOf(i) {
  const c = S.E.main[i];
  const t = c && c.trans;
  if (!i || !t || !TRANSITIONS[t.type]) return null;
  const d = Math.min(+t.dur || 0.5, clipLen(S.E.main[i - 1]) / 2, clipLen(c) / 2);
  return d > 0.02 ? { type: t.type, dur: round3(d) } : null;
}
// the J/L split at clip i's start, limited to the material and room there is (none together with a dissolve)
function splitOf(i) {
  const c = S.E.main[i];
  const s = i ? +c.split || 0 : 0;
  if (!s) return 0;
  const tr = transOf(i);
  if (tr && !isDip(tr.type)) return 0;
  const prev = S.E.main[i - 1];
  if (s > 0) return round3(Math.max(0, Math.min(s, c.in / spd(c), clipLen(prev) - 0.05)));
  const ip = item(prev.src);
  const room = ip && ip.duration ? (ip.duration - prev.out) / spd(prev) : 0;
  return -round3(Math.max(0, Math.min(-s, room, clipLen(c) - 0.05)));
}
function relayout() {
  let t = 0;
  S.layout = S.E.main.map((c, i) => {
    const len = clipLen(c);
    const tr = transOf(i);
    const start = tr && !isDip(tr.type) ? t - tr.dur : t;
    const L = { c, i, start, end: start + len, len, trans: tr, split: 0 };
    t = start + len;
    return L;
  });
  S.layout.forEach((L, i) => (L.split = splitOf(i)));
  S.duration = t;
  const first = S.layout.length && item(S.layout[0].c.src);
  S.fps = (first && first.fps) || 30;
}
// the clip on top at timeline time t (the incoming one during a dissolve; the last one at the very end)
function locate(t) {
  const L = S.layout;
  if (!L.length) return -1;
  if (t >= S.duration) return L.length - 1;
  let lo = 0, hi = L.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (L[mid].start <= t + 1e-9) lo = mid; else hi = mid - 1;
  }
  return lo;
}
const srcAt = (L, t) => L.c.in + (t - L.start) * spd(L.c);
// timeline time of a source moment inside clip L (null when that moment is not in the clip)
function tlOf(L, srcT) {
  if (srcT < L.c.in || srcT >= L.c.out) return null;
  return L.start + (srcT - L.c.in) / spd(L.c);
}
// black (or white, for a dip to white) over the picture at t from this clip's own fades and dips (0..1)
function blackAt(L, t) {
  if (!L || t < L.start || t > L.end) return 0;
  const next = S.layout[L.i + 1];
  const fi = Math.max(+L.c.fadeIn || 0, L.trans && isDip(L.trans.type) ? L.trans.dur / 2 : 0);
  const fo = Math.max(+L.c.fadeOut || 0, next && next.trans && isDip(next.trans.type) ? next.trans.dur / 2 : 0);
  let b = 0;
  if (fi > 0 && t < L.start + fi) b = Math.max(b, 1 - (t - L.start) / fi);
  if (fo > 0 && t > L.end - fo) b = Math.max(b, 1 - (L.end - t) / fo);
  return clamp(b, 0, 1);
}
// what is seen and heard at t: [{i, alpha}] pictures (bottom first), [{i, gain}] sounds, the black over them
// the fade colour at t: white inside a dip to white (in its fade out, or the next clip's fade in), else black
function fadeColorAt(L, t) {
  const next = S.layout[L.i + 1];
  if (L.trans && L.trans.type === "dipwhite" && t < L.start + L.trans.dur / 2 + 1e-6) return "#fff";
  if (next && next.trans && next.trans.type === "dipwhite" && t > L.end - next.trans.dur / 2 - 1e-6) return "#fff";
  return "#000";
}
// how the two clips of an overlapping transition are drawn at progress k (matches ffmpeg xfade)
function transStyle(type, k, role) {
  const pc = (x) => (x * 100).toFixed(2) + "%";
  switch (type) {
    case "wipeleft": return role === "in" ? { clip: "inset(0 0 0 " + pc(1 - k) + ")" } : {};
    case "wiperight": return role === "in" ? { clip: "inset(0 " + pc(1 - k) + " 0 0)" } : {};
    case "wipeup": return role === "in" ? { clip: "inset(" + pc(1 - k) + " 0 0 0)" } : {};
    case "wipedown": return role === "in" ? { clip: "inset(0 0 " + pc(1 - k) + " 0)" } : {};
    case "slideleft": return { tx: "translateX(" + pc(role === "in" ? 1 - k : -k) + ")" };
    case "slideright": return { tx: "translateX(" + pc(role === "in" ? -(1 - k) : k) + ")" };
    case "circleopen": return role === "in" ? { clip: "circle(" + pc(0.72 * k) + " at 50% 50%)" } : {};
    case "zoomin": return role === "out" ? { tx: "scale(" + (1 + k).toFixed(3) + ")", alpha: k < 0.5 ? 1 : 2 - 2 * k, top: true } : {};
    default: return role === "in" ? { alpha: k } : {};
  }
}
function plan(t) {
  const P = S.layout;
  const i = locate(t);
  if (i < 0) return { v: [], a: [], black: 0, primary: -1 };
  const L = P[i];
  const v = [], a = [];
  if (L.trans && !isDip(L.trans.type) && t < L.start + L.trans.dur) {
    const k = clamp((t - L.start) / L.trans.dur, 0, 1);
    const so = transStyle(L.trans.type, k, "out"), si = transStyle(L.trans.type, k, "in");
    v.push(Object.assign({ i: i - 1, alpha: 1 }, so), Object.assign({ i, alpha: 1 }, si));
    if (so.top) v.reverse();                                   // zoom through: the outgoing clip stays on top
    a.push({ i: i - 1, gain: 1 - k }, { i, gain: k });
  } else {
    v.push({ i, alpha: 1 });
    let ai = i;
    const next = P[i + 1];
    if (next && next.split > 0 && t >= next.start - next.split) ai = i + 1;           // J: the next sound has started
    else if (L.split < 0 && t < L.start - L.split && i > 0) ai = i - 1;              // L: the last sound carries on
    // fades take the sound with them, except on clips with a J/L split at either end (as the export does)
    const plain = !L.split && !(next && next.split);
    a.push({ i: ai, gain: ai === i && plain ? 1 - blackAt(L, t) : 1 });
  }
  return { v, a, black: blackAt(L, t), fade: fadeColorAt(L, t), primary: i };
}

/* ---------- the program monitor ---------- */
let AC = null;
function poolEl(src, slot) {
  let arr = S.pool.get(src);
  if (!arr) S.pool.set(src, (arr = []));
  if (!arr[slot]) {
    const it = item(src);
    const v = el("video", "pv");
    v.preload = "auto";
    v.playsInline = true;
    v.muted = true;
    if (it && it.status !== "deleted") v.src = playUrl(it);
    mainBox.appendChild(v);
    arr[slot] = v;
  }
  return arr[slot];
}
// neighbouring clips always get different elements (alternating slots), so two can play at once in a dissolve or a
// J/L cut and the next one is cued up while this one plays
const elFor = (i) => poolEl(S.layout[i].c.src, i % 2);
// sound: plain element volume up to 100%; a clip turned up past 0 dB, or with "Clean up voice", is routed through Web
// Audio (a high-pass and a compressor approximate the export's clean-up). A Web Audio route starts suspended until a
// click or key press, so it is only made when one of those is asked for.
function setGain(v, g, clean) {
  if ((g > 1.001 || clean) && !v._gain && !v._noGain) {
    try {
      AC = AC || new AudioContext();
      if (AC.state === "suspended") AC.resume();
      const n = AC.createMediaElementSource(v);
      v._hp = AC.createBiquadFilter();
      v._hp.frequency.value = 80;
      v._comp = AC.createDynamicsCompressor();
      Object.assign(v._comp, {});
      v._comp.threshold.value = -20; v._comp.ratio.value = 3; v._comp.attack.value = 0.005; v._comp.release.value = 0.12;
      v._gain = AC.createGain();
      n.connect(v._hp).connect(v._comp).connect(v._gain).connect(AC.destination);
    } catch { v._noGain = true; }
  }
  v.muted = g <= 0.0001;
  if (v._gain) {
    v._gain.gain.value = g * (clean ? 1.26 : 1);           // the export's +2 dB make-up gain
    v._hp.type = clean ? "highpass" : "allpass";
    v._comp.ratio.value = clean ? 3 : 1;
  } else v.volume = clamp(g, 0, 1);
}
const clipGain = (c) => (c.mute ? 0 : dbGain(+c.volume || 0));
/* a re-recorded voice (voice.js): voice = {src, at, gain, on} on a main clip plays the take in place of the clip's own
   sound. The take was recorded at timeline speed with its 0 s at source second voice.at of the clip, so at source
   second s it is (s - at) / speed into the take: trims and splits keep it in sync. While the before/after comparison
   is open, S.voiceTrial = {clip, voice, voices: {clipId: voice}, hear: "old" | "new"} decides for the clips the take
   covers (one long take can run over several clips, each with its own "at"). */
function effVoice(c) {
  const T = S.voiceTrial;
  if (T && T.voices && Object.prototype.hasOwnProperty.call(T.voices, c.id)) return T.hear === "new" && ready(item(T.voice.src)) ? T.voices[c.id] : null;
  if (T && !T.voices && T.clip === c.id) return T.hear === "new" && ready(item(T.voice.src)) ? T.voice : null;
  const v = c.voice;
  return v && v.on !== false && ready(item(v.src)) ? v : null;
}
const voiceTime = (L, t, v) => (srcAt(L, t) - (+v.at || 0)) / spd(L.c);
function voiceEl(src) {
  S.voicePool = S.voicePool || new Map();
  let a = S.voicePool.get(src);
  if (!a) {
    a = new Audio(playUrl(item(src)));
    a.preload = "auto";
    S.voicePool.set(src, a);
  }
  return a;
}

/* the look: colour and vignette are drawn by the WebGL layer (key.js) from the server's LUT; here only the zoom, a CSS
   transform about the same point the export scales around */
const isPlainLook = (col) => !col || (!+col.brightness && (col.contrast == null || +col.contrast === 1) &&
  (col.saturation == null || +col.saturation === 1) && !+col.warmth);
function applyLook(x, c, L, t) {
  const z = c && c.zoom;
  if (!z || !L) { x.style.transform = ""; return; }
  const k = L.len > 0 ? clamp((t - L.start) / L.len, 0, 1) : 0;
  const s = (+z.from || 1) + ((+z.to || 1) - (+z.from || 1)) * k;
  x.style.transformOrigin = (z.x == null ? 50 : z.x * 100) + "% " + (z.y == null ? 50 : z.y * 100) + "%";
  x.style.transform = s === 1 ? "" : "scale(" + s.toFixed(4) + ")";
}

// puts the timeline's state at t on screen and in the speakers; hard = re-seek even small differences
function realize(t, playing, hard) {
  const P = S.layout;
  const p = plan(t);
  const want = new Map();
  const spec = (i) => {
    const v = elFor(i);
    if (!want.has(v)) want.set(v, { i, alpha: 0, gain: 0, z: 0 });
    return want.get(v);
  };
  p.v.forEach((e, n) => { const s = spec(e.i); s.alpha = e.alpha; s.z = n + 1; s.clip = e.clip || ""; s.tx = e.tx || ""; });
  p.a.forEach((e) => { const s = spec(e.i); s.gain = S.monitorMute ? 0 : e.gain * clipGain(P[e.i].c); });
  // cue the next clip at the frame it first needs (paused), a little ahead, so the switch is instant
  let cue = null;
  const j = p.primary + 1;
  if (P[j]) {
    const first = P[j].start - Math.max(P[j].split, 0);
    const v = elFor(j);
    if (!want.has(v) && first - t < 1.5) cue = { v, at: srcAt(P[j], first) };
  }
  const voices = new Set();
  for (const [v, s] of want) {
    const L = P[s.i];
    const target = clamp(srcAt(L, t), 0, Math.max(0, (item(L.c.src) || {}).duration || 1e9) - 0.001);
    if (hard || Math.abs(v.currentTime - target) > (playing ? 0.25 : 0.02)) v.currentTime = target;
    v.playbackRate = speed() * spd(L.c);
    v.style.opacity = s.alpha;
    v.style.zIndex = s.z;
    v.classList.toggle("on", s.alpha > 0);
    v.classList.toggle("keyed", s.i === p.primary && fxOn(L.c));
    const vo = effVoice(L.c);
    if (vo) {
      // the take speaks for this clip: the picture's own sound stays silent
      setGain(v, 0, false);
      const a = voiceEl(vo.src), vt = voiceTime(L, t, vo), vd = (item(vo.src) || {}).duration || 0;
      if (s.gain > 0 && vt >= 0 && vt < vd) {
        voices.add(a);
        if (hard || Math.abs(a.currentTime - vt) > (playing ? 0.12 : 0.02)) a.currentTime = vt;
        a.playbackRate = speed();
        setGain(a, s.gain * dbGain(+vo.gain || 0), !!L.c.clean);
        if (playing && a.paused) a.play().catch(() => {});
        if (!playing && !a.paused) a.pause();
      }
    } else setGain(v, s.gain, !!L.c.clean);
    applyLook(v, L.c, L, t);
    v.style.clipPath = s.clip || "";
    if (s.tx) v.style.transform = (v.style.transform ? v.style.transform + " " : "") + s.tx;
    if (playing && v.paused) v.play().catch(() => {});
    if (!playing && !v.paused) v.pause();
  }
  if (S.voicePool) for (const a of S.voicePool.values()) if (!voices.has(a) && !a.paused) a.pause();
  for (const arr of S.pool.values()) {
    for (const v of arr) {
      if (!v || want.has(v)) continue;
      if (!v.paused) v.pause();
      v.classList.remove("on");
      if (cue && v === cue.v) {
        if (Math.abs(v.currentTime - cue.at) > 0.05) v.currentTime = cue.at;
      }
    }
  }
  S.cur = p.primary;
  S.curEl = p.primary >= 0 ? elFor(p.primary) : null;
  const blk = $("#blackLayer");
  if (blk) { blk.style.opacity = p.black; blk.style.background = p.fade || "#000"; }
  const gone = $("#goneLayer"), gi = p.primary >= 0 ? item(P[p.primary].c.src) : null;
  if (gone) {
    const show = !!(gi && gi.status === "deleted");
    gone.classList.toggle("hidden", !show);
    if (show && gone.textContent !== "Media deleted: " + gi.name) gone.textContent = "Media deleted: " + gi.name;
  }
  syncPresenter(t, playing, hard);
  if (K && K.canvas && S.cur >= 0) {
    // the WebGL layer draws the clip on top: it takes that clip's transition style
    const e = p.v.find((x) => x.i === p.primary) || { alpha: 1 };
    applyLook(K.canvas, P[S.cur].c, P[S.cur], t);
    K.canvas.style.opacity = e.alpha;
    K.canvas.style.clipPath = e.clip || "";
    if (e.tx) K.canvas.style.transform = (K.canvas.style.transform ? K.canvas.style.transform + " " : "") + e.tx;
  }
}
/* a presenter in the corner: presenter = {src, at, x, y, h, key, on} on a main clip. Its video (the presenter on a flat
   key colour) shows at source second s at (s - at) / speed of its own time, like a voice take, so trims and splits keep
   it in sync. Drawn above the B-roll and under the text, keyed by an SVG colour-matrix filter (the export keys it with
   ffmpeg's chromakey; the box follows studio_server.py presenter_box). */
const presTime = (L, t, pr) => (srcAt(L, t) - (+pr.at || 0)) / spd(L.c);
function presLayer() {
  if (S.presLayer) return S.presLayer;
  if (!document.getElementById("presKeySvg")) {
    // alpha = 6 (R + B) - 6 G + 1.5 A: the pure-green key goes clear, anything less green than grey stays solid.
    // The 1.5 scales the pixel's own alpha (not a constant offset), so transparent pixels stay clear: a constant turned
    // the filter margin, and the half-covered column at a fractional-pixel edge, into a black frame / thin dark line.
    // The filter region is also kept to the video's box (SVG's default is -10%, 120%).
    // Despill (r279: a green outline round him): e = clamp(1.5 (G - (R + B) / 2)) is how much greener than grey a pixel
    // is; the arithmetic composite gives G' = G·e + G - e = G - e (1 - G) with R, B and alpha unchanged, so the
    // half-keyed edge pixels lose their green while neutral, red and bright yellow colours stay as they are. The key's
    // alpha still comes from the original pixel, and the despilled colour is cut out with it ("in").
    const d = el("div");
    d.innerHTML = '<svg id="presKeySvg" width="0" height="0" style="position:absolute"><filter id="presKey" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">' +
      '<feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  6 -6 6 1.5 0" result="pk"/>' +
      '<feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  -0.75 1.5 -0.75 0 0  0 0 0 0 0  0 0 0 0 1" result="sp"/>' +
      '<feComposite in="SourceGraphic" in2="sp" operator="arithmetic" k1="1" k2="1" k3="-1" k4="0" result="ds"/>' +
      '<feComposite in="ds" in2="pk" operator="in"/></filter></svg>';
    document.body.appendChild(d.firstChild);
  }
  S.presLayer = el("div", "layer pres-layer");
  const prog = $("#program");
  prog.insertBefore(S.presLayer, typeof textLayer !== "undefined" && textLayer && textLayer.parentNode === prog ? textLayer : null);
  S.presPool = new Map();
  return S.presLayer;
}
function presVideo(pr, it) {
  presLayer();
  let v = S.presPool.get(pr.src);
  if (!v) {
    v = el("video", "pres-video");
    v.muted = true; v.preload = "auto"; v.playsInline = true;
    v.src = playUrl(it);
    S.presLayer.appendChild(v);
    S.presPool.set(pr.src, v);
  }
  return v;
}
function syncPresenter(t, playing, hard) {
  const idx = S.cur >= 0 ? S.cur : locate(t);
  const L = S.layout[idx];
  const pr = L && L.c.presenter;
  const it = pr && pr.on !== false ? item(pr.src) : null;
  let show = null;
  if (it && ready(it) && S.mode === "edit") {
    const pt = presTime(L, t, pr);
    if (pt >= 0 && pt < (it.duration || 0)) {
      const v = presVideo(pr, it);
      const H = $("#screen").clientHeight || 1, W = $("#screen").clientWidth || 1;
      // whole pixels: a fractional box leaves a half-covered edge column for the key filter to darken
      const h = Math.round(clamp(+pr.h || 0.42, 0.1, 1) * H), w = Math.round(h * ((it.width || 16) / (it.height || 9)));
      v.style.height = h + "px";
      v.style.width = w + "px";
      v.style.left = Math.round(clamp(pr.x == null ? 0 : +pr.x, 0, 1) * (W - w)) + "px";
      v.style.top = Math.round(clamp(pr.y == null ? 1 : +pr.y, 0, 1) * (H - h)) + "px";
      if (hard || Math.abs(v.currentTime - pt) > (playing ? 0.25 : 0.02)) v.currentTime = pt;
      v.playbackRate = speed();
      if (playing && v.paused) v.play().catch(() => {});
      if (!playing && !v.paused) v.pause();
      show = v;
    }
  }
  // r280 (he vanished for half a second at a cut): the next clip's presenter video was only created, loaded and seeked
  // when its clip began, and showed nothing until then. Get it loaded and parked on its first frame while the clip
  // before plays, and until the new one has a frame to show keep the one that was on (frozen) rather than a gap.
  const N = S.mode === "edit" && idx >= 0 ? S.layout[idx + 1] : null;
  const npr = N && N.c.presenter;
  const nit = npr && npr.on !== false && (!pr || npr.src !== pr.src) ? item(npr.src) : null;
  if (nit && ready(nit) && N.start - t < 3) {
    const nv = presVideo(npr, nit);
    const npt = Math.max(0, presTime(N, N.start, npr));
    if (nv !== show && !nv.seeking && Math.abs(nv.currentTime - npt) > 0.02) nv.currentTime = npt;
  }
  if (show && (show.readyState < 2 || show.seeking) && S.presShown && S.presShown !== show
      && S.presShown.classList.contains("on")) {
    const hold = S.presShown;
    if (!hold.paused) hold.pause();
    for (const v of S.presPool.values()) v.classList.toggle("on", v === hold);
    return;
  }
  S.presShown = show;
  if (S.presPool) for (const v of S.presPool.values()) {
    v.classList.toggle("on", v === show);
    if (v !== show && !v.paused) v.pause();
  }
}
function hideProgram() {
  for (const arr of S.pool.values()) for (const v of arr) if (v) { v.pause(); v.classList.remove("on"); }
  if (S.voicePool) for (const a of S.voicePool.values()) a.pause();
  if (S.presPool) for (const v of S.presPool.values()) { v.pause(); v.classList.remove("on"); }
  S.curEl = null;
  S.cur = -1;
  const blk = $("#blackLayer");
  if (blk) blk.style.opacity = 0;
}
function seek(t) {
  if (S.mode === "render") {
    if (vR.readyState >= 1) vR.currentTime = clamp(t, 0, (vR.duration || 0) - 0.001);
    return tick(true);
  }
  S.t = clamp(t, 0, S.duration);
  if (!S.layout.length) hideProgram(); else realize(S.t, S.playing, true);
  syncOverlays(S.t, true);
  syncText(S.t);
  tick(true);
}
let lastWall = 0;
function play() {
  if (S.mode === "render") return vR.play();
  if (!S.layout.length) return;
  if (AC && AC.state === "suspended") AC.resume();
  if (S.t >= S.duration - 0.05) S.t = 0;
  S.playing = true;
  lastWall = 0;
  seek(S.t);
}
function pause() {
  if (S.mode === "render") return vR.pause();
  S.playing = false;
  if (S.layout.length) realize(S.t, false, false);
  syncOverlays(S.t, false);
  tick(true);
}
const isPlaying = () => (S.mode === "render" ? !vR.paused && !vR.ended : S.playing);
const togglePlay = () => (isPlaying() ? pause() : play());
const now = () => (S.mode === "render" ? vR.currentTime || 0 : S.t);
const tlDuration = () => (S.mode === "render" ? vR.duration || 0 : S.duration);
// while playing: the clock follows the clip on top (its own clock when it is playing smoothly, the wall clock
// otherwise), and everything else is kept in step with it
function advance() {
  const w = performance.now();
  const dt = lastWall ? Math.min(2, (w - lastWall) / 1000) : 0;
  lastWall = w;
  let t = S.t + dt * speed();
  const L = S.layout[S.cur], pe = S.curEl;
  if (L && pe && !pe.paused) {
    if (pe.readyState >= 3) {
      const te = L.start + (pe.currentTime - L.c.in) / spd(L.c);
      if (Math.abs(te - t) < 0.5) t = Math.max(S.t, te);
    } else t = S.t;                                    // waiting for data: hold
  }
  if (t >= S.duration) {
    S.t = S.duration;
    return pause();
  }
  S.t = t;
  realize(S.t, true, false);
  syncText(S.t);
}
