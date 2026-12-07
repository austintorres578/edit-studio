"""Edit Studio commands for Claude Code: read and change a project's timeline and requests in one safe step each,
instead of writing a Python one-liner per change. Every change takes the project's lock, reads the file as it is now
(the app may have saved a second ago), changes just what it names and writes it atomically, so it never undoes Alex's
edits made while Claude works. The app shows each change within 2 s.

    python studio_cli.py <command> "<project folder>" [arguments]

Look:
  show [--from T] [--to T]            the timeline: clips (timeline span, source span, presenter), B-roll, text, markers
  at T                                what's on screen and heard at timeline second T
  request ID                          a request, where it is on the timeline now (anchor resolved), what's there
  find SRC SECONDS                    where a source moment plays on the timeline (a request's anchor)
  say "words" [--near T]              where those words are said on the timeline (for "when I say ...")
  words --from T --to T               the words said in that span, with their timeline times
Requests:
  working ID "what you're doing"      say which request you're on (the app shows it on the Requests lane)
  reply ID "text" [--open]            mark it done with that reply (--open: leave it open, the reply says why)
  reply ID --file F | reply ID -      the reply from a file or stdin (no quoting trouble)
  replies FILE.json                   {"r12": "reply", "r13": "reply"}: mark them all done at once
Timeline:
  split T [T ...]                     split main clips at timeline seconds (voice, presenter, key and grade follow)
  presenter MODE TARGET               MODE: hide | show | center | corner | place X Y H
                                      TARGET: --clips c1,c2 | --from T --to T | --request ID (its B-roll or clip, else
                                      its span); clips are split at the span's edges first
  presenter-src SRC --clips c1,c2 [--offset S] [--from-frame F]
                                      point those clips' presenter at a new render (Binko expressions): at += offset
                                      (or F/30); waits for SRC to be ready and checks each clip fits inside it
  broll ID [--at T] [--len S] [--in S] [--to T] [--fit-clip] [--to-clip-end] [--to-next] [--remove]
                                      move, trim or stretch one B-roll ("to the end of the block": --to-clip-end)
  set TRACK:ID key=value [...]        any field; dotted keys reach inside (presenter.on=false, found.on_screen="...");
                                      values are JSON when they parse, else text; key= (empty) removes the field
  wait SRC [SRC ...]                  wait until those imports are ready (prints them)
"""
import argparse, copy, json, random, re, string, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import studio_merge as sm  # noqa: E402

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

MIN_CLIP = 0.1
DIPS = ("dip", "dipwhite")
TRANSITIONS = ("dissolve", "dip", "dipwhite", "wipeleft", "wiperight", "wipeup", "wipedown", "slideleft", "slideright",
               "circleopen", "zoomin")
NOW_FILE = ".claude-now.json"
CENTER, CORNER = {"x": 0.5, "y": 1, "h": 1}, {"x": 0.011, "y": 1, "h": 0.417}


class Fail(Exception):
    pass


# ---------- the project ----------
class Project:
    def __init__(self, folder):
        self.p = Path(folder).resolve()
        if not (self.p / "edit.json").is_file():
            raise Fail("no edit.json in %s (give the project folder)" % self.p)
        self.edit_f, self.notes_f = self.p / "edit.json", self.p / "review-notes.json"
        self._lib = None

    @property
    def lib(self):
        if self._lib is None:
            self._lib = (sm.read_doc(self.p / "library.json") or {}).get("items") or {}
        return self._lib

    def edit(self):
        return sm.read_doc(self.edit_f) or {}

    def notes(self):
        return sm.read_doc(self.notes_f) or {"status": "draft", "notes": []}

    def change(self, which, fn):
        """Read-change-write under the lock: fn(doc) changes doc in place and returns a summary line."""
        f = self.edit_f if which == "edit" else self.notes_f
        with sm.file_lock(f):
            doc = sm.read_doc(f)
            if doc is None:
                raise Fail("couldn't read %s" % f.name)
            before = json.dumps(doc, sort_keys=True)
            old = json.loads(before)
            msg = fn(doc)
            if json.dumps(doc, sort_keys=True) != before:
                if which == "edit":
                    check_edit(doc, self.lib, old)
                sm.write_doc(f, doc)
            else:
                msg = (msg + " (nothing changed)") if msg else "nothing changed"
        return msg

    def name(self, src):
        return (self.lib.get(src) or {}).get("name") or src or "-"


