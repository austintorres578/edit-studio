/* Edit Studio: the Library tab. Alex's own sound effects, music, B-roll, reaction pictures, graphics... kept once in
   <projects>/_library/<category>/ (studio_server.py list_assets) and reusable in every project. Using one copies it
   into the open project (/api/asset-use, like an import) and, for "here", places it at the playhead once it's ready:
   a sound effect on the music lane with its own short fade (fade, sfx: true), music under at -18 dB, a picture or
   video as B-roll. Loaded after app.js. */
"use strict";

const AS = { items: [], cats: [], folder: "", loaded: false, cat: "all", q: "", uploading: null, open: null, edit: null, pending: [] };
const assetUrl = (rel) => "/a/" + String(rel).split("/").map(encodeURIComponent).join("/");

async function loadAssets() {
  try {
    const j = await (await fetch("/api/assets", { cache: "no-store" })).json();
    AS.items = j.items || [];
    AS.cats = j.categories || [];
    AS.folder = j.folder || "";
    AS.loaded = true;
  } catch {
    return;
  }
  if (AS.cat !== "all" && !AS.cats.includes(AS.cat)) AS.cat = "all";
  renderAssets();
}
const assetPost = async (url, body) => {
  const r = await fetch(url, { method: "POST", body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};

/* ---------- adding files ---------- */
function kindOfFile(f) {
  const k = fileKind(f.type);
  if (k !== "file") return k;
  if (/\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff?)$/i.test(f.name)) return "audio";
  if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)) return "image";
  if (/\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(f.name)) return "video";
  return "file";
}
// where a new file goes: the category being shown, else a guess from its kind, name and size (he can move it after)
function guessCategory(f) {
  if (AS.cat !== "all") return AS.cat;
  const n = f.name.toLowerCase(), k = kindOfFile(f);
  if (k === "audio") return /music|song|beat|\bbed\b|loop|track|theme|lofi|instrumental/.test(n) ? "Music" : f.size < 3e6 ? "Sound effects" : "Music";
  if (k === "image") return /logo|icon|overlay|border|graphic|badge|subscribe|arrow/.test(n) ? "Graphics" : "Reactions";
  if (k === "video") return /react|meme/.test(n) ? "Reactions" : /overlay|transition|green ?screen|subscribe/.test(n) ? "Graphics" : "B-roll";
  return "Other";
}
async function addAssets(list) {
  const files = Array.from(list || []).filter((f) => kindOfFile(f) !== "file");
  if (!files.length) return setSaveState("The library takes sound, video and image files", "err");
  showTab("assets");
  for (const f of files) {
    const cat = guessCategory(f);
    AS.uploading = { name: f.name, p: 0 };
    renderAssets();
    await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/asset-import?category=" + encodeURIComponent(cat) + "&name=" + encodeURIComponent(f.name));
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { AS.uploading.p = e.loaded / e.total; renderAssets(); } };
      xhr.onload = () => {
        if (xhr.status !== 200) { let m = ""; try { m = JSON.parse(xhr.responseText).error; } catch {} setSaveState("Could not add " + f.name + (m ? ": " + m : ""), "err"); }
        resolve();
      };
      xhr.onerror = () => { setSaveState("Server not reachable", "err"); resolve(); };
      xhr.send(f);
    });
    appActivity("library", "Added " + f.name + " to the library (" + cat + ")", "info");
  }
  AS.uploading = null;
  setSaveState("Added to your library: " + files.length + " file" + (files.length === 1 ? "" : "s"), "ok");
  await loadAssets();
}

