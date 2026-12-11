"""Thumbnails for a Short: score the frames inside it and lay the hook text over the best ones.

The server (studio_server.py short_thumbs) renders the Short's picture small at a few frames a second (exactly what
a viewer sees) and asks score() what each frame has: a face (how big, eyes open, smiling), how sharp, how colourful, how well
exposed. pick() ranks them together with how loud that moment is and keeps a few that look different from each
other. The server then renders each pick exactly as it looks in the Short (grade, green screen, cutaways, crop) and
compose() punches the colour up a little and sets the text on it where the picture is calmest, away from his face.
Every thumbnail is drawn from a recipe (recipe(), render()): its words, font, colours, placement, zoom, colour and
arrows or circles, so a revision Alex asks for is a changed recipe drawn on the same frame (or on another moment's).
OpenCV and Pillow only; no model files beyond the Haar cascades that ship with OpenCV."""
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


# ---------- the picture, drawn from a recipe ----------
FONT_FILES = {"impact": "impact.ttf", "arial black": "ariblk.ttf", "arial bold": "arialbd.ttf",
              "bahnschrift": "bahnschrift.ttf", "segoe bold": "segoeuib.ttf", "comic": "comicbd.ttf",
              "georgia bold": "georgiab.ttf", "verdana bold": "verdanab.ttf"}
PLACES = ("auto", "top", "middle", "bottom")
DEFAULT = {"t": None, "text": "", "upper": True, "font": "impact", "size": 1.0, "place": "auto", "y": None,
           "color": "#ffffff", "highlight": None, "highlight_color": "#ffd600", "stroke_color": "#000000",
           "box": None, "zoom": 1.0, "zx": 0.5, "zy": 0.5, "bright": 1.0, "contrast": 1.08, "saturation": 1.15,
           "shapes": []}
RECIPE_HELP = """Recipe fields (anything left out keeps its value):
- t: the second in the Short the picture is taken from (another moment: one of the numbered moments' seconds)
- text: the words on it ("" for none); upper: true for capitals
- font: one of %s
- size: 1 = as big as fits (the default), 0.6 smaller, up to 1.4 bigger
- place: auto (the calmest part of the picture, never over the face), top, middle or bottom; y: or exactly where the
  top of the words goes, 0 (top) .. 1 (bottom) of the frame, which overrides place
- color, highlight_color, stroke_color: "#rrggbb" for the words, the highlighted words and their outline
- highlight: the words to colour, e.g. ["POCKET"] ([] for none, null to let it choose one)
- box: "#rrggbb" for a solid bar behind each line (null for none)
- zoom: 1 = the whole frame, 1.5 = punched in 1.5x; zx, zy: the point to zoom in on, 0..1 across and down
- bright, contrast, saturation: 1 = unchanged (contrast 1.08 and saturation 1.15 are the default lift)
- shapes: drawn on top, each {"type": "arrow", "from": [x, y], "to": [x, y], "color": "#ff2d2d"} or {"type":
  "circle", "x": .5, "y": .4, "r": .12, "color": "#ff2d2d"} (fractions of the frame; r of its width)""" % ", ".join(FONT_FILES)


def _font(size, name="impact"):
    from PIL import ImageFont
    files = [FONT_FILES.get(str(name or "").lower(), "impact.ttf")] + [f.name for f in FONTS]
    for f in files:
        p = Path("C:/Windows/Fonts") / f
        if p.is_file():
            try:
                return ImageFont.truetype(str(p), size)
            except OSError:
                continue
    return ImageFont.load_default()


def _rgb(v, default):
    s = str(v or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    try:
        return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4)) if len(s) == 6 else default
    except ValueError:
        return default


