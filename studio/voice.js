/* Re-record a clip's voice: record the microphone while the clip plays on the player (silent, or with the original as
   a guide in headphones), bring the take in as a WAV, then hear the original and the new take on the same picture
   before choosing. A kept take goes on the main clip as
     voice = {src, at, gain, on, recorded, take}
   src: the take's import; at: the clip's source second the take's 0 s lines up with (so trims and splits stay in sync);
   gain: dB on top of the clip's volume (starts at the original's loudness); on: false = back to the original sound.
   engine.js plays it (effVoice), the export uses it in place of the clip's own sound (clip_voice in studio_server.py).
   Loaded after inspector.js. */
"use strict";

const VR = { clipId: null, mode: "", stream: null, ac: null, src: null, node: null, sink: null, analyser: null,
  chunks: [], first: null, mark: null, startT: 0, recording: false, meterRaf: 0, loopRaf: 0, looping: false,
  trial: null, existing: false, speedWas: null, keys: null };
const VR_RUNUP = 2;                                   // seconds of run-up before the clip when "Start a little early" is on
const vrPref = (k, d) => { try { const v = localStorage.getItem("voice." + k); return v == null ? d : v === "1"; } catch { return d; } };
const vrSetPref = (k, v) => { try { localStorage.setItem("voice." + k, v ? "1" : "0"); } catch { /* fine */ } };
const vrClip = () => (S.E ? S.E.main.find((c) => c.id === VR.clipId) : null);
const vrLayout = () => S.layout.find((L) => L.c.id === VR.clipId);

/* ---------- the Clip tab's Voice section ---------- */
function voiceSection(box, c) {
  sect(box, "Voice");
  const v = c.voice;
  if (v && item(v.src)) {
    const on = v.on !== false;
    box.appendChild(el("div", "ins-note", on
      ? "🎙 This clip uses your re-recorded voice" + (v.recorded ? " (" + new Date(v.recorded).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) + ")" : "") + "."
      : "This clip uses its original voice. Your re-recording is kept, so you can switch back."));
    buttons(box, [
      ["Compare with the original", "Play this clip with the original voice and with your re-recording, and switch between them", () => openVoice(c, "compare")],
      ["Record again", "Record a new take for this clip", () => openVoice(c, "setup")],
      [on ? "Back to the original voice" : "Use my re-recording again", on ? "Play this clip with its original sound (the re-recording is kept)" : "Play your re-recorded take again",
        () => { setNow(() => { if (on) c.voice.on = false; else delete c.voice.on; }); appActivity("voice", (on ? "Back to the original voice on " : "Re-recorded voice back on ") + clipLabel(c), "info"); }],
    ]);
  } else {
    buttons(box, [["🎙 Re-record the voice…", "Record yourself saying this clip again while it plays, then hear both versions before you choose", () => openVoice(c, "setup")]]);
  }
}
const clipLabel = (c) => { const L = S.layout.find((x) => x.c === c); return (item(c.src) || {}).name + (L ? " at " + fmt(L.start) : ""); };

