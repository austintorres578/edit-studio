"""Edit Studio styles: learn how other people's videos are edited, then do the same to ours.

A style is a folder in <projects>/_styles/<name>/:
    refs/                    the reference videos (for study only: their footage never goes into an edit)
    analysis/<ref>/          teardown.py's contact sheets and report.json, plus measure.json (below)
    style.json               the measured numbers, aggregated, and "apply": what Apply does to a project
    STYLE.md                 what Claude Code writes after studying the sheets (captions look, graphics, sound...)

Measured per reference (on top of the youtube-edit skill's teardown.py: hard cuts, bursts, quiet stretches, loudness):
    cut types      the frames either side of every cut matched with ORB features: same framing (a jump cut), scaled
                   up or down (a punch-in or -out, and by how much), or a different picture (a cutaway or new shot)
    colour         per-frame stats (median luma, black and white points, contrast, chroma, warmth, tint, vignette),
                   used to fit our own grade to the look ("Match look")
    dips           fades through black (ffmpeg blackdetect) away from the start and end
    speech         the transcript's words per minute and its pauses (how tightly the talking is cut)
    music bed      the level between spoken phrases against the level of speech (a bed under the voice or silence)
"""
import json
import math
import re
import shutil
import statistics as stt
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

import grade

TEARDOWN = Path.home() / ".claude" / "skills" / "youtube-edit" / "scripts" / "teardown.py"
NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
SAMPLE_EVERY = 2.0          # seconds between colour samples
LEAN = 0.6                  # how far "match its colour" moves towards the reference's look
MAX_CUTS = 900              # cut types are measured on at most this many changes (scaled up past that)


def style_root(projects: Path):
    return projects / "_styles"


def slug(name):
    s = re.sub(r"[^A-Za-z0-9 _-]+", "", name or "").strip().replace(" ", "-")
    return (s or "style")[:50]


def read_json(p: Path):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def write_json(p: Path, doc):
    tmp = p.with_name("." + p.name + ".tmp")
    tmp.write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(p)


def probe(path: Path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height,avg_frame_rate:format=duration", "-of", "json", str(path)],
                       capture_output=True, text=True, creationflags=NO_WINDOW)
    j = json.loads(r.stdout or "{}")
    s = (j.get("streams") or [{}])[0]
    n, _, d = (s.get("avg_frame_rate") or "30/1").partition("/")
    fps = float(n) / float(d or 1) if float(d or 1) else 30.0
    return {"width": int(s.get("width") or 0), "height": int(s.get("height") or 0), "fps": round(fps, 3),
            "duration": float((j.get("format") or {}).get("duration") or 0)}


