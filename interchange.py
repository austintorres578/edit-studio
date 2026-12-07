"""Edit Studio timeline -> Final Cut Pro 7 XML (xmeml v5), the format Premiere Pro and DaVinci Resolve import.

Structure follows FilmCraft's FCP7 writer (crates/interchange/src/fcp7.rs; MIT OR Apache-2.0, see NOTICE.md):
sequence > media > video/audio > track > clipitem / transitionitem, files written once and referenced by id,
Time Remap for speed, Audio Levels (linear gain, keyframed for ducking) for volume, Basic Motion for zoom, markers.

What carries over: the main track (cuts, trims, order, speed, volume and mute, fades, transitions, J/L cuts), B-roll
(V2), music (A3/A4, with its auto-ducking as volume keyframes), zoom (scale + centre), markers. What does not (no FCP7
equivalent): colour grades (written as .cube LUTs beside the XML, to apply per clip), green screen keys, text and
captions (export them as .srt), voice clean-up. The report lists what was left out.
"""
import math
import re
from pathlib import Path
from urllib.parse import quote
from xml.sax.saxutils import escape

import grade

XML_TRANS = {  # Edit Studio transition -> (FCP7/Premiere name, category)
    "dissolve": ("Cross Dissolve", "Dissolve"), "dip": ("Dip to Black", "Dissolve"), "dipwhite": ("Dip to White", "Dissolve"),
    "wipeleft": ("Wipe", "Wipe"), "wiperight": ("Wipe", "Wipe"), "wipeup": ("Wipe", "Wipe"), "wipedown": ("Wipe", "Wipe"),
    "slideleft": ("Push", "Slide"), "slideright": ("Push", "Slide"), "circleopen": ("Iris Round", "Iris"),
    "zoomin": ("Cross Zoom", "Zoom"),
}


def timebase(fps):
    """(timebase, ntsc): 29.97 -> (30, TRUE), 30 -> (30, FALSE)."""
    nearest = round(fps)
    ntsc = abs(fps - nearest * 1000 / 1001) < 0.01 and abs(fps - nearest) > 0.001
    return nearest, ntsc


def file_url(path: Path):
    p = str(path).replace("\\", "/")
    return "file://localhost/" + quote(p, safe="/:") if re.match(r"^[A-Za-z]:/", p) else "file://localhost" + quote(p, safe="/")


class W:
    """A tiny indenting XML writer."""

    def __init__(self):
        self.out, self.stack = ['<?xml version="1.0" encoding="UTF-8"?>', "<!DOCTYPE xmeml>"], []

    def open(self, tag, **attrs):
        a = "".join(' %s="%s"' % (k, escape(str(v), {'"': "&quot;"})) for k, v in attrs.items())
        self.out.append("  " * len(self.stack) + "<%s%s>" % (tag, a))
        self.stack.append(tag)

    def close(self):
        tag = self.stack.pop()
        self.out.append("  " * len(self.stack) + "</%s>" % tag)

    def text(self, tag, v):
        if isinstance(v, bool):
            v = "TRUE" if v else "FALSE"
        self.out.append("  " * len(self.stack) + "<%s>%s</%s>" % (tag, escape(str(v)), tag))

    def empty(self, tag, **attrs):
        a = "".join(' %s="%s"' % (k, escape(str(v))) for k, v in attrs.items())
        self.out.append("  " * len(self.stack) + "<%s%s/>" % (tag, a))

    def done(self):
        return "\n".join(self.out) + "\n"


