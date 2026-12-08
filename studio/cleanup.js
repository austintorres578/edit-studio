/* Clean up a project after an export: Alex ticks which imported files go to the Recycle Bin (studio_server.py cleanup).
   It opens by itself when an export he started with the Export button finishes (unless he turned that off), and from
   the Media tab's Clean up button. Files the timeline still uses can go too: their clips then show "Media deleted". */
const CU_MINE = "es-my-exports", CU_ASK = "es-cleanup-after-export";
const cuMine = new Set((() => { try { return JSON.parse(sessionStorage.getItem(CU_MINE) || "[]"); } catch { return []; } })());
const cuSaveMine = () => sessionStorage.setItem(CU_MINE, JSON.stringify([...cuMine].slice(-20)));
const cleanupAfterExport = () => localStorage.getItem(CU_ASK) !== "off";

// the Export button started this job: only those open Clean up (not exports Claude makes while working)
function rememberExport(id) { cuMine.add(id); cuSaveMine(); }
function exportFinished(job) {
  if (!cuMine.has(job.id)) return;
  cuMine.delete(job.id);
  cuSaveMine();
  if (cleanupAfterExport() && $("#modal").classList.contains("hidden")) openCleanup(job.result && job.result.file);
}

async function openCleanup(afterFile) {
  let d;
  try {
    const r = await fetch("/api/cleanup", { cache: "no-store" });
    d = await r.json();
    if (!r.ok) throw new Error(d.error || r.statusText);
  } catch (e) { return setSaveState("Could not list the project's files: " + e.message, "err"); }
  if (!d.items.length) {
    if (!afterFile) modal("Clean up this project", [el("p", null, "There are no imported files to clean up.")], [["Close", "accent"]]);
    return;
  }
  const rows = [];
  const list = el("div", "cu-list");
  const groups = [
    [null, "Not on the timeline", "Takes, B-roll and music you didn't use. Ticked to go."],
    ["backup", "Kept as alternatives", "B-roll alternatives (Swap) and replaced clips you could put back. Deleting these stops that working."],
    ["timeline", "On the timeline", "Your timeline uses these. If you delete one, its clips show \"Media deleted\" and this timeline can't be exported again until you replace them."],
  ];
  let playing = null;
  for (const [use, title, hint] of groups) {
    const its = d.items.filter((x) => (x.use || null) === use);
    if (!its.length) continue;
    const head = el("div", "cu-head");
    const all = el("input");
    all.type = "checkbox";
    all.title = "Tick or untick all of these";
    const hl = el("label");
    hl.append(all, title + " (" + its.length + ")");
    head.append(hl, el("span", "cu-hint", hint));
    list.appendChild(head);
    const mine = [];
    for (const x of its) {
      const row = el("div", "cu-row" + (use === "timeline" ? " used" : ""));
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = !use;
      const name = el("label", "cu-name");
      name.append(cb, x.name);
      const meta = [x.kind, x.duration ? fmt(x.duration).replace(/\.\d$/, "") : "", fmtSize(x.size),
        x.from_library ? "a copy from your Library (the Library keeps its own)" : "", x.version ? "a version" : "",
        x.source ? "" : "preview files only"].filter(Boolean).join(" · ");
      const pv = el("button", "btn ghost small", "▶");
      pv.title = "Preview it";
      const box = el("div", "cu-preview hidden");
      pv.onclick = () => {
        const open = box.classList.contains("hidden");
        if (playing && playing !== box) { playing.innerHTML = ""; playing.classList.add("hidden"); }
        box.innerHTML = "";
        box.classList.toggle("hidden", !open);
        playing = open ? box : null;
        if (!open) return;
        const it = item(x.id);
        if (!it) return box.append(el("span", "cu-hint", "Not available"));
        let m;
        if (x.kind === "image") { m = el("img"); m.src = fileUrl(it.file); }
        else { m = el(x.kind === "audio" ? "audio" : "video"); m.controls = true; m.autoplay = true; m.src = playUrl(it); }
        box.appendChild(m);
      };
      row.append(name, el("span", "cu-meta", meta), pv);
      list.append(row, box);
      const r = { x, cb, row };
      rows.push(r);
      mine.push(r);
      cb.onchange = update;
    }
    const sync = () => { all.checked = mine.every((r) => r.cb.checked); all.indeterminate = !all.checked && mine.some((r) => r.cb.checked); };
    all.onchange = () => { mine.forEach((r) => (r.cb.checked = all.checked)); update(); };
    mine.forEach((r) => r.cb.addEventListener("change", sync));
    sync();
  }
  const warn = el("p", "cu-warn hidden");
  const perm = el("input");
  perm.type = "checkbox";
  const pl = el("label", "cu-opt");
  pl.append(perm, d.bin ? "Delete for good instead of the Recycle Bin (frees the space now, can't be undone)" : "Delete for good (this PC has no Recycle Bin)");
  if (!d.bin) { perm.checked = true; perm.disabled = true; }
  perm.onchange = update;
  const ask = el("input");
  ask.type = "checkbox";
  ask.checked = cleanupAfterExport();
  ask.onchange = () => localStorage.setItem(CU_ASK, ask.checked ? "on" : "off");
  const al = el("label", "cu-opt");
  al.append(ask, "Show this after every export");
  const intro = afterFile
    ? "Export finished: " + afterFile.split("/").pop() + ". Pick the files this project doesn't need any more."
    : "Pick the files this project doesn't need any more.";
  modal("Clean up this project?", [el("p", null, intro + " Only the project's own copies go (with their preview files and " +
    "transcripts): the files you imported them from, your Library and your exports are not touched."), list, warn, pl, al],
  [["Keep everything", "ghost"], ["", "accent", go]]);
  const goBtn = $("#modalFoot").lastElementChild;
  update();

  function picked() { return rows.filter((r) => r.cb.checked); }
  function update() {
    const p = picked();
    const size = p.reduce((a, r) => a + r.x.size, 0);
    const n = p.length + " file" + (p.length === 1 ? "" : "s");
    goBtn.textContent = !p.length ? "Nothing ticked" : (perm.checked ? "Delete " + n + " for good" : "Move " + n + " to the Recycle Bin") + " (" + fmtSize(size) + ")";
    goBtn.disabled = !p.length;
    goBtn.classList.toggle("danger", perm.checked);
    const used = p.filter((r) => r.x.use === "timeline");
    rows.forEach((r) => r.row.classList.toggle("on", r.cb.checked));
    warn.classList.toggle("hidden", !used.length);
    warn.textContent = used.length ? used.length + " ticked file" + (used.length === 1 ? " is" : "s are") + " on your timeline (" +
      used.slice(0, 3).map((r) => r.x.name).join(", ") + (used.length > 3 ? "…" : "") + "). Their clips will show \"Media deleted\" " +
      "and this timeline can't be exported again until you replace them." : "";
  }
  async function go() {
    const p = picked();
    if (!p.length) return;
    const used = p.filter((r) => r.x.use === "timeline").length;
    if ((perm.checked || used) && !confirm((perm.checked ? "Delete " + p.length + " file" + (p.length === 1 ? "" : "s") +
      " for good? This can't be undone." : "Move " + p.length + " file" + (p.length === 1 ? "" : "s") + " to the Recycle Bin?") +
      (used ? "\n\n" + used + " of them " + (used === 1 ? "is" : "are") + " on your timeline: those clips will show \"Media deleted\"." : ""))) return;
    goBtn.disabled = true;
    goBtn.textContent = "Cleaning up…";
    let out;
    try {
      const r = await fetch("/api/cleanup", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: p.map((r) => r.x.id), permanent: perm.checked }) });
      out = await r.json();
      if (!r.ok) throw new Error(out.error || r.statusText);
    } catch (e) { goBtn.disabled = false; update(); return setSaveState("Could not clean up: " + e.message, "err"); }
    closeModal();
    for (const r of p) {                        // let go of the players that had these files open
      for (const v of S.pool.get(r.x.id) || []) if (v) v.remove();
      S.pool.delete(r.x.id);
      if (S.waves) delete S.waves[r.x.id];
    }
    await refreshLibrary();
    renderBin();
    renderTimeline();
    seek(S.t);
    const n = out.removed.length;
    appActivity("cleanup", "Cleaned up " + n + " file" + (n === 1 ? "" : "s") + " (" + fmtSize(out.bytes) + "): " + out.where, "warn");
    if (out.kept.length) banner(["Cleaned up " + n + " file" + (n === 1 ? "" : "s") + ", but couldn't remove " + out.kept.join(", ") +
      " (a program may have it open). Close it and try Clean up again."]);
    else setSaveState((n === 1 ? "1 file" : n + " files") + " (" + fmtSize(out.bytes) + ") " + out.where, "ok");
  }
}
