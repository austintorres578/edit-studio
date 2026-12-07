"""Edit Studio colour grading: a port of FilmCraft's Lumetri Color maths (render/src/effects.rs `lumetri`,
`lumetri_advanced`, `apply_look`, `wheel_rgb`, `lift_scale`) and its built-in look presets (lumetri_presets.rs).
FilmCraft: Copyright (c) 2026 ArtCraft Team and the FilmCraft contributors, MIT OR Apache-2.0 (see NOTICE.md).

A clip's grade is a pure per-pixel function of its colour, so it is baked into a 3D LUT (33 points a side): the
export applies it with ffmpeg lut3d (.cube) and the live preview with the same LUT as a PNG atlas in WebGL, so the
two always agree. The vignette is spatial, so it is drawn after the LUT (a mask in the export, the shader in the
preview), from the same formula.

A clip's `grade` (edit.json), every field optional:
  temperature, tint, contrast, highlights, shadows, whites, blacks, vibrance (-100..100), exposure (stops, -5..5),
  saturation (0..200, 100 = unchanged), faded (0..100), look (0..8), look_intensity (0..200, 100),
  shadow_tint, highlight_tint ([r, g, b] 0..1, 0.5 grey = none), wheel_shadows / wheel_midtones /
  wheel_highlights ([hue degrees, amount 0..1]), vignette ([amount -5..5, midpoint, roundness -100..100, feather])
The older `color` field ({brightness, contrast, saturation, warmth}) is applied first, so old projects keep their look.
"""
import hashlib
import io
import json
import math

N = 33
LOOKS = ["None", "Teal & Orange", "Warm Film", "Cool Blue", "Bleach Bypass", "Faded Matte", "Monochrome",
         "Golden Hour", "Night"]
LIFT_LUMA_FLOOR = 0.02

# FilmCraft's built-in presets (original values by the FilmCraft contributors), in its folders
PRESETS = [
    ("Cinematic", "Teal Shadows, Warm Skin", {"shadow_tint": [0.36, 0.52, 0.6], "highlight_tint": [0.64, 0.53, 0.42], "contrast": 20, "saturation": 110}),
    ("Cinematic", "Night Exterior", {"temperature": -45, "exposure": -0.9, "contrast": 15, "saturation": 70, "shadow_tint": [0.4, 0.45, 0.62]}),
    ("Cinematic", "Golden Dusk", {"temperature": 35, "tint": 8, "highlights": -15, "vibrance": 20, "highlight_tint": [0.66, 0.55, 0.4]}),
    ("Cinematic", "Steel Blue", {"temperature": -25, "saturation": 80, "contrast": 25}),
    ("Cinematic", "Hard Sun", {"contrast": 45, "shadows": -20, "highlights": -25, "vibrance": 15}),
    ("Film", "Faded Print", {"faded": 45, "contrast": -10, "saturation": 85}),
    ("Film", "Silver Retention", {"look": 4, "look_intensity": 80}),
    ("Film", "Warm Negative", {"look": 2, "temperature": 10}),
    ("Mono", "Neutral Mono", {"saturation": 0}),
    ("Mono", "Hard Mono", {"saturation": 0, "contrast": 60, "blacks": -25}),
    ("Mono", "Sepia Tone", {"look": 6, "wheel_midtones": [30, 0.35], "wheel_highlights": [45, 0.2]}),
    ("Mono", "Cold Mono", {"look": 6, "wheel_midtones": [210, 0.3]}),
    ("Fix", "Lift Shadows", {"shadows": 40, "blacks": 10}),
    ("Fix", "Protect Highlights", {"highlights": -40, "whites": -15}),
    ("Fix", "Half Saturation", {"saturation": 50}),
    ("Fix", "Boost Vibrance", {"vibrance": 40}),
    ("Fix", "Warmer Skin", {"temperature": 15, "tint": 4, "vibrance": 10}),
]


def num(g, k, d=0.0):
    try:
        return float(g.get(k, d) if g.get(k) is not None else d)
    except (TypeError, ValueError):
        return d