def check_edit(e, lib, old):
    """Keep the timeline playable (CLAUDE.md Rules): refuse a change that breaks a clip it touched."""
    seen = {(k, json.dumps(x, sort_keys=True)) for k in ("main", "broll") for x in old.get(k) or []}
    touched = lambda k, x: (k, json.dumps(x, sort_keys=True)) not in seen
    for c in e.get("main") or []:
        if not touched("main", c):
            continue
        if not (c.get("out", 0) - c.get("in", 0) > 0.0005):
            raise Fail("clip %s would have in >= out" % c.get("id"))
        it = lib.get(c.get("src"))
        if it and it.get("duration") and c["out"] > it["duration"] + 0.05:
            raise Fail("clip %s would run past the end of its file (%.3f > %.3f)" % (c.get("id"), c["out"], it["duration"]))
    for b in e.get("broll") or []:
        if not touched("broll", b):
            continue
        if not (b.get("out", 0) - b.get("in", 0) > 0.0005):
            raise Fail("B-roll %s would have in >= out" % b.get("id"))
        it = lib.get(b.get("src"))
        if it and it.get("kind") == "video" and it.get("duration") and b["out"] > it["duration"] + 0.05:
            raise Fail("B-roll %s would run past the end of its file (out %.3f > %.3f)" % (b.get("id"), b["out"], it["duration"]))


# ---------- timeline math (studio/engine.js relayout, exactly) ----------
spd = lambda c: min(8.0, max(0.1, float(c.get("speed") or 1)))
clip_len = lambda c: max(0.0, (c["out"] - c["in"]) / spd(c))


def trans_of(main, i):
    c = main[i]
    t = c.get("trans")
    if not i or not isinstance(t, dict) or t.get("type") not in TRANSITIONS:
        return None
    d = min(float(t.get("dur") or 0.5), clip_len(main[i - 1]) / 2, clip_len(c) / 2)
    return {"type": t["type"], "dur": round(d, 3)} if d > 0.02 else None


def layout(e):
    """[(clip, start, end)] on the timeline, and the duration."""
    t, out = 0.0, []
    main = e.get("main") or []
    for i, c in enumerate(main):
        tr = trans_of(main, i)
        start = t - tr["dur"] if tr and tr["type"] not in DIPS else t
        out.append((c, start, start + clip_len(c)))
        t = start + clip_len(c)
    return out, t


def locate(L, t):
    """Index of the clip on top at timeline time t (the incoming one in a dissolve)."""
    k = -1
    for i, (_, s, _) in enumerate(L):
        if s <= t + 1e-9:
            k = i
    return max(k, 0) if L else -1


def tl_of(c, start, src_t):
    return start + (src_t - c["in"]) / spd(c) if c["in"] <= src_t < c["out"] else None