# ---------------- colour ----------------
def sample_frames(path: Path, every=SAMPLE_EVERY, width=320, start=0.0, length=None, limit=150):
    """RGB frames (float 0..1, width x h) every `every` seconds."""
    info = probe(path)
    if not info["width"]:
        return []
    h = int(round(width * info["height"] / info["width"] / 2)) * 2
    args = ["ffmpeg", "-v", "error"]
    if start:
        args += ["-ss", "%.3f" % start]
    args += ["-i", str(path)]
    if length:
        args += ["-t", "%.3f" % length]
    args += ["-vf", "fps=1/%g,scale=%d:%d" % (every, width, h), "-frames:v", str(limit), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    raw = subprocess.run(args, capture_output=True, creationflags=NO_WINDOW).stdout
    n = len(raw) // (width * h * 3)
    if not n:
        return []
    a = np.frombuffer(raw[: n * width * h * 3], np.uint8).reshape(n, h, width, 3).astype(np.float32) / 255.0
    return list(a)


def colour_stats(frames):
    """Median over frames of: luma median, black and white points (2nd / 98th percentile), contrast (luma std),
    chroma (max-min), warmth (R-B) and tint (G-(R+B)/2) in the mid-tones, vignette (corner / centre luma)."""
    rows = []
    for f in frames:
        y = 0.2126 * f[..., 0] + 0.7152 * f[..., 1] + 0.0722 * f[..., 2]
        if y.mean() < 0.03:                         # a black frame (a dip, a title card): not the look
            continue
        mx, mn = f.max(axis=2), f.min(axis=2)
        mid = (y > 0.25) & (y < 0.75)
        h, w = y.shape
        ch, cw = max(1, h // 10), max(1, w // 10)
        corners = np.concatenate([y[:ch, :cw].ravel(), y[:ch, -cw:].ravel(), y[-ch:, :cw].ravel(), y[-ch:, -cw:].ravel()])
        centre = y[int(h * 0.35):int(h * 0.65), int(w * 0.35):int(w * 0.65)]
        rows.append({
            "luma": float(np.median(y)), "black": float(np.percentile(y, 2)), "white": float(np.percentile(y, 98)),
            "contrast": float(y.std()), "chroma": float((mx - mn).mean()),
            "warmth": float((f[..., 0] - f[..., 2])[mid].mean()) if mid.any() else 0.0,
            "tint": float((f[..., 1] - (f[..., 0] + f[..., 2]) / 2)[mid].mean()) if mid.any() else 0.0,
            "vignette": float(corners.mean() / max(centre.mean(), 1e-3)),
        })
    if not rows:
        return None
    return {k: round(float(np.median([r[k] for r in rows])), 4) for k in rows[0]}


def apply_grade_frames(frames, g):
    """Our grade applied to sample frames through its own LUT (trilinear, like ffmpeg lut3d)."""
    n = 13
    lut = np.array(grade.make_lut(g, None, n), np.float32).reshape(n, n, n, 3)    # [b][g][r]
    out = []
    for f in frames:
        x = np.clip(f, 0, 1) * (n - 1)
        i0 = np.floor(x).astype(int).clip(0, n - 2)
        t = x - i0
        r0, g0, b0 = i0[..., 0], i0[..., 1], i0[..., 2]
        tr, tg, tb = t[..., 0:1], t[..., 1:2], t[..., 2:3]
        c = 0
        for db in (0, 1):
            for dg in (0, 1):
                for dr in (0, 1):
                    wgt = (tr if dr else 1 - tr) * (tg if dg else 1 - tg) * (tb if db else 1 - tb)
                    c = c + lut[b0 + db, g0 + dg, r0 + dr] * wgt
        out.append(c)
    return out


def match_grade(target, frames, iterations=3):
    """A grade (grade.py fields) that moves our frames' colour stats towards the target's: contrast, faded film from a
    lifted black point, saturation from chroma, temperature and tint from the mid-tones,
    a vignette from the corner falloff; refined by applying it and measuring again."""
    if not frames or not target:
        return {}
    g = {}
    for _ in range(iterations):
        cur = colour_stats(apply_grade_frames(frames, g) if g else frames)
        if not cur:
            break
        def nudge(k, v, lo, hi):
            g[k] = round(min(max(g.get(k, 0 if k != "saturation" else 100) + v, lo), hi), 2)
        nudge("contrast", (target["contrast"] / max(cur["contrast"], 1e-3) - 1) * 120, -60, 60)
        nudge("saturation", (target["chroma"] / max(cur["chroma"], 1e-3) - 1) * 90, 20, 180)
        nudge("temperature", (target["warmth"] - cur["warmth"]) * 260, -70, 70)
        nudge("tint", -(target["tint"] - cur["tint"]) * 300, -50, 50)
        lift = target["black"] - cur["black"]
        if lift > 0.01 or g.get("faded"):
            nudge("faded", lift * 450, 0, 80)
    # a reference's numbers include its content (graphics, walls, lighting), so lean towards its look rather than copy
    # it: no exposure change (that's the footage's, not the style's), LEAN of the rest, and only within a subtle range
    for k, lo, hi in (("contrast", -30, 30), ("temperature", -25, 25), ("tint", -12, 12), ("faded", 0, 40)):
        if k in g:
            g[k] = round(min(max(g[k] * LEAN, lo), hi), 1)
    if "saturation" in g:
        g["saturation"] = round(min(max(100 + (g["saturation"] - 100) * LEAN, 70), 130), 1)
    base_vig = colour_stats(frames)["vignette"]
    if target["vignette"] < base_vig - 0.08:
        g["vignette"] = [round(-min((base_vig - target["vignette"]) * 4, 2), 2), 45, 0, 55]
    return {k: v for k, v in g.items() if not (k == "saturation" and abs(v - 100) < 1) and v not in (0, 0.0)}


# ---------------- cut types ----------------
def frames_at(path: Path, indices, width=400):
    """Grey frames (uint8) at those frame numbers: one streamed decode, keeping only those."""
    info = probe(path)
    h = int(round(width * info["height"] / max(info["width"], 1) / 2)) * 2
    want = set(int(i) for i in indices if i >= 0)
    if not want:
        return {}
    size, last, out = width * h, max(want), {}
    proc = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(path), "-an", "-vf", "scale=%d:%d" % (width, h), "-fps_mode", "passthrough",
                             "-f", "rawvideo", "-pix_fmt", "gray", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            creationflags=NO_WINDOW)
    try:
        for n in range(last + 1):
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            if n in want:
                out[n] = np.frombuffer(buf, np.uint8).reshape(h, width)
    finally:
        proc.kill()
        proc.wait()
    return out


def changed(a, b):
    """The share of the picture that changed between two grey frames (blurred, so noise and compression don't count)."""
    import cv2
    d = cv2.absdiff(cv2.GaussianBlur(a, (5, 5), 0), cv2.GaussianBlur(b, (5, 5), 0))
    return float((d > 22).mean())


def cut_types(path: Path, cuts, fps):
    """Each change teardown.py found: 'overlay' (only text or a graphic changed: word-by-word captions, a pop-up; the
    picture did not cut), 'jump' (same framing), 'punch_in' / 'punch_out' (same picture scaled, with the scale), or
    'new' (a different picture: a cutaway, B-roll, a new shot). The frames 2 either side of it are compared, against
    the change over the same gap just before it (how much things were already moving)."""
    import cv2
    cuts = cuts[:MAX_CUTS]
    pairs = [(int(round(t * fps)) - 2, int(round(t * fps)) + 2) for t in cuts]
    fr = frames_at(path, [i for p in pairs for i in (p[0] - 4, p[0], p[1])])
    orb = cv2.ORB_create(700)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    out = []
    for t, (a, b) in zip(cuts, pairs):
        if a not in fr or b not in fr:
            continue
        ch = changed(fr[a], fr[b])
        base = changed(fr[a - 4], fr[a]) if a - 4 in fr else 0.0
        if ch < 0.06 or ch < base * 1.4 + 0.02:
            out.append({"t": round(t, 3), "type": "overlay", "scale": None, "changed": round(ch, 3)})
            continue
        ka, da = orb.detectAndCompute(fr[a], None)
        kb, db = orb.detectAndCompute(fr[b], None)
        kind, scale = "new", None
        if da is not None and db is not None and len(ka) > 20 and len(kb) > 20:
            m = bf.match(da, db)
            if len(m) >= 20:
                pa = np.float32([ka[x.queryIdx].pt for x in m])
                pb = np.float32([kb[x.trainIdx].pt for x in m])
                M, inl = cv2.estimateAffinePartial2D(pa, pb, method=cv2.RANSAC, ransacReprojThreshold=4.0)
                if M is not None and inl is not None and inl.sum() >= 20 and inl.sum() / len(m) >= 0.3:
                    scale = float(math.sqrt(abs(np.linalg.det(M[:, :2]))))
                    kind = "punch_in" if scale > 1.04 else "punch_out" if scale < 0.96 else "jump"
        out.append({"t": round(t, 3), "type": kind, "scale": round(scale, 3) if scale else None, "changed": round(ch, 3)})
    return out


# ---------------- dips, speech, music ----------------
def dips(path: Path, duration):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(path), "-vf", "scale=160:-2,blackdetect=d=0.08:pix_th=0.08",
                        "-an", "-f", "null", "-"], capture_output=True, text=True, creationflags=NO_WINDOW)
    out = []
    for a, b in re.findall(r"black_start:([0-9.]+) black_end:([0-9.]+)", r.stderr):
        a, b = float(a), float(b)
        if a > 0.5 and b < duration - 0.5:
            out.append({"from": round(a, 2), "to": round(b, 2)})
    return out


