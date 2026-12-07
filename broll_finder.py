#!/usr/bin/env python3
"""broll_finder.py: finds B-roll for an Edit Studio project, for Claude's "Find B-roll" (CLAUDE.md, Find B-roll).

Sources, in the order to try them:
  library  Alex's own Library (<projects>/_library, his tags), already his to use
  stock    free licensed stock video: Pexels and Pixabay (keys in ~/.edit-studio/keys.json or PEXELS_API_KEY /
           PIXABAY_API_KEY; without a key that source is skipped)
  youtube  YouTube uploads by official publisher / platform channels and the press channels that host their trailers
           (CHANNELS below, plus <projects>/_broll/channels.json); other uploaders are left out unless --any
  free     freely licensed photos and clips, no key needed: Wikimedia Commons (photos and video) and Openverse (photos
           from Flickr and other Creative Commons sites). Only licences that allow use in a monetised video and
           editing (CC0, public domain, CC BY, CC BY-SA); most need a credit line, given as "credit"
  creators other people's YouTube videos (creators, reviewers, gameplay channels: everyone the youtube source leaves
           out). Each result carries "on_screen" (the credit the app draws bottom left while the clip is on screen) and
           "credit" (the line for the description). A credit is not permission: use a few seconds, muted

Commands (each prints JSON):
  library "<query>"                       best matches in the Library (file, kind, duration, tags, score)
  stock "<query>" [--n 4]                 stock clips (id, url, page, by, duration, licence, preview)
  youtube "<query>" [--n 6] [--any]       videos (url, title, channel, kind: official/press/other, duration)
  creators "<query>" [--n 6]              other creators' videos (url, title, channel, channel_url, duration,
                                          on_screen, credit, credit_required)
  free "<query>" [--n 6] [--kind photo|video|any]
                                          Commons + Openverse results (from, kind, url, page, title, by, licence,
                                          credit, width, height, preview)
  peek <url>                              a low-res copy and a contact sheet (a frame every --every s, timestamps
                                          on each) to choose the moment from; for a photo, a small copy to look at
  fetch <url> --start S --len L --out F   just that stretch, no sound, at most 720p, H.264 -> F. A photo becomes an
                                          L-second clip with a slow push in (--move in|out|left|right|none)
  keys [--pexels K] [--pixabay K]         show which stock keys are set (or save them)
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, urllib.parse, urllib.request
from pathlib import Path

PROJECTS = Path(os.environ.get("EDIT_STUDIO_PROJECTS") or Path.home() / "Videos" / "Edit Studio Projects")
CACHE = PROJECTS / "_broll" / "cache"
KEYS = Path.home() / ".edit-studio" / "keys.json"
NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0

# channel name (as YouTube shows it, any case) -> kind. official = the publisher / platform itself; press = outlets that
# host official trailers. A channel counts only when YouTube marks it verified too. Fan re-uploads (even verified
# ones, e.g. "Nintendo Unity") are not here on purpose. Alex can add his own in <projects>/_broll/channels.json:
# {"channels": {"Channel Name": "official"}}
CHANNELS = {n.lower(): k for k, names in {
    "official": ["Nintendo of America", "Nintendo UK", "Nintendo", "Nintendo Australia", "Nintendo Europe", "PlayStation",
                 "PlayStation Europe", "Xbox", "Steam", "Valve", "Capcom USA", "CAPCOM", "Ubisoft", "Ubisoft North America",
                 "Bandai Namco Entertainment America", "BANDAI NAMCO Entertainment", "Square Enix", "SQUARE ENIX", "SEGA",
                 "Rockstar Games", "Bethesda Softworks", "Electronic Arts", "EA SPORTS", "Activision", "Call of Duty",
                 "Blizzard Entertainment", "Warner Bros. Games", "2K", "Konami", "KONAMI", "Atlus West", "Devolver Digital",
                 "Riot Games", "Epic Games", "Fortnite", "Minecraft", "Microsoft", "Meta Quest", "Valve Corporation",
                 "AMD", "NVIDIA GeForce", "Intel", "Apple", "Google", "Samsung"],
    "press": ["IGN", "GameSpot", "thegameawards", "The Game Awards", "Game Informer", "Digital Foundry", "Polygon",
              "Eurogamer", "GamesRadar+", "PC Gamer"],
}.items() for n in names}
OFFICIAL_WORDS = re.compile(r"\b(official|trailer|announcement|reveal|gameplay|launch|direct|showcase|overview)\b", re.I)


def out(x):
    print(json.dumps(x, indent=1, ensure_ascii=False))


def keys():
    k = {}
    try:
        k = json.loads(KEYS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    k.setdefault("pexels", os.environ.get("PEXELS_API_KEY") or "")
    k.setdefault("pixabay", os.environ.get("PIXABAY_API_KEY") or "")
    return k


def channels():
    ch = dict(CHANNELS)
    try:
        extra = json.loads((PROJECTS / "_broll" / "channels.json").read_text(encoding="utf-8"))
        for name, kind in (extra.get("channels") or {}).items():
            ch[str(name).lower()] = kind if kind in ("official", "press") else "official"
    except (OSError, ValueError):
        pass
    return ch


# Wikimedia asks API clients for a descriptive User-Agent (meta.wikimedia.org/wiki/User-Agent_policy)
UA = "EditStudio-BrollFinder/1.1 (local video editor; Python urllib)"


def get_json(url, headers=None):
    req = urllib.request.Request(url, headers=dict({"User-Agent": UA}, **(headers or {})))
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f)


def words(s):
    return [w for w in re.findall(r"[a-z0-9]+", s.lower()) if len(w) > 1]


# ---------- library ----------
def cmd_library(q):
    idx = json.loads((PROJECTS / "_library" / "index.json").read_text(encoding="utf-8")).get("files", {})
    qw = set(words(q))
    rows = []
    for rel, m in idx.items():
        hay_tags = set(w for t in m.get("tags") or [] for w in words(t))
        hay_name = set(words(Path(rel).stem))
        score = 2 * len(qw & hay_tags) + len(qw & hay_name)
        if score:
            rows.append({"file": rel, "kind": m.get("kind"), "duration": m.get("duration"), "tags": m.get("tags") or [],
                         "score": score})
    rows.sort(key=lambda r: -r["score"])
    out({"source": "library", "query": q, "results": rows[:8],
         "use": "app open: POST /api/asset-use {file}; app closed: studio_server.py --import <project> <full path>"})


# ---------- stock ----------
def cmd_stock(q, n):
    k, res, notes = keys(), [], []
    if k.get("pexels"):
        try:
            d = get_json("https://api.pexels.com/videos/search?" + urllib.parse.urlencode({"query": q, "per_page": n, "orientation": "landscape"}),
                         {"Authorization": k["pexels"]})
            for v in d.get("videos", []):
                files = sorted((f for f in v.get("video_files", []) if (f.get("height") or 0) <= 1080 and f.get("link")),
                               key=lambda f: -(f.get("height") or 0))
                if files:
                    res.append({"from": "pexels", "id": v["id"], "url": files[0]["link"], "page": v.get("url"),
                                "by": (v.get("user") or {}).get("name"), "duration": v.get("duration"),
                                "width": files[0].get("width"), "height": files[0].get("height"), "preview": v.get("image"),
                                "licence": "Pexels License (free to use, no attribution needed)"})
        except Exception as e:
            notes.append("Pexels: %s" % e)
    else:
        notes.append("no Pexels key (Pexels has paused new keys; an old one can be pasted in the Find B-roll window)")
    if k.get("pixabay"):
        try:
            d = get_json("https://pixabay.com/api/videos/?" + urllib.parse.urlencode({"key": k["pixabay"], "q": q, "per_page": max(3, n)}))
            for h in d.get("hits", [])[:n]:
                v = (h.get("videos") or {})
                f = v.get("large") if (v.get("large") or {}).get("url") else v.get("medium")
                if f and f.get("url"):
                    res.append({"from": "pixabay", "id": h["id"], "url": f["url"], "page": h.get("pageURL"), "by": h.get("user"),
                                "duration": h.get("duration"), "width": f.get("width"), "height": f.get("height"),
                                "preview": f.get("thumbnail"), "licence": "Pixabay Content License (free to use, no attribution needed)"})
        except Exception as e:
            notes.append("Pixabay: %s" % e)
    else:
        notes.append("no Pixabay key (free at pixabay.com/api/docs; the Find B-roll window saves it). "
                     "The free source (Wikimedia Commons, Openverse) needs no key")
    out({"source": "stock", "query": q, "results": res, "notes": notes})


# ---------- free: Wikimedia Commons and Openverse ----------
# Only licences that allow a monetised video and editing it. NC (non-commercial), ND (no derivatives) and GFDL-only
# files are left out; CC BY and CC BY-SA need a credit line (author, licence, where from).
OK_LICENCE = re.compile(r"^(cc0|cc[- ]zero|public domain|pd\b|pdm|no restrictions|cc[- ]by(-sa)?( \d(\.\d)?)?( \w+)?$)", re.I)
BAD_LICENCE = re.compile(r"\b(nc|nd|non-?commercial|no ?deriv|gfdl|fair use)\b", re.I)
IMAGE_EXT = re.compile(r"\.(jpe?g|png|webp|gif|tiff?|bmp)(\?|$)", re.I)


def plain(html):
    """Commons' HTML fields (artist, description) as plain text."""
    t = re.sub(r"<[^>]+>", "", html or "")
    t = re.sub(r"&nbsp;|&#160;", " ", t)
    t = t.replace("&amp;", "&").replace("&quot;", '"').replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">")
    return re.sub(r"\s+", " ", t).strip()