/* ---------- the panel ---------- */
function openVoice(c, mode) {
  if (S.mode !== "edit") return;
  if (VR.recording) return;
  closeVoice(true);
  VR.clipId = c.id;
  VR.existing = mode === "compare";
  if (mode === "compare") {
    VR.trial = { clip: c.id, voice: Object.assign({}, c.voice, { on: true }), hear: "new", at0: +c.voice.at || 0, nudge: 0,
      cover: [{ id: c.id, at0: +c.voice.at || 0 }], use: 1, extra: null, lengthen: false, len: null };
    trialVoices(VR.trial);
  }
  let p = $("#voicePanel");
  if (!p) { p = el("div", "voice-panel"); p.id = "voicePanel"; document.body.appendChild(p); }
  VR.panel = p;
  p.classList.remove("hidden");
  VR.keys = (e) => voiceKeys(e);
  addEventListener("keydown", VR.keys, true);
  appActivity("voice", (mode === "compare" ? "Comparing the voices on " : "Opened Re-record the voice on ") + clipLabel(c), "info");
  if (mode === "compare") showCompare(); else showSetup();
}
function closeVoice(quiet) {
  stopLoop();
  stopMeter();
  if (VR.recording) abortRecording();
  if (VR.stream) { VR.stream.getTracks().forEach((t) => t.stop()); VR.stream = null; }
  if (VR.ac) { VR.ac.close().catch(() => {}); VR.ac = null; }
  if (VR.trial && VR.trial.len) setLengthen(VR.trial, false);   // a lengthen he only tried out goes back
  S.voiceTrial = null;
  VR.trial = null;
  S.monitorMute = false;
  if (VR.keys) { removeEventListener("keydown", VR.keys, true); VR.keys = null; }
  if (VR.panel) VR.panel.classList.add("hidden");
  VR.clipId = null;
  if (!quiet && S.layout.length) { pause(); renderTimeline(); }
}
function panelHead(title) {
  const p = VR.panel;
  p.innerHTML = "";
  const c = vrClip(), L = vrLayout();
  const head = el("div", "vp-head");
  head.append(el("b", null, title));
  const x = el("button", "vp-x", "✕");
  x.title = "Close";
  x.onclick = () => { if (VR.mode === "compare" && !VR.existing) keepOriginal(); else closeVoice(); };
  head.appendChild(x);
  p.appendChild(head);
  if (c) p.appendChild(el("div", "vp-sub", (item(c.src) || {}).name + (L ? " · " + fmt(L.start) + " – " + fmt(L.end) + " · " + L.len.toFixed(1) + " s" : "")));
  return p;
}
// the clip's words from its transcript, to read from while recording (the word being said is lit up and kept in view).
// more: the clips after it too, faded, since a take can keep going over them
function scriptBox(c, more) {
  const box = el("div", "vp-script");
  const L = S.layout.find((x) => x.c === c);
  const clips = more && L ? S.layout.slice(L.i).map((x) => x.c) : [c];
  let n = 0;
  clips.forEach((k, j) => {
    const tr = S.tr && S.tr[k.src];
    const words = Array.isArray(tr) ? tr.filter((w) => w.end > k.in && w.start < k.out) : [];
    if (j === 0 && !words.length) box.appendChild(el("span", "dim", "No transcript for this clip yet: say it the way you said it before. "));
    if (j > 0 && words.length && n < 600) box.appendChild(el("span", "vp-next", j === 1 ? "▸ then the next clips: " : "· "));
    for (const w of words) {
      if (n++ >= 600) break;
      const s = el("span", "vw" + (j ? " later" : ""), w.text + " ");
      s.dataset.c = k.id;
      s.dataset.s = w.start;
      s.dataset.e = w.end;
      box.appendChild(s);
    }
  });
  return box;
}
function lightScript() {
  if (!VR.panel) return;
  const L = S.layout[locate(S.t)];
  if (!L) return;
  const s = srcAt(L, S.t);
  let lit = null;
  for (const w of VR.panel.querySelectorAll(".vw")) {
    const on = w.dataset.c === L.c.id && s >= +w.dataset.s && s < +w.dataset.e + 0.05;
    w.classList.toggle("now", on);
    if (on) lit = w;
  }
  if (lit && lit !== VR.lit) { VR.lit = lit; lit.parentNode.scrollTop = lit.offsetTop - lit.parentNode.clientHeight / 3; }
}