def fmt(t):
    if t is None:
        return "-"
    neg = t < 0
    t = abs(t)
    return ("-" if neg else "") + "%d:%05.2f" % (int(t // 60), t - 60 * int(t // 60))


def new_id(prefix, e):
    used = {x.get("id") for k in sm.EDIT_LISTS for x in e.get(k) or [] if isinstance(x, dict)}
    while True:
        i = prefix + "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(6))
        if i not in used:
            return i


def split_at(e, t):
    """Split the main clip under timeline second t (as the app's splitAt). Returns the index of the clip starting at t."""
    L, _ = layout(e)
    i = locate(L, t)
    if i < 0:
        return 0
    c, s, end = L[i]
    if t - s < MIN_CLIP:
        return i
    if end - t < MIN_CLIP:
        return i + 1
    cut = round(c["in"] + (t - s) * spd(c), 3)
    right = copy.deepcopy(c)
    right.update(id=new_id("c", e), **{"in": cut})
    for k in ("trans", "split", "fadeIn"):
        right.pop(k, None)
    c.pop("fadeOut", None)
    c["out"] = cut
    e["main"].insert(i + 1, right)
    return i + 1


def presenter_spot(e, which):
    """Where 'center' / 'corner' put the presenter in this project: the placement used most for it, else the default."""
    counts = {}
    for c in e.get("main") or []:
        pr = c.get("presenter")
        if isinstance(pr, dict) and all(k in pr for k in ("x", "y", "h")):
            big = pr["h"] >= 0.9
            if big == (which == "center"):
                key = (round(pr["x"], 3), round(pr["y"], 3), round(pr["h"], 3))
                counts[key] = counts.get(key, 0) + 1
    if not counts:
        return dict(CENTER if which == "center" else CORNER)
    x, y, h = max(counts, key=counts.get)
    return {"x": x, "y": y, "h": h}


# ---------- words ----------
def words_on_timeline(pr, e):
    out = []
    L, _ = layout(e)
    cache = {}
    for c, s, end in L:
        src = c.get("src")
        if src not in cache:
            cache[src] = sm.read_doc(pr.p / "transcripts" / (str(src) + ".json")) or []
            if isinstance(cache[src], dict):
                cache[src] = cache[src].get("words") or []
        for w in cache[src]:
            t = tl_of(c, s, float(w.get("start") or 0))
            if t is not None:
                out.append({"t": round(t, 3), "end": round(min(end, s + (float(w.get("end") or 0) - c["in"]) / spd(c)), 3),
                            "text": w.get("text", ""), "clip": c.get("id")})
    return out


norm = lambda s: re.sub(r"[^a-z0-9']+", " ", str(s).lower().replace("’", "'")).split()


# ---------- what's where ----------
def broll_span(b):
    return b["at"], b["at"] + max(0.0, b["out"] - b["in"])


def describe_at(pr, e, t):
    L, dur = layout(e)
    lines = []
    i = locate(L, t)
    if i >= 0:
        c, s, end = L[i]
        pres = c.get("presenter")
        lines.append("clip %s (#%d) %s-%s: %s source %.3f (in %.3f out %.3f)%s" % (
            c["id"], i + 1, fmt(s), fmt(end), pr.name(c.get("src")), c["in"] + (t - s) * spd(c), c["in"], c["out"],
            presenter_text(pres)))
    on = [b for b in e.get("broll") or [] if broll_span(b)[0] <= t < broll_span(b)[1]]
    for b in on:
        lines.append("B-roll %s %s-%s: %s%s" % (b["id"], fmt(broll_span(b)[0]), fmt(broll_span(b)[1]), broll_text(pr, b),
                                                "  <- on top" if b is on[-1] else ""))
    for x in e.get("text") or []:
        if x.get("at", 0) <= t < x.get("at", 0) + x.get("out", 0) - x.get("in", 0):
            lines.append("text %s (%s): %s" % (x["id"], x.get("style"), str(x.get("text", "")).replace("\n", " / ")[:80]))
    ws = [w for w in words_on_timeline(pr, e) if t - 3 <= w["t"] <= t + 3]
    if ws:
        lines.append("said: " + " ".join(("[" + w["text"] + "]") if w["t"] <= t < w["end"] else w["text"] for w in ws))
    return lines


def presenter_text(pr):
    if not isinstance(pr, dict):
        return ""
    if pr.get("on") is False:
        return "  presenter: hidden"
    spot = "centre" if pr.get("h", 0) >= 0.9 else "corner" if pr.get("h", 1) < 0.6 else "custom"
    return "  presenter: %s x%s y%s h%s (%s at %s)" % (spot, pr.get("x"), pr.get("y"), pr.get("h"), pr.get("src"), pr.get("at"))


def broll_text(pr, b):
    if b.get("template"):
        return "[placeholder%s] %s" % (" set" if b.get("set") else "", str(b.get("text", ""))[:70])
    f = b.get("found") or b.get("source") or {}
    label = f.get("title") or pr.name(b.get("src"))
    return "%s (%s, src %s %.2f-%.2f)%s" % (str(label)[:60], f.get("from", "file"), b.get("src"), b["in"], b["out"],
                                          " [suggestion]" if b.get("found") else "")


def resolve_request(pr, e, n):
    """A request's span on today's timeline: its B-roll or clip if it's about one that still exists, else its anchor."""
    about = n.get("about") or {}
    if about.get("track") == "broll":
        b = next((x for x in e.get("broll") or [] if x.get("id") == about.get("id")), None)
        if b:
            return broll_span(b) + ("B-roll %s" % b["id"],)
    L, _ = layout(e)
    if about.get("track") == "main":
        hit = next(((c, s, end) for c, s, end in L if c.get("id") == about.get("id")), None)
        if hit:
            return hit[1], hit[2], "clip %s" % hit[0]["id"]
    a = n.get("anchor") or {}
    if a.get("src") is not None and a.get("t") is not None:
        for c, s, end in L:
            if c.get("src") == a["src"]:
                t = tl_of(c, s, float(a["t"]))
                if t is not None:
                    length = (n["to"] - n["from"]) if n.get("to") is not None else None
                    return t, (t + length if length else end), "anchor in clip %s" % c["id"]
    if n.get("from") is not None:
        return n["from"], n.get("to") if n.get("to") is not None else n["from"], "its old times (anchor not found)"
    raise Fail("can't place request %s on the timeline" % n.get("id"))


# ---------- commands ----------
def cmd_show(pr, a):
    e = pr.edit()
    L, dur = layout(e)
    lo, hi = a.from_ if a.from_ is not None else -1e9, a.to if a.to is not None else 1e9
    print("%s · %d clips · %d B-roll · %d text · %d markers%s" % (fmt(dur), len(L), len(e.get("broll") or []),
          len(e.get("text") or []), len(e.get("markers") or []), "  (editing a version)" if e.get("from_version") else ""))
    print("MAIN (back to back)")
    for i, (c, s, end) in enumerate(L):
        if end > lo and s < hi:
            extra = [k for k in ("speed", "volume", "mute", "trans", "split", "zoom", "grade", "key", "voice", "clean") if c.get(k) not in (None, False)]
            print("  %-8s #%-3d %s-%s  %s %.3f-%.3f%s%s" % (c["id"], i + 1, fmt(s), fmt(end), pr.name(c.get("src")), c["in"], c["out"],
                                                         presenter_text(c.get("presenter")), ("  +" + ",".join(extra)) if extra else ""))
    print("B-ROLL (later ones on top)")
    for b in e.get("broll") or []:
        s, end = broll_span(b)
        if end > lo and s < hi:
            print("  %-8s %s-%s  %s" % (b["id"], fmt(s), fmt(end), broll_text(pr, b)))
    print("TEXT")
    for x in e.get("text") or []:
        s = x.get("at", 0)
        if s + x.get("out", 0) - x.get("in", 0) > lo and s < hi and not x.get("auto"):
            print("  %-8s %s-%s  %s: %s" % (x["id"], fmt(s), fmt(s + x["out"] - x["in"]), x.get("style"), str(x.get("text", "")).replace("\n", " / ")[:70]))
    auto = [x for x in e.get("text") or [] if x.get("auto")]
    if auto:
        print("  (+%d auto captions)" % len(auto))
    marks = [m for m in e.get("markers") or [] if lo <= m.get("t", 0) <= hi]
    if marks:
        print("MARKERS")
        for m in marks:
            print("  %-8s %s  %s%s" % (m.get("id"), fmt(m.get("t")), m.get("label", ""), (": " + m["note"][:80]) if m.get("note") else ""))


def cmd_at(pr, a):
    print("\n".join(describe_at(pr, pr.edit(), a.t)))


def find_note(doc, rid):
    n = next((x for x in doc.get("notes") or [] if x.get("id") == rid), None)
    if not n:
        raise Fail("no request %s" % rid)
    return n


def cmd_request(pr, a):
    e, n = pr.edit(), find_note(pr.notes(), a.id)
    s, end, how = resolve_request(pr, e, n)
    print("%s [%s] %s" % (n["id"], n.get("status") or "open", n.get("text", "")))
    print("now at %s-%s on the timeline (%s); about: %s" % (fmt(s), fmt(end), how, json.dumps(n.get("about"), ensure_ascii=False)))
    for k in ("media", "links"):
        if n.get(k):
            print("%s: %s" % (k, ", ".join(x.get("file") or x.get("url") or "?" for x in n[k])))
    if n.get("reply"):
        print("reply so far: " + n["reply"])
    print("on screen at its start:")
    for line in describe_at(pr, e, s + 0.001):
        print("  " + line)


def cmd_find(pr, a):
    e = pr.edit()
    L, _ = layout(e)
    hits = [(c, tl_of(c, s, a.seconds)) for c, s, _ in L if c.get("src") == a.src and tl_of(c, s, a.seconds) is not None]
    if not hits:
        print("source %s second %.3f isn't on the timeline (cut out)" % (a.src, a.seconds))
    for c, t in hits:
        print("%s  in clip %s" % (fmt(t), c["id"]))


def cmd_say(pr, a):
    e = pr.edit()
    ws = words_on_timeline(pr, e)
    want = norm(a.words)
    if not want:
        raise Fail("no words to look for")
    toks = [norm(w["text"]) for w in ws]
    flat = [(i, t) for i, tt in enumerate(toks) for t in tt]
    hits = []
    for k in range(len(flat) - len(want) + 1):
        if [t for _, t in flat[k:k + len(want)]] == want:
            hits.append((ws[flat[k][0]], ws[flat[k + len(want) - 1][0]]))
    if a.near is not None:
        hits.sort(key=lambda h: abs(h[0]["t"] - a.near))
    if not hits:
        print("not found as said; the closest words are in `words --from --to` around where it should be")
    for w0, w1 in hits[:8]:
        print("%s-%s  clip %s  \"%s\"" % (fmt(w0["t"]), fmt(w1["end"]), w0["clip"], a.words))


def cmd_words(pr, a):
    e = pr.edit()
    for w in words_on_timeline(pr, e):
        if a.from_ <= w["t"] <= a.to:
            print("%s  %-14s %s" % (fmt(w["t"]), w["text"], w["clip"]))


def cmd_working(pr, a):
    n = find_note(pr.notes(), a.id)
    sm_write_plain(pr.p / NOW_FILE, {"id": a.id, "what": a.what or str(n.get("text", ""))[:120], "t": time.time()})
    print("the app now shows Claude on %s" % a.id)


def sm_write_plain(path, doc):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def reply_text(a):
    if a.file:
        return Path(a.file).read_text(encoding="utf-8-sig").strip()
    if a.text == "-":
        return sys.stdin.read().lstrip("﻿").strip()
    if a.text is None:
        raise Fail("give the reply text, --file F, or - (stdin)")
    return a.text.strip()


def mark(doc, rid, text, keep_open=False):
    n = find_note(doc, rid)
    n["reply"] = text
    if keep_open:
        n.pop("done_at", None)
        if n.get("status") == "done":
            n["status"] = "open"
    else:
        n["status"] = "done"
        n["done_at"] = sm.now_iso()
    return n


def cmd_reply(pr, a):
    text = reply_text(a)
    print(pr.change("notes", lambda d: "%s %s: %s" % (a.id, "left open" if a.open else "done", mark(d, a.id, text, a.open)["reply"][:100])))


def cmd_replies(pr, a):
    try:
        data = json.loads(Path(a.file).read_text(encoding="utf-8-sig"))
    except ValueError as e:
        raise Fail("%s isn't valid JSON: %s" % (a.file, e))
    if not isinstance(data, dict):
        raise Fail('the file should be {"r12": "reply", ...}')

    def fn(d):
        for rid, text in data.items():
            if isinstance(text, dict):
                mark(d, rid, str(text.get("reply", "")), bool(text.get("open")))
            else:
                mark(d, rid, str(text))
        return "marked done: " + ", ".join(data)
    print(pr.change("notes", fn))


def cmd_split(pr, a):
    def fn(e):
        made = []
        for t in sorted(a.t, reverse=True):
            n0 = len(e["main"])
            i = split_at(e, t)
            if len(e["main"]) > n0:
                made.append("%s at %s" % (e["main"][i]["id"], fmt(t)))
        return "split: " + (", ".join(reversed(made)) or "nothing (already a cut there)")
    print(pr.change("edit", fn))


def target_clips(pr, e, a):
    """The main clips a presenter command acts on: named, or every clip inside a span (split at its edges first)."""
    if a.clips:
        ids = [x.strip() for x in a.clips.split(",") if x.strip()]
        have = {c["id"] for c in e["main"]}
        missing = [i for i in ids if i not in have]
        if missing:
            raise Fail("no clip %s" % ", ".join(missing))
        return ids, "clips " + ", ".join(ids)
    if a.request:
        s, end, how = resolve_request(pr, e, find_note(pr.notes(), a.request))
    elif a.from_ is not None and a.to is not None:
        s, end, how = a.from_, a.to, "span"
    else:
        raise Fail("say which clips: --clips c1,c2 | --from T --to T | --request ID")
    if end - s < 0.05:
        raise Fail("that span is empty (%s-%s)" % (fmt(s), fmt(end)))
    split_at(e, end)
    split_at(e, s)
    L, _ = layout(e)
    ids = [c["id"] for c, cs, ce in L if cs >= s - 0.02 and ce <= end + 0.02 and ce - cs > 0.001]
    if not ids:                                       # shorter than a clip: the clip under its middle
        ids = [L[locate(L, (s + end) / 2)][0]["id"]]
    return ids, "%s %s-%s" % (how, fmt(s), fmt(end))


def cmd_presenter(pr, a):
    mode = a.mode
    if mode == "place" and len(a.xyh) != 3:
        raise Fail("place needs X Y H (0..1 shares of the frame; y 1 = sitting on the bottom edge)")

    def fn(e):
        ids, where = target_clips(pr, e, a)
        spot = presenter_spot(e, mode) if mode in ("center", "corner") else dict(zip("xyh", a.xyh)) if mode == "place" else None
        done, none = [], []
        for c in e["main"]:
            if c["id"] not in ids:
                continue
            p = c.get("presenter")
            if not isinstance(p, dict):
                none.append(c["id"])
                continue
            if mode == "hide":
                p["on"] = False
            else:
                p.pop("on", None)
                if spot:
                    p.update(spot)
            done.append(c["id"])
        msg = "presenter %s on %s (%s)" % (mode, ", ".join(done) or "nothing", where)
        if spot:
            msg += " at x%s y%s h%s" % (spot["x"], spot["y"], spot["h"])
        if none:
            msg += "; no presenter on %s (add one first)" % ", ".join(none)
        return msg
    print(pr.change("edit", fn))


def wait_ready(pr, srcs, timeout=900):
    t0 = time.time()
    while True:
        pr._lib = None
        items = [pr.lib.get(s) for s in srcs]
        bad = [s for s, it in zip(srcs, items) if it and it.get("status") == "error"]
        if bad:
            raise Fail("import failed: %s" % ", ".join(bad))
        if all(it and it.get("status") == "ready" for it in items):
            return items
        if time.time() - t0 > timeout:
            raise Fail("not ready after %d s: %s" % (timeout, ", ".join(s for s, it in zip(srcs, items) if not (it and it.get("status") == "ready"))))
        time.sleep(2)


def cmd_presenter_src(pr, a):
    it = wait_ready(pr, [a.src])[0]
    off = a.offset if a.offset is not None else (a.from_frame / 30.0 if a.from_frame is not None else 0.0)
    ids = [x.strip() for x in a.clips.split(",") if x.strip()]

    def fn(e):
        out = []
        by = {c["id"]: c for c in e["main"]}
        for i in ids:
            c = by.get(i)
            if not c or not isinstance(c.get("presenter"), dict):
                raise Fail("clip %s has no presenter to point" % i)
            p = c["presenter"]
            at = round(float(p.get("at") or 0) + off, 4)
            f_in, f_out = (c["in"] - at) / spd(c), (c["out"] - at) / spd(c)
            if it.get("duration") and (f_in < -0.02 or f_out > it["duration"] + 0.02):
                raise Fail("clip %s needs %.3f-%.3f s of %s but it is %.3f s long (wrong offset?)" % (i, f_in, f_out, a.src, it["duration"]))
            p.update(src=a.src, at=at)
            out.append("%s (file %.2f-%.2f)" % (i, f_in, f_out))
        return "presenter on %s now %s" % (", ".join(out), it.get("name"))
    print(pr.change("edit", fn))


def cmd_broll(pr, a):
    def fn(e):
        b = next((x for x in e.get("broll") or [] if x.get("id") == a.id), None)
        if not b:
            raise Fail("no B-roll %s" % a.id)
        if a.remove:
            e["broll"].remove(b)
            return "removed B-roll %s" % a.id
        was = "%s-%s" % tuple(fmt(x) for x in broll_span(b))
        L, dur = layout(e)
        length = b["out"] - b["in"]
        if a.in_ is not None:
            b["in"], b["out"] = round(a.in_, 3), round(a.in_ + length, 3)
        if a.fit_clip:
            c, s, end = L[locate(L, b["at"] + length / 2)]
            b["at"], length = round(s, 3), end - s
        if a.at is not None:
            b["at"] = round(a.at, 3)
        if a.len is not None:
            length = a.len
        if a.to is not None:
            length = a.to - b["at"]
        if a.to_clip_end:
            length = L[locate(L, b["at"] + 0.001)][2] - b["at"]
        if a.to_next:
            later = sorted(x["at"] for x in e["broll"] if x is not b and x["at"] > b["at"] + 0.01 and not x.get("set"))
            length = (later[0] if later else dur) - b["at"]
        if length < MIN_CLIP:
            raise Fail("that leaves it %.3f s long" % length)
        b["out"] = round(b["in"] + length, 3)
        it = pr.lib.get(b.get("src"))
        if it and it.get("kind") == "video" and it.get("duration") and b["out"] > it["duration"]:
            room = it["duration"] - b["out"]
            if b["in"] + room >= 0:                   # slide its source window back so the longer stretch fits
                b["in"], b["out"] = round(b["in"] + room, 3), round(it["duration"], 3)
        return "B-roll %s: %s -> %s-%s (source %.2f-%.2f)" % (a.id, was, fmt(b["at"]), fmt(b["at"] + b["out"] - b["in"]), b["in"], b["out"])
    print(pr.change("edit", fn))


def parse_value(v):
    if v == "":
        return sm._MISSING
    try:
        return json.loads(v)
    except ValueError:
        return v


def cmd_set(pr, a):
    track, _, eid = a.target.partition(":")
    lists = {"clip": "main", "main": "main", "broll": "broll", "b-roll": "broll", "music": "music", "text": "text",
             "marker": "markers", "markers": "markers"}
    if track not in lists or not eid:
        raise Fail("target is TRACK:ID with TRACK one of main, broll, music, text, markers (e.g. broll:b12)")

    def fn(e):
        x = next((y for y in e.get(lists[track]) or [] if y.get("id") == eid), None)
        if x is None:
            raise Fail("no %s %s" % (track, eid))
        said = []
        for kv in a.pairs:
            if "=" not in kv:
                raise Fail("%r should be key=value" % kv)
            k, v = kv.split("=", 1)
            path = k.split(".")
            if path[0] in ("id",):
                raise Fail("ids don't change")
            obj = x
            for p in path[:-1]:
                if not isinstance(obj.get(p), dict):
                    obj[p] = {}
                obj = obj[p]
            val = parse_value(v)
            if val is sm._MISSING:
                obj.pop(path[-1], None)
                said.append("-" + k)
            else:
                obj[path[-1]] = val
                said.append("%s=%s" % (k, json.dumps(val, ensure_ascii=False)[:60]))
        return "%s %s: %s" % (track, eid, ", ".join(said))
    print(pr.change("edit", fn))


def cmd_wait(pr, a):
    for s, it in zip(a.src, wait_ready(pr, a.src)):
        print("%s ready: %s (%s, %.2f s)" % (s, it.get("name"), it.get("kind"), it.get("duration") or 0))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="studio_cli.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    def cmd(name, fn, **kw):
        p = sub.add_parser(name, **kw)
        p.add_argument("project")
        p.set_defaults(fn=fn)
        return p

    p = cmd("show", cmd_show); p.add_argument("--from", dest="from_", type=float); p.add_argument("--to", type=float)
    p = cmd("at", cmd_at); p.add_argument("t", type=float)
    p = cmd("request", cmd_request); p.add_argument("id")
    p = cmd("find", cmd_find); p.add_argument("src"); p.add_argument("seconds", type=float)
    p = cmd("say", cmd_say); p.add_argument("words"); p.add_argument("--near", type=float)
    p = cmd("words", cmd_words); p.add_argument("--from", dest="from_", type=float, required=True); p.add_argument("--to", type=float, required=True)
    p = cmd("working", cmd_working); p.add_argument("id"); p.add_argument("what", nargs="?", default="")
    p = cmd("reply", cmd_reply); p.add_argument("id"); p.add_argument("text", nargs="?"); p.add_argument("--file"); p.add_argument("--open", action="store_true")
    p = cmd("replies", cmd_replies); p.add_argument("file")
    p = cmd("split", cmd_split); p.add_argument("t", type=float, nargs="+")
    p = cmd("presenter", cmd_presenter); p.add_argument("mode", choices=("hide", "show", "center", "corner", "place"))
    p.add_argument("xyh", type=float, nargs="*")
    p.add_argument("--clips"); p.add_argument("--from", dest="from_", type=float); p.add_argument("--to", type=float); p.add_argument("--request")
    p = cmd("presenter-src", cmd_presenter_src); p.add_argument("src"); p.add_argument("--clips", required=True)
    p.add_argument("--offset", type=float); p.add_argument("--from-frame", type=float)
    p = cmd("broll", cmd_broll); p.add_argument("id")
    for o in ("--at", "--len", "--to"):
        p.add_argument(o, type=float)
    p.add_argument("--in", dest="in_", type=float)
    for o in ("--fit-clip", "--to-clip-end", "--to-next", "--remove"):
        p.add_argument(o, action="store_true")
    p = cmd("set", cmd_set); p.add_argument("target"); p.add_argument("pairs", nargs="+")
    p = cmd("wait", cmd_wait); p.add_argument("src", nargs="+")
    a = ap.parse_args(argv)
    try:
        a.fn(Project(a.project), a)
    except (Fail, TimeoutError, OSError) as e:
        print("error: %s" % e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