def licence_ok(name):
    name = (name or "").strip()
    return bool(name) and bool(OK_LICENCE.match(name)) and not BAD_LICENCE.search(name)


def needs_credit(name):
    return not re.match(r"^(cc0|cc[- ]zero|public domain|pd\b|pdm|no restrictions)", name or "", re.I)


def credit_line(title, by, licence, where):
    who = (" by " + by) if by and by.lower() not in ("unknown", "unknown author", "anonymous") else ""
    return "“%s”%s, %s, via %s" % (title, who, licence, where)


def commons(q, n, kind):
    res, notes = [], []
    wants = [("photo", "filetype:bitmap", n)] if kind == "photo" else [("video", "filetype:video", n)] if kind == "video" \
        else [("photo", "filetype:bitmap", n), ("video", "filetype:video", max(2, n // 2))]
    for k, ft, want in wants:
        params = {"action": "query", "format": "json", "formatversion": 2, "generator": "search",
                  "gsrsearch": "%s %s" % (q, ft), "gsrnamespace": 6, "gsrlimit": want * 3,
                  "prop": "imageinfo", "iiprop": "url|size|mime|extmetadata", "iiurlwidth": 1920,
                  "iiextmetadatafilter": "Artist|LicenseShortName|LicenseUrl|ObjectName|ImageDescription"}
        try:
            d = get_json("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(params))
        except Exception as e:
            notes.append("Wikimedia Commons: %s" % e)
            continue
        pages = sorted((d.get("query") or {}).get("pages") or [], key=lambda p: p.get("index", 0))
        got = 0
        for p in pages:
            ii = (p.get("imageinfo") or [{}])[0]
            md = ii.get("extmetadata") or {}
            lic = plain((md.get("LicenseShortName") or {}).get("value"))
            if not licence_ok(lic):
                continue
            w, h = ii.get("width") or 0, ii.get("height") or 0
            if k == "photo" and (w < 800 or h < 450):
                continue
            title = plain((md.get("ObjectName") or {}).get("value")) or re.sub(r"^File:|\.\w+$", "", p.get("title", ""))
            by = plain((md.get("Artist") or {}).get("value"))[:120]
            res.append({"from": "wikimedia", "kind": k, "url": ii.get("thumburl") if k == "photo" and ii.get("thumburl") else ii.get("url"),
                        "original": ii.get("url"), "page": ii.get("descriptionurl"), "title": title, "by": by,
                        "licence": lic, "licence_url": (md.get("LicenseUrl") or {}).get("value"),
                        "credit": credit_line(title, by, lic, "Wikimedia Commons"), "credit_required": needs_credit(lic),
                        "width": w, "height": h, "landscape": w >= h,
                        "about": plain((md.get("ImageDescription") or {}).get("value"))[:200]})
            got += 1
            if got >= want:
                break
    return res, notes


OPENVERSE_LIC = {"cc0": "CC0", "pdm": "Public domain", "by": "CC BY", "by-sa": "CC BY-SA"}


def openverse(q, n):
    res, notes = [], []
    params = {"q": q, "license_type": "commercial,modification", "page_size": min(40, n * 3), "mature": "false"}
    try:
        d = get_json("https://api.openverse.org/v1/images/?" + urllib.parse.urlencode(params))
    except Exception as e:
        return [], ["Openverse: %s" % e]
    for r in d.get("results") or []:
        lic = OPENVERSE_LIC.get((r.get("license") or "").lower())
        if not lic or (r.get("source") or "") == "wikimedia":        # Commons is searched directly
            continue
        if r.get("license_version") and lic.startswith("CC BY"):
            lic += " " + r["license_version"]
        w, h = r.get("width") or 0, r.get("height") or 0
        if (w and w < 800) or (h and h < 450):
            continue
        title, by = (r.get("title") or "Untitled").strip(), (r.get("creator") or "").strip()
        where = (r.get("source") or r.get("provider") or "Openverse").replace("_", " ").title()
        res.append({"from": "openverse", "kind": "photo", "url": r.get("url"), "page": r.get("foreign_landing_url"),
                    "title": title, "by": by, "licence": lic, "licence_url": r.get("license_url"),
                    "credit": credit_line(title, by, lic, where + " (found with Openverse)"), "credit_required": needs_credit(lic),
                    "width": w, "height": h, "landscape": (w >= h) if w and h else None, "preview": r.get("thumbnail"),
                    "site": where})
        if len(res) >= n:
            break
    return res, notes


def cmd_free(q, n, kind):
    res, notes = commons(q, n, kind)
    if kind != "video":
        more, n2 = openverse(q, n)
        res += more
        notes += n2
    seen, uniq = set(), []
    for r in res:                                               # the same file can come back from two searches
        k = r.get("page") or r.get("url")
        if k not in seen:
            seen.add(k)
            uniq.append(r)
    res = uniq
    # landscape first (16:9 video), then bigger first
    res.sort(key=lambda r: (r.get("landscape") is False, -((r.get("width") or 0) * (r.get("height") or 0))))
    out({"source": "free", "query": q, "results": res,
         "notes": notes + ["licences here allow a monetised video and editing; put 'credit' in found.credit (CC BY / BY-SA "
                           "need it in the video description); a photo becomes a clip with a slow move: fetch <url> --len L --out F.mp4"]})


# ---------- youtube ----------
def ytdlp(*args):
    return subprocess.run([sys.executable, "-m", "yt_dlp", "--no-warnings", *args], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", creationflags=NO_WINDOW)


def cmd_youtube(q, n, any_):
    r = ytdlp("--flat-playlist", "-J", "ytsearch%d:%s" % (max(n * 3, 12), q))
    if r.returncode:
        return out({"source": "youtube", "query": q, "results": [], "notes": [r.stderr.strip()[-400:]]})
    ch = channels()
    res, skipped = [], 0
    for e in json.loads(r.stdout).get("entries") or []:
        if e.get("live_status") in ("is_live", "is_upcoming") or not e.get("duration") or e["duration"] > 1800:
            continue
        kind = ch.get(str(e.get("channel") or "").lower()) if e.get("channel_is_verified") else None
        kind = kind or "other"
        if kind == "other" and not any_:
            skipped += 1
            continue
        res.append({"from": "youtube", "url": "https://www.youtube.com/watch?v=" + e["id"], "title": e.get("title"),
                    "channel": e.get("channel"), "channel_id": e.get("channel_id"), "kind": kind,
                    "verified": bool(e.get("channel_is_verified")), "duration": e.get("duration"),
                    "official_words": bool(OFFICIAL_WORDS.search(e.get("title") or ""))})
        if len(res) >= n:
            break
    out({"source": "youtube", "query": q, "results": res,
         "notes": (["%d by other uploaders left out (fan re-uploads, other creators); --any shows them" % skipped] if skipped else []) +
                  ["use a few seconds, muted; official/press trailers only; say the source in the reply"]})


# ---------- creators: other people's YouTube videos, credited on screen ----------
def creator_credit(e):
    """The on-screen credit (short, bottom left) and the description line for one search result."""
    handle = str(e.get("uploader_id") or "").strip()
    name = (e.get("channel") or e.get("uploader") or "").strip() or (handle if handle.startswith("@") else "")
    url = "https://www.youtube.com/watch?v=" + e["id"]
    if not name:
        return "Footage: YouTube", "“%s”, YouTube: %s" % ((e.get("title") or "Untitled").strip(), url)
    return "Footage: " + name, "“%s” by %s, YouTube: %s" % ((e.get("title") or "Untitled").strip(), name, url)


def fill_channels(entries):
    """YouTube's search page sometimes leaves the channel off: ask for it per video (one yt-dlp run for all of them)."""
    need = [e for e in entries if not (e.get("channel") or e.get("uploader"))]
    if not need:
        return
    r = ytdlp("--skip-download", "--print", "%(id)s\t%(channel)s\t%(uploader_id)s\t%(channel_url)s\t%(channel_is_verified)s",
              *["https://www.youtube.com/watch?v=" + e["id"] for e in need])
    got = {}
    for line in (r.stdout or "").splitlines():
        p = line.split("\t")
        if len(p) == 5:
            got[p[0]] = [None if v in ("NA", "None", "") else v for v in p[1:]]
    for e in need:
        c, h, u, v = got.get(e["id"], [None] * 4)
        e.update({"channel": c, "uploader_id": h, "channel_url": u, "channel_is_verified": v == "True"})


def cmd_creators(q, n):
    r = ytdlp("--flat-playlist", "-J", "ytsearch%d:%s" % (max(n * 3, 12), q))
    if r.returncode:
        return out({"source": "creators", "query": q, "results": [], "notes": [r.stderr.strip()[-400:]]})
    ch = channels()
    res, official = [], 0
    ents = [e for e in json.loads(r.stdout).get("entries") or []
            if e.get("id") and e.get("live_status") not in ("is_live", "is_upcoming") and e.get("duration") and e["duration"] <= 3600]
    fill_channels(ents[:n * 2])
    for e in ents:
        if not (e.get("channel") or e.get("uploader")):              # no name to credit: leave it out
            continue
        if e.get("channel_is_verified") and ch.get(str(e.get("channel") or "").lower()):
            official += 1                                       # the youtube source has these
            continue
        on_screen, credit = creator_credit(e)
        res.append({"from": "creator", "url": "https://www.youtube.com/watch?v=" + e["id"], "title": e.get("title"),
                    "channel": e.get("channel") or e.get("uploader"), "channel_id": e.get("channel_id"),
                    "channel_url": e.get("channel_url") or e.get("uploader_url"), "by": e.get("channel") or e.get("uploader"),
                    "verified": bool(e.get("channel_is_verified")), "duration": e.get("duration"),
                    "licence": "Creator's video (YouTube), used short and muted, credited on screen",
                    "on_screen": on_screen, "credit": credit, "credit_required": True})
        if len(res) >= n:
            break
    out({"source": "creators", "query": q, "results": res,
         "notes": (["%d from official / press channels left out (the youtube source has them)" % official] if official else []) +
                  ["someone else's footage: a few seconds, muted, never the point of their video (a reaction, a punchline, "
                   "their face-cam); copy on_screen, credit and credit_required into found. The credit is a courtesy, not a "
                   "licence: Content ID can still claim it"]})


# ---------- peek / fetch ----------
def ffmpeg(*args):
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", *args], capture_output=True, text=True, encoding="utf-8",
                       errors="replace", creationflags=NO_WINDOW)
    if r.returncode:
        raise SystemExit("ffmpeg: " + r.stderr.strip()[-400:])


def is_yt(url):
    return bool(re.search(r"(youtube\.com|youtu\.be)/", url))


def slug(url):
    """A cache name: readable bits of the path plus a hash of the whole link (links can share their endings, e.g.
    Commons thumbnails all end in the same tracking parameters)."""
    path = urllib.parse.urlparse(url).path
    name = re.sub(r"[^A-Za-z0-9]+", "-", path)[-40:].strip("-")
    return (name + "-" if name else "") + hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]


def low_copy(url):
    """A small whole copy to look at (cached)."""
    CACHE.mkdir(parents=True, exist_ok=True)
    f = CACHE / (slug(url) + ".mp4")
    if f.is_file():
        return f
    if is_yt(url):
        r = ytdlp("-f", "bv*[height<=360][ext=mp4]/bv*[height<=360]/worst", "--max-filesize", "200M", "-o", str(f.with_suffix(".%(ext)s")), url)
        got = next(iter(CACHE.glob(f.stem + ".*")), None)
        if r.returncode or not got:
            raise SystemExit("yt-dlp: " + r.stderr.strip()[-400:])
        if got.suffix != ".mp4":
            ffmpeg("-i", str(got), "-an", "-vf", "scale=-2:360", "-c:v", "libx264", "-crf", "28", str(f))
            got.unlink()
    else:
        tmp = f.with_suffix(".src")
        download(url, tmp)
        ffmpeg("-i", str(tmp), "-an", "-vf", "scale=-2:360", "-c:v", "libx264", "-crf", "28", str(f))
        tmp.unlink()
    return f


def probe_size(f):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=format_name",
                        "-of", "json", str(f)], capture_output=True, text=True, creationflags=NO_WINDOW)
    try:
        d = json.loads(r.stdout or "{}")
    except ValueError:
        d = {}
    s = (d.get("streams") or [{}])[0]
    return s.get("width") or 0, s.get("height") or 0, (d.get("format") or {}).get("format_name") or ""


def is_photo_file(f):
    fmt = probe_size(f)[2]
    return fmt == "image2" or fmt.endswith("_pipe")


def is_photo_url(url):
    return bool(IMAGE_EXT.search(urllib.parse.urlparse(url).path)) or "upload.wikimedia.org" in url and "/thumb/" in url


def photo_clip(src, length, dest, move):
    """A photo as an L-second 720p30 clip with a slow move. Wide photos fill the frame; tall or square ones sit on a
    blurred copy of themselves instead of being cropped to a sliver."""
    w, h, _ = probe_size(src)
    frames = max(2, int(round(length * 30)))
    D = frames - 1
    big = "3840:2160"
    if w and h and w / h >= 1.4:                                # up to ~20% cropped off top and bottom
        base = "[0:v]scale=%s:force_original_aspect_ratio=increase,crop=3840:2160,setsar=1[b]" % big
    else:
        base = ("[0:v]scale=%s:force_original_aspect_ratio=increase,crop=3840:2160,boxblur=40:4,eq=brightness=-0.08[bg];"
                "[0:v]scale=%s:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[b]" % (big, big))
    cx, cy = "(iw-iw/zoom)/2", "(ih-ih/zoom)/2"
    z, x, y = {"in": ("1+0.10*on/%d" % D, cx, cy), "out": ("1.10-0.10*on/%d" % D, cx, cy),
               "left": ("1.10", "(iw-iw/zoom)*(1-on/%d)" % D, cy), "right": ("1.10", "(iw-iw/zoom)*on/%d" % D, cy),
               "none": ("1", "0", "0")}.get(move, ("1+0.10*on/%d" % D, cx, cy))
    graph = base + ";[b]zoompan=z='%s':x='%s':y='%s':d=%d:s=1280x720:fps=30,format=yuv420p[v]" % (z, x, y, frames)
    ffmpeg("-i", str(src), "-filter_complex", graph, "-map", "[v]", "-frames:v", str(frames), "-c:v", "libx264", "-crf", "18",
           "-preset", "medium", "-movflags", "+faststart", str(dest))


def duration(f):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)],
                       capture_output=True, text=True, creationflags=NO_WINDOW)
    return float(r.stdout.strip() or 0)