/* ---------- 1. setup: microphone, level, options ---------- */
async function showSetup() {
  VR.mode = "setup";
  if (VR.trial && VR.trial.len) setLengthen(VR.trial, false);
  S.voiceTrial = null;
  const c = vrClip();
  if (!c) return closeVoice();
  const p = panelHead("Re-record the voice");
  const micRow = el("div", "vp-row");
  const mic = el("select");
  mic.appendChild(el("option", null, "Default microphone"));
  mic.firstChild.value = "";
  micRow.append(el("span", "lbl", "Microphone"), mic);
  const meter = el("div", "vp-meter");
  meter.appendChild(el("i"));
  const guideL = el("label", "ins-check"), guide = el("input");
  guide.type = "checkbox";
  guide.checked = vrPref("guide", false);
  guideL.append(guide, "Play the original as a guide (use headphones)");
  guideL.title = "You hear the clip's original voice while you record, to match its timing. Without headphones the mic picks it up.";
  const runL = el("label", "ins-check"), run = el("input");
  run.type = "checkbox";
  run.checked = vrPref("runup", true);
  runL.append(run, "Start " + VR_RUNUP + " s before the clip (a run-up)");
  p.append(micRow, meter, el("div", "vp-label", "What you said:"), scriptBox(c, true), guideL, runL);
  const note = el("div", "vp-note", "Press Record: a 3-second count, then the clip plays and you speak along with it. " +
    "It keeps recording until you press Stop (or Space / Esc), so take as long as you need: keep going over the next clips " +
    "to re-record a whole stretch in one take.");
  p.appendChild(note);
  const foot = el("div", "vp-foot");
  const rec = el("button", "btn accent small", "● Record");
  const cancel = el("button", "btn ghost small", "Cancel");
  cancel.onclick = () => closeVoice();
  foot.append(cancel, rec);
  p.appendChild(foot);
  try {
    await openMic(mic.value);
    // device names show only after the browser has been allowed the microphone
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    const cur = VR.stream && VR.stream.getAudioTracks()[0] && VR.stream.getAudioTracks()[0].getSettings().deviceId;
    const saved = (() => { try { return localStorage.getItem("voice.mic") || ""; } catch { return ""; } })();
    mic.innerHTML = "";
    for (const d of devs) { const o = el("option", null, d.label || "Microphone"); o.value = d.deviceId; mic.appendChild(o); }
    if (saved && devs.some((d) => d.deviceId === saved) && saved !== cur) { mic.value = saved; await openMic(saved); }
    else if (cur) mic.value = cur;
    if (mic.selectedIndex < 0 && mic.options.length) mic.selectedIndex = 0;
    startMeter(meter.firstChild);
  } catch (e) {
    note.className = "vp-note err";
    note.textContent = e && e.name === "NotAllowedError"
      ? "The browser wasn't allowed to use the microphone. Click the microphone icon in the address bar, allow it, then open this again."
      : "No microphone found: " + (e && e.message ? e.message : e) + ". Plug one in and open this again.";
    rec.disabled = true;
    appActivity("voice", "Could not open the microphone: " + (e && e.name ? e.name : e), "warn");
    return;
  }
  mic.onchange = async () => {
    try { localStorage.setItem("voice.mic", mic.value); } catch { /* fine */ }
    try { await openMic(mic.value); startMeter(meter.firstChild); } catch (e) { setSaveState("Could not open that microphone: " + e.message, "err"); }
  };
  rec.onclick = () => { vrSetPref("guide", guide.checked); vrSetPref("runup", run.checked); startRecording(guide.checked, run.checked); };
}
async function openMic(deviceId) {
  if (VR.stream) VR.stream.getTracks().forEach((t) => t.stop());
  // no echo cancelling, noise suppression or auto level: they colour a voice and change its level mid-take
  VR.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined,
    echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  VR.ac = VR.ac || new AudioContext();
  if (VR.ac.state === "suspended") await VR.ac.resume();
  if (VR.src) try { VR.src.disconnect(); } catch { /* fine */ }
  VR.src = VR.ac.createMediaStreamSource(VR.stream);
  VR.analyser = VR.ac.createAnalyser();
  VR.analyser.fftSize = 1024;
  VR.src.connect(VR.analyser);
}
function startMeter(bar) {
  stopMeter();
  const buf = new Float32Array(1024);
  let peakHold = 0;
  const step = () => {
    if (!VR.analyser || !bar.isConnected) return;
    VR.analyser.getFloatTimeDomainData(buf);
    let pk = 0;
    for (const x of buf) pk = Math.max(pk, Math.abs(x));
    peakHold = Math.max(pk, peakHold * 0.92);
    const db = 20 * Math.log10(peakHold || 1e-6);
    bar.style.width = clamp((db + 60) / 60, 0, 1) * 100 + "%";
    bar.className = db > -3 ? "hot" : db > -18 ? "good" : "";
    bar.parentNode.title = "Peak " + (db < -59 ? "silent" : db.toFixed(0) + " dB") + " (aim for -18 to -6 when you speak)";
    VR.meterRaf = requestAnimationFrame(step);
  };
  step();
}
function stopMeter() { cancelAnimationFrame(VR.meterRaf); VR.meterRaf = 0; }

/* ---------- 2. recording ---------- */
// the microphone's samples, straight off the audio clock (frame numbers say exactly when the picture started)
const CAPTURE_WORKLET = "class Cap extends AudioWorkletProcessor { process(inputs) { const ch = inputs[0] && inputs[0][0]; " +
  "if (ch) this.port.postMessage({ f: currentFrame, d: ch.slice(0) }); return true; } } registerProcessor('cap', Cap);";
