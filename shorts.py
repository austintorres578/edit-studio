"""Short analyzer: find the moments of a video that make good vertical Shorts, and turn one into a short timeline.

The server (studio_server.py, "Short analyzer") gathers the words on the timeline, the sound's energy and the video's
own B-roll and imports, then either asks Claude to pick the moments (prompt / parse_answer) or makes a quick guess
(quick_pick). Every Short starts and ends on whole sentences, so nothing is ever cut mid-word. make_short_edit slices
the timeline into the Short's own little timeline (cutaways from elsewhere in the video, captions from the transcript),
which export_edit renders at 9:16."""
import copy
import json
import re
import statistics
import uuid

MIN_LEN, MAX_LEN, SWEET = 15.0, 60.0, (25.0, 45.0)       # Shorts-friendly lengths (seconds)
SENTENCE_GAP = 1.0                                      # a pause this long ends a sentence even without a full stop
SENTENCE_MAX = 25.0                                     # a run-on longer than this is broken at its biggest pause
FILLERS = {"so", "um", "uh", "and", "but", "okay", "ok", "yeah", "like", "well", "anyway", "right", "alright"}
CONNECTORS = {"and", "but", "so", "because", "which", "that", "or", "then", "also", "plus", "cause"}
HOOK_WORDS = {"you", "your", "never", "secret", "best", "worst", "why", "how", "stop", "nobody", "everyone", "insane",
              "crazy", "actually", "wrong", "mistake", "first", "only", "biggest", "fastest", "cheapest", "free",
              "imagine", "what", "this", "here's", "heres", "truth", "problem", "wait"}
PAYOFF_PHRASES = ("that's why", "thats why", "turns out", "the answer", "which means", "the point", "that's the",
                  "and that's", "so yeah", "basically", "in the end", "it works", "and it", "that's how", "the trick",
                  "the result", "finally", "it's worth", "worth it", "and boom", "game changer")


def norm_words(s):
    return re.sub(r"[^a-z0-9']+", " ", str(s).lower().replace("’", "'")).split()