def srgb_to_lin(v):
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def lin_to_enc(v):
    """sRGB encoding that keeps super-whites (FilmCraft linear_to_enc)."""
    if v > 1.0:
        return 1.0 + (v - 1.0) / 2.4
    v = max(v, 0.0)
    return 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055


def luma(v):
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]


def lift_scale(l, nl):
    k = min(nl / l, 1.0 + max(nl - l, 0.0) / LIFT_LUMA_FLOOR) if l > 1e-5 else 1.0
    return k, nl - max(l, 0.0) * k


def s_curve(v, k):
    x = min(max(v, 0.0), 1.0)
    return x + (x * x * (3.0 - 2.0 * x) - x) * k


def apply_look(look, c):
    l = luma(c)

    def mix(a, b, k):
        return [a[i] + (b[i] - a[i]) * k for i in range(3)]
    if look == 1:
        sh, hi = [0.0, 0.08, 0.1], [0.1, 0.04, -0.06]
        return [s_curve(c[i] + sh[i] * (1 - l) + hi[i] * l, 0.35) for i in range(3)]
    if look == 2:
        c2 = [c[0] * 1.06 + 0.02, c[1] + 0.01, c[2] * 0.9]
        return [v * 0.94 + 0.04 for v in mix(c2, [l, l, l], 0.15)]
    if look == 3:
        return [s_curve(v, 0.2) for v in (c[0] * 0.9, c[1] * 0.98, c[2] * 1.1 + 0.02)]
    if look == 4:
        return [s_curve(v, 0.6) for v in mix(c, [l, l, l], 0.55)]
    if look == 5:
        return [0.08 + v * 0.84 for v in mix(c, [l, l, l], 0.25)]
    if look == 6:
        return [s_curve(l, 0.3)] * 3
    if look == 7:
        return [s_curve(v, 0.15) for v in (c[0] * 1.1 + 0.03, c[1] * 1.02 + 0.01, c[2] * 0.82)]
    if look == 8:
        return [v * 0.8 for v in (c[0] * 0.75, c[1] * 0.85, c[2] * 1.15)]
    return c


def wheel_rgb(hue_amount):
    """A colour wheel offset ([hue degrees, amount 0..1]; 0 = red) as an RGB push (FilmCraft wheel_rgb)."""
    if not hue_amount:
        return [0.0, 0.0, 0.0]
    a, ln = math.radians(float(hue_amount[0])), min(max(float(hue_amount[1]), 0.0), 1.0)
    if ln < 1e-5:
        return [0.0, 0.0, 0.0]
    tau = 2 * math.pi
    return [math.cos(a) * ln, math.cos(a - tau / 3) * ln, math.cos(a + tau / 3) * ln]


def legacy_matrix(col):
    """The first version's colour (brightness, contrast, saturation, warmth) as a 3x4 matrix, as engine.js had it."""
    if not isinstance(col, dict):
        return None
    b, c = num(col, "brightness", 0), num(col, "contrast", 1)
    s, w = num(col, "saturation", 1), num(col, "warmth", 0)
    if not b and c == 1 and s == 1 and not w:
        return None
    lr, lg, lb = 0.2126, 0.7152, 0.0722
    sat = [lr * (1 - s) + s, lg * (1 - s), lb * (1 - s), lr * (1 - s), lg * (1 - s) + s, lb * (1 - s),
           lr * (1 - s), lg * (1 - s), lb * (1 - s) + s]
    tr = [1 + 0.12 * w, 1 + 0.02 * w, 1 - 0.12 * w]
    return [[sat[r * 3 + k] * tr[r] * c for k in range(3)] + [(0.5 - 0.5 * c + b) * tr[r]] for r in range(3)]


