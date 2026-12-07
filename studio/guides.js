/* Edit Studio: which styles and lessons this edit uses. Ticked ones are kept per project (guides.json, server
   guide_use) and named in every request run's instructions, so Claude does everything here by them, including
   "make the whole video from this footage". The Claude tab has the bar; each style and lesson in the Styles tab has
   the same checkbox (useBox). */
"use strict";

const GD = { styles: [], lessons: [], open: false, loaded: false };

async function loadGuides() {
  if (!S.project) return;
  try {
    const j = await (await fetch("/api/guides", { cache: "no-store" })).json();
    if (j.error) return;
    GD.styles = j.styles || [];
    GD.lessons = j.lessons || [];
    GD.loaded = true;
  } catch {
    return;
  }
  renderGuides();
}

async function useGuide(kind, id, on) {
  let r;
  try {
    r = await (await fetch("/api/guide-use", { method: "POST", body: JSON.stringify({ kind, id, on }) })).json();
  } catch (e) {
    r = { error: String(e) };
  }
  if (r.error) { setSaveState("Could not change it: " + r.error, "err"); return false; }
  // keep every view of it in step: this bar, the Styles list, the Lessons list
  for (const g of GD.styles) g.use = r.styles.includes(g.id);
  for (const g of GD.lessons) g.use = r.lessons.includes(g.id);
  if (typeof ST !== "undefined") for (const s of ST.list) s.use = r.styles.includes(s.id);
  if (typeof LS !== "undefined") for (const l of LS.list) l.follow = r.lessons.includes(l.id);
  const item = (kind === "style" ? GD.styles : GD.lessons).find((g) => g.id === id)
    || (kind === "style" && typeof ST !== "undefined" ? ST.list.find((s) => s.id === id) : null)
    || (kind === "lesson" && typeof LS !== "undefined" ? LS.list.find((l) => l.id === id) : null);
  const name = item ? item.name : id;
  setSaveState(on ? "Claude edits this video by the " + kind + " " + name : "No longer using the " + kind + " " + name + " here", "ok");
  renderGuides();
  return true;
}

// the checkbox on a style or lesson in the Styles tab
function useBox(kind, item) {
  const wrap = el("div", "guide-use");
  const r = el("label", "ins-check sty-opt");
  const cb = el("input");
  cb.type = "checkbox";
  cb.checked = !!(kind === "style" ? item.use : item.follow);
  cb.onchange = async () => {
    cb.disabled = true;
    if (!(await useGuide(kind, item.id, cb.checked))) cb.checked = !cb.checked;
    cb.disabled = false;
  };
  r.append(cb, el("span", null, "Use this " + kind + " in " + S.project.name));
  wrap.appendChild(r);
  wrap.appendChild(el("div", "ins-note dim sty-sub", kind === "style"
    ? "Claude edits everything you ask for here in this style, a whole video included"
    : "Claude follows its rules in everything you ask for here, a whole video included"));
  return wrap;
}

// the Claude tab's bar: what this edit uses, and a list to tick
function renderGuides() {
  const box = $("#guidesBar");
  if (!box) return;
  box.innerHTML = "";
  if (!S.project || !GD.loaded) return box.classList.add("hidden");
  box.classList.remove("hidden");
  const on = GD.styles.filter((g) => g.use).map((g) => ["style", g]).concat(GD.lessons.filter((g) => g.use).map((g) => ["lesson", g]));
  const row = el("div", "guides-row");
  row.appendChild(el("span", "guides-label", "Edit by"));
  if (!on.length) row.appendChild(el("span", "guides-none", "no style or lesson"));
  for (const [kind, g] of on) {
    const chip = el("span", "guide-chip " + kind);
    chip.appendChild(el("span", "guide-kind", kind === "style" ? "Style" : "Lesson"));
    chip.appendChild(el("span", null, g.name));
    const x = el("button", "guide-x", "×");
    x.title = "Stop using it in this edit";
    x.onclick = () => useGuide(kind, g.id, false);
    chip.appendChild(x);
    row.appendChild(chip);
  }
  const choose = el("button", "mini guides-choose", GD.open ? "Done" : on.length ? "Change" : "Choose");
  choose.title = "Tick the styles and lessons Claude should edit this video by";
  choose.onclick = () => { GD.open = !GD.open; renderGuides(); };
  row.appendChild(choose);
  box.appendChild(row);
  if (!GD.open) return;

  const list = el("div", "guides-list");
  const group = (kind, items, title) => {
    list.appendChild(el("div", "guides-h", title));
    if (!items.length) {
      list.appendChild(el("div", "guides-none", kind === "style" ? "No styles yet" : "No lessons yet"));
      return;
    }
    for (const g of items) {
      const lab = el("label", "ins-check guides-item");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = !!g.use;
      cb.onchange = async () => { cb.disabled = true; if (!(await useGuide(kind, g.id, cb.checked))) { cb.checked = !cb.checked; cb.disabled = false; } };
      lab.append(cb, el("span", null, g.name));
      const note = !g.ready ? (kind === "style" ? "not studied yet" : "not studied yet: no rules")
        : kind === "lesson" && g.rules ? g.rules + " rule" + (g.rules === 1 ? "" : "s") : "";
      if (note) lab.appendChild(el("span", "guides-note", note));
      list.appendChild(lab);
    }
  };
  group("style", GD.styles, "Styles: how it's cut");
  group("lesson", GD.lessons, "Lessons: what to do");
  const foot = el("div", "guides-foot");
  foot.appendChild(el("span", null, "Claude does every request here by what's ticked, a whole video included. "));
  const go = el("button", "linklike", "Make or study one in the Styles tab");
  go.onclick = () => showTab("styles");
  foot.appendChild(go);
  list.appendChild(foot);
  box.appendChild(list);
}