def fmt(t):
    t = max(0.0, float(t))
    return "%d:%04.1f" % (int(t // 60), t - 60 * int(t // 60))


# ---------- words -> sentences ----------
def sentences(words):
    """[{t, end, text, energy?}] on the timeline -> [{i, a, b, start, end, text, n, energy}] (a..b = word indices).
    A sentence ends at . ? ! (or a long pause); a run-on is broken at its biggest pause."""
    out, cur = [], []

    def close(ws):
        if not ws:
            return
        if ws[-1]["end"] - ws[0]["t"] > SENTENCE_MAX and len(ws) > 4:
            k = max(range(1, len(ws)), key=lambda q: ws[q]["t"] - ws[q - 1]["end"])
            close(ws[:k])
            close(ws[k:])
            return
        out.append(ws)
    for k, w in enumerate(words):
        cur.append(w)
        nxt = words[k + 1] if k + 1 < len(words) else None
        if re.search(r"[.?!]['\"”)]*$", w["text"].strip()) or not nxt or nxt["t"] - w["end"] > SENTENCE_GAP:
            close(cur)
            cur = []
    close(cur)
    res, pos = [], 0
    for i, ws in enumerate(out):
        en = [w["energy"] for w in ws if w.get("energy") is not None]
        res.append({"i": i, "a": pos, "b": pos + len(ws) - 1, "start": ws[0]["t"], "end": ws[-1]["end"],
                    "text": " ".join(w["text"].strip() for w in ws).strip(), "n": len(ws),
                    "energy": round(sum(en) / len(en), 1) if en else None})
        pos += len(ws)
    # energy as a percentile among the sentences (0-100): loud for this video, not loud in absolute terms
    vals = sorted(s["energy"] for s in res if s["energy"] is not None)
    for s in res:
        if s["energy"] is not None and len(vals) > 1:
            below = sum(1 for v in vals if v < s["energy"])
            s["energy"] = round(100.0 * below / (len(vals) - 1))
        elif s["energy"] is not None:
            s["energy"] = 50
    return res


def span_times(sents, words, i, j, total):
    """Where a Short of sentences i..j starts and ends on the timeline: a little air either side, never into the
    word before or after (so never mid-word)."""
    s, e = sents[i], sents[j]
    prev_end = words[s["a"] - 1]["end"] if s["a"] > 0 else 0.0
    next_t = words[e["b"] + 1]["t"] if e["b"] + 1 < len(words) else total
    start = max(0.0, prev_end + 0.02 if s["a"] > 0 else 0.0, s["start"] - 0.15)
    end = min(total, next_t - 0.02, e["end"] + 0.35)
    return round(min(start, s["start"]), 3), round(max(end, e["end"]), 3)


def fit_length(sents, i, j):
    """Trim whole sentences off the end until it's at most MAX_LEN (+5 s of slack); None if it gets too short."""
    while j > i and sents[j]["end"] - sents[i]["start"] > MAX_LEN + 5:
        j -= 1
    return j if sents[j]["end"] - sents[i]["start"] >= 8 else None


# ---------- the quick guess (no Claude) ----------
def quick_scores(sents, i, j):
    first, last = sents[i], sents[j]
    fw = norm_words(first["text"])
    lw = norm_words(last["text"])
    length = last["end"] - first["start"]
    reasons = []
    hook = 3.0
    if first["text"].rstrip().endswith("?"):
        hook += 3
        reasons.append("opens on a question")
    hits = len(set(fw) & HOOK_WORDS)
    hook += min(3, hits)
    if any(w.isdigit() for w in fw):
        hook += 1
        reasons.append("a number up front")
    if len(fw) <= 12:
        hook += 1.5
    if fw and fw[0] in FILLERS:
        hook -= 2
    if first["energy"] is not None:
        hook += (first["energy"] - 50) / 25.0
    complete = 4.0
    if re.search(r"[.?!]['\"”)]*$", last["text"].strip()):
        complete += 4
    if not (fw and fw[0] in CONNECTORS):
        complete += 2
        reasons.append("starts on a fresh thought")
    payoff = 3.0
    if last["text"].rstrip().endswith("!"):
        payoff += 2
    low = " ".join(lw)
    if any(p in low for p in PAYOFF_PHRASES):
        payoff += 2.5
        reasons.append("lands a payoff at the end")
    tail = [s["energy"] for s in sents[max(i, j - 1):j + 1] if s["energy"] is not None]
    if tail:
        payoff += (sum(tail) / len(tail) - 50) / 17.0
    en = [s["energy"] for s in sents[i:j + 1] if s["energy"] is not None]
    energy = (sum(en) / len(en) / 10.0) if en else 5.0
    wps = sum(s["n"] for s in sents[i:j + 1]) / max(1.0, length)
    if wps > 3.0:
        energy += 1
        reasons.append("fast, energetic delivery")
    clamp = lambda v: max(0.0, min(10.0, v))
    sc = {"hook": round(clamp(hook), 1), "complete": round(clamp(complete), 1), "payoff": round(clamp(payoff), 1),
          "energy": round(clamp(energy), 1)}
    score = 10 * (0.35 * sc["hook"] + 0.2 * sc["complete"] + 0.25 * sc["payoff"] + 0.2 * sc["energy"])
    if SWEET[0] <= length <= SWEET[1]:
        score += 4
    elif length > MAX_LEN:
        score -= 6
    if sc["hook"] >= 7 and "opens on a question" not in reasons:
        reasons.insert(0, "a strong first line")
    if en and sum(en) / len(en) >= 65:
        reasons.append("louder than the rest of the video")
    return sc, max(1, min(99, round(score))), reasons


def quick_pick(sents, want):
    """Candidates of whole sentences 15-60 s long, scored on simple signals, the best that don't overlap."""
    cands = []
    for i in range(len(sents)):
        for j in range(i, len(sents)):
            length = sents[j]["end"] - sents[i]["start"]
            if length > MAX_LEN:
                break
            if length < MIN_LEN:
                continue
            sc, score, reasons = quick_scores(sents, i, j)
            cands.append((score, i, j, sc, reasons))
    cands.sort(key=lambda c: -c[0])
    picked = []
    for score, i, j, sc, reasons in cands:
        if any(not (j < pi or i > pj) for _, pi, pj, _, _ in picked):
            continue
        picked.append((score, i, j, sc, reasons))
        if len(picked) >= want:
            break
    out = []
    for score, i, j, sc, reasons in picked:
        first = sents[i]["text"]
        title = first if len(first) <= 70 else first[:67].rsplit(" ", 1)[0] + "…"
        fw = first.split()
        while len(fw) > 3 and norm_words(fw[0]) and norm_words(fw[0])[0] in FILLERS:   # "So how does…" -> "How does…"
            fw = fw[1:]
        hook = " ".join(fw[:7]).rstrip(",.;:")
        hook = hook[:1].upper() + hook[1:]
        out.append({"from": i, "to": j, "title": title, "hook": hook, "score": score, "scores": sc,
                    "why": (", ".join(reasons[:3]) or "a complete stretch of talking at a good length").capitalize() + ".",
                    "cutaways": []})
    return out


# ---------- asking Claude ----------
SYSTEM = ("You are Edit Studio's Short analyzer. You read a video's transcript and pick the moments that work as "
          "vertical Shorts (YouTube Shorts, Reels, TikTok). You answer with one JSON object and nothing else.")


def prompt(project, sents, assets, total, want, focus=""):
    lines = ["Project \"%s\": a %s video. Below is everything said on its timeline, one sentence a line:" % (project, fmt(total)),
             "S<n> [start-end, length, energy 0-100 (how loud it is compared with the rest of this video), words a second] text",
             ""]
    for s in sents:
        d = max(0.01, s["end"] - s["start"])
        lines.append("S%d [%s-%s, %.1f s, energy %s, %.1f w/s] %s" % (
            s["i"], fmt(s["start"]), fmt(s["end"]), d, "?" if s["energy"] is None else s["energy"], s["n"] / d, s["text"]))
    if assets:
        lines += ["", "Pictures this video already has (its B-roll and other imports), usable as cutaways inside a Short:",
                  "A<n> (kind, length) description [where it is on the timeline now]"]
        for a in assets:
            lines.append("%s (%s, %.1f s) %s%s" % (a["id"], a["kind"], a["len"], a["desc"],
                                                    " [at %s]" % fmt(a["at"]) if a.get("at") is not None else ""))
    lines += ["", "Pick the %s best moments to turn into vertical Shorts." % ("%d" % want if want else "3 to 8"),
              "Rules:",
              "- Each Short is a run of whole sentences S<from>..S<to>, %d-%d s long (25-45 s is the sweet spot)." % (MIN_LEN, MAX_LEN),
              "- It must work with no context: the first sentence hooks in the first 2 seconds (a bold claim, a question, "
              "a surprising fact, the payoff teased), the middle is one complete thought, and it ends on a payoff, "
              "punchline or clear conclusion, not mid-explanation.",
              "- Don't start on a filler or a connector (so, and, but, because) unless the sentence still stands alone.",
              "- Prefer energy and emotion: higher energy, faster delivery, reactions, jokes, strong opinions.",
              "- Shorts must not overlap. Skip intros, sponsor reads, 'subscribe' asks and outros.",
              "- Cutaways (optional, at most 3 a Short): when a sentence names something one of the A<n> pictures shows, "
              "show it over that sentence. Never over the first sentence (the hook keeps the face). B-roll already "
              "inside the Short's span comes along by itself, so don't repeat it.",
              "- score: 0-100, how likely it is to do well as a Short; scores 0-10 for hook, complete, payoff, energy.",
              "- title: the Short's title (under 70 characters, no hashtags). hook: an on-screen hook line for the first "
              "seconds, 3-7 words, in the video's own voice. why: one or two sentences on why it works.",
              ]
    if focus:
        lines.append("- Alex asked to look for: %s" % focus.strip()[:300])
    lines += ["", "Answer with exactly this JSON (best first) and nothing else:",
              '{"shorts": [{"from": 12, "to": 19, "title": "...", "hook": "...", "why": "...", "score": 87, '
              '"scores": {"hook": 9, "complete": 8, "payoff": 9, "energy": 7}, '
              '"cutaways": [{"sentence": 15, "asset": "A3", "len": 2.5, "why": "..."}]}]}']
    return "\n".join(lines)


def parse_answer(text, sents):
    """Claude's answer -> the same shape quick_pick returns (sentence indices checked and lengths fitted)."""
    s = str(text or "").strip()
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s)
    a, b = s.find("{"), s.rfind("}")
    if a < 0 or b < a:
        raise ValueError("Claude didn't answer with JSON")
    doc = json.loads(s[a:b + 1])
    out = []
    for x in doc.get("shorts") or []:
        if not isinstance(x, dict):
            continue
        try:
            i, j = int(x.get("from")), int(x.get("to"))
        except (TypeError, ValueError):
            continue
        if not (0 <= i < len(sents)) or not (0 <= j < len(sents)) or j < i:
            continue
        j = fit_length(sents, i, j)
        if j is None:
            continue
        if any(not (j < o["from"] or i > o["to"]) for o in out):
            continue
        sc = x.get("scores") if isinstance(x.get("scores"), dict) else {}
        num = lambda v, hi: max(0, min(hi, round(float(v), 1))) if isinstance(v, (int, float)) else None
        cuts = []
        for c in x.get("cutaways") or []:
            if isinstance(c, dict) and isinstance(c.get("asset"), str):
                try:
                    k = int(c.get("sentence"))
                except (TypeError, ValueError):
                    continue
                if i < k <= j:
                    cuts.append({"sentence": k, "asset": c["asset"].strip(), "len": c.get("len"),
                                 "why": str(c.get("why") or "")[:200]})
        out.append({"from": i, "to": j, "title": str(x.get("title") or sents[i]["text"])[:90].strip(),
                    "hook": str(x.get("hook") or "")[:60].strip(), "why": str(x.get("why") or "")[:400].strip(),
                    "score": num(x.get("score"), 100) or 50,
                    "scores": {k: num(sc.get(k), 10) for k in ("hook", "complete", "payoff", "energy")},
                    "cutaways": cuts[:3]})
    if not out:
        raise ValueError("Claude's answer had no usable Shorts")
    return out


def finish(picks, sents, words, total, assets):
    """Picks (sentence indices) -> the Shorts kept in shorts.json: times on the timeline, the words, cutaways placed."""
    by_id = {a["id"]: a for a in assets}
    out = []
    for n, x in enumerate(sorted(picks, key=lambda q: -float(q["score"] or 0))):
        start, end = span_times(sents, words, x["from"], x["to"], total)
        cuts = []
        for c in x.get("cutaways") or []:
            a = by_id.get(c["asset"])
            if not a:
                continue
            at = round(sents[c["sentence"]]["start"] + 0.2, 3)
            ln = float(c["len"]) if isinstance(c.get("len"), (int, float)) else 3.0
            ln = round(max(1.5, min(ln, 5.0, a["len"], end - 0.4 - at)), 3)
            if ln < 1.2 or at < start + 1.5 or any(not (at + ln <= q["at"] or at >= q["at"] + q["len"]) for q in cuts):
                continue
            cuts.append({"at": at, "len": ln, "src": a["src"], "in": round(a["in"], 3), "name": a["desc"][:120],
                         "why": c.get("why") or "", "from": a.get("ref") or a["src"]})
        out.append({"id": "k%d" % (n + 1), "start": start, "end": end, "len": round(end - start, 2),
                    "from": x["from"], "to": x["to"], "title": x["title"], "hook": x["hook"], "why": x["why"],
                    "score": round(float(x["score"] or 0)), "scores": x["scores"],
                    "text": " ".join(s["text"] for s in sents[x["from"]:x["to"] + 1]), "cutaways": cuts, "made": []})
    return out


# ---------- making one: the Short's own timeline ----------
def slice_main(main_layout, t0, t1):
    """The main clips under t0..t1 (layout entries from studio_server.clip_layout), cut to that stretch."""
    keep = [L for L in main_layout if L["end"] > t0 + 0.05 and L["start"] < t1 - 0.05]
    while len(keep) > 1 and keep[1]["start"] <= t0 + 0.05:       # t0 inside a dissolve: start on the incoming clip
        keep.pop(0)
    while len(keep) > 1 and keep[-2]["end"] >= t1 - 0.05:        # t1 inside a dissolve: end on the outgoing clip
        keep.pop()
    out = []
    for n, L in enumerate(keep):
        c, sp = copy.deepcopy(L["c"]), L["speed"]
        a, b = max(L["start"], t0), min(L["end"], t1)
        if b - a < 0.1:
            continue
        c["in"], c["out"] = round(L["c"]["in"] + (a - L["start"]) * sp, 3), round(L["c"]["in"] + (b - L["start"]) * sp, 3)
        c.pop("was", None)
        if not out:
            for k in ("trans", "split", "fadeIn"):
                c.pop(k, None)
        if n == len(keep) - 1:
            c.pop("fadeOut", None)
        tr = c.get("trans")
        if isinstance(tr, dict) and out:
            half = min((c["out"] - c["in"]) / sp, (out[-1]["out"] - out[-1]["in"]) / float(out[-1].get("speed") or 1)) / 2
            if float(tr.get("dur") or 0.5) > half:
                c.pop("trans", None)
        out.append(c)
    return out


def slice_track(entries, t0, t1, ok):
    """B-roll or music entries over t0..t1, moved onto the Short's clock and trimmed to it."""
    out = []
    for b in entries or []:
        if not isinstance(b, dict) or not ok(b):
            continue
        at, dur = float(b.get("at") or 0), float(b.get("out") or 0) - float(b.get("in") or 0)
        a, e = max(at, t0), min(at + dur, t1)
        if e - a < 0.3:
            continue
        x = copy.deepcopy(b)
        x["at"] = round(a - t0, 3)
        x["in"] = round(float(b.get("in") or 0) + (a - at), 3)
        x["out"] = round(x["in"] + (e - a), 3)
        f = x.get("found") or x.get("source")
        if isinstance(f, dict):
            f.pop("alts", None)
        out.append(x)
    return out


def caption_entries(words, total, max_words=3, max_chars=16):
    """Short-style captions: 1-3 words at a time, in capitals, timed to the words (style "short")."""
    groups, cur = [], []
    for k, w in enumerate(words):
        txt = w["text"].strip()
        if not txt:
            continue
        if cur and (len(cur) >= max_words or sum(len(q["text"]) + 1 for q in cur) + len(txt) > max_chars
                    or w["t"] - cur[-1]["end"] > 0.45 or re.search(r"[.?!,;:]$", cur[-1]["text"].strip())):
            groups.append(cur)
            cur = []
        cur.append(w)
    if cur:
        groups.append(cur)
    out = []
    for n, g in enumerate(groups):
        at = max(0.0, g[0]["t"])
        nxt = groups[n + 1][0]["t"] if n + 1 < len(groups) else total
        end = min(nxt, g[-1]["end"] + 0.3, total)
        if end - at < 0.2:
            end = min(total, at + 0.2)
        if at >= total or end <= at:
            continue
        text = " ".join(q["text"].strip() for q in g)
        text = re.sub(r"[.,;:]+(?=\s|$)", "", text).upper()
        out.append({"id": "t" + uuid.uuid4().hex[:6], "at": round(at, 3), "in": 0, "out": round(end - at, 3),
                    "text": text, "style": "short", "auto": True})
    return out


def hook_entry(hook, total, dur=2.8):
    h = " ".join(str(hook or "").split())
    if not h:
        return []
    if len(h) > 22 and " " in h:                                # two short lines read better than one long one
        words = h.split()
        best = min(range(1, len(words)), key=lambda k: abs(len(" ".join(words[:k])) - len(" ".join(words[k:]))))
        h = " ".join(words[:best]) + "\n" + " ".join(words[best:])
    return [{"id": "t" + uuid.uuid4().hex[:6], "at": 0, "in": 0, "out": round(min(dur, total), 3), "text": h,
             "style": "shorthook"}]


def median(xs, default=0.5):
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else default
