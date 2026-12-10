"""Thumbnails for a Short: score the frames inside it and lay the hook text over the best ones.

The server (studio_server.py short_thumbs) renders the Short's picture small at a few frames a second (exactly what
a viewer sees) and asks score() what each frame has: a face (how big, eyes open, smiling), how sharp, how colourful, how well
exposed. pick() ranks them together with how loud that moment is and keeps a few that look different from each
other. The server then renders each pick exactly as it looks in the Short (grade, green screen, cutaways, crop) and
compose() punches the colour up a little and sets the text on it where the picture is calmest, away from his face. OpenCV and Pillow only; no
model files beyond the Haar cascades that ship with OpenCV."""
from pathlib import Path

FONTS = [Path("C:/Windows/Fonts") / f for f in ("impact.ttf", "ariblk.ttf", "arialbd.ttf", "segoeuib.ttf")]
HIGHLIGHT = (255, 214, 0)
STOP = {"the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "at", "for", "is", "it", "this", "that", "i",
        "you", "my", "your", "was", "with", "be", "are", "so", "just", "me", "we", "he", "she", "they", "its", "it's"}
_casc = {}


def _cv():
    import cv2
    import numpy as np
    if not _casc:
        root = Path(getattr(getattr(cv2, "data", None), "haarcascades", "") or ".")
        for k, f in (("face", "haarcascade_frontalface_default.xml"), ("eye", "haarcascade_eye.xml"),
                     ("smile", "haarcascade_smile.xml")):
            _casc[k] = cv2.CascadeClassifier(str(root / f)) if (root / f).is_file() else None
    return cv2, np