/* ---------- using one in this project ---------- */
async function useAsset(a, how) {
  if (!S.project) return setSaveState("Open a project first", "err");
  if (how !== "media" && (S.mode !== "edit" || !S.layout.length)) return setSaveState("Put something on the timeline first", "err");
  const at = round3(S.t >= S.duration - 0.05 ? 0 : S.t);
  setSaveState("Adding " + a.name + "…");
  let it;
  try { it = await assetPost("/api/asset-use", { file: a.file }); } catch (err) { return setSaveState("Could not use it: " + err.message, "err"); }
  S.lib.items[it.id] = it;
  S.lib.order = S.lib.order || [];
  if (!S.lib.order.includes(it.id)) S.lib.order.push(it.id);
  renderBin();
  appActivity("library", "Used " + a.file + " from the library" + (how === "media" ? "" : " (" + how + " at " + fmt(at) + ")"), "info");
  if (how === "media") return setSaveState(a.name + " is in this project's Media", "ok");
  if (ready(it)) placeAsset(it, how, at);
  else { AS.pending.push({ id: it.id, how, at }); setSaveState("Getting " + a.name + " ready, it goes in at " + fmt(at) + "…"); }
}
// from refreshLibrary: the ones waiting to be ready go in where the playhead was when he clicked
function assetsPlacePending() {
  AS.pending = AS.pending.filter((p) => {
    const it = item(p.id);
    if (!it) return false;
    if (it.status === "error") { setSaveState("Could not prepare " + it.name, "err"); return false; }
    if (!ready(it)) return true;
    placeAsset(it, p.how, p.at);
    return false;
  });
}
function placeAsset(it, how, at) {
  if (S.mode !== "edit") return;
  const before = snapshot();
  let o, track = how === "broll" ? "broll" : "music";
  if (how === "sfx") o = { id: uid("m"), src: it.id, at, in: 0, out: round3(Math.min(it.duration || 2, 60)), gain: -6, fade: 0.01, sfx: true };
  else if (how === "music") o = { id: uid("m"), src: it.id, at, in: 0, out: round3(it.duration || 30), gain: -18 };
  else o = { id: uid("b"), src: it.id, at, in: 0, out: round3(it.kind === "image" ? IMAGE_DEFAULT : Math.min(it.duration || BROLL_DEFAULT, BROLL_DEFAULT)) };
  trackList(track).push(o);
  S.sel = { track, id: o.id };
  commit(before);
  setSaveState({ sfx: "Sound effect", music: "Music", broll: "B-roll" }[how] + " added at " + fmt(at) + ": " + it.name, "ok");
}