async function startRecording(guide, runup) {
  const L = vrLayout();
  if (!L || !VR.ac || !VR.src) return;
  VR.mode = "recording";
  const p = panelHead("Recording");
  const big = el("div", "vp-count", "3");
  const meter = el("div", "vp-meter");
  meter.appendChild(el("i"));
  const clock = el("div", "vp-sub", "Get ready…");
  const c = vrClip();
  VR.lit = null;
  p.append(big, clock, meter, scriptBox(c, true));
  const foot = el("div", "vp-foot");
  const stop = el("button", "btn accent small", "■ Stop");
  stop.onclick = () => finishRecording();
  foot.appendChild(stop);
  p.appendChild(foot);
  startMeter(meter.firstChild);
  try {
    if (!VR.ac.audioWorklet) throw new Error("this browser can't record here");
    // once per audio context: closing the panel closes the context, and the next one needs the module again
    if (VR.workletCtx !== VR.ac) {
      await VR.ac.audioWorklet.addModule(URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "application/javascript" })));
      VR.workletCtx = VR.ac;
    }
    VR.node = new AudioWorkletNode(VR.ac, "cap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
    VR.sink = VR.ac.createGain();
    VR.sink.gain.value = 0;
    VR.chunks = [];
    VR.first = null;
    VR.mark = null;
    VR.node.port.onmessage = (e) => { if (VR.first == null) VR.first = e.data.f; VR.chunks.push(e.data.d); };
    VR.src.connect(VR.node);
    VR.node.connect(VR.sink).connect(VR.ac.destination);
  } catch (e) {
    setSaveState("Couldn't start recording: " + e.message, "err");
    appActivity("voice", "Couldn't start recording: " + e.message, "error");
    return showSetup();
  }
  VR.recording = true;
  pause();
  VR.speedWas = $("#speed").value;
  $("#speed").value = "1";                            // a take is recorded at normal speed
  VR.startT = Math.max(0, L.start - (runup ? VR_RUNUP : 0));
  seek(VR.startT);
  appActivity("voice", "Recording a new voice take for " + clipLabel(c), "info", { guide, runup });
  for (const n of ["3", "2", "1"]) {
    big.textContent = n;
    await new Promise((r) => setTimeout(r, 1000));
    if (!VR.recording) return;
  }
  big.textContent = "●";
  big.classList.add("live");
  S.monitorMute = !guide;                             // without a guide the player stays silent, so the mic hears only you
  // the take's clock starts with the picture: the first clip element that actually starts playing marks the frame
  const pe = elFor(locate(VR.startT));
  const markNow = () => { if (VR.mark == null && VR.ac) VR.mark = VR.ac.currentTime * VR.ac.sampleRate; };
  pe.addEventListener("playing", markNow, { once: true });
  setTimeout(markNow, 1000);                          // a picture already playing never fires it
  play();
  // no end of its own: it records until he stops it. The picture plays on over the next clips; at the end of the video
  // it stops there and the microphone keeps going
  const watch = () => {
    if (!VR.recording) return;
    const Lc = vrLayout();
    if (!Lc) return finishRecording();                // the clip went (Claude changed the timeline): keep what there is
    const took = VR.mark != null && VR.ac ? VR.ac.currentTime - VR.mark / VR.ac.sampleRate : 0;
    const k = locate(S.t) - Lc.i;
    clock.textContent = S.t < Lc.start ? "Run-up… " + (Lc.start - S.t).toFixed(1) + " s"
      : "● " + fmt(Math.max(0, took)) + " recorded · " + (!S.playing && S.t >= tlDuration() - 0.1 ? "end of the video, still recording you"
        : k <= 0 ? (S.t < Lc.end ? "this clip, " + fmt(Lc.end - S.t) + " left" : "this clip")
          : "over the next clips (" + (k + 1) + " clips in)") + " · Stop when you're done";
    lightScript();
    requestAnimationFrame(watch);
  };
  watch();
}
function abortRecording() {
  VR.recording = false;
  try { VR.src && VR.node && VR.src.disconnect(VR.node); } catch { /* fine */ }
  if (VR.node) { VR.node.port.onmessage = null; VR.node.disconnect(); VR.node = null; }
  S.monitorMute = false;
  if (VR.speedWas != null) { $("#speed").value = VR.speedWas; VR.speedWas = null; }
}
async function finishRecording() {
  if (!VR.recording) return;
  const L = vrLayout(), c = vrClip();
  const sr = VR.ac.sampleRate;
  const mark = VR.mark, first = VR.first;
  abortRecording();
  pause();
  if (!L || !c || mark == null || first == null || !VR.chunks.length) {
    setSaveState("Nothing was recorded: try again", "err");
    return showSetup();
  }
  // lead: how much of the take came before the picture started (the countdown); the take's 0 s is that much earlier
  const lead = Math.max(0, (mark - first) / sr);
  const t0 = VR.startT - lead;                       // the timeline second the take's 0 s lines up with
  const at = round3(c.in + (t0 - L.start) * spd(c));
  const secs = VR.chunks.reduce((n, x) => n + x.length, 0) / sr;
  // the clips it covers: this one, and each next clip he recorded all the way through (a clip he stopped partway
  // through keeps its own sound). Each gets its own "at", so take time = timeline second - t0 on all of them
  const recEnd = t0 + secs;
  const cover = [{ id: c.id, at0: at }];
  for (let k = L.i + 1; k < S.layout.length && S.layout[k].end <= recEnd + 0.15; k++) {
    const Lk = S.layout[k];
    cover.push({ id: Lk.c.id, at0: round3(Lk.c.in - (Lk.start - t0) * spd(Lk.c)) });
  }
  const lastL = S.layout[L.i + cover.length - 1];
  // he kept talking past the last of them: offer to lengthen that clip by as much (as far as its footage goes)
  let extra = null;
  const said = speechEnd(VR.chunks, sr);
  const over = said == null ? 0 : said + 0.2 - (lastL.end - t0);
  if (over > 0.3) {
    const lc = lastL.c, src = item(lc.src) || {};
    const room = Math.max(0, ((+src.duration || lc.out) - lc.out) / spd(lc));
    extra = { need: round3(over), sec: round3(Math.min(over, room)) };
  }
  const wav = encodeWav(VR.chunks, sr);
  const n = 1 + Object.values(S.lib.items).filter((x) => x.voice_take_of === c.id || String(x.name || "").startsWith("Voice - " + c.id + " ")).length;
  const name = "Voice - " + c.id + " take " + n + ".wav";
  showWorking("Getting the take ready…");
  appActivity("voice", "Recorded a " + secs.toFixed(1) + " s voice take for " + clipLabel(c) + (cover.length > 1 ? " (over " + cover.length + " clips)" : ""),
    "info", { lead: round3(lead), at, clips: cover.length, kept_talking: extra ? extra.need : 0 });
  try {
    const it = await uploadFile(new File([wav], name, { type: "audio/wav" }), "source", null, () => {});
    S.lib.items[it.id] = it;
    (S.lib.order = S.lib.order || []).push(it.id);
    renderBin();
    const ok = await waitReady(it.id, 60);
    if (!ok) throw new Error("the take didn't finish importing");
    // start the take at the original's loudness, so the comparison is about the performance, not the level
    const gain = await matchGain(c, it.id, Math.max(0, L.start - t0), Math.max(0.5, Math.min(lastL.end, recEnd) - L.start));
    VR.trial = { clip: c.id, voice: { src: it.id, at, gain, on: true, recorded: new Date().toISOString(), take: n }, hear: "new", at0: at,
      nudge: 0, cover, use: cover.length, extra, lengthen: !!(extra && extra.sec > 0.1 && cover.length === 1), len: null };
    trialVoices(VR.trial);
    VR.existing = false;
    showCompare();
  } catch (e) {
    setSaveState("The take couldn't be imported: " + e.message, "err");
    appActivity("voice", "The take couldn't be imported: " + (e && e.message ? e.message : e), "error");
    showSetup();
  }
}
async function waitReady(id, secs) {
  for (let i = 0; i < secs * 4; i++) {
    await refreshLibrary();
    const it = item(id);
    if (it && it.status === "ready") return true;
    if (it && it.status === "error") return false;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
async function lufsOf(src, a, b) {
  try {
    const r = await (await fetch("/api/loudness", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ src, in: a, out: b }) })).json();
    return r.lufs != null && r.lufs > -70 ? r.lufs : null;
  } catch { return null; }
}
async function matchGain(c, takeId, from, len) {
  const it = item(c.src);
  if (!it || !it.has_audio) return 0;
  const [orig, take] = await Promise.all([lufsOf(c.src, c.in, c.out), lufsOf(takeId, Math.max(0, from), Math.max(0, from) + len)]);
  return orig != null && take != null ? Math.round(clamp(orig - take, -20, 20) * 2) / 2 : 0;
}
// 16-bit mono WAV of the captured samples
function encodeWav(chunks, sr) {
  const n = chunks.reduce((s, x) => s + x.length, 0);
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, "data"); dv.setUint32(40, n * 2, true);
  let o = 44;
  for (const ch of chunks) for (let i = 0; i < ch.length; i++, o += 2) dv.setInt16(o, Math.round(clamp(ch[i], -1, 1) * 32767), true);
  return new Blob([buf], { type: "audio/wav" });
}
// where he last spoke in the take (seconds), from 20 ms loudness windows: the last run of at least 60 ms clearly above
// the room's own level (the quietest fifth of the take). null if it can't tell
function speechEnd(chunks, sr) {
  const win = Math.round(sr * 0.02), rms = [];
  let acc = 0, n = 0;
  for (const ch of chunks) for (let i = 0; i < ch.length; i++) {
    acc += ch[i] * ch[i];
    if (++n === win) { rms.push(Math.sqrt(acc / n)); acc = 0; n = 0; }
  }
  if (rms.length < 10) return null;
  const floor = rms.slice().sort((a, b) => a - b)[Math.floor(rms.length * 0.2)];
  const th = Math.max(floor * 6, 0.006);             // about -44 dBFS at the least
  let run = 0;
  for (let i = rms.length - 1; i >= 0; i--) {
    run = rms[i] > th ? run + 1 : 0;
    if (run >= 3) return (i + run) * 0.02;
  }
  return null;
}
// the take as each clip it's used on plays it: same file and level, each clip's own "at" (with the Line it up nudge)
function trialVoices(T) {
  T.voices = {};
  for (const k of (T.cover || [{ id: T.clip, at0: T.at0 }]).slice(0, T.use || 1)) {
    const ck = S.E.main.find((x) => x.id === k.id);
    if (!ck) continue;
    T.voices[k.id] = { src: T.voice.src, at: round3(k.at0 + (T.nudge || 0) * spd(ck)), gain: T.voice.gain, on: true,
      recorded: T.voice.recorded, take: T.voice.take };
  }
  if (T.voices[T.clip]) T.voice.at = T.voices[T.clip].at;
}
// the stretch of timeline the comparison plays: from this clip to the last one the take is used on
function trialSpan() {
  const T = VR.trial;
  const ids = T ? Object.keys(T.voices || { [T.clip]: 1 }) : [VR.clipId];
  const Ls = S.layout.filter((L) => ids.includes(L.c.id));
  return Ls.length ? [Ls[0].start, Ls[Ls.length - 1].end] : null;
}
// "Lengthen it to fit": tried out on the timeline while he compares (not saved), made for real by Use, undone otherwise
function setLengthen(T, on) {
  if (!T || !T.extra) return;
  if (on && !T.len && T.extra.sec > 0.1) {
    const lc = S.E.main.find((x) => x.id === T.cover[T.cover.length - 1].id);
    if (!lc) return;
    const before = snapshot();
    const out0 = lc.out;
    lc.out = round3(Math.min(+(item(lc.src) || {}).duration || lc.out, lc.out + T.extra.sec * spd(lc)));
    T.len = { id: lc.id, out0, out1: lc.out, before };
    afterEdit(false);
  } else if (!on && T.len) {
    const lc = S.E.main.find((x) => x.id === T.len.id);
    if (lc && lc.out === T.len.out1) lc.out = T.len.out0;
    T.len = null;
    afterEdit(false);
  }
}
function showWorking(text) {
  VR.mode = "working";
  const p = panelHead("Re-record the voice");
  p.appendChild(el("div", "vp-note", text));
}