def faces(img):
    """The faces in a BGR picture, biggest first: [(x, y, w, h)]."""
    cv2, np = _cv()
    if _casc.get("face") is None:
        return []
    g = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
    m = max(20, min(g.shape) // 9)
    found = _casc["face"].detectMultiScale(g, 1.1, 6, minSize=(m, m))
    return sorted((tuple(int(v) for v in f) for f in found), key=lambda f: -f[2] * f[3])


def score(img):
    """What a frame has going for it as a thumbnail (the raw measures; pick() ranks them against each other)."""
    cv2, np = _cv()
    h, w = img.shape[:2]
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    out = {"face": 0.0, "eyes": 0, "smile": False, "face_box": None}
    fs = faces(img)
    region = g
    if fs:
        x, y, fw, fh = fs[0]
        out["face_box"] = [x / w, y / h, fw / w, fh / h]
        ratio = fw / float(w)                                      # a close-up's face is ~40% of the width
        size = max(0.0, 1 - abs(ratio - 0.42) / 0.36)
        cy = (y + fh / 2.0) / h                                   # and sits in the upper middle
        place = 1.0 if 0.18 <= cy <= 0.6 else 0.6
        out["face"] = round(0.55 + 0.45 * size * place, 3)
        region = g[y:y + fh, x:x + fw]
        top = cv2.equalizeHist(g[y:y + int(fh * 0.6), x:x + fw])
        if _casc.get("eye") is not None and top.size:
            e = _casc["eye"].detectMultiScale(top, 1.1, 5, minSize=(max(6, fw // 9),) * 2, maxSize=(fw // 2,) * 2)
            out["eyes"] = min(2, len(e))
        low = g[y + fh // 2:y + fh, x:x + fw]
        if _casc.get("smile") is not None and low.size:
            s = _casc["smile"].detectMultiScale(low, 1.7, 22, minSize=(max(10, fw // 4), max(6, fh // 10)))
            out["smile"] = len(s) > 0
    r = cv2.resize(region, (160, max(1, int(160 * region.shape[0] / max(1, region.shape[1])))))
    out["sharp"] = float(cv2.Laplacian(r, cv2.CV_64F).var())
    b, gg, rr = [c.astype("float32") for c in cv2.split(img)]
    rg, yb = np.abs(rr - gg), np.abs(0.5 * (rr + gg) - b)        # Hasler & Suesstrunk colourfulness
    out["colour"] = float(np.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * np.sqrt(rg.mean() ** 2 + yb.mean() ** 2))
    out["bright"] = float(g.mean())
    out["contrast"] = float(g.std())
    out["hist"] = cv2.normalize(cv2.calcHist([cv2.cvtColor(img, cv2.COLOR_BGR2HSV)], [0, 1], None, [16, 8],
                                             [0, 180, 0, 256]), None).flatten()
    return out


def _rank(vals):
    """Each value as its place among the others, 0 (lowest) .. 1 (highest)."""
    order = sorted(range(len(vals)), key=lambda i: vals[i])
    out = [0.0] * len(vals)
    for k, i in enumerate(order):
        out[i] = k / float(max(1, len(vals) - 1))
    return out


def pick(cands, n=4, gap=2.0):
    """cands: [{t, energy (0-255 or None), role, m (score())}] -> the n best, spread out and different-looking, each
    with its total and the reasons in words."""
    cv2, np = _cv()
    if not cands:
        return []
    sharp = _rank([c["m"]["sharp"] for c in cands])
    colour = _rank([c["m"]["colour"] for c in cands])
    contrast = _rank([c["m"]["contrast"] for c in cands])
    loud = _rank([c.get("energy") or 0 for c in cands])
    any_face = any(c["m"]["face"] for c in cands)
    for k, c in enumerate(cands):
        m = c["m"]
        expo = max(0.0, 1 - abs(m["bright"] - 125) / 105.0)
        s = (0.30 * m["face"] + 0.10 * (m["eyes"] / 2.0) + 0.06 * m["smile"] + 0.18 * sharp[k] + 0.14 * loud[k]
             + 0.09 * colour[k] + 0.06 * contrast[k] + 0.07 * expo)
        if c.get("role") in ("hook", "payoff", "punchline"):
            s += 0.03
        if any_face and m["face"] and sharp[k] < 0.15:              # a face, but blurred by movement
            s -= 0.1
        if m["bright"] < 35 or m["bright"] > 225:                   # black or blown out (a fade, a flash)
            s -= 0.3
        why = []
        if m["face"]:
            why.append("your face, close up" if m["face"] > 0.85 else "your face")
            if m["eyes"] == 2:
                why.append("eyes open")
            if m["smile"]:
                why.append("smiling")
        if sharp[k] > 0.7:
            why.append("sharp")
        if loud[k] > 0.75 and (c.get("energy") or 0) > 0:
            why.append("a loud moment")
        if colour[k] > 0.75:
            why.append("colourful")
        if c.get("role") in ("hook", "payoff", "punchline"):
            why.append("from the " + c["role"])
        c["total"] = round(max(0.0, s) * 100)
        c["why"] = ", ".join(why) or "the clearest picture there"
    chosen = []
    for c in sorted(cands, key=lambda c: -c["total"]):
        if any(abs(c["t"] - o["t"]) < gap for o in chosen):
            continue
        if any(cv2.compareHist(c["m"]["hist"], o["m"]["hist"], cv2.HISTCMP_CORREL) > 0.97 and abs(c["t"] - o["t"]) < 4 * gap
               for o in chosen):                                   # the same shot, near enough the same frame
            continue
        chosen.append(c)
        if len(chosen) >= n:
            break
    return chosen


# ---------- the picture ----------
def _font(size):
    from PIL import ImageFont
    for f in FONTS:
        if f.is_file():
            try:
                return ImageFont.truetype(str(f), size)
            except OSError:
                continue
    return ImageFont.load_default()


def _layouts(words, font, maxw):
    """The ways to break the words into 1-3 lines that fit maxw, each balanced (the widest line as short as it can be)."""
    from itertools import combinations
    out = []
    width = lambda ws: font.getlength(" ".join(ws))
    for n in range(1, min(3, len(words)) + 1):
        best = None
        for cut in combinations(range(1, len(words)), n - 1):
            ls = [words[a:b] for a, b in zip((0,) + cut, cut + (len(words),))]
            w = max(width(l) for l in ls)
            if best is None or w < best[0]:
                best = (w, ls)
        if best and best[0] <= maxw:
            out.append(best)
    return out


def _highlight(words):
    """The word to colour: a number, else the longest word that carries meaning (only with 3+ words)."""
    if len(words) < 3:
        return -1
    for i, w in enumerate(words):
        if any(ch.isdigit() for ch in w):
            return i
    best = max(range(len(words)), key=lambda i: (words[i].strip(".,!?\"'").lower() not in STOP, len(words[i])))
    return best if len(words[best]) > 3 else -1


def compose(src_png, text, out_text, out_clean):
    """The frame (a PNG the size of the Short) with its colour lifted, saved clean, and again with the text on it.
    The words go in balanced lines as big as they can be where the picture is calmest, never over his face."""
    import numpy as np
    from PIL import Image, ImageDraw, ImageEnhance, ImageFilter
    im = Image.open(src_png).convert("RGB")
    im = ImageEnhance.Contrast(im).enhance(1.08)
    im = ImageEnhance.Color(im).enhance(1.15)
    im = ImageEnhance.Sharpness(im).enhance(1.35)
    im.save(out_clean, quality=92)
    W, H = im.size
    words = " ".join(str(text or "").upper().split()).split()
    if not words or not out_text:
        return None
    cv2, _ = _cv()
    bgr = cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2BGR)
    fs = faces(bgr)
    face = fs[0] if fs else None
    # where the picture is busy (edges): the words go where it's calm, never over his face or in the bottom fifth
    # (the Shorts shelf puts the title there)
    q = 4
    small = cv2.cvtColor(cv2.resize(bgr, (W // q, H // q), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    edges = cv2.dilate(cv2.Canny(small, 60, 150), np.ones((3, 3), np.uint8)).astype(np.float32) / 255.0
    ii = edges.cumsum(0).cumsum(1)
    avg = float(edges.mean()) + 1e-3

    def busy(x0, y0, x1, y1):
        x0, y0, x1, y1 = [max(0, int(v / q)) for v in (x0, y0, x1, y1)]
        x1, y1 = min(x1, ii.shape[1] - 1), min(y1, ii.shape[0] - 1)
        if x1 <= x0 or y1 <= y0:
            return 0.0
        tot = ii[y1, x1] - ii[y0, x1] - ii[y1, x0] + ii[y0, x0]
        return float(tot) / ((x1 - x0) * (y1 - y0)) / avg
    maxw, top = W * 0.9, int(H * 0.095)
    best, size = None, top
    while size >= int(H * 0.038):
        font = _font(size)
        lh = int(size * 1.1)
        for bw, lines in _layouts(words, font, maxw):
            bh = lh * len(lines)
            # fewer lines read faster, and a line shouldn't end on a little word ("IN MY / POCKET")
            shape = 0.06 * (len(lines) - 1) + 0.2 * sum(l[-1].strip(".,!?").lower() in STOP for l in lines[:-1])
            x0, x1 = (W - bw) / 2 - size * 0.2, (W + bw) / 2 + size * 0.2
            for y0 in range(int(H * 0.04), int(H * 0.8 - bh), max(1, H // 100)):
                cost = 0.6 * busy(x0, y0, x1, y0 + bh) + (1 - size / float(top)) + 0.25 * y0 / H + shape
                if face and not (y0 + bh < face[1] or y0 > face[1] + face[3] or x1 < face[0] or x0 > face[0] + face[2]):
                    cost += 3
                if best is None or cost < best[0]:
                    best = (cost, size, font, lines, y0, lh)
        size = int(size * 0.9)
    if best is None:                                           # far too many words: as small as it goes, at the top
        size = int(H * 0.038)
        font = _font(size)
        best = (0, size, font, _layouts(words, font, 10 ** 6)[-1][1], int(H * 0.04), int(size * 1.1))
    _, size, font, lines, y0, lh = best
    hi = _highlight(words)
    stroke = max(4, size // 10)
    shadow = Image.new("L", im.size, 0)
    sd = ImageDraw.Draw(shadow)
    k = 0
    placed = []
    for n, line in enumerate(lines):
        y = y0 + n * lh - int(size * 0.08)
        x = (W - font.getlength(" ".join(line))) / 2.0
        for w in line:
            placed.append((x, y, w, k == hi))
            sd.text((x + size * 0.05, y + size * 0.07), w, font=font, fill=200, stroke_width=stroke)
            x += font.getlength(w + " ")
            k += 1
    shadow = shadow.filter(ImageFilter.GaussianBlur(size * 0.08))
    im.paste((0, 0, 0), (0, 0), shadow)
    layer = ImageDraw.Draw(im)
    for x, y, w, hl in placed:
        layer.text((x, y), w, font=font, fill=HIGHLIGHT if hl else (255, 255, 255), stroke_width=stroke,
                   stroke_fill=(0, 0, 0))
    im.save(out_text, quality=92)
    return {"size": size, "lines": [" ".join(l) for l in lines], "y": round(y0 / float(H), 3)}