/* ---------- the panel ---------- */
function renderAssets() {
  const box = $("#assetsPanel");
  if (!box) return;
  const keepFocus = document.activeElement && document.activeElement.classList.contains("as-search");
  box.innerHTML = "";
  const head = el("div", "bin-head");
  const pick = el("input");
  pick.type = "file";
  pick.multiple = true;
  pick.hidden = true;
  pick.accept = "audio/*,video/*,image/*,.mkv,.mov,.wav,.flac,.aif,.aiff";
  pick.onchange = () => { addAssets(pick.files); pick.value = ""; };
  const add = el("button", "btn accent small", "+ Add to library");
  add.title = "Add sound effects, music, B-roll, reaction pictures or graphics you'll reuse (or drop them on this tab)";
  add.onclick = () => pick.click();
  const reveal = el("button", "btn ghost small", "Open folder");
  reveal.title = AS.folder ? "Open " + AS.folder + " (every folder in it is a category; files you put there show up here)" : "";
  reveal.onclick = () => assetPost("/api/asset-reveal", {});
  head.append(add, reveal, pick);
  box.appendChild(head);
  box.appendChild(el("div", "hint as-hint", "Reusable in every project. Drop files here" + (AS.cat !== "all" ? " to add them to " + AS.cat : "") + "."));

  const search = el("input", "as-search");
  search.placeholder = "Search names and tags (whoosh, laugh, city…)";
  search.value = AS.q;
  search.oninput = () => { AS.q = search.value; renderAssets(); };
  box.appendChild(search);
  if (keepFocus) setTimeout(() => { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }, 0);

  const cats = el("div", "as-cats");
  const count = (c) => AS.items.filter((a) => c === "all" || a.category === c).length;
  for (const c of ["all"].concat(AS.cats)) {
    const b = el("button", c === AS.cat ? "on" : "", (c === "all" ? "All" : c) + " " + count(c));
    b.onclick = () => { AS.cat = c; renderAssets(); };
    cats.appendChild(b);
  }
  box.appendChild(cats);

  const list = el("div", "bin");
  if (AS.uploading) {
    const row = el("div", "mitem");
    const body = el("div", "mbody");
    const bar = el("div", "mbar"), bi = el("i");
    bi.style.width = AS.uploading.p * 100 + "%";
    bar.appendChild(bi);
    body.append(el("div", "mname", AS.uploading.name), el("div", "mmeta", "Adding " + Math.round(AS.uploading.p * 100) + "%"), bar);
    row.append(el("div", "mthumb", "↑"), body);
    list.appendChild(row);
  }
  const q = AS.q.trim().toLowerCase();
  const shown = AS.items.filter((a) => (AS.cat === "all" || a.category === AS.cat) &&
    (!q || (a.name + " " + (a.tags || []).join(" ") + " " + a.category).toLowerCase().includes(q)));
  if (!shown.length && !AS.uploading) {
    const e = el("div", "empty");
    if (!AS.items.length) e.append("Your library is empty.", el("br"), "Add sound effects, music, B-roll and reaction pictures once, and use them in any video.");
    else e.append("Nothing here" + (q ? " matches “" + AS.q + "”" : "") + ".");
    list.appendChild(e);
  }
  for (const a of shown) list.appendChild(assetRow(a));
  box.appendChild(list);
}
function assetRow(a) {
  const row = el("div", "mitem as-item");
  const th = el("div", "mthumb" + (a.kind === "image" || a.thumb ? " img" : ""));
  if (a.kind === "image") th.style.backgroundImage = "url(" + assetUrl(a.file) + ")";
  else if (a.thumb) th.style.backgroundImage = "url(" + assetUrl(a.thumb) + ")";
  else th.textContent = a.kind === "audio" ? "♪" : "▶";
  if (a.duration) th.appendChild(el("span", "dur", a.duration < 10 ? a.duration.toFixed(1) + " s" : fmt(a.duration).replace(/\.\d$/, "")));
  th.title = "Preview";
  th.onclick = () => { AS.open = AS.open === a.file ? null : a.file; renderAssets(); };
  const body = el("div", "mbody");
  body.appendChild(el("div", "mname", a.name));
  const meta = [a.category, a.kind === "image" && a.width ? a.width + "×" + a.height : "", a.size ? fmtSize(a.size) : ""].filter(Boolean).join(" · ");
  body.appendChild(el("div", "mmeta", meta + ((a.tags || []).length ? " · " + a.tags.join(", ") : "")));
  const acts = el("div", "macts");
  const btn = (label, title, fn, on = true) => { const b = el("button", null, label); b.title = title; b.disabled = !on; b.onclick = fn; acts.appendChild(b); };
  const here = !!(S.project && S.mode === "edit" && S.layout.length);
  btn(AS.open === a.file ? "Close" : "Preview", "Play or look at it here", () => { AS.open = AS.open === a.file ? null : a.file; renderAssets(); });
  if (a.kind === "audio") {
    if (a.category !== "Music") btn("Sound here", "A sound effect at the playhead (full level, no fade, on the music lane)", () => useAsset(a, "sfx"), here);
    if (a.category !== "Sound effects") btn("Music here", "Music from the playhead, mixed under your voice (-18 dB)", () => useAsset(a, "music"), here);
  } else btn("B-roll here", "Over the picture from the playhead; your sound keeps playing", () => useAsset(a, "broll"), here);
  btn("To Media", "Copy it into this project's Media without placing it", () => useAsset(a, "media"), !!S.project);
  btn("Edit", "Tags, category, remove", () => { AS.edit = AS.edit === a.file ? null : a.file; renderAssets(); });
  body.appendChild(acts);
  row.append(th, body);
  if (AS.open !== a.file && AS.edit !== a.file) return row;
  const wrap = el("div", "as-wrap");
  wrap.appendChild(row);
  if (AS.open === a.file) {
    const pv = el("div", "as-preview");
    if (a.kind === "image") { const i = el("img"); i.src = assetUrl(a.file); pv.appendChild(i); }
    else { const m = el(a.kind === "audio" ? "audio" : "video"); m.src = assetUrl(a.file); m.controls = true; m.autoplay = true; pv.appendChild(m); }
    wrap.appendChild(pv);
  }
  if (AS.edit === a.file) wrap.appendChild(assetEditor(a));
  return wrap;
}
function assetEditor(a) {
  const ed = el("div", "as-edit");
  const cat = el("select");
  for (const c of AS.cats) { const o = el("option", null, c); o.value = c; o.selected = c === a.category; cat.appendChild(o); }
  const tags = el("input");
  tags.placeholder = "tags, comma separated: whoosh, transition";
  tags.value = (a.tags || []).join(", ");
  const save = el("button", "btn accent small", "Save");
  save.onclick = async () => {
    try {
      await assetPost("/api/asset-save", { file: a.file, tags: tags.value.split(","), category: cat.value });
      AS.edit = null;
      await loadAssets();
    } catch (err) { setSaveState("Could not save: " + err.message, "err"); }
  };
  tags.onkeydown = (e) => { if (e.key === "Enter") save.onclick(); };
  const show = el("button", "btn ghost small", "Show in folder");
  show.onclick = () => assetPost("/api/asset-reveal", { file: a.file });
  const rm = el("button", "btn ghost small danger", "Remove from library");
  rm.title = "Takes it out of the library (moved to _library\\.removed, not deleted). Projects that use it keep their copy.";
  rm.onclick = async () => {
    if (!confirm("Remove " + a.name + " from your library? Projects that already use it keep their copy.")) return;
    try { await assetPost("/api/asset-remove", { file: a.file }); AS.edit = null; await loadAssets(); } catch (err) { setSaveState("Could not remove: " + err.message, "err"); }
  };
  const row1 = el("label", "as-field");
  row1.append(el("span", "lbl", "Category"), cat);
  const row2 = el("label", "as-field");
  row2.append(el("span", "lbl", "Tags"), tags);
  const foot = el("div", "as-foot");
  foot.append(save, show, rm);
  ed.append(row1, row2, foot);
  return ed;
}