/* ---------- 3. compare: the original and the new take on the same picture ---------- */
function showCompare() {
  VR.mode = "compare";
  const c = vrClip(), T = VR.trial;
  if (!c || !T) return closeVoice();
  stopMeter();
  if (VR.stream) { VR.stream.getTracks().forEach((t) => t.stop()); VR.stream = null; }
  if (!T.voices) trialVoices(T);
  S.voiceTrial = T;
  const N = (T.cover || []).length;
  if (T.extra && T.use === N && T.lengthen && !T.len && T.extra.sec > 0.1) setLengthen(T, true);
  const p = panelHead(VR.existing ? "Compare the voices" : "Take " + (T.voice.take || 1) + " is ready");
  p.appendChild(el("div", "vp-note", "Play " + (N > 1 ? "it" : "the clip") + " and switch between them while it plays (keys 1 and 2). It loops until you choose."));
  // a long take: which of the clips it ran over get it (the rest keep their own sound)
  if (N > 1) {
    const row = el("div", "vp-row");
    const s = el("select");
    for (let n = 1; n <= N; n++) {
      const Ln = S.layout.find((L) => L.c.id === T.cover[n - 1].id);
      const o = el("option", null, (n === 1 ? "Just this clip" : n === N ? "All " + N + " clips you recorded over" : "This clip and the next " + (n - 1)) +
        (Ln ? " (to " + fmt(Ln.end) + ")" : ""));
      o.value = n;
      s.appendChild(o);
    }
    s.value = T.use;
    s.onchange = () => {
      stopLoop();
      T.use = +s.value;
      if (T.use < N) setLengthen(T, false);
      trialVoices(T);
      showCompare();
    };
    row.append(el("span", "lbl", "Use it on"), s);
    p.appendChild(row);
  }
  // he kept talking past the last clip: lengthen it to fit (tried out now, kept with Use)
  if (T.extra && T.use === N) {
    const lc = S.E.main.find((x) => x.id === T.cover[N - 1].id);
    const nm = N > 1 ? "the last clip" : "this clip";
    if (T.extra.sec > 0.1) {
      const lb = el("label", "ins-check"), cb = el("input");
      cb.type = "checkbox";
      cb.checked = !!T.lengthen;
      lb.append(cb, "Lengthen " + nm + " by " + T.extra.sec.toFixed(1) + " s to fit what you said");
      lb.title = "Uses " + T.extra.sec.toFixed(1) + " s more of its footage, so your take isn't cut off. Everything after it moves along. Ctrl+Z after Use puts it back.";
      cb.onchange = () => { stopLoop(); T.lengthen = cb.checked; setLengthen(T, cb.checked); showCompare(); };
      p.append(el("div", "vp-note", "You kept talking " + T.extra.need.toFixed(1) + " s past the end of " + nm + "."), lb);
      if (T.extra.sec < T.extra.need - 0.05) p.appendChild(el("div", "vp-note dim", "Its footage runs out " + (T.extra.need - T.extra.sec).toFixed(1) + " s short of that."));
    } else if (lc) {
      p.appendChild(el("div", "vp-note", "You kept talking " + T.extra.need.toFixed(1) + " s past the end of " + nm + ", but its footage ends there, " +
        "so that part is left out. To keep it, trim " + nm + " to start a little later, or record over the next clip too."));
    }
  }
  const seg = el("div", "vp-seg");
  const bOld = el("button", null, "1 · Original");
  const bNew = el("button", null, "2 · New take");
  const mark = () => { bOld.classList.toggle("on", T.hear === "old"); bNew.classList.toggle("on", T.hear === "new"); };
  bOld.onclick = () => hear("old", mark);
  bNew.onclick = () => hear("new", mark);
  seg.append(bOld, bNew);
  mark();
  const playB = el("button", "btn small vp-play", playLabel());
  playB.onclick = () => toggleLoop(playB);
  VR.playBtn = playB;
  p.append(seg, playB);
  // the take's level (starts at the original's loudness) and a nudge to line it up with the lips
  const lvl = el("div", "vp-row");
  const lr = el("input"); lr.type = "range"; lr.min = -20; lr.max = 20; lr.step = 0.5; lr.value = +T.voice.gain || 0;
  const lv = el("span", "ins-val");
  const showL = () => { lv.textContent = (lr.value > 0 ? "+" : "") + (+lr.value).toFixed(1) + " dB"; };
  lr.oninput = () => { T.voice.gain = +lr.value; trialVoices(T); showL(); if (T.hear === "new") realize(S.t, S.playing, false); };
  showL();
  lvl.append(el("span", "lbl", "New take level"), lr, lv);
  const syn = el("div", "vp-row");
  const sr = el("input"); sr.type = "range"; sr.min = -0.5; sr.max = 0.5; sr.step = 0.01;
  sr.value = T.nudge || 0;
  const sv = el("span", "ins-val");
  const showS = () => { const v = +sr.value; sv.textContent = v ? (v > 0 ? "+" : "") + v.toFixed(2) + " s" : "in sync"; };
  sr.oninput = () => { T.nudge = +sr.value; trialVoices(T); showS(); if (T.hear === "new") realize(S.t, S.playing, true); };
  showS();
  syn.title = "If your new take sounds early or late against your lips, slide it: right plays it later, left earlier";
  syn.append(el("span", "lbl", "Line it up"), sr, sv);
  p.append(lvl, syn);
  const foot = el("div", "vp-foot");
  const again = el("button", "btn ghost small", "Record again");
  again.onclick = () => { stopLoop(); showSetup(); };
  const keepOld = el("button", "btn ghost small", VR.existing ? "Use the original" : "Keep the original");
  keepOld.onclick = keepOriginal;
  const useNew = el("button", "btn accent small", VR.existing ? "Use my re-recording" : "Use the new take");
  useNew.onclick = useTake;
  foot.append(again, keepOld, useNew);
  p.appendChild(foot);
  const span = trialSpan();
  if (span) seek(span[0]);
  renderTimeline();
}
const playLabel = () => "▶ Play " + (VR.trial && Object.keys(VR.trial.voices || {}).length > 1 ? "the " + Object.keys(VR.trial.voices).length + " clips" : "the clip");
function hear(which, mark) {
  if (!VR.trial) return;
  VR.trial.hear = which;
  if (mark) mark();
  else if (VR.panel) {
    const b = VR.panel.querySelectorAll(".vp-seg button");
    if (b.length === 2) { b[0].classList.toggle("on", which === "old"); b[1].classList.toggle("on", which === "new"); }
  }
  realize(S.t, S.playing, true);                     // switch straight away, at the same moment
  renderTimeline();
}
function toggleLoop(btn) {
  if (VR.looping) return stopLoop();
  const sp = trialSpan();
  if (!sp) return;
  VR.looping = true;
  if (S.t < sp[0] || S.t >= sp[1] - 0.05) seek(sp[0]);
  play();
  if (btn) btn.textContent = "■ Stop";
  const step = () => {
    if (!VR.looping) return;
    const s2 = trialSpan();
    if (!s2) return stopLoop();
    if (S.t >= s2[1] - 0.02 || S.t < s2[0] - 0.5) { seek(s2[0]); if (!S.playing) play(); }
    else if (!S.playing) return stopLoop();
    VR.loopRaf = requestAnimationFrame(step);
  };
  VR.loopRaf = requestAnimationFrame(step);
}
function stopLoop() {
  if (!VR.looping) return;
  VR.looping = false;
  cancelAnimationFrame(VR.loopRaf);
  if (S.playing) pause();
  if (VR.playBtn && VR.playBtn.isConnected) VR.playBtn.textContent = playLabel();
}
function useTake() {
  const c = vrClip(), T = VR.trial;
  if (!c || !T) return closeVoice();
  stopLoop();
  trialVoices(T);
  // one undo step: the take on every clip it's used on, and the lengthen if he kept it
  const before = T.len ? T.len.before : snapshot();
  const lengthened = T.len ? round3((T.len.out1 - T.len.out0)) : 0;
  T.len = null;
  const ids = Object.keys(T.voices);
  for (const id of ids) {
    const ck = S.E.main.find((x) => x.id === id);
    if (!ck) continue;
    const v = Object.assign({}, T.voices[id]);
    delete v.on;
    ck.voice = v;
  }
  commit(before);
  appActivity("voice", (VR.existing ? "Kept the re-recorded voice on " : "Used the new voice take on ") + clipLabel(c) +
    (ids.length > 1 ? " and the next " + (ids.length - 1) + " clip" + (ids.length > 2 ? "s" : "") : "") + (lengthened ? ", lengthened by " + lengthened + " s of footage" : ""),
  "info", { take: (item(T.voice.src) || {}).name, gain: T.voice.gain, clips: ids, lengthened });
  setSaveState(VR.existing ? "Keeping your re-recorded voice"
    : "New voice take in" + (ids.length > 1 ? " on " + ids.length + " clips" : "") + (lengthened ? " (clip lengthened to fit)" : "") + ": Ctrl+Z puts the original back", "ok");
  closeVoice();
}
function keepOriginal() {
  const c = vrClip(), T = VR.trial;
  if (c && VR.existing && c.voice) {
    setNow(() => { c.voice.on = false; });
    appActivity("voice", "Back to the original voice on " + clipLabel(c), "info");
    setSaveState("Back to the original voice (your re-recording is kept)", "ok");
  } else if (c && T) {
    appActivity("voice", "Kept the original voice on " + clipLabel(c) + " (the take stays in Media)", "info", { take: (item(T.voice.src) || {}).name });
    setSaveState("Kept the original voice. The take stays in Media", "ok");
  }
  closeVoice();
}

/* ---------- keys while the panel is open (ahead of the app's own shortcuts) ---------- */
function voiceKeys(e) {
  if (!VR.panel || VR.panel.classList.contains("hidden")) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== "range" && e.target.type !== "checkbox";
  if (VR.recording) {
    // nothing else happens while recording: Space or Esc stops it
    e.preventDefault();
    e.stopPropagation();
    if (e.key === " " || e.key === "Escape") finishRecording();
    return;
  }
  if (typing) return;
  if (VR.mode === "compare") {
    if (e.key === "1" || e.key === "2") { e.preventDefault(); e.stopPropagation(); return hear(e.key === "1" ? "old" : "new"); }
    if (e.key === " ") { e.preventDefault(); e.stopPropagation(); return toggleLoop(VR.playBtn); }
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    if (VR.mode === "compare" && !VR.existing) keepOriginal(); else closeVoice();
  }
}
