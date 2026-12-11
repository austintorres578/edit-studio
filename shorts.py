"""Short analyzer: find the moments of a video that make good vertical Shorts, and turn one into a short timeline.

The server (studio_server.py, "Short analyzer") gathers every line said in the project (the timeline's, "S<n>", and
the unused takes in the imported footage, "U<n>"), the sound's energy, and every picture, music track and sound effect
the project has. Claude plans each Short as an edit decision list (prompt / parse_answer): pieces of whole sentences
from anywhere, in the order they play (a hook from later, the setup, the payoff), with cutaways, a music bed and sound
effects over them. Without Claude a quick guess picks single stretches (quick_pick). finish() turns either into
pieces with exact times, cut tight around the sentences (never mid-word); the server builds the Short's own timeline
from them, which export_edit renders at 9:16."""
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


def mmss(t):
    t = int(max(0.0, float(t)))
    return "%d:%02d" % (t // 60, t % 60)


# ---------- words -> sentences ----------
def sentences(words, rank=True):
    """[{t, end, text, energy?, brk?}] -> [{i, a, b, start, end, pad0, pad1, text, n, energy}] (a..b = word indices,
    pad0 / pad1 = where the word before ends and the word after starts, None at a break). A sentence ends at . ? !
    (or a long pause, or a word marked brk: the next word isn't next in the recording); a run-on is broken at its
    biggest pause. rank: energy as a percentile among these sentences."""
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
        if (re.search(r"[.?!]['\"”)]*$", w["text"].strip()) or not nxt or nxt.get("brk")
                or nxt["t"] - w["end"] > SENTENCE_GAP):
            close(cur)
            cur = []
    close(cur)
    res, pos = [], 0
    for i, ws in enumerate(out):
        en = [w["energy"] for w in ws if w.get("energy") is not None]
        a, b = pos, pos + len(ws) - 1
        res.append({"i": i, "a": a, "b": b, "start": ws[0]["t"], "end": ws[-1]["end"],
                    "pad0": words[a - 1]["end"] if a > 0 and not words[a].get("brk") else None,
                    "pad1": words[b + 1]["t"] if b + 1 < len(words) and not words[b + 1].get("brk") else None,
                    "text": " ".join(w["text"].strip() for w in ws).strip(), "n": len(ws),
                    "energy": round(sum(en) / len(en), 1) if en else None})
        pos += len(ws)
    return rank_energy(res) if rank else res


def rank_energy(res):
    """Energy as a percentile among the sentences (0-100): loud for this video, not loud in absolute terms."""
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


# ---------- asking Claude: an edit decision list per Short ----------
SYSTEM = ("You are Edit Studio's Short analyzer. You read everything said in a video project and plan vertical Shorts "
          "(YouTube Shorts, Reels, TikTok) as edit decision lists built from the project's own material. You answer "
          "with one JSON object and nothing else.")


def _line(s):
    d = max(0.01, s["end"] - s["start"])
    return "[%s-%s, %.1f s, energy %s, %.1f w/s] %s" % (fmt(s["start"]), fmt(s["end"]), d,
                                                       "?" if s["energy"] is None else s["energy"], s["n"] / d, s["text"])


def prompt(project, sents, assets, total, want, focus="", takes=None, sounds=None):
    """takes: the unused lines in the imported footage, [{id: "U<n>", name, ...sentence}] in recording order;
    sounds: the music and sound effects, [{id: "M<n>", kind, len, desc}]."""
    lines = ["Project \"%s\": a %s video." % (project, fmt(total)), "",
             "Everything said on its timeline, one sentence a line (energy 0-100 = how loud it is compared with the rest):",
             "S<n> [start-end on the timeline, length, energy, words a second] text"]
    lines += ["S%d %s" % (s["i"], _line(s)) for s in sents]
    if takes:
        lines += ["", "Lines in the imported footage that aren't on the timeline (other takes, cut material), with times "
                      "in that file. Usable like S lines:"]
        name = None
        for u in takes:
            if u["name"] != name:
                name = u["name"]
                lines.append("-- %s" % name)
            lines.append("%s %s" % (u["id"], _line(u)))
    if assets:
        lines += ["", "Pictures the project has (its B-roll, images, other footage), for cutaways:",
                  "A<n> (kind, length) description [where it is on the timeline now]"]
        for x in assets:
            lines.append("%s (%s, %.1f s) %s%s" % (x["id"], x["kind"], x["len"], x["desc"],
                                                    " [at %s]" % fmt(x["at"]) if x.get("at") is not None else ""))
    if sounds:
        lines += ["", "Music and sound effects the project has:", "M<n> (kind, length) name"]
        lines += ["%s (%s, %.1f s) %s" % (m["id"], m["kind"], m["len"], m["desc"]) for m in sounds]
    lines += ["", "Plan the %s best vertical Shorts this material can make." % ("%d" % want if want else "3 to 8"),
              "Each Short is an edit, not just a clip: pick the lines that matter from ANYWHERE in the project and put "
              "them in the order that works best. For example a hook pulled from later in the video, then the setup, "
              "then the payoff, and out. Leave out the filler between them.",
              "Rules:",
              "- pieces: the spoken spine in play order. Each piece is a run of whole sentences from one list: "
              "S<a>..S<b> (on the timeline, b >= a) or U<a>..U<b> (from the same file, b >= a). A piece can be one "
              "sentence. At most 8 pieces, no sentence twice. Pauses between sentences are cut tight automatically.",
              "- Total length %d-%d s (25-45 s is the sweet spot)." % (MIN_LEN, MAX_LEN),
              "- It must work with no context: the first piece hooks in the first 2 seconds (a bold claim, a question, "
              "a surprising fact, the payoff teased), the middle is one clear thought, and it ends on a payoff, "
              "punchline or conclusion. Every join has to make sense when heard: don't start a piece on a word that "
              "points back at something left out (\"that\", \"it\", \"so\", \"and\") unless it still reads right.",
              "- Prefer energy and emotion: higher energy, faster delivery, reactions, jokes, strong opinions. "
              "Skip intros, sponsor reads, 'subscribe' asks and outros. Different Shorts should be about different things.",
              "- role: hook, setup, point, example, payoff, punchline or outro, for each piece.",
              "- cutaways (optional, up to 5): a picture over a sentence that names or shows something: an A<n> "
              "picture, or the picture of another moment (S<n> or U<n>) when that moment shows a screen, gameplay or "
              "a thing, not just someone talking. Never over the first sentence of the Short. Pictures already over "
              "an S line on the timeline come along by themselves; don't repeat them. len 1.5-5 s.",
              "- music (optional): one M<n> music track as a bed under the whole Short, when the project has one that "
              "suits it. sfx (optional, up to 3): an M<n> sound effect on a sentence, for a beat that earns it.",
              "- score: 0-100, how likely it is to do well as a Short; scores 0-10 for hook, complete, payoff, energy.",
              "- title: the Short's title (under 70 characters, no hashtags). hook: an on-screen hook line for the first "
              "seconds, 3-7 words, in the video's own voice. why: one or two sentences on why it works.",
              DESCRIBE_RULE,
              "- Only this project's material: nothing from outside it."]
    if focus:
        lines.append("- Alex asked to look for: %s" % focus.strip()[:300])
    lines += ["", "Answer with exactly this JSON (best first) and nothing else:",
              '{"shorts": [{"title": "...", "hook": "...", "why": "...", "score": 87, '
              '"scores": {"hook": 9, "complete": 8, "payoff": 9, "energy": 7}, '
              '"pieces": [{"from": "S41", "to": "S41", "role": "hook"}, {"from": "S12", "to": "S15", "role": "setup"}, '
              '{"from": "U3", "to": "U4", "role": "payoff"}], '
              '"cutaways": [{"sentence": "S13", "asset": "A3", "len": 2.5, "why": "..."}], '
              '"music": "M1", "sfx": [{"sentence": "S41", "asset": "M4"}], '
              '"description": "...", "hashtags": ["#shorts", "#..."]}]}']
    return "\n".join(lines)


# ---------- the words for the upload: a description and hashtags ----------
DESCRIBE_RULE = ("- description: the Short's YouTube description, one or two short sentences in the video's own voice that "
                 "make someone want to watch (what happens, or the question it answers; no spoilers of the payoff, no "
                 "links, no hashtags, no 'subscribe'). hashtags: 3 to 5 that fit what it's about, #shorts first.")


def clean_description(x):
    """Claude's description and hashtags, tidied: {description, hashtags: ["#shorts", …]}."""
    d = " ".join(str(x.get("description") or "").split())[:500]
    raw = x.get("hashtags")
    raw = raw.split() if isinstance(raw, str) else raw if isinstance(raw, list) else []
    tags = []
    for t in raw:
        t = "#" + re.sub(r"[^\w]", "", str(t), flags=re.UNICODE)
        if len(t) > 2 and t.lower() not in [q.lower() for q in tags]:
            tags.append(t)
    return {"description": d, "hashtags": tags[:6]}


def describe_prompt(project, sh):
    """For a Short found before descriptions (or by a quick guess): its title, hook and words, for a description."""
    return "\n".join([
        "Project \"%s\": a vertical Short made from it, %.0f s long." % (project, float(sh.get("len") or 0)),
        "Its title: %s" % (sh.get("title") or ""), "Its hook line: %s" % (sh.get("hook") or ""),
        "What's said in it, in order:", " ".join(str(sh.get("text") or "").split())[:4000], "",
        "Write the words for its upload.", DESCRIBE_RULE,
        "- title: keep the title above if it's good (under 70 characters, no hashtags), or write a better one.",
        "", "Answer with exactly this JSON and nothing else:",
        '{"title": "...", "description": "...", "hashtags": ["#shorts", "#..."]}'])


def parse_description(text):
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", str(text or "").strip())
    a, b = s.find("{"), s.rfind("}")
    if a < 0 or b < a:
        raise ValueError("Claude didn't answer with JSON")
    doc = json.loads(s[a:b + 1])
    out = clean_description(doc)
    if not out["description"]:
        raise ValueError("Claude's answer had no description")
    out["title"] = " ".join(str(doc.get("title") or "").split())[:90]
    return out


def _sid(v):
    """'S12' / 'U3' / 12 -> ('S', 12), or None."""
    if isinstance(v, int):
        return ("S", v)
    m = re.fullmatch(r"\s*([SU])\s*(\d+)\s*", str(v or ""), re.I)
    return (m.group(1).upper(), int(m.group(2))) if m else None


def piece_len(pool, kind, i, j):
    return pool[kind][j]["end"] - pool[kind][i]["start"]


def parse_answer(text, sents, takes=None):
    """Claude's answer -> [{pieces: [{kind, i, j, role}], cutaways, music, sfx, title, hook, why, score, scores}],
    every reference checked: pieces of whole sentences, a U piece inside one file, the total fitted to MAX_LEN."""
    pool = {"S": sents, "U": takes or []}
    s = str(text or "").strip()
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s)
    a, b = s.find("{"), s.rfind("}")
    if a < 0 or b < a:
        raise ValueError("Claude didn't answer with JSON")
    doc = json.loads(s[a:b + 1])
    num = lambda v, hi: max(0, min(hi, round(float(v), 1))) if isinstance(v, (int, float)) else None
    out = []
    for x in doc.get("shorts") or []:
        if not isinstance(x, dict):
            continue
        raw = x.get("pieces")
        if not isinstance(raw, list):                         # the old shape: one stretch S<from>..S<to>
            raw = [{"from": x.get("from"), "to": x.get("to"), "role": "whole"}]
        pieces, used = [], set()
        for q in raw[:8]:
            if not isinstance(q, dict):
                continue
            f, t = _sid(q.get("from")), _sid(q.get("to") if q.get("to") is not None else q.get("from"))
            if not f or not t or f[0] != t[0]:
                continue
            kind, i, j = f[0], f[1], t[1]
            lst = pool[kind]
            if not (0 <= i <= j < len(lst)):
                continue
            if kind == "U" and lst[i]["src"] != lst[j]["src"]:
                continue
            if any((kind, k) in used for k in range(i, j + 1)):
                continue
            used.update((kind, k) for k in range(i, j + 1))
            pieces.append({"kind": kind, "i": i, "j": j, "role": str(q.get("role") or "")[:20]})
        total = sum(piece_len(pool, p["kind"], p["i"], p["j"]) for p in pieces)
        while pieces and total > MAX_LEN + 5:                 # too long: trim the last piece, then drop it
            p = pieces[-1]
            if p["j"] > p["i"]:
                p["j"] -= 1
            else:
                pieces.pop()
            total = sum(piece_len(pool, q["kind"], q["i"], q["j"]) for q in pieces)
        if not pieces or total < 8:
            continue
        inside = {(p["kind"], k) for p in pieces for k in range(p["i"], p["j"] + 1)}
        first = (pieces[0]["kind"], pieces[0]["i"])
        cuts = []
        for c in x.get("cutaways") or []:
            k = _sid(c.get("sentence")) if isinstance(c, dict) else None
            if k and k in inside and k != first and isinstance(c.get("asset"), str):
                cuts.append({"sentence": k, "asset": c["asset"].strip(), "len": c.get("len"), "why": str(c.get("why") or "")[:200]})
        sfx = []
        for c in x.get("sfx") or []:
            k = _sid(c.get("sentence")) if isinstance(c, dict) else None
            if k and k in inside and isinstance(c.get("asset"), str):
                sfx.append({"sentence": k, "asset": c["asset"].strip()})
        sc = x.get("scores") if isinstance(x.get("scores"), dict) else {}
        p0 = pool[first[0]][first[1]]
        out.append({"pieces": pieces, "cutaways": cuts[:5], "sfx": sfx[:3],
                    "music": x["music"].strip() if isinstance(x.get("music"), str) else None,
                    "title": str(x.get("title") or p0["text"])[:90].strip(),
                    "hook": str(x.get("hook") or "")[:60].strip(), "why": str(x.get("why") or "")[:400].strip(),
                    "score": num(x.get("score"), 100) or 50,
                    "scores": {k: num(sc.get(k), 10) for k in ("hook", "complete", "payoff", "energy")},
                    **clean_description(x)})
    if not out:
        raise ValueError("Claude's answer had no usable Shorts")
    return out