def grade_fn(grade, legacy=None):
    """The per-pixel grade: display-encoded RGB 0..1 in and out (FilmCraft's Lumetri order: basic correction, then
    the creative look and the wheels)."""
    g = grade if isinstance(grade, dict) else {}
    lm = legacy_matrix(legacy)
    temp, tint = num(g, "temperature") / 100, num(g, "tint") / 100
    exposure = 2.0 ** num(g, "exposure")
    contrast = num(g, "contrast") / 100
    hl, sh = num(g, "highlights") / 100, num(g, "shadows") / 100
    wh, bl = num(g, "whites") / 100, num(g, "blacks") / 100
    sat = num(g, "saturation", 100) / 100
    vib = num(g, "vibrance") / 100
    faded = num(g, "faded") / 100
    st = g.get("shadow_tint") or [0.5, 0.5, 0.5]
    ht = g.get("highlight_tint") or [0.5, 0.5, 0.5]
    tinted = any(abs(x - 0.5) > 1e-4 for x in list(st) + list(ht))
    look = int(num(g, "look"))
    look_k = num(g, "look_intensity", 100) / 100
    ws, wm, whh = wheel_rgb(g.get("wheel_shadows")), wheel_rgb(g.get("wheel_midtones")), wheel_rgb(g.get("wheel_highlights"))
    wheels = any(abs(x) > 1e-5 for x in ws + wm + whh)
    gains = [1.0 + 0.35 * temp, 1.0 - 0.3 * tint, 1.0 - 0.35 * temp]
    b0, w0 = -bl * 0.15, 1.0 - wh * 0.15

    def f(c):
        if lm:
            c = [lm[r][0] * c[0] + lm[r][1] * c[1] + lm[r][2] * c[2] + lm[r][3] for r in range(3)]
        # white balance and exposure in linear light
        lin = [srgb_to_lin(min(max(c[k], 0.0), 1.0)) * gains[k] * exposure for k in range(3)]
        v = [lin_to_enc(x) for x in lin]
        # whites / blacks: the end points
        v = [(q - b0) / max(w0 - b0, 1e-3) for q in v]
        # highlights / shadows: a luma-weighted lift or compress, hue preserving
        l = luma(v)
        wsw = min(max(1.0 - l, 0.0), 1.0) ** 3
        whl = min(max(l, 0.0), 1.0) ** 3
        nl = max(l + sh * 0.35 * wsw + hl * 0.35 * whl, 0.0)
        k, add = lift_scale(l, nl)
        v = [q * k + add for q in v]
        # contrast: a smooth S-curve around mid grey
        if abs(contrast) > 1e-4:
            kk = 1.0 + contrast
            out = []
            for q in v:
                q = min(max(q, 0.0), 1.0)
                s = q * q * (3.0 - 2.0 * q)
                out.append(q + (s - q) * (kk - 1.0) if kk >= 1.0 else 0.5 + (q - 0.5) * kk)
            v = out
        if faded > 0:
            v = [q * (1.0 - 0.25 * faded) + 0.12 * faded for q in v]
        if tinted:
            l2 = min(max(luma(v), 0.0), 1.0)
            v = [v[i] + (st[i] - 0.5) * 0.3 * (1 - l2) + (ht[i] - 0.5) * 0.3 * l2 for i in range(3)]
        # saturation and vibrance
        l3 = luma(v)
        cur = max(v) - min(v)
        s = sat * (1.0 + vib * (1.0 - min(max(cur, 0.0), 1.0)))
        v = [l3 + (q - l3) * s for q in v]
        # creative look, at its intensity
        if look > 0:
            lk = apply_look(look, v)
            v = [v[i] + (lk[i] - v[i]) * look_k for i in range(3)]
        # colour wheels: lift (shadows), mids, gain (highlights)
        if wheels:
            l4 = min(max(luma(v), 0.0), 1.0)
            wsh, whi = (1 - l4) ** 2, l4 * l4
            wmid = max(1 - wsh - whi, 0.0)
            v = [((v[i] + ws[i] * 0.3 * wsh + wm[i] * 0.3 * wmid)) * (1 + whh[i] * 0.5 * whi) for i in range(3)]
        return [min(max(q, 0.0), 1.0) for q in v]
    return f