def export_fcp7(p: Path, edit, lib, out_path: Path, clip_layout, speech_regions, duck_keyframes):
    """Write the XML (and a .cube per graded clip beside it). Returns a report: {"file", "luts", "notes"}."""
    items = lib["items"]
    main = [c for c in edit.get("main") or [] if c.get("src") in items and c["out"] > c["in"]]
    if not main:
        raise ValueError("the timeline is empty: put a clip on it first")
    lay, total = clip_layout(main, items)
    first = items[main[0]["src"]]
    fps = float((edit.get("export") or {}).get("fps") or first.get("fps") or 30)
    tb, ntsc = timebase(fps)
    fr = lambda t: int(round(t * fps))
    W_, H_ = int(first.get("width") or 1920), int(first.get("height") or 1080)
    notes, luts = set(), []
    w = W()
    file_ids = {}

    def rate():
        w.open("rate")
        w.text("timebase", tb)
        w.text("ntsc", ntsc)
        w.close()

    def file_el(src):
        it = items[src]
        if src in file_ids:
            w.empty("file", id=file_ids[src])
            return
        fid = file_ids[src] = "file-%d" % (len(file_ids) + 1)
        path = (p / it["file"]).resolve()
        w.open("file", id=fid)
        w.text("name", path.name)
        w.text("pathurl", file_url(path))
        rate()
        w.text("duration", fr(it.get("duration") or 10))
        w.open("media")
        if it.get("kind") in ("video", "image"):
            w.open("video")
            w.open("samplecharacteristics")
            rate()
            w.text("width", it.get("width") or W_)
            w.text("height", it.get("height") or H_)
            w.text("anamorphic", False)
            w.text("pixelaspectratio", "square")
            w.text("fielddominance", "none")
            w.close()
            w.close()
        if it.get("has_audio"):
            w.open("audio")
            w.open("samplecharacteristics")
            w.text("depth", 16)
            w.text("samplerate", 48000)
            w.close()
            w.text("channelcount", 2)
            w.close()
        w.close()
        w.close()

    def effect(name, eid, category, etype, media):
        w.open("filter")
        w.open("effect")
        w.text("name", name)
        w.text("effectid", eid)
        w.text("effectcategory", category)
        w.text("effecttype", etype)
        w.text("mediatype", media)

    def end_effect():
        w.close()
        w.close()

    def param(pid, name, value, vmin=None, vmax=None, keys=None):
        w.open("parameter")
        w.text("parameterid", pid)
        w.text("name", name)
        if vmin is not None:
            w.text("valuemin", vmin)
            w.text("valuemax", vmax)
        w.text("value", value)
        for when, v in keys or []:
            w.open("keyframe")
            w.text("when", when)
            w.text("value", v)
            w.close()
        w.close()

    def levels(gain_db, keys=None):
        effect("Audio Levels", "audiolevels", "audiolevels", "audiolevels", "audio")
        param("level", "Level", "%.5f" % grade_gain(gain_db), 0, 3.98109, keys)
        end_effect()

    def clipitem(cid, name, src, start, end, src_in, src_out, kind, filters=None, links=(), track_index=1):
        it = items[src]
        w.open("clipitem", id=cid)
        w.text("name", name)
        w.text("enabled", True)
        w.text("duration", max(fr(it.get("duration") or 0), src_out))
        rate()
        w.text("start", start)
        w.text("end", end)
        w.text("in", src_in)
        w.text("out", src_out)
        file_el(src)
        if kind == "audio":
            w.open("sourcetrack")
            w.text("mediatype", "audio")
            w.text("trackindex", track_index)
            w.close()
        if filters:
            filters()
        for lid, lkind, ti, ci in links:
            w.open("link")
            w.text("linkclipref", lid)
            w.text("mediatype", lkind)
            w.text("trackindex", ti)
            w.text("clipindex", ci)
            w.close()
        w.close()

    def transition(start, end, align, name, category, media):
        w.open("transitionitem")
        rate()
        w.text("start", start)
        w.text("end", end)
        w.text("alignment", align)
        w.open("effect")
        w.text("name", name)
        w.text("effectid", name)
        w.text("effectcategory", category)
        w.text("effecttype", "transition")
        w.text("mediatype", media)
        w.close()
        w.close()

    # ---- the main track as cut points: a dissolve's overlap becomes a centred transition at the cut, using the
    # clips' own frames either side as its handles
    rows = []
    for L in lay:
        c, sp = L["c"], L["speed"]
        rows.append({"L": L, "start": L["start"], "end": L["end"], "in": c["in"], "out": c["out"], "sp": sp})
    for k in range(1, len(rows)):
        tr = lay[k]["trans"]
        if tr and XML_TRANS.get(tr["type"]) and tr["type"] not in ("dip", "dipwhite"):
            d = tr["dur"]
            cut = rows[k]["start"] + d / 2
            rows[k - 1]["end"] = cut
            rows[k - 1]["out"] -= (d / 2) * rows[k - 1]["sp"]
            rows[k]["start"] = cut
            rows[k]["in"] += (d / 2) * rows[k]["sp"]
    for r in rows:
        r["s"], r["e"] = fr(r["start"]), fr(r["end"])
        r["fin"] = fr(r["in"])
        r["fout"] = r["fin"] + (r["e"] - r["s"]) if abs(r["sp"] - 1) < 1e-6 else fr(r["out"])

    w.open("xmeml", version="5")
    w.open("sequence", id="sequence-1")
    w.text("name", p.name)
    w.text("duration", fr(total))
    rate()
    w.open("timecode")
    rate()
    w.text("string", "00:00:00:00")
    w.text("frame", 0)
    w.text("displayformat", "NDF")
    w.close()
    w.open("media")

    # ---------------- video ----------------
    w.open("video")
    w.open("format")
    w.open("samplecharacteristics")
    rate()
    w.text("width", W_)
    w.text("height", H_)
    w.text("anamorphic", False)
    w.text("pixelaspectratio", "square")
    w.text("fielddominance", "none")
    w.close()
    w.close()
    w.open("track")
    for k, r in enumerate(rows):
        L, c = r["L"], r["L"]["c"]
        it = items[c["src"]]
        tr = L["trans"]
        if tr and XML_TRANS.get(tr["type"]):
            name, cat = XML_TRANS[tr["type"]]
            half = fr(tr["dur"] / 2)
            transition(r["s"] - half, r["s"] + half, "center", name, cat, "video")
        elif float(c.get("fadeIn") or 0) > 0:
            transition(r["s"], r["s"] + fr(float(c["fadeIn"])), "start-black", "Cross Dissolve", "Dissolve", "video")

        def vfilters(c=c, r=r, it=it):
            if abs(r["sp"] - 1) > 1e-6:
                effect("Time Remap", "timeremap", "motion", "motion", "video")
                param("variablespeed", "variablespeed", "0")
                param("speed", "speed", "%g" % (r["sp"] * 100))
                param("reverse", "reverse", False)
                param("frameblending", "frameblending", False)
                end_effect()
            z = c.get("zoom")
            if isinstance(z, dict) and (float(z.get("from") or 1) != 1 or float(z.get("to") or 1) != 1):
                z0, z1 = float(z.get("from") or 1), float(z.get("to") or 1)
                x, y = float(z.get("x", 0.5) if z.get("x") is not None else 0.5), float(z.get("y", 0.5) if z.get("y") is not None else 0.5)
                # scaling about the focus point = scaling about the centre, then moving the centre
                ctr = lambda s: ((0.5 - x) * (s - 1), (0.5 - y) * (s - 1))
                effect("Basic Motion", "basic", "motion", "motion", "video")
                keys = [] if z0 == z1 else [(r["fin"], "%g" % (z0 * 100)), (r["fout"], "%g" % (z1 * 100))]
                param("scale", "Scale", "%g" % (z0 * 100), 0, 1000, keys)
                w.open("parameter")
                w.text("parameterid", "center")
                w.text("name", "Center")
                cx, cy = ctr(z0)
                w.open("value")
                w.text("horiz", "%.5f" % cx)
                w.text("vert", "%.5f" % cy)
                w.close()
                if z0 != z1:
                    for when, s in ((r["fin"], z0), (r["fout"], z1)):
                        kx, ky = ctr(s)
                        w.open("keyframe")
                        w.text("when", when)
                        w.open("value")
                        w.text("horiz", "%.5f" % kx)
                        w.text("vert", "%.5f" % ky)
                        w.close()
                        w.close()
                w.close()
                end_effect()
        links = [("clipitem-a%d-1" % (k + 1), "audio", 1, k + 1), ("clipitem-a%d-2" % (k + 1), "audio", 2, k + 1)] if it.get("has_audio") else []
        clipitem("clipitem-v%d" % (k + 1), it["name"], c["src"], r["s"], r["e"], r["fin"], r["fout"], "video", vfilters, links)
        nxt = lay[k + 1] if k + 1 < len(lay) else None
        if not (nxt and nxt["trans"]) and float(c.get("fadeOut") or 0) > 0:
            transition(r["e"] - fr(float(c["fadeOut"])), r["e"], "end-black", "Cross Dissolve", "Dissolve", "video")
        if keyed(c):
            notes.add("Green screen keys are not in the XML: key those clips again (Premiere: Ultra Key; Resolve: 3D Keyer).")
        if not grade.is_plain(c.get("grade"), c.get("color")):
            lut = out_path.with_name("%s-clip%02d-grade.cube" % (out_path.stem, k + 1))
            grade.write_cube(lut, c.get("grade"), c.get("color"))
            luts.append(lut.name)
            notes.add("Colour grades are written as .cube LUTs next to the XML (one per graded clip, numbered by its place "
                      "on the timeline): Premiere, Lumetri Color > Creative > Look > Browse; Resolve, right-click the clip > LUT.")
            if (c.get("grade") or {}).get("vignette"):
                notes.add("Vignettes are not in the LUTs: add one in Lumetri (Vignette) or Resolve (Window).")
    w.text("enabled", True)
    w.text("locked", False)
    w.close()
    # B-roll on V2
    broll = [b for b in edit.get("broll") or [] if b.get("src") in items and b["out"] > b["in"] and b.get("at", 0) < total]
    if broll:
        w.open("track")
        for j, b in enumerate(broll):
            it = items[b["src"]]
            dur = min(b["out"] - b["in"], total - b["at"])
            s0 = fr(b["at"])
            i0 = fr(b["in"]) if it.get("kind") != "image" else 0
            clipitem("clipitem-b%d" % (j + 1), it["name"], b["src"], s0, s0 + fr(dur), i0, i0 + fr(dur), "video")
        w.text("enabled", True)
        w.text("locked", False)
        w.close()
    w.close()  # video

    # ---------------- audio ----------------
    w.open("audio")
    w.open("format")
    w.open("samplecharacteristics")
    w.text("depth", 16)
    w.text("samplerate", 48000)
    w.close()
    w.close()
    # the main clips' sound, left and right on A1 and A2, moved by J/L cuts
    for ch in (1, 2):
        w.open("track")
        for k, r in enumerate(rows):
            L, c = r["L"], r["L"]["c"]
            it = items[c["src"]]
            if not it.get("has_audio"):
                continue
            nxt = lay[k + 1] if k + 1 < len(lay) else None
            a0, a1 = -L["split"], -(nxt["split"] if nxt else 0.0)
            s, e = r["s"] + fr(a0), r["e"] + fr(a1)
            ai = r["fin"] + int(round(a0 * fps * r["sp"]))
            ao = r["fout"] + int(round(a1 * fps * r["sp"]))
            if L["trans"] and XML_TRANS.get(L["trans"]["type"]):
                half = fr(L["trans"]["dur"] / 2)
                transition(r["s"] - half, r["s"] + half, "center", "Cross Fade (+3dB)", "Crossfade", "audio")
            gain_db = -300.0 if c.get("mute") else float(c.get("volume") or 0)
            vfilt = (lambda g=gain_db: levels(g)) if gain_db else None
            clipitem("clipitem-a%d-%d" % (k + 1, ch), it["name"], c["src"], s, e, ai, ao, "audio", vfilt,
                     [("clipitem-v%d" % (k + 1), "video", 1, k + 1)], track_index=ch)
            if c.get("clean"):
                notes.add("Voice clean-up is not in the XML: use Premiere's Essential Sound (Dialogue) or Resolve's Voice Isolation.")
            if isinstance(c.get("presenter"), dict) and c["presenter"].get("on") is not False:
                notes.add("The presenter in the corner is not in the XML: put its video on a top track there and key out the green (Ultra Key / 3D Keyer).")
            v = c.get("voice")
            if isinstance(v, dict) and v.get("on") is not False and items.get(v.get("src")):
                notes.add("Re-recorded voice takes are not in the XML: those clips carry their original sound. The takes are "
                          "the 'Voice -' WAV files in the project's source folder, to lay over them by hand.")
        w.text("enabled", True)
        w.text("locked", False)
        w.close()
    # music on A3 and A4, its ducking as volume keyframes
    music = [m for m in edit.get("music") or [] if m.get("src") in items and m["out"] > m["in"] and m.get("at", 0) < total]
    speech = speech_regions(p, lay, items) if any((m.get("duck") or {}).get("on") for m in music) else []
    for ch in (1, 2):
        if not music:
            break
        w.open("track")
        for j, m in enumerate(music):
            it = items[m["src"]]
            dur = min(m["out"] - m["in"], total - m["at"])
            s0, i0 = fr(m["at"]), fr(m["in"])
            g = float(m.get("gain", -18))
            keys = None
            d = m.get("duck") or {}
            if d.get("on") and speech:
                keys = [(i0 + fr(t - m["at"]), "%.5f" % grade_gain(g + v))
                        for t, v in duck_keyframes(speech, m["at"], m["at"] + dur, float(d.get("amount") or 12), float(d.get("fade") or 0.4))]
            clipitem("clipitem-m%d-%d" % (j + 1, ch), it["name"], m["src"], s0, s0 + fr(dur), i0, i0 + fr(dur), "audio",
                     (lambda g=g, keys=keys: levels(g, keys)), track_index=ch)
        w.text("enabled", True)
        w.text("locked", False)
        w.close()
    w.close()  # audio
    w.close()  # media
    # template B-roll (placeholders for footage still to source) become markers spanning their time
    tpl = [{"t": b.get("at", 0), "end": b.get("at", 0) + b.get("out", 0) - b.get("in", 0),
            "label": ("Set to source" if b.get("set") else "B-roll to source" + (" (%s)" % b["kind"] if b.get("kind") else "")) +
                     ": " + (b.get("text") or "").strip()}
           for b in edit.get("broll") or [] if b.get("template") and b.get("src") not in items and b.get("at", 0) < total]
    if tpl:
        notes.add("%d B-roll placeholder%s became marker%s named “B-roll to source: …” spanning where the footage goes: put it "
                  "on V2 there." % (len(tpl), "" if len(tpl) == 1 else "s", "" if len(tpl) == 1 else "s"))
    for mk in sorted((edit.get("markers") or []) + tpl, key=lambda x: x.get("t", 0)):
        w.open("marker")
        w.text("comment", mk["label"] if mk in tpl else (mk.get("note") or ""))  # his note on the marker
        w.text("name", mk.get("label") or "Marker")
        w.text("in", fr(mk.get("t", 0)))
        w.text("out", fr(min(mk["end"], total)) if mk.get("end") else -1)
        w.close()
    w.close()  # sequence
    w.close()  # xmeml
    if edit.get("text"):
        notes.add("Text and captions are not in the XML: use Export captions (.srt) for the captions, and re-type titles.")
    out_path.write_text(w.done(), encoding="utf-8")
    return {"file": "exports/" + out_path.name, "luts": luts, "notes": sorted(notes), "clips": len(rows),
            "duration": round(total, 3)}


def keyed(c):
    return isinstance(c.get("key"), dict) and c["key"].get("on")


def grade_gain(db):
    return 0.0 if db <= -287 else min(3.98109, 10 ** (db / 20))