def recipe(r=None, **over):
    """A complete, checked recipe: the defaults, then r, then over; every value clamped to what render() can draw."""
    out = dict(DEFAULT)
    for src in (r or {}), over:
        for k, v in (src or {}).items():
            if k in DEFAULT:
                out[k] = v
    num = lambda k, lo, hi: max(lo, min(hi, float(out[k]))) if isinstance(out[k], (int, float)) else DEFAULT[k]
    for k, lo, hi in (("size", 0.3, 1.6), ("zoom", 1.0, 3.0), ("zx", 0, 1), ("zy", 0, 1), ("bright", 0.4, 1.8),
                      ("contrast", 0.5, 1.8), ("saturation", 0, 2.2)):
        out[k] = round(num(k, lo, hi), 3)
    out["y"] = round(max(0.0, min(0.95, float(out["y"]))), 3) if isinstance(out["y"], (int, float)) else None
    out["t"] = float(out["t"]) if isinstance(out["t"], (int, float)) else None
    out["text"] = " ".join(str(out["text"] or "").split())[:100]
    out["upper"] = out["upper"] is not False
    out["font"] = str(out["font"] or "impact").lower() if str(out["font"] or "").lower() in FONT_FILES else "impact"
    out["place"] = out["place"] if out["place"] in PLACES else "auto"
    for k in ("color", "highlight_color", "stroke_color"):
        out[k] = "#%02x%02x%02x" % _rgb(out[k], _rgb(DEFAULT[k], (255, 255, 255)))
    out["box"] = "#%02x%02x%02x" % _rgb(out["box"], (0, 0, 0)) if out["box"] else None
    hl = out["highlight"]
    out["highlight"] = [str(w).upper().strip() for w in hl][:8] if isinstance(hl, list) else None
    shapes = []
    for s in out["shapes"] if isinstance(out["shapes"], list) else []:
        if not isinstance(s, dict):
            continue
        f = lambda v: max(0.0, min(1.0, float(v))) if isinstance(v, (int, float)) else None
        col = "#%02x%02x%02x" % _rgb(s.get("color"), (255, 45, 45))
        if s.get("type") == "arrow" and all(isinstance(s.get(k), list) and len(s[k]) == 2 for k in ("from", "to")):
            a, b = [f(v) for v in s["from"]], [f(v) for v in s["to"]]
            if None not in a + b:
                shapes.append({"type": "arrow", "from": a, "to": b, "color": col})
        elif s.get("type") == "circle" and None not in (f(s.get("x")), f(s.get("y")), f(s.get("r"))):
            shapes.append({"type": "circle", "x": f(s["x"]), "y": f(s["y"]), "r": max(0.02, f(s["r"])), "color": col})
    out["shapes"] = shapes[:6]
    return out


def compose(src_png, text, out_text, out_clean):
    """The original thumbnail of a frame: saved clean (colour lifted), and with the words on it (the default recipe)."""
    render(src_png, recipe(text=""), out_clean)
    return render(src_png, recipe(text=text), out_text) if out_text and str(text or "").strip() else None


def render(src_png, r, out):
    """Draw a recipe (recipe()) on a frame (a PNG the size of the Short) and save it as a JPG. The words go in
    balanced lines as big as they can be (times size), where the picture is calmest (place auto), never over his face."""
    import numpy as np
    from PIL import Image, ImageDraw, ImageEnhance, ImageFilter
    im = Image.open(src_png).convert("RGB")
    W, H = im.size
    if r["zoom"] > 1.001:                                      # punch in on (zx, zy)
        cw, ch = W / r["zoom"], H / r["zoom"]
        x0 = min(max(0.0, r["zx"] * W - cw / 2), W - cw)
        y0 = min(max(0.0, r["zy"] * H - ch / 2), H - ch)
        im = im.crop((int(x0), int(y0), int(x0 + cw), int(y0 + ch))).resize((W, H), Image.LANCZOS)
    for f, k in ((ImageEnhance.Brightness, "bright"), (ImageEnhance.Contrast, "contrast"), (ImageEnhance.Color, "saturation")):
        if abs(r[k] - 1) > 0.001:
            im = f(im).enhance(r[k])
    im = ImageEnhance.Sharpness(im).enhance(1.35)
    words = (r["text"].upper() if r["upper"] else r["text"]).split()
    info = {"lines": [], "y": None}
    if words:
        info = _words(im, words, r)
    draw = ImageDraw.Draw(im)
    for s in r["shapes"]:
        col, wd = _rgb(s["color"], (255, 45, 45)), max(6, W // 70)
        if s["type"] == "circle":
            cx, cy, rr = s["x"] * W, s["y"] * H, s["r"] * W
            draw.ellipse((cx - rr - 3, cy - rr - 3, cx + rr + 3, cy + rr + 3), outline=(0, 0, 0), width=wd + 6)
            draw.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=col, width=wd)
        else:
            (ax, ay), (bx, by) = [(p[0] * W, p[1] * H) for p in (s["from"], s["to"])]
            import math
            ang, head = math.atan2(by - ay, bx - ax), wd * 4.5
            tip = [(bx, by), (bx - head * math.cos(ang - 0.45), by - head * math.sin(ang - 0.45)),
                   (bx - head * math.cos(ang + 0.45), by - head * math.sin(ang + 0.45))]
            end = (bx - head * 0.8 * math.cos(ang), by - head * 0.8 * math.sin(ang))
            draw.line((ax, ay) + end, fill=(0, 0, 0), width=wd + 8)
            draw.polygon(tip, fill=col, outline=(0, 0, 0), width=4)
            draw.line((ax, ay) + end, fill=col, width=wd)
    im.save(out, quality=92)
    return info