def cmd_peek(url, every):
    if not is_yt(url) and is_photo_url(url):
        CACHE.mkdir(parents=True, exist_ok=True)
        src, small = CACHE / (slug(url) + ".photo"), CACHE / (slug(url) + ".peek.jpg")
        if not small.is_file():
            download(url, src)
            ffmpeg("-i", str(src), "-vf", "scale='min(960,iw)':-2", "-frames:v", "1", str(small))
            w, h, _ = probe_size(src)
            src.unlink()
        else:
            w, h, _ = probe_size(small)
        return out({"url": url, "photo": str(small), "width": w, "height": h,
                    "note": "a photo: look at it; fetch makes it a clip with a slow move (--move in|out|left|right|none)"})
    f = low_copy(url)
    d = duration(f)
    every = every or max(1.0, round(d / 40, 1))
    sheet = f.with_suffix(".sheet.jpg")
    cols = 6
    rows = max(1, min(10, -(-(int(d / every) + (0 if d % every < 0.05 else 1)) // cols)))
    ffmpeg("-i", str(f), "-vf", "fps=1/%g,scale=320:-2,drawtext=text='%%{pts\\:hms}':x=6:y=6:fontsize=20:fontcolor=yellow:box=1:boxcolor=black@0.7,"
           "tile=%dx%d" % (every, cols, rows), "-frames:v", "1", str(sheet))
    out({"url": url, "duration": round(d, 2), "every": every, "sheet": str(sheet), "copy": str(f),
         "note": "frame k (from 0, left to right, top to bottom) is at k * every seconds; the timestamp is on it"})


def cmd_fetch(url, start, length, dest, move="in"):
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as td:
        if not is_yt(url):
            src = Path(td) / "src"
            download(url, src)
            if is_photo_file(src):
                photo_clip(src, length, dest, move)
                return out({"file": str(dest), "duration": round(duration(dest), 2), "from": url, "photo": True, "move": move,
                            "len": length, "import": "app open: curl -s -X POST \"http://localhost:4290/api/import?name=<name>\" --data-binary @<file>"})
        if is_yt(url):
            r = ytdlp("-f", "bv*[height<=720][ext=mp4]/bv*[height<=720]/bv*", "--download-sections",
                      "*%.2f-%.2f" % (start, start + length), "--force-keyframes-at-cuts", "-o", td + "/part.%(ext)s", url)
            src = next(iter(Path(td).glob("part.*")), None)
            if r.returncode or not src:
                raise SystemExit("yt-dlp: " + r.stderr.strip()[-400:])
            pre = []
        else:
            pre = ["-ss", "%.3f" % start]                        # src was downloaded above
        ffmpeg(*pre, "-i", str(src), "-t", "%.3f" % length, "-an", "-vf", "scale=-2:'min(720,ih)',fps=30,format=yuv420p",
               "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-movflags", "+faststart", str(dest))
    out({"file": str(dest), "duration": round(duration(dest), 2), "from": url, "start": start, "len": length,
         "import": "app open: curl -s -X POST \"http://localhost:4290/api/import?name=<name>\" --data-binary @<file>"})


def cmd_keys(a):
    k = keys()
    if a.pexels or a.pixabay:
        KEYS.parent.mkdir(parents=True, exist_ok=True)
        cur = {}
        try:
            cur = json.loads(KEYS.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        if a.pexels: cur["pexels"] = a.pexels.strip()
        if a.pixabay: cur["pixabay"] = a.pixabay.strip()
        KEYS.write_text(json.dumps(cur, indent=1), encoding="utf-8")
        k = keys()
    out({"pexels": bool(k.get("pexels")), "pixabay": bool(k.get("pixabay")), "file": str(KEYS)})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("library"); p.add_argument("query")
    p = sub.add_parser("stock"); p.add_argument("query"); p.add_argument("--n", type=int, default=4)
    p = sub.add_parser("youtube"); p.add_argument("query"); p.add_argument("--n", type=int, default=6); p.add_argument("--any", action="store_true")
    p = sub.add_parser("creators"); p.add_argument("query"); p.add_argument("--n", type=int, default=6)
    p = sub.add_parser("free"); p.add_argument("query"); p.add_argument("--n", type=int, default=6)
    p.add_argument("--kind", choices=["photo", "video", "any"], default="any")
    p = sub.add_parser("peek"); p.add_argument("url"); p.add_argument("--every", type=float, default=0)
    p = sub.add_parser("fetch"); p.add_argument("url"); p.add_argument("--start", type=float, default=0)
    p.add_argument("--len", type=float, required=True); p.add_argument("--out", required=True)
    p.add_argument("--move", choices=["in", "out", "left", "right", "none"], default="in")
    p = sub.add_parser("keys"); p.add_argument("--pexels"); p.add_argument("--pixabay")
    a = ap.parse_args()
    if a.cmd == "library": cmd_library(a.query)
    elif a.cmd == "stock": cmd_stock(a.query, a.n)
    elif a.cmd == "youtube": cmd_youtube(a.query, a.n, a.any)
    elif a.cmd == "creators": cmd_creators(a.query, a.n)
    elif a.cmd == "free": cmd_free(a.query, a.n, a.kind)
    elif a.cmd == "peek": cmd_peek(a.url, a.every)
    elif a.cmd == "fetch": cmd_fetch(a.url, a.start, a.len, a.out, a.move)
    elif a.cmd == "keys": cmd_keys(a)


if __name__ == "__main__":
    main()