def from_quick(picks):
    """quick_pick's stretches in the edit-list shape: one piece each."""
    return [dict(x, pieces=[{"kind": "S", "i": x["from"], "j": x["to"], "role": "whole"}], sfx=[], music=None,
                 cutaways=[dict(c, sentence=("S", c["sentence"])) for c in x.get("cutaways") or []]) for x in picks]


def segments(lst, i, j, total=None):
    """The stretches to cut for sentences i..j of one list: a little air either side (never into the word before or
    after, so never mid-word), and a pause of more than 0.45 s between two sentences cut out."""
    segs = []
    for k in range(i, j + 1):
        s = lst[k]
        a = s["start"] - 0.08 if s["pad0"] is None else max(s["start"] - 0.08, s["pad0"] + 0.02)
        e = s["end"] + 0.15 if s["pad1"] is None else min(s["end"] + 0.15, s["pad1"] - 0.02)
        a, e = max(0.0, min(a, s["start"])), max(e, s["end"])
        if total is not None:
            e = min(e, total)
        if segs and a - segs[-1][1] < 0.3:                    # a short pause: keep it, no cut
            segs[-1][1] = round(e, 3)
        else:
            segs.append([round(a, 3), round(e, 3)])
    return segs


ROLE_NAMES = {"hook": "Hook", "setup": "Setup", "point": "Point", "example": "Example", "payoff": "Payoff",
              "punchline": "Punchline", "outro": "Outro", "whole": "Whole stretch"}