def is_plain(grade, legacy=None):
    g = grade if isinstance(grade, dict) else {}
    keys = ("temperature", "tint", "exposure", "contrast", "highlights", "shadows", "whites", "blacks", "vibrance",
            "faded", "look")
    plain = all(abs(num(g, k)) < 1e-6 for k in keys) and abs(num(g, "saturation", 100) - 100) < 1e-6
    plain = plain and not any(abs(x - 0.5) > 1e-4 for x in list(g.get("shadow_tint") or []) + list(g.get("highlight_tint") or []))
    plain = plain and not any(abs(x) > 1e-5 for k in ("wheel_shadows", "wheel_midtones", "wheel_highlights") for x in wheel_rgb(g.get(k)))
    return plain and legacy_matrix(legacy) is None


def grade_key(grade, legacy=None):
    return hashlib.md5(json.dumps([grade or {}, legacy or {}], sort_keys=True).encode()).hexdigest()[:16]


def make_lut(grade, legacy=None, n=N):
    """[r][g][b] -> rgb, as a flat list in .cube order (red fastest)."""
    f = grade_fn(grade, legacy)
    out = []
    for b in range(n):
        for gg in range(n):
            for r in range(n):
                out.append(f([r / (n - 1), gg / (n - 1), b / (n - 1)]))
    return out


def write_cube(path, grade, legacy=None, n=N):
    lut = make_lut(grade, legacy, n)
    with open(path, "w", encoding="ascii", newline="\n") as fh:
        fh.write("TITLE \"Edit Studio grade\"\nLUT_3D_SIZE %d\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n" % n)
        for v in lut:
            fh.write("%.6f %.6f %.6f\n" % tuple(v))


def lut_png(grade, legacy=None, n=N):
    """The LUT as an atlas for WebGL: n tiles side by side, one per blue step; in a tile x = red, y = green."""
    from PIL import Image
    lut = make_lut(grade, legacy, n)
    img = Image.new("RGB", (n * n, n))
    px = img.load()
    i = 0
    for b in range(n):
        for gg in range(n):
            for r in range(n):
                v = lut[i]
                px[b * n + r, gg] = tuple(int(round(min(max(x, 0.0), 1.0) * 255)) for x in v)
                i += 1
    bio = io.BytesIO()
    img.save(bio, "PNG")
    return bio.getvalue()


def vignette_params(grade):
    vg = (grade or {}).get("vignette") if isinstance(grade, dict) else None
    if not vg or abs(float(vg[0] or 0)) < 1e-4:
        return None
    amount = float(vg[0])
    mid = float(vg[1] if len(vg) > 1 and vg[1] is not None else 50) / 100
    rnd = float(vg[2] if len(vg) > 2 and vg[2] is not None else 0) / 100
    feather = float(vg[3] if len(vg) > 3 and vg[3] is not None else 50) / 100
    return amount, mid, rnd, feather


def vignette_mask(grade, W, H):
    """FilmCraft's vignette as an image to blend over the picture: multiply (darken) or screen (lighten).
    Returns (PIL image, blend mode) or None."""
    from PIL import Image
    vp = vignette_params(grade)
    if not vp:
        return None
    va, vmid, vround, vfeather = vp
    aspect = W / H
    ax = aspect ** min(max(vround, -1.0), 1.0)
    img = Image.new("L", (W, H))
    px = img.load()
    for y in range(H):
        ny = ((y + 0.5) / H - 0.5) * 2.0
        for x in range(W):
            nx = ((x + 0.5) / W - 0.5) * 2.0 * ax
            d = math.sqrt(nx * nx + ny * ny) / math.sqrt(2)
            e = min(max((d - vmid * 0.9) / (max(vfeather, 0.01) * 0.9), 0.0), 1.0)
            e2 = e * e * (3.0 - 2.0 * e)
            k = 1.0 + va * 0.2 * e2
            m = max(k, 0.0) if va < 0 else k - 1.0
            px[x, y] = int(round(min(max(m, 0.0), 1.0) * 255))
    return img, ("multiply" if va < 0 else "screen")


def presets_json():
    return [{"folder": f, "name": n, "grade": g} for f, n, g in PRESETS]