def audio_samples(path: Path, rate=8000):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"],
                         capture_output=True, creationflags=NO_WINDOW).stdout
    return np.frombuffer(raw[: len(raw) // 4 * 4], np.float32)


def speech_stats(words, path: Path, duration, rate=8000):
    """Words a minute; the pauses between phrases; the level in the pauses against the level of speech (a music bed
    keeps the pauses loud). Unknown (None) when the talking is cut so tight there is under 1.5 s of pauses to measure."""
    if not words:
        return None
    gaps = [(a["end"], b["start"]) for a, b in zip(words, words[1:]) if "end" in a and b["start"] - a["end"] > 0.05]
    lens = [b - a for a, b in gaps]
    spoken = (words[-1].get("end", words[-1]["start"]) - words[0]["start"]) or duration
    res = {"words_per_min": round(60 * len(words) / max(spoken, 1), 1),
           "pause_p50": round(stt.median(lens), 2) if lens else 0, "pause_p90": round(sorted(lens)[int(len(lens) * 0.9)] if lens else 0, 2),
           "pauses_over_half_s_per_min": round(60 * sum(1 for g in lens if g > 0.5) / max(spoken, 1), 2), "music_bed": None}
    x = audio_samples(path, rate)
    if not len(x):
        return res
    def db(parts):
        sq = [x[int(a * rate):int(b * rate)] for a, b in parts if b > a]
        sq = np.concatenate(sq) if sq else np.zeros(0, np.float32)
        return (10 * math.log10(float((sq.astype(np.float64) ** 2).mean()) + 1e-10), len(sq) / rate) if len(sq) else (None, 0)
    s_db, _ = db([(w["start"], w.get("end", w["start"] + 0.2)) for w in words])
    g_db, g_len = db([(a + 0.07, b - 0.07) for a, b in gaps if b - a >= 0.25])
    if s_db is not None:
        res["speech_db"] = round(s_db, 1)
    if g_db is not None and g_len >= 1.5:
        res["between_db"], res["pause_seconds_measured"] = round(g_db, 1), round(g_len, 1)
        res["music_bed"] = g_db > -45 and g_db - s_db > -30
        res["bed_below_speech_db"] = round(g_db - s_db, 1)
    return res


# ---------------- per reference, per style ----------------
class Stopped(Exception):
    """The study was stopped from the app (job["stop"]): not a failure."""


def step(job, message):
    """The next step of a study, unless it was stopped (the server ends the running process; this ends the rest)."""
    if job.get("stop"):
        raise Stopped("stopped")
    job["message"] = message


def analyze_reference(style_dir: Path, ref: Path, job, transcribe_words):
    """Everything above for one reference video, into analysis/<stem>/ (report.json from teardown.py, measure.json)."""
    out = style_dir / "analysis" / ref.stem
    out.mkdir(parents=True, exist_ok=True)
    info = probe(ref)
    step(job, "transcribing")
    words_file = out / "words.json"
    words = read_json(words_file)
    if words is None:
        try:
            words = transcribe_words(ref, job)
        except Exception as e:                          # a silent or music-only video: no words, still measured
            step(job, "transcribing")                   # (a stopped study is not a silent video)
            words = []
            job["message"] = "no transcript (%s)" % str(e)[:80]
        write_json(words_file, words)
    job["progress"] = 0.35
    step(job, "cuts and contact sheets")
    if TEARDOWN.exists():
        # its own window showing the progress (a blank ffmpeg console here looked like a hang): a console Python, since
        # pythonw cannot own one, and stdout left to that window; stderr still comes back for the error message
        py = Path(sys.executable)
        if py.name.lower() == "pythonw.exe" and (py.parent / "python.exe").exists():
            py = py.parent / "python.exe"
        cmd = [str(py), str(TEARDOWN), "--video", str(ref), "--out", str(out), "--every", "2", "--name", ref.stem, "--console"]
        if words:
            cmd += ["--transcript", str(words_file)]
        win = subprocess.CREATE_NEW_CONSOLE if sys.platform == "win32" else 0
        r = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL if not win else None, stderr=subprocess.PIPE,
                           text=True, errors="replace", creationflags=win)
        step(job, "cuts and contact sheets")            # stopped mid-way: not a teardown failure
        if r.returncode != 0:
            raise RuntimeError("teardown failed: " + (r.stderr or "no error text")[-400:])
    report = read_json(out / "report.json") or {}
    job["progress"] = 0.6
    step(job, "cut types")
    cuts = report.get("cuts") or []
    types = cut_types(ref, cuts, info["fps"] or 30) if cuts else []
    step(job, "cut types")
    job["progress"] = 0.8
    step(job, "colour")
    colour = colour_stats(sample_frames(ref))
    step(job, "dips")
    dp = dips(ref, info["duration"])
    step(job, "speech and music")
    sp = speech_stats(words or [], ref, info["duration"])
    step(job, "saving")
    counts = {k: sum(1 for c in types if c["type"] == k) for k in ("jump", "punch_in", "punch_out", "new", "overlay")}
    if types and len(cuts) > len(types):             # only the first MAX_CUTS were typed: scale the counts up
        counts = {k: round(v * len(cuts) / len(types)) for k, v in counts.items()}
    pic = sum(v for k, v in counts.items() if k != "overlay") if types else len(cuts)
    mins = max(info["duration"], 1) / 60
    punch_scales = [c["scale"] for c in types if c["type"] == "punch_in"]
    m = {"name": ref.stem, "file": "refs/" + ref.name, "duration": round(info["duration"], 2), "width": info["width"],
         "height": info["height"], "fps": info["fps"], "cuts": pic, "cuts_per_min": round(pic / mins, 2),
         "mean_shot_s": round(info["duration"] / (pic + 1), 2), "overlay_changes_per_min": round(counts["overlay"] / mins, 2),
         "bursts_per_min": report.get("bursts_per_min"), "changes_found": len(cuts),
         "cut_types": counts, "punch_scale": round(stt.median(punch_scales), 3) if punch_scales else None,
         "cut_list": types, "dips": dp, "dips_per_min": round(60 * len(dp) / max(info["duration"], 1), 2),
         "colour": colour, "speech": sp, "audio": report.get("audio"),
         "sheets": [s["file"] for s in report.get("sheets") or []], "measured": time.strftime("%Y-%m-%d %H:%M")}
    write_json(out / "measure.json", m)
    job["message"] = "cutaway gallery"
    m["cutaways"] = build_gallery(style_dir, ref) or []
    return m


# the kinds of B-roll a style's profile and a placeholder use (Claude classifies a reference's cutaways into these)
BROLL_KINDS = {"greenscreen": "Green screen", "screen": "Screen recording", "gameplay": "Gameplay", "macro": "Close-up",
               "meme": "Meme / clip", "graphic": "Graphic", "gag": "Gag / prop", "location": "Another shot",
               "stock": "Stock", "archive": "Archive / news"}


def cutaway_pairs(m):
    """A reference's cutaways: a cut to a new picture and the next one within 8 s (the cut back). [(start, end)]"""
    news = [c["t"] for c in m.get("cut_list") or [] if c.get("type") == "new"]
    pairs, i = [], 0
    while i < len(news) - 1:
        if news[i + 1] - news[i] <= 8:
            pairs.append((news[i], news[i + 1]))
            i += 2
        else:
            i += 1
    return pairs


def cutaways(m):
    """How often a reference cuts away to a different picture and for how long. (cutaways a minute, median length)"""
    lens = [b - a for a, b in cutaway_pairs(m)]
    return len(lens) / max(m.get("duration") or 1, 1) * 60, (stt.median(lens) if lens else None)


def build_gallery(style_dir: Path, ref: Path):
    """A frame from the middle of every cutaway, with its time, length and what was said around it, so Claude can see
    what kind of B-roll the style uses: analysis/<ref>/cutaways/cNNN.jpg, a contact sheet cutaways.jpg, and
    measure.json "cutaways". Made from the saved measurements: no new study."""
    out = style_dir / "analysis" / ref.stem
    m = read_json(out / "measure.json")
    if not m:
        return None
    words = read_json(out / "words.json") or []
    gdir = out / "cutaways"
    gdir.mkdir(exist_ok=True)
    items = []
    for k, (a, b) in enumerate(cutaway_pairs(m)):
        name = "c%03d.jpg" % (k + 1)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "%.3f" % ((a + b) / 2), "-i", str(ref), "-frames:v", "1",
                        "-vf", "scale=320:-2", "-q:v", "4", str(gdir / name)], capture_output=True, creationflags=NO_WINDOW)
        said = " ".join(str(x.get("text", "")) for x in words if a - 2.0 <= x.get("start", -1) < b + 0.3)
        items.append({"n": k + 1, "t": round(a, 2), "len": round(b - a, 2), "frame": "cutaways/" + name, "said": said[:300]})
    m["cutaways"] = items
    write_json(out / "measure.json", m)
    try:                                                   # one sheet of them all, numbered, for a quick look
        from PIL import Image, ImageDraw
        tiles = [(it, Image.open(gdir / it["frame"].split("/")[-1])) for it in items if (gdir / it["frame"].split("/")[-1]).exists()]
        if tiles:
            w, h = tiles[0][1].size
            cols = 6
            sheet = Image.new("RGB", (cols * w, ((len(tiles) + cols - 1) // cols) * h), (0, 0, 0))
            d = ImageDraw.Draw(sheet)
            for i, (it, im) in enumerate(tiles):
                x, y = (i % cols) * w, (i // cols) * h
                sheet.paste(im.resize((w, h)), (x, y))
                d.rectangle([x, y, x + 118, y + 16], fill=(0, 0, 0))
                d.text((x + 3, y + 2), "#%d %d:%02d %.1fs" % (it["n"], it["t"] // 60, it["t"] % 60, it["len"]), fill=(255, 255, 255))
            sheet.save(out / "cutaways.jpg", quality=85)
    except Exception:
        pass
    return items


def aggregate(style_dir: Path):
    """style.json: the references' numbers combined and what Apply does. Keeps what the user or Claude set by hand
    ("apply" fields marked in "locked", and "notes")."""
    ms = [read_json(p) for p in sorted((style_dir / "analysis").glob("*/measure.json"))]
    ms = [m for m in ms if m]
    old = read_json(style_dir / "style.json") or {}
    doc = {"name": old.get("name") or style_dir.name, "refs": [m["name"] for m in ms], "notes": old.get("notes", "")}
    if old.get("broll_profile"):                           # Claude's classification of the cutaways: kept
        doc["broll_profile"] = old["broll_profile"]
    if not ms:
        doc["measured"], doc["apply"] = {}, old.get("apply", {})
        write_json(style_dir / "style.json", doc)
        return doc
    med = lambda xs: round(stt.median(xs), 3) if xs else None
    kinds = ("jump", "punch_in", "punch_out", "new")
    total_cuts = sum(m["cut_types"].get(k, 0) for m in ms for k in kinds) or 1
    share = {k: round(sum(m["cut_types"].get(k, 0) for m in ms) / total_cuts, 3) for k in kinds}
    colours = [m["colour"] for m in ms if m.get("colour")]
    colour = {k: round(stt.median([c[k] for c in colours]), 4) for k in colours[0]} if colours else None
    sps = [m["speech"] for m in ms if m.get("speech")]
    measured = {
        "cuts_per_min": med([m["cuts_per_min"] for m in ms if m.get("cuts_per_min") is not None]),
        "mean_shot_s": med([m["mean_shot_s"] for m in ms if m.get("mean_shot_s")]),
        "bursts_per_min": med([m["bursts_per_min"] for m in ms if m.get("bursts_per_min") is not None]),
        "overlay_changes_per_min": med([m.get("overlay_changes_per_min") or 0 for m in ms]),
        "cut_share": share, "punch_scale": med([m["punch_scale"] for m in ms if m.get("punch_scale")]),
        "dips_per_min": med([m["dips_per_min"] for m in ms]), "colour": colour,
        "words_per_min": med([s["words_per_min"] for s in sps]), "pause_p90": med([s["pause_p90"] for s in sps]),
        "music_bed": (sum(1 for s in sps if s.get("music_bed")) > len(sps) / 2) if any(s.get("music_bed") is not None for s in sps) else None,
        "bed_below_speech_db": med([s["bed_below_speech_db"] for s in sps if s.get("music_bed")]),
        "loudness_median_db": med([m["audio"]["median_db"] for m in ms if m.get("audio")]),
        "broll_per_min": med([cutaways(m)[0] for m in ms]),
        "broll_len": med([cutaways(m)[1] for m in ms if cutaways(m)[1]]),
    }
    punch = measured["cut_share"]["punch_in"] + measured["cut_share"]["punch_out"]
    suggested = {
        "colour": {"on": bool(colour)},
        "punch": {"on": punch >= 0.12, "share": round(min(1.0, punch / max(punch + share["jump"], 1e-3)), 2),
                  "scale": measured["punch_scale"] or 1.12},
        "transition": {"on": (measured["dips_per_min"] or 0) >= 0.3, "type": "dip", "dur": 0.6},
        # text changing 20+ times a minute over talking: on-screen captions
        "captions": {"on": bool(measured["words_per_min"]) and measured["overlay_changes_per_min"] >= 20,
                     "words": 3, "style": "caption"},
        "music": {"on": bool(measured["music_bed"]), "gain": max(-30, min(-8, round(-12 + (measured["bed_below_speech_db"] or -18) + 12))),
                  "duck": 10},
        "pacing": {"on": True, "pause_max": measured["pause_p90"] or 0.4, "cuts_per_min": measured["cuts_per_min"]},
        # placeholders where their cutaways would go, for Alex to source (Claude writes what each should show)
        "template_broll": {"on": (measured["broll_per_min"] or 0) >= 1, "per_min": round(measured["broll_per_min"] or 0, 1),
                           "len": round(min(max(measured["broll_len"] or 3.0, 1.5), 8.0), 1)},
    }
    suggested["study"] = {"on": (style_dir / "STYLE.md").is_file()}
    locked = old.get("locked") or []
    was = old.get("apply") or {}
    apply = {k: (was[k] if k in locked and was.get(k) else v) for k, v in suggested.items()}
    doc.update({"measured": measured, "apply": apply, "locked": locked, "updated": time.strftime("%Y-%m-%d %H:%M")})
    write_json(style_dir / "style.json", doc)
    return doc


def describe(doc):
    """The style in plain words, for the app."""
    m = doc.get("measured") or {}
    if not m:
        return []
    out = []
    if m.get("cuts_per_min") is not None:
        out.append("%.0f cuts a minute (the picture changes every %.1f s)" % (m["cuts_per_min"], m.get("mean_shot_s") or 0))
    if m.get("overlay_changes_per_min"):
        wpm = m.get("words_per_min") or 0
        out.append("Text or graphics change %.0f times a minute%s" % (
            m["overlay_changes_per_min"], " (on-screen captions)" if wpm and m["overlay_changes_per_min"] >= 20 else ""))
    s = m.get("cut_share") or {}
    if s:
        out.append("Cuts: %d%% on the same shot (jump cuts, or a graphic popping on), %d%% punch-ins%s, %d%% to a different picture (B-roll, cutaways)" % (
            round(100 * s.get("jump", 0)), round(100 * (s.get("punch_in", 0) + s.get("punch_out", 0))),
            " (zooming %.0f%%)" % ((m["punch_scale"] - 1) * 100) if m.get("punch_scale") else "", round(100 * s.get("new", 0))))
    if m.get("broll_per_min"):
        out.append("Cuts away to B-roll or graphics about %.1f times a minute, %.1f s each" % (m["broll_per_min"], m.get("broll_len") or 0))
    if m.get("dips_per_min"):
        out.append("%.1f fades through black a minute" % m["dips_per_min"])
    if m.get("words_per_min"):
        out.append("Talks at %.0f words a minute; pauses cut to about %.2f s" % (m["words_per_min"], m.get("pause_p90") or 0))
    if m.get("music_bed") is not None:
        out.append("Music under the voice (%.0f dB below it)" % -m["bed_below_speech_db"] if m["music_bed"] and m.get("bed_below_speech_db") is not None
                   else "No music bed under the voice")
    elif m.get("words_per_min"):
        out.append("Music under the voice: can't tell (the talking is cut too tight to hear the gaps)")
    c = m.get("colour")
    if c:
        warm = "warm" if c["warmth"] > 0.12 else "cool" if c["warmth"] < -0.02 else "neutral"
        sat = "rich colour" if c["chroma"] > 0.22 else "muted colour" if c["chroma"] < 0.12 else "natural colour"
        lift = ", lifted blacks (faded)" if c["black"] > 0.07 else ""
        out.append("Look: %s, %s, contrast %s%s%s" % (warm, sat, "high" if c["contrast"] > 0.26 else "low" if c["contrast"] < 0.16 else "medium",
                                                    lift, ", a vignette" if c["vignette"] < 0.7 else ""))
    return out