def _words(im, words, r):
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter
    W, H = im.size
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
    lo, hi = {"top": (0.04, 0.4), "middle": (0.3, 0.7), "bottom": (0.5, 0.9)}.get(r["place"], (0.04, 0.8))
    if r["y"] is not None:
        lo, hi = r["y"], 0.98
    maxw, top = W * 0.9, int(H * 0.095 * r["size"])
    best, size = None, top
    while size >= int(H * 0.03):
        font = _font(size, r["font"])
        lh = int(size * 1.1)
        for bw, lines in _layouts(words, font, maxw):
            bh = lh * len(lines)
            # fewer lines read faster, and a line shouldn't end on a little word ("IN MY / POCKET")
            shape = 0.06 * (len(lines) - 1) + 0.2 * sum(l[-1].strip(".,!?").lower() in STOP for l in lines[:-1])
            x0, x1 = (W - bw) / 2 - size * 0.2, (W + bw) / 2 + size * 0.2
            ys = [int(H * lo)] if r["y"] is not None else range(int(H * lo), int(H * hi - bh), max(1, H // 100))
            for y0 in ys:
                if y0 + bh > H * hi:
                    continue
                cost = (1 - size / float(top)) + shape
                if r["y"] is None:
                    cost += 0.6 * busy(x0, y0, x1, y0 + bh) + 0.25 * y0 / H
                    if face and not (y0 + bh < face[1] or y0 > face[1] + face[3] or x1 < face[0] or x0 > face[0] + face[2]):
                        cost += 3
                if best is None or cost < best[0]:
                    best = (cost, size, font, lines, y0, lh)
        size = int(size * 0.9)
    if best is None:                                           # far too many words: as small as it goes
        size = int(H * 0.03)
        font = _font(size, r["font"])
        best = (0, size, font, _layouts(words, font, 10 ** 6)[-1][1], int(H * lo), int(size * 1.1))
    _, size, font, lines, y0, lh = best
    if r["highlight"] is None:
        k = _highlight(words)
        hl = {k} if k >= 0 else set()
    else:
        want = {w.strip(".,!?\"'") for w in r["highlight"]}
        hl = {i for i, w in enumerate(words) if w.upper().strip(".,!?\"'") in want}
    color, hcolor, scolor = (_rgb(r[k], (255, 255, 255)) for k in ("color", "highlight_color", "stroke_color"))
    stroke = max(4, size // 10) if not r["box"] else max(2, size // 25)
    draw = ImageDraw.Draw(im)
    if r["box"]:                                               # a solid bar behind each line
        for n, line in enumerate(lines):
            w = font.getlength(" ".join(line))
            y = y0 + n * lh
            draw.rounded_rectangle(((W - w) / 2 - size * 0.25, y - size * 0.06, (W + w) / 2 + size * 0.25, y + lh * 0.98),
                                   radius=int(size * 0.15), fill=_rgb(r["box"], (0, 0, 0)))
    placed, k = [], 0
    for n, line in enumerate(lines):
        y = y0 + n * lh - int(size * 0.08)
        x = (W - font.getlength(" ".join(line))) / 2.0
        for w in line:
            placed.append((x, y, w, k in hl))
            x += font.getlength(w + " ")
            k += 1
    if not r["box"]:
        shadow = Image.new("L", im.size, 0)
        sd = ImageDraw.Draw(shadow)
        for x, y, w, _ in placed:
            sd.text((x + size * 0.05, y + size * 0.07), w, font=font, fill=200, stroke_width=stroke)
        im.paste((0, 0, 0), (0, 0), shadow.filter(ImageFilter.GaussianBlur(size * 0.08)))
        draw = ImageDraw.Draw(im)
    for x, y, w, h in placed:
        draw.text((x, y), w, font=font, fill=hcolor if h else color, stroke_width=stroke, stroke_fill=scolor)
    return {"size": size, "lines": [" ".join(l) for l in lines], "y": round(y0 / float(H), 3)}