def finish(picks, sents, words, total, assets, takes=None, sounds=None, moments=None):
    """Edit lists -> the Shorts kept in shorts.json: each piece with its stretches ("segs": timeline seconds for S
    pieces, seconds in the file for U pieces), and the cutaways, music and sound effects placed on the Short's own
    clock ("t"). moments: {"S12": {src, in, desc}} for cutaways showing another moment's picture."""
    pool = {"S": sents, "U": takes or []}
    by_id = {x["id"]: x for x in assets}
    snd = {m["id"]: m for m in sounds or []}
    out = []
    for n, x in enumerate(sorted(picks, key=lambda q: -float(q["score"] or 0))):
        pieces, where, clock = [], {}, 0.0
        for p in x["pieces"]:
            lst = pool[p["kind"]]
            segs = segments(lst, p["i"], p["j"], total if p["kind"] == "S" else None)
            for k in range(p["i"], p["j"] + 1):               # where each sentence starts in the Short
                s, c = lst[k], clock
                for a, e in segs:
                    if a <= s["start"] < e + 0.01:
                        where[(p["kind"], k)] = round(c + s["start"] - a, 3)
                        break
                    c += e - a
            ln = sum(e - a for a, e in segs)
            first = lst[p["i"]]
            piece = {"kind": "timeline" if p["kind"] == "S" else "source", "from": "%s%d" % (p["kind"], p["i"]),
                     "to": "%s%d" % (p["kind"], p["j"]), "role": p["role"], "segs": segs, "at": round(clock, 3),
                     "len": round(ln, 3), "text": " ".join(s["text"] for s in lst[p["i"]:p["j"] + 1])}
            if p["kind"] == "U":
                piece.update(src=first["src"], name=first["name"])
                piece["label"] = "%s from %s %s" % (ROLE_NAMES.get(p["role"], "Line"), first["name"], mmss(first["start"]))
            else:
                piece["label"] = "%s from %s" % (ROLE_NAMES.get(p["role"], "Line"), mmss(first["start"]))
            pieces.append(piece)
            clock += ln
        cuts = []
        for c in x.get("cutaways") or []:
            a = by_id.get(c["asset"]) or (moments or {}).get(c["asset"].upper())
            t = where.get(tuple(c["sentence"]))
            if not a or t is None:
                continue
            t = round(t + 0.2, 3)
            ln = float(c["len"]) if isinstance(c.get("len"), (int, float)) else 3.0
            ln = round(max(1.5, min(ln, 5.0, a.get("len") or 5.0, clock - 0.4 - t)), 3)
            if ln < 1.2 or t < 1.5 or any(not (t + ln <= q["t"] or t >= q["t"] + q["len"]) for q in cuts):
                continue
            cuts.append({"t": t, "len": ln, "src": a["src"], "in": round(a.get("in") or 0, 3), "name": a["desc"][:120],
                         "why": c.get("why") or "", "from": a.get("ref") or c["asset"]})
        music = snd.get(x.get("music") or "")
        if music and music["kind"] != "music":
            music = None
        sfx = []
        for c in x.get("sfx") or []:
            m, t = snd.get(c["asset"]), where.get(tuple(c["sentence"]))
            if m and t is not None:
                sfx.append({"t": t, "src": m["src"], "in": round(m.get("in") or 0, 3),
                            "len": round(min(m["len"], 4.0), 3), "name": m["desc"][:80]})
        p0 = pieces[0]
        tl = [q for q in pieces if q["kind"] == "timeline"]
        out.append({"id": "k%d" % (n + 1), "pieces": pieces, "len": round(clock, 2),
                    "start": tl[0]["segs"][0][0] if tl else None, "end": tl[0]["segs"][-1][1] if tl else None,
                    "sig": "|".join("%s-%s" % (q["from"], q["to"]) + (q.get("src") or "") for q in pieces),
                    "title": x["title"], "hook": x["hook"], "why": x["why"],
                    "description": x.get("description") or "", "hashtags": x.get("hashtags") or [],
                    "score": round(float(x["score"] or 0)), "scores": x["scores"], "text": " … ".join(q["text"] for q in pieces),
                    "cutaways": cuts, "music": {"src": music["src"], "in": round(music.get("in") or 0, 3), "len": music["len"],
                                                "name": music["desc"][:80]} if music else None,
                    "sfx": sfx, "made": [], "first": p0["label"]})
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
