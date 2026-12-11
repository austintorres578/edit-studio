"""Edit Studio server: a local, AI-assisted video editor (standard library + ffmpeg; Pillow for filmstrips).

    python studio_server.py                     -> http://localhost:4290 (the app opens on the last project, or the picker)
    python studio_server.py --export <project>  -> render a project's edit.json to <project>/exports/ (no server)

A project is a folder in the projects root (default: ~/Videos/Edit Studio Projects):
    source/             imported footage, music and images, untouched
    proxy/              browser copies for smooth scrubbing (<id>.mp4) and filmstrips (<id>-strip.jpg)
    transcripts/<id>.json   word timings per imported video (source time)
    media/              files attached to requests for Claude
    renders/            versions Claude makes (captions, overlays, motion graphics...); the app plays them
    exports/            what Export renders from the timeline
    library.json        what is imported (written by this server only)
    edit.json           the timeline (written by the app, and by Claude Code)
    review-notes.json   requests for Claude (written by the app; Claude marks them done)

Options: --port N, --no-browser, --projects DIR, --idle-exit MINUTES.
"""

import argparse
import collections
import copy
import hashlib
import json
import platform
import math
import mimetypes
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid
import webbrowser
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import grade  # noqa: E402  (FilmCraft's colour grade, ported: grade.py)
import interchange  # noqa: E402  (timeline export for Premiere / Resolve: interchange.py)
import styles  # noqa: E402  (styles learnt from other people's videos: styles.py)
import shorts  # noqa: E402  (the Short analyzer: picks moments for vertical Shorts: shorts.py)
import thumbnails  # noqa: E402  (a Short's thumbnails: its best frames, its hook on top: thumbnails.py)
import studio_merge as sm  # noqa: E402  (the app's and Claude's saves merged clip by clip: studio_merge.py)
import studio_update as su  # noqa: E402  (updates from GitHub Releases: studio_update.py)
import studio_dev as sd  # noqa: E402  (the owner's Publish update, only in the git checkout: studio_dev.py)

PORT = 4290
HERE = Path(__file__).resolve().parent
APP_DIR = HERE / "studio"
PROJECTS = Path.home() / "Videos" / "Edit Studio Projects"
NOTES_FILE = "review-notes.json"
EDIT_FILE = "edit.json"
LIBRARY_FILE = "library.json"
MAX_UPLOAD = 20 * 1024 ** 3
CHUNK = 256 * 1024
PROXY_HEIGHT = 720          # browser copies: smooth scrubbing at 720p, a keyframe every half second
STRIP_HEIGHT = 54           # filmstrip thumbnails on the timeline
STRIP_MAX = 240             # at most this many thumbnails per video
TRANSCRIBE_WINDOW = 25.0    # Parakeet drops whole sentences on long files: ~25 s windows cut at the quietest moment
BROWSER_AUDIO = {".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".weba"}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
APP_FILES = {"/": "index.html", "/index.html": "index.html", "/app.css": "app.css", "/app.js": "app.js", "/key.js": "key.js", "/engine.js": "engine.js",
             "/inspector.js": "inspector.js", "/text.js": "text.js", "/frame.js": "frame.js", "/styles.js": "styles.js",
             "/lessons.js": "lessons.js", "/guides.js": "guides.js", "/shorts.js": "shorts.js",
             "/assets.js": "assets.js", "/voice.js": "voice.js", "/cleanup.js": "cleanup.js",
             "/help.js": "help.js", "/help.md": "help.md", "/report.js": "report.js",
             "/activity.js": "activity.js", "/log": "log.html", "/log.js": "log.js",
             "/icon.png": "icon.png", "/favicon.ico": "icon.png",
             "/fonts/PressStart2P-Regular.ttf": "fonts/PressStart2P-Regular.ttf"}   # the credit's pixel font (app.css .tx-credit)
APP_TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
             ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".md": "text/markdown; charset=utf-8",
             ".ttf": "font/ttf"}
NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0

PROJECT: Path = None
_lock = threading.RLock()
_last_request = [0.0]
_jobs = {}                  # id -> job dict (shown in the app while it runs, and for a while after)
_job_queue = queue.PriorityQueue()   # (priority, order, id): imports go before transcripts and exports
_job_order = [0]
JOB_PRIORITY = {"prepare": 0}
_luts = {}                  # grade key -> LUT atlas PNG for the preview
NPX = shutil.which("npx") or "npx"


# ---------- problems: the error log, the report, knowing when this server is out of date ----------
ERROR_LOG = HERE / "studio-errors.log"      # what went wrong, server and app side (studio-server.log is the raw output)
SERVER_LOG = HERE / "studio-server.log"
CODE_FILES = ("studio_server.py", "grade.py", "interchange.py", "styles.py", "shorts.py", "broll_finder.py", "studio_merge.py", "studio_update.py", "studio_dev.py")   # loaded once: changing them needs a restart
STARTED = time.strftime("%Y-%m-%d %H:%M:%S")
_restart_args = []


def code_version():
    h = hashlib.md5()
    for name in CODE_FILES:
        try:
            h.update((HERE / name).read_bytes())
        except OSError:
            pass
    return h.hexdigest()[:10]


CODE_VERSION = code_version()


ACTIVITY_LOG = HERE / "studio-activity.jsonl"   # everything that happened, one JSON object a line (the live log's history)
BOOT = uuid.uuid4().hex[:8]                      # new each start: an open log window then reloads
_activity = collections.deque(maxlen=3000)
_act_seq = [0]
_own = {}                                        # file -> mtime this server wrote it at (so the watcher knows the app did it)
QUIET_PATHS = ("/api/state", "/api/activity", "/api/version", "/api/lut", "/api/wave", "/api/presets", "/f/", "/s/")


def activity(source, cat, message, level="info", detail=""):
    """One line in the live log. source: app / server / job / claude; level: debug / info / warn / error."""
    e = {"t": round(time.time(), 3), "source": source, "cat": cat, "level": level, "msg": str(message).strip()[:600]}
    if detail:
        e["detail"] = str(detail).rstrip()[:5000]
    with _lock:
        _act_seq[0] += 1
        e["seq"] = _act_seq[0]
        _activity.append(e)
    if cat == "request":                         # routine traffic: live only
        return
    try:
        if ACTIVITY_LOG.exists() and ACTIVITY_LOG.stat().st_size > 2_000_000:
            ACTIVITY_LOG.replace(ACTIVITY_LOG.with_name("studio-activity.1.jsonl"))
        with open(ACTIVITY_LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps({k: v for k, v in e.items() if k != "seq"}, ensure_ascii=False) + "\n")
    except OSError:
        pass


def load_activity(n=400):
    """The end of the history file, so the log shows what happened before this start too."""
    for line in tail(ACTIVITY_LOG, n):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        with _lock:
            _act_seq[0] += 1
            e["seq"], e["old"] = _act_seq[0], True
            _activity.append(e)


def log_error(kind, message, detail=""):
    """One entry in studio-errors.log (kept under ~1 MB: the older half moves to studio-errors.1.log)."""
    try:
        if ERROR_LOG.exists() and ERROR_LOG.stat().st_size > 1_000_000:
            ERROR_LOG.replace(ERROR_LOG.with_name("studio-errors.1.log"))
        with open(ERROR_LOG, "a", encoding="utf-8") as f:
            f.write("%s  [%s] %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), kind, str(message).strip()))
            if detail:
                f.write("".join("    " + ln + "\n" for ln in str(detail).rstrip().splitlines()))
    except OSError:
        pass
    activity("app" if kind.startswith("app:") else "job" if kind == "job" else "server", kind.split(":")[-1], message,
             "info" if kind in ("start", "restart") else "warn" if kind == "app:update" else "error", detail)


def tail(path: Path, lines):
    try:
        return path.read_text(encoding="utf-8", errors="replace").splitlines()[-lines:]
    except OSError:
        return []


def ffmpeg_version():
    try:
        r = subprocess.run(["ffmpeg", "-version"], capture_output=True, text=True, creationflags=NO_WINDOW, timeout=10)
        return (r.stdout.splitlines() or ["?"])[0]
    except Exception as e:
        return "not found (%s)" % e


def problem_report(client=None):
    """Everything needed to fix a problem, as text to paste to Claude Code."""
    client = client if isinstance(client, dict) else None
    now = code_version()
    jobs = [public_job(j) for j in list(_jobs.values())]
    out = ["Edit Studio problem report  %s" % time.strftime("%Y-%m-%d %H:%M:%S"), "",
           "Server: started %s, code %s%s" % (STARTED, CODE_VERSION, "" if now == CODE_VERSION else
                                             " (the files on disk are now %s: this server is OUT OF DATE, restart it)" % now),
           "Folder: %s" % HERE, "Projects: %s" % PROJECTS, "Open project: %s" % (PROJECT.name if PROJECT else "none"),
           "Python %s on %s; %s" % (platform.python_version(), platform.platform(), ffmpeg_version()), ""]
    if client:
        out += ["App: %s" % (client.get("browser") or "?"), "Page: %s, open %s" % (client.get("page") or "?", client.get("open") or "?")]
        if client.get("action"):
            out.append("What Alex was doing: %s" % client["action"])
        out.append("")
        errs = client.get("errors") or []
        out.append("App errors this session (%d):" % len(errs))
        out += ["  %s  [%s] %s%s" % (e.get("t", ""), e.get("kind", ""), e.get("message", ""), ("\n      " + str(e["detail"]).replace("\n", "\n      ")) if e.get("detail") else "")
                for e in errs[-25:]] or ["  none"]
        out.append("")
    bad = [j for j in jobs if j["status"] == "error"]
    if bad:
        out.append("Failed jobs:")
        out += ["  %s %s: %s" % (j["kind"], j["label"], j["message"]) for j in bad[-10:]]
        out.append("")
    out.append("studio-errors.log (last 80 lines):")
    out += ["  " + ln for ln in tail(ERROR_LOG, 80)] or ["  empty"]
    out += ["", "studio-server.log (last 40 lines):"]
    out += ["  " + ln for ln in tail(SERVER_LOG, 40)] or ["  empty"]
    return "\n".join(out)


def restart_server(httpd):
    """Start a fresh copy of this server with the same options (it waits for the port), then stop this one."""
    py = Path(sys.executable)                                   # the same Python (pythonw when the launcher started it)
    args = [a for a in _restart_args if a != "--wait-port"] + ["--wait-port", "--no-browser"]
    log = open(SERVER_LOG, "a", encoding="utf-8")
    log.write("\n--- %s: restarting the Edit Studio server (code %s -> %s) ---\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), CODE_VERSION, code_version()))
    log.flush()
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP) if sys.platform == "win32" else 0
    subprocess.Popen([str(py), "-u", str(HERE / "studio_server.py")] + args, cwd=str(HERE), stdout=log, stderr=log,
                     stdin=subprocess.DEVNULL, creationflags=flags, close_fds=True)
    log_error("restart", "restarting to load the updated code")
    threading.Timer(0.3, httpd.shutdown).start()


# ---------- small file helpers ----------
def last_file():
    """The last project opened, remembered inside the projects folder (a test copy with --projects keeps its own)."""
    return PROJECTS / ".studio-last-project"


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def mtime(path: Path):
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return None


def read_json(path: Path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_json(path: Path, doc):
    """Atomic: a temp file in the same folder, then rename (safe on Windows and POSIX)."""
    fd, tmp = tempfile.mkstemp(prefix="." + path.stem + "-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            json.dump(doc, f, indent=1, ensure_ascii=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        # Windows refuses the rename for a moment while another thread or program has the file open (the project
        # watcher reading it, Claude Code, an antivirus scan): try again for up to a second instead of failing the save
        for attempt in range(20):
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(0.05)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def safe_name(name):
    name = os.path.basename((name or "").replace("\\", "/"))
    name = re.sub(r"[^A-Za-z0-9._ ()-]+", "_", name).strip(" .")
    return (name or "file")[-120:]


def slug(name):
    s = re.sub(r"[^A-Za-z0-9 _-]+", "", name or "").strip().replace(" ", "-")
    return (s or "project")[:60]


def unique_path(folder: Path, name):
    stem, ext = os.path.splitext(safe_name(name))
    target, n = folder / (stem + ext), 2
    while target.exists():
        target = folder / ("%s-%d%s" % (stem, n, ext))
        n += 1
    return target


# ---------- projects ----------
def project_folders(p: Path):
    for sub in ("source", "proxy", "transcripts", "media", "renders", "exports"):
        (p / sub).mkdir(parents=True, exist_ok=True)


def empty_edit():
    return {"version": 1, "main": [], "broll": [], "music": [],
            "export": {"height": 720, "fps": 30, "loudnorm": True}}


def new_project(name):
    PROJECTS.mkdir(parents=True, exist_ok=True)
    base = slug(name)
    p, n = PROJECTS / base, 2
    while p.exists():
        p = PROJECTS / ("%s-%d" % (base, n))
        n += 1
    project_folders(p)
    write_json(p / LIBRARY_FILE, {"items": {}, "order": []})
    write_json(p / EDIT_FILE, empty_edit())
    activity("server", "project", "Created project " + p.name)
    return p.name


def renders_in(p: Path):
    """Watchable versions: Claude's renders and the exports, newest first."""
    out = []
    for sub in ("renders", "exports"):
        folder = p / sub
        if folder.is_dir():
            for f in folder.glob("*.mp4"):
                if f.name.startswith("."):
                    continue
                st = f.stat()
                side = read_json(f.with_suffix(".json")) or {}      # a version's sidecar: what it was built from
                out.append({"file": "%s/%s" % (sub, f.name), "name": f.name, "kind": sub[:-1], "size": st.st_size,
                            "mtime": st.st_mtime_ns // 1_000_000, "source": side.get("source"), "about": side.get("about")})
    return sorted(out, key=lambda r: -r["mtime"])


def list_projects():
    out = []
    if not PROJECTS.is_dir():
        return out
    for d in PROJECTS.iterdir():
        if not d.is_dir() or d.name.startswith(("_", ".")):
            continue
        notes = read_json(d / NOTES_FILE) or {}
        items = notes.get("notes") if isinstance(notes.get("notes"), list) else []
        edit = read_json(d / EDIT_FILE) or {}
        lib = read_json(d / LIBRARY_FILE) or {}
        stamps = [t for t in (mtime(d / EDIT_FILE), mtime(d / NOTES_FILE), mtime(d / LIBRARY_FILE), mtime(d)) if t]
        main = edit.get("main") if isinstance(edit.get("main"), list) else []
        out.append({
            "name": d.name,
            "clips": len(main),
            "length": round(sum(max(0.0, c.get("out", 0) - c.get("in", 0)) for c in main if isinstance(c, dict)), 2),
            "imports": len(lib.get("items") or {}),
            "open_notes": sum(1 for n in items if isinstance(n, dict) and n.get("status") != "done"),
            "renders": len(renders_in(d)),
            "updated": max(stamps) // 1_000_000 if stamps else 0,
        })
    return sorted(out, key=lambda p: -p["updated"])


def close_project():
    """Nothing open: the app shows the project list, and starts on it next time too."""
    global PROJECT
    if PROJECT:
        activity("server", "project", "Closed project " + PROJECT.name)
    PROJECT = None
    try:
        last_file().unlink(missing_ok=True)
    except OSError:
        pass


def resume_jobs(p: Path):
    """Imports and transcripts left unfinished (the server was restarted or closed while they waited or ran): queue them
    again, so a card doesn't sit at "Preparing" with nothing working on it."""
    with _lock:
        live = {(j["kind"], j["args"].get("item")) for j in _jobs.values()
                if j["project"] == p.name and j["status"] in ("queued", "running")}
    for item_id, it in load_library(p)["items"].items():
        if it.get("status") == "preparing" and ("prepare", item_id) not in live:
            add_job("prepare", p, "Import: " + it.get("name", item_id), item=item_id)
        elif it.get("status") == "ready" and it.get("transcript_status") in ("queued", "running") \
                and ("transcribe", item_id) not in live:
            add_job("transcribe", p, "Transcript: " + it.get("name", item_id), item=item_id)


def open_project(name):
    global PROJECT
    p = (PROJECTS / str(name)).resolve()
    if p.parent != PROJECTS.resolve() or not p.is_dir() or p.name.startswith(("_", ".")):
        raise ValueError("no project %r in %s" % (name, PROJECTS))
    project_folders(p)
    PROJECT = p
    activity("server", "project", "Opened project " + p.name)
    resume_jobs(p)
    try:
        last_file().write_text(p.name, encoding="utf-8")
    except OSError:
        pass


def load_library(p: Path = None):
    lib = read_json((p or PROJECT) / LIBRARY_FILE)
    if not isinstance(lib, dict) or not isinstance(lib.get("items"), dict):
        lib = {"items": {}, "order": []}
    return lib


def update_item(p: Path, item_id, **fields):
    """Change one library item (the server is the only writer of library.json)."""
    with _lock:
        lib = load_library(p)
        it = lib["items"].get(item_id)
        if it is None:
            return None
        it.update(fields)
        write_json(p / LIBRARY_FILE, lib)
        return it


def load_edit(p: Path = None):
    doc = read_json((p or PROJECT) / EDIT_FILE)
    if not isinstance(doc, dict) or not isinstance(doc.get("main"), list):
        return empty_edit()
    for k in ("broll", "music"):
        if not isinstance(doc.get(k), list):
            doc[k] = []
    return doc


def load_notes():
    doc = read_json(PROJECT / NOTES_FILE)
    if not isinstance(doc, dict) or not isinstance(doc.get("notes"), list):
        return {"status": "draft", "notes": []}
    return doc


# ---------- the app and Claude both write edit.json and review-notes.json: merged, not overwritten ----------
# Every version the app is given or saves is kept (by content hash, studio_merge.Revisions). The app sends back the
# one its edits started from ("rev"); when the file changed since (Claude), the two are merged clip by clip and request
# by request (the app's own change wins a field both changed). A write from outside that started before the app's last
# save is merged the same way by the watcher.
_revs = {}


def revs(path):
    with _lock:
        return _revs.setdefault(str(path), sm.Revisions())


def lists_for(path):
    return sm.NOTES_LISTS if Path(path).name == NOTES_FILE else sm.EDIT_LISTS


def serve_doc(path, doc):
    """A document for the app, with "rev" = the version it is (what its next save says it started from)."""
    return {**doc, "rev": revs(path).remember(doc)}


def save_doc(path, doc, app=True):
    """Write edit.json / review-notes.json as the app (or the server for it): stamped, remembered, known as ours."""
    with sm.file_lock(path):
        out = sm.write_doc(path, doc)
        _own[str(path)] = mtime(path)
        revs(path).remember(out, app=app)
    return out


def save_from_app(path, doc, shape=None):
    """The app's save: merged with whatever changed on disk since the version it started from. Returns (written, merged?)."""
    R = revs(path)
    base_rev = doc.pop("rev", None)
    lists = lists_for(path)
    merged = False
    with sm.file_lock(path):
        disk = read_json(path)
        out = doc
        if isinstance(disk, dict) and base_rev and sm.doc_hash(disk) != base_rev:
            base = R.get(base_rev)
            if base is not None:
                out = sm.merge(base, doc, disk, lists)
                merged = sm.doc_hash(out) != sm.doc_hash(doc)
                if merged:
                    clash = sm.conflicts(base, doc, disk, lists)
                    what = edit_diff(base, disk, load_library())[0] if path.name == EDIT_FILE else "requests"
                    activity("claude", "merge", "Merged a change from outside the app with yours (%s)" % what,
                             "warn" if clash else "info",
                             ("Both changed (yours kept): " + "; ".join(clash)) if clash else "")
            else:
                activity("server", "merge", "Saved over a change from outside the app: the version the app started from "
                         "isn't known (the server restarted?)", "warn")
        if shape:
            out = shape(out)
        out = sm.write_doc(path, out)
        _own[str(path)] = mtime(path)
        R.remember(out, app=True)
    return out, merged


def merge_outside(path, doc):
    """A write from outside the app (Claude) that started from a version older than the app's last save would wipe the
    app's changes out: merge them back in. Returns the document now on disk."""
    R = revs(path)
    claimed = doc.get("rev")
    try:
        if (not claimed or claimed == sm.doc_hash(doc) or R.latest is None or R.latest == claimed
                or R.seq.get(claimed, 0) >= R.app_seq):
            return doc
        base, latest = R.get(claimed), R.get(R.latest)
        if base is None or latest is None:
            return doc
        lists = lists_for(path)
        with sm.file_lock(path):
            disk = read_json(path)
            if not isinstance(disk, dict) or sm.doc_hash(disk) != sm.doc_hash(doc):
                return doc                                   # it changed again: the next look handles it
            out = sm.merge(base, doc, latest, lists)
            if sm.doc_hash(out) == sm.doc_hash(doc):
                return doc
            clash = sm.conflicts(base, doc, latest, lists)
            out = sm.write_doc(path, out)
            _own[str(path)] = mtime(path)
        activity("claude", "merge", "Claude's save started from before your last edit: put your changes back in (%s)" % path.name,
                 "warn" if clash else "info", ("Both changed (Claude's kept): " + "; ".join(clash)) if clash else "")
        return out
    finally:
        R.remember(read_json(path) or doc)


# ---------- ffmpeg helpers ----------
def run_ffmpeg(args, total=None, on_progress=None, cwd=None):
    """ffmpeg with -progress on stdout; on_progress(fraction) as it goes. Raises with ffmpeg's last lines on failure.
    cwd: run in that folder (the export passes the project folder so its inputs can be short relative paths)."""
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", "-loglevel", "error"] + args
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8",
                            errors="replace", creationflags=NO_WINDOW, cwd=cwd)
    err_lines = []
    t = threading.Thread(target=lambda: err_lines.extend(proc.stderr), daemon=True)
    t.start()
    for line in proc.stdout:
        if on_progress and total and line.startswith("out_time_us="):
            try:
                on_progress(max(0.0, min(1.0, int(line.split("=")[1]) / 1e6 / total)))
            except ValueError:
                pass
    proc.wait()
    t.join(timeout=2)
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + "".join(err_lines[-12:]).strip()[-1500:])


def probe(path: Path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                        "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate,duration",
                        "-of", "json", str(path)], capture_output=True, text=True, creationflags=NO_WINDOW)
    if r.returncode != 0:
        raise RuntimeError("could not read this file: " + r.stderr.strip()[-400:])
    j = json.loads(r.stdout or "{}")
    streams = j.get("streams") or []
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)

    def rate(s):
        for key in ("avg_frame_rate", "r_frame_rate"):
            n, _, d = (s.get(key) or "0/0").partition("/")
            try:
                if float(d or 1) and float(n) / float(d or 1) > 0:
                    return round(float(n) / float(d or 1), 3)
            except ValueError:
                pass
        return 30.0
    dur = float((j.get("format") or {}).get("duration") or (v or a or {}).get("duration") or 0)
    return {
        "duration": round(dur, 3),
        "has_video": v is not None, "has_audio": a is not None,
        "width": int(v["width"]) if v else None, "height": int(v["height"]) if v else None,
        "fps": rate(v) if v else None,
    }


# ---------- jobs: import preparation, transcription, export ----------
def add_job(kind, project: Path, label, **args):
    jid = uuid.uuid4().hex[:10]
    job = {"id": jid, "kind": kind, "project": project.name, "label": label, "status": "queued", "progress": 0.0,
           "message": "", "started": None, "finished": None, "result": None, "args": args}
    with _lock:
        _jobs[jid] = job
        _job_order[0] += 1
        order = _job_order[0]
    _job_queue.put((JOB_PRIORITY.get(kind, 1), order, jid))
    activity("job", "queued", "Queued: " + label, "debug")
    return job


def public_job(j):
    out = {k: v for k, v in j.items() if k != "args"}
    out["item"] = j["args"].get("item")
    if j["kind"] == "style":
        out["args_style"], out["args_ref"] = j["args"].get("style"), j["args"].get("ref")
    if j["kind"] in ("short", "shorts", "thumb", "describe", "thumbrev"):
        out["args_short"], out["args_file"] = j["args"].get("short"), j["args"].get("file")
        if j["kind"] == "thumbrev":
            out["args_n"], out["args_ask"] = j["args"].get("n"), j["args"].get("ask")
    if j["kind"] == "lesson":
        out["args_lesson"], out["args_video"], out["args_url"] = j["args"].get("lesson"), j["args"].get("video"), j["args"].get("url")
    return out


def jobs_for(name):
    cutoff = time.time() - 600
    with _lock:
        return [public_job(j) for j in _jobs.values()
                if j["project"] == name and (j["status"] in ("queued", "running") or (j["finished"] or 0) > cutoff)]


def job_worker():
    while True:
        jid = _job_queue.get()[2]
        job = _jobs.get(jid)
        if not job or job["status"] != "queued":                 # stopped while it waited
            continue
        job["status"], job["started"] = "running", time.time()
        activity("job", "start", "Started: " + job["label"])
        p = PROJECTS / job["project"]
        try:
            if job["kind"] == "prepare":
                prepare(p, job)
            elif job["kind"] == "transcribe":
                transcribe(p, job)
            elif job["kind"] == "export":
                job["result"] = export_job(p, job)
            elif job["kind"] == "style":
                style_job(job)
            elif job["kind"] == "lesson":
                lesson_job(job)
            elif job["kind"] == "short":
                job["result"] = short_make(p, job)
            elif job["kind"] == "thumb":
                job["result"] = short_thumbs(p, job)
            job["status"], job["progress"] = "done", 1.0
            res = job.get("result") if isinstance(job.get("result"), dict) else {}
            activity("job", "done", "Finished: %s (%.1f s)%s" % (job["label"], time.time() - job["started"],
                                                                 ": " + res["file"] if res.get("file") else ""))
        except Exception as e:                                   # shown in the app; the server keeps going
            if job.get("stop"):                                  # stopped from the app: its processes were ended
                job["status"], job["message"] = "stopped", "stopped"
                activity("job", "stop", "Stopped: " + job["label"], "warn")
                continue
            job["status"], job["message"] = "error", str(e)[-600:]
            log_error("job", "%s %s (%s) failed: %s" % (job["kind"], job["label"], job["project"], str(e)[-300:]), traceback.format_exc())
            if job["kind"] in ("prepare", "transcribe") and job["args"].get("item"):
                key = "status" if job["kind"] == "prepare" else "transcript_status"
                update_item(p, job["args"]["item"], **{key: "error", "message": str(e)[-400:]})
        finally:
            job["finished"] = time.time()


def prepare(p: Path, job):
    """A new import: read it, make the browser copy and the filmstrip (video), then queue its transcript."""
    item_id = job["args"]["item"]
    it = load_library(p)["items"][item_id]
    src = p / it["file"]
    kind = it["kind"]
    if kind == "image":
        try:
            from PIL import Image
            with Image.open(src) as im:
                w, h = im.size
        except Exception:
            w = h = None
        update_item(p, item_id, width=w, height=h, has_video=True, has_audio=False, duration=None,
                    status="ready", progress=1.0)
        return
    info = probe(src)
    if kind == "video" and not info["has_video"]:
        kind = "audio"                                           # an .mp4 with only sound is music or voice
    update_item(p, item_id, kind=kind, **info)
    if kind == "audio":
        proxy = None
        if src.suffix.lower() not in BROWSER_AUDIO:
            proxy = "proxy/%s.m4a" % item_id
            job["message"] = "making a playable copy"
            run_ffmpeg(["-i", str(src), "-vn", "-c:a", "aac", "-b:a", "192k", str(p / proxy)], info["duration"],
                       lambda f: job.update(progress=f))
        update_item(p, item_id, proxy=proxy, status="ready", progress=1.0)
        return
    fps = info["fps"] or 30
    fps = 30 if fps > 61 or fps < 10 else fps
    proxy = "proxy/%s.mp4" % item_id
    job["message"] = "making a smooth-scrubbing copy"
    vf = "scale=-2:'min(%d,ih)':flags=bicubic,format=yuv420p" % PROXY_HEIGHT
    gop = max(1, round(fps / 2))
    args = ["-i", str(src), "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf, "-fps_mode", "cfr", "-r", "%g" % fps,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-g", str(gop), "-keyint_min", str(gop),
            "-sc_threshold", "0", "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000",
            "-movflags", "+faststart", str(p / proxy)]
    last = [0.0]

    def progress(f):
        job["progress"] = 0.9 * f
        if f - last[0] > 0.04:                                   # the library file is rewritten at most every 4%
            last[0] = f
            update_item(p, item_id, progress=round(0.9 * f, 3))
    run_ffmpeg(args, info["duration"], progress)
    job["message"] = "filmstrip"
    strip = make_strip(p, item_id, p / proxy, info["duration"])
    update_item(p, item_id, proxy=proxy, strip=strip, status="ready", progress=1.0)
    if info["has_audio"]:
        try:
            make_wave(p, dict(it, id=item_id, proxy=proxy))
        except Exception:
            pass                                        # the timeline asks again (/api/wave)
    if info["has_audio"] and info["duration"] > 1 and not it.get("from_library") and not job.get("stop"):
        update_item(p, item_id, transcript_status="queued")
        add_job("transcribe", p, "Transcript: " + it["name"], item=item_id)


def make_strip(p: Path, item_id, video: Path, duration):
    """Thumbnails every `step` seconds, side by side in one jpg (the timeline shows the one under each spot)."""
    try:
        from PIL import Image
    except ImportError:
        return None
    step = max(1.0, duration / STRIP_MAX)
    tmp = Path(tempfile.mkdtemp(prefix="strip-", dir=p / "proxy"))
    try:
        run_ffmpeg(["-i", str(video), "-vf", "fps=1/%g,scale=-2:%d" % (step, STRIP_HEIGHT), "-q:v", "5",
                    str(tmp / "%05d.jpg")])
        frames = sorted(tmp.glob("*.jpg"))
        if not frames:
            return None
        with Image.open(frames[0]) as first:
            w, h = first.size
        sheet = Image.new("RGB", (w * len(frames), h))
        for i, f in enumerate(frames):
            with Image.open(f) as im:
                sheet.paste(im, (i * w, 0))
        out = "proxy/%s-strip.jpg" % item_id
        sheet.save(p / out, quality=72)
        return {"file": out, "step": step, "w": w, "h": h, "n": len(frames)}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def quiet_cuts(wav: Path):
    """Window boundaries ~TRANSCRIBE_WINDOW apart, each at the quietest 0.3 s within 4 s of its target."""
    import array
    import wave
    with wave.open(str(wav)) as w:
        sr, n = w.getframerate(), w.getnframes()
        a = array.array("h", w.readframes(n))
    dur, hop = n / sr, int(0.05 * sr)
    rms = [math.sqrt(sum(x * x for x in a[i:i + hop:8]) / max(1, len(a[i:i + hop:8]))) for i in range(0, len(a) - hop, hop)]
    cuts, t = [0.0], TRANSCRIBE_WINDOW
    while t < dur - 8:
        lo, hi = int((t - 4) / 0.05), min(int((t + 4) / 0.05), len(rms))
        if hi <= lo:
            break
        best = min(range(lo, hi), key=lambda i: sum(rms[max(lo, i - 3):i + 3]))
        cuts.append(best * 0.05)
        t = cuts[-1] + TRANSCRIBE_WINDOW
    cuts.append(dur)
    return cuts


def transcribe(p: Path, job):
    """Word timings for an imported video, into transcripts/<id>.json."""
    item_id = job["args"]["item"]
    it = load_library(p)["items"][item_id]
    src = p / (it.get("proxy") or it["file"])
    update_item(p, item_id, transcript_status="running")

    def progress(f, msg):
        job["progress"], job["message"] = f, msg
        update_item(p, item_id, transcript_progress=round(f, 3))
    words = transcribe_media(src, p / "transcripts", progress)
    out_file = "transcripts/%s.json" % item_id
    write_json(p / out_file, words)
    update_item(p, item_id, transcript=out_file, transcript_status="ready", transcript_progress=1.0)


def transcribe_media(src: Path, scratch: Path, progress):
    """Word timings with HyperFrames' local Parakeet engine (npx hyperframes transcribe), window by window."""
    scratch.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="tr-", dir=scratch))
    try:
        wav = work / "audio.wav"
        run_ffmpeg(["-i", str(src), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav)])
        cuts = quiet_cuts(wav)
        words = []
        for i, (s, e) in enumerate(zip(cuts, cuts[1:])):
            progress(i / (len(cuts) - 1), "window %d of %d" % (i + 1, len(cuts) - 1))
            piece, out = work / ("w%03d.wav" % i), work / ("t%03d" % i)
            run_ffmpeg(["-ss", "%.3f" % s, "-t", "%.3f" % (e - s), "-i", str(wav), str(piece)])
            r = subprocess.run('"%s" --yes hyperframes transcribe "%s" -d "%s" --engine parakeet --json' % (NPX, piece, out),
                               shell=True, capture_output=True, text=True, creationflags=NO_WINDOW)
            tj = read_json(out / "transcript.json")
            if tj is None:
                raise RuntimeError("transcription failed (is HyperFrames installed? npx hyperframes): " +
                                   (r.stderr or r.stdout or "")[-300:])
            tj = tj["words"] if isinstance(tj, dict) else tj
            words += [{"text": x["text"], "start": round(x["start"] + s, 3), "end": round(x["end"] + s, 3)} for x in tj]
        return words
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ---------- styles: other people's videos, measured (styles.py), to edit ours the same way ----------
def styles_dir():
    return styles.style_root(PROJECTS)


def style_folder(name):
    d = (styles_dir() / styles.slug(name)).resolve()
    d.relative_to(styles_dir().resolve())
    return d


def new_style(name):
    root = styles_dir()
    root.mkdir(parents=True, exist_ok=True)
    base, k = styles.slug(name), 1
    d = root / base
    while d.exists():
        k += 1
        d = root / ("%s-%d" % (base, k))
    (d / "refs").mkdir(parents=True)
    styles.write_json(d / "style.json", {"name": name.strip() or d.name, "refs": [], "measured": {}, "apply": {}, "notes": ""})
    return d.name


def list_styles():
    root = styles_dir()
    out = []
    jobs = jobs_for(root.name)
    used = project_guides()["styles"] if PROJECT else []
    for d in sorted(root.iterdir() if root.is_dir() else [], key=lambda x: x.name.lower()):
        if not d.is_dir() or d.name.startswith("."):
            continue
        doc = styles.read_json(d / "style.json") or {"name": d.name}
        if doc.get("measured") and "broll_per_min" not in doc["measured"]:     # measured before cutaways were counted
            doc = styles.aggregate(d)
        refs = []
        for f in sorted((d / "refs").glob("*")) if (d / "refs").is_dir() else []:
            if not f.is_file() or f.name.startswith("."):
                continue
            m = styles.read_json(d / "analysis" / f.stem / "measure.json")
            job = next((j for j in reversed(jobs) if j["args_style"] == d.name and j["args_ref"] == f.name), None) if jobs else None
            if m and "cutaways" not in m and not job and (d.name, f.name) not in _galleries:
                _galleries.add((d.name, f.name))
                add_job("style", styles_dir(), "Cutaways: " + f.name, style=d.name, ref=f.name, gallery_only=True)
            status = (job["status"] if job and job["status"] in ("queued", "running", "error", "stopped") else None) or ("ready" if m else "new")
            refs.append({"file": "refs/" + f.name, "name": f.stem, "status": status, "job": job["id"] if job else None,
                         "measured": bool(m), "progress": job["progress"] if job else None,
                         "message": job["message"] if job else "", "measure": {k: v for k, v in (m or {}).items() if k != "cut_list"} or None})
        notes, mine = d / "STYLE.md", d / MY_NOTES
        out.append({"id": d.name, "name": doc.get("name") or d.name, "folder": str(d), "doc": doc, "refs": refs,
                    "summary": styles.describe(doc), "study": notes.read_text(encoding="utf-8") if notes.is_file() else "",
                    "mine": mine.read_text(encoding="utf-8") if mine.is_file() else "", "use": d.name in used})
    return out


MY_NOTES = "MY-NOTES.md"                               # Alex's own words on what he likes (and doesn't) in a style
_my_notes_lock = threading.Lock()


def save_my_notes(d: Path, text: str):
    """The style's MY-NOTES.md, written atomically, one save at a time (Windows refuses to replace a file another save
    or an editor has open for a moment, so retry briefly); an empty box removes the file."""
    p = d / MY_NOTES
    text = text.replace("\r\n", "\n").strip()
    with _my_notes_lock:
        if not text:
            if p.is_file():
                p.unlink()
            return
        fd, tmp = tempfile.mkstemp(prefix=".my-notes-", suffix=".tmp", dir=d)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
                f.write(text + "\n")
            for attempt in range(20):
                try:
                    os.replace(tmp, p)
                    break
                except PermissionError:
                    if attempt == 19:
                        raise
                    time.sleep(0.05)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


_galleries = set()                                     # references whose cutaway gallery has been queued this run


def delete_to_bin(folder: Path):
    """A folder to the Recycle Bin (it can be restored from there); removed outright where there is no bin."""
    if sys.platform == "win32":
        ps = ("Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory("
              "$env:ES_DEL, 'OnlyErrorDialogs', 'SendToRecycleBin')")
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, text=True,
                           env=dict(os.environ, ES_DEL=str(folder)), creationflags=NO_WINDOW, timeout=120)
        if r.returncode != 0 or folder.exists():
            raise OSError("could not move it to the Recycle Bin: " + (r.stderr or r.stdout or "still there").strip()[-300:])
    else:
        shutil.rmtree(folder)


def style_job(job):
    d = style_folder(job["args"]["style"])
    ref = d / "refs" / job["args"]["ref"]
    if job["args"].get("gallery_only"):                   # measured before cutaway galleries existed: just the gallery
        job["message"] = "cutaway gallery"
        styles.build_gallery(d, ref)
        return

    def words(src, jb):
        def progress(f, msg):
            styles.step(jb, "transcribing: " + msg)                  # between windows: stops here when stopped
            jb["progress"] = 0.35 * f
        return transcribe_media(src, d / "analysis", progress)
    styles.analyze_reference(d, ref, job, words)
    styles.aggregate(d)


# ---------- lessons: what a tutorial teaches, studied so Claude edits by its rules ----------
# A lesson is a folder in <projects>/_lessons/<id>/: videos/ (the tutorials: study only), analysis/<video>/ (words.json,
# transcript.txt with times, sheet_NN.jpg frames, study.json), lesson.json (name; Claude adds summary and rules) and
# LESSON.md (Claude's write-up). In a project: guides.json {"styles": [ids], "lessons": [ids]} (the styles and lessons
# switched on for this edit: Claude does every request there by them) and lesson-checks.json (Claude's scorecards from
# "Check my video against it").
LESSON_FILE, LESSON_MD = "lesson.json", "LESSON.md"
PROJECT_GUIDES, LESSON_CHECKS = "guides.json", "lesson-checks.json"
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}
SHEET_COLS, SHEET_ROWS = 5, 4


def lessons_dir():
    return PROJECTS / "_lessons"


def lesson_folder(name):
    d = (lessons_dir() / styles.slug(name)).resolve()
    d.relative_to(lessons_dir().resolve())
    return d


def lesson_or_fail(name):
    d = lesson_folder(name or "")
    if not (d / LESSON_FILE).is_file():
        raise ValueError("no lesson %r" % d.name)
    return d


def new_lesson(name):
    root = lessons_dir()
    root.mkdir(parents=True, exist_ok=True)
    base, k = styles.slug(name), 1
    d = root / base
    while d.exists():
        k += 1
        d = root / ("%s-%d" % (base, k))
    (d / "videos").mkdir(parents=True)
    write_json(d / LESSON_FILE, {"name": name.strip() or d.name, "created": now_iso(), "summary": "", "rules": []})
    activity("server", "lesson", "New lesson: " + (name.strip() or d.name))
    return d.name


def project_guides(p=None):
    """The styles and lessons switched on for a project: {"styles": [ids], "lessons": [ids]}, in the order switched on."""
    p = p or PROJECT
    doc = (read_json(p / PROJECT_GUIDES) if p else None) or {}
    return {k: [x for x in doc.get(k) or [] if isinstance(x, str)] for k in ("styles", "lessons")}


def project_lessons(p=None):
    return project_guides(p)["lessons"]


def guide_use(kind, gid, on):
    """Switch a style or lesson on or off for the open project."""
    if kind not in ("style", "lesson"):
        raise ValueError("kind must be style or lesson")
    root = styles_dir() if kind == "style" else lessons_dir()
    d = root / str(gid or "")
    if not gid or "/" in gid or "\\" in gid or gid.startswith(".") or not d.is_dir():
        raise ValueError("no such %s: %s" % (kind, gid))
    g = project_guides()
    key = kind + "s"
    g[key] = [x for x in g[key] if x != d.name] + ([d.name] if on else [])
    write_json(PROJECT / PROJECT_GUIDES, g)
    doc = read_json(d / ("style.json" if kind == "style" else LESSON_FILE)) or {}
    activity("app", kind, ("Using the %s %s in this edit" if on else "Stopped using the %s %s in this edit") % (kind, doc.get("name") or d.name))
    return g


def list_guides():
    """Every style and lesson, light (for the Claude tab's checkboxes): ready = studied enough to edit by."""
    g = project_guides() if PROJECT else {"styles": [], "lessons": []}
    out = {"styles": [], "lessons": []}
    for kind, root, doc_name in (("styles", styles_dir(), "style.json"), ("lessons", lessons_dir(), LESSON_FILE)):
        for d in sorted(root.iterdir() if root.is_dir() else [], key=lambda x: x.name.lower()):
            if not d.is_dir() or d.name.startswith(".") or not (d / doc_name).is_file():
                continue
            doc = read_json(d / doc_name) or {}
            ready = ((d / "STYLE.md").is_file() or bool(doc.get("measured")) or (d / MY_NOTES).is_file()) if kind == "styles" \
                else ((d / LESSON_MD).is_file() or bool(doc.get("rules")))
            out[kind].append({"id": d.name, "name": doc.get("name") or d.name, "ready": ready, "use": d.name in g[kind],
                              "rules": len(doc.get("rules") or []) if kind == "lessons" else None})
    return out


def list_lessons():
    root = lessons_dir()
    jobs = jobs_for(root.name)
    follow = project_lessons() if PROJECT else []
    checks = (read_json(PROJECT / LESSON_CHECKS) or {}) if PROJECT else {}
    out = []
    for d in sorted(root.iterdir() if root.is_dir() else [], key=lambda x: x.name.lower()):
        if not d.is_dir() or d.name.startswith(".") or not (d / LESSON_FILE).is_file():
            continue
        doc = read_json(d / LESSON_FILE) or {"name": d.name}
        mine = [j for j in jobs if j.get("args_lesson") == d.name]
        vids = []
        for f in sorted((d / "videos").glob("*")) if (d / "videos").is_dir() else []:
            if not f.is_file() or f.suffix.lower() not in VIDEO_EXTS:
                continue                                         # a download still in pieces (.part, .ytdl)
            meta = read_json(d / "analysis" / f.stem / "study.json")
            job = next((j for j in reversed(mine) if j.get("args_video") == f.name), None)
            status = (job["status"] if job and job["status"] in ("queued", "running", "error", "stopped") else None) or ("ready" if meta else "new")
            vids.append({"file": "videos/" + f.name, "name": f.stem, "status": status, "job": job["id"] if job else None,
                         "progress": job["progress"] if job else None, "message": job["message"] if job else "", "meta": meta})
        for j in mine:                                           # a link still downloading: no file to list yet
            if j.get("args_url") and not j.get("args_video") and j["status"] in ("queued", "running", "error", "stopped"):
                vids.append({"file": None, "name": j["args_url"], "status": j["status"], "job": j["id"], "progress": j["progress"],
                             "message": j["message"], "meta": None, "url": True})
        md = d / LESSON_MD
        out.append({"id": d.name, "name": doc.get("name") or d.name, "folder": str(d), "doc": doc, "videos": vids,
                    "study": md.read_text(encoding="utf-8") if md.is_file() else "",
                    "follow": d.name in follow, "check": checks.get(d.name)})
    return out


def lesson_link(d, url):
    url = str(url or "").strip()
    if not re.match(r"https?://\S+$", url):
        raise ValueError("paste a full link (https://…)")
    return add_job("lesson", lessons_dir(), "Download " + url[:60], lesson=d.name, url=url)


def download_video(url, folder: Path, job):
    """A tutorial from a link, with yt-dlp (720p at most), into the lesson's videos/; returns its file name."""
    folder.mkdir(parents=True, exist_ok=True)
    py = su.python_exe()
    cmd = [py, "-m", "yt_dlp", "--no-playlist", "--newline", "-f", "bv*[height<=720]+ba/b[height<=720]/b",
           "--merge-output-format", "mp4", "--restrict-filenames", "-o", str(folder / "%(title).70s.%(ext)s"),
           "--print", "after_move:filepath", url]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True,
                            encoding="utf-8", errors="replace", creationflags=NO_WINDOW)
    last, path = [], None
    for line in proc.stdout:
        line = line.strip()
        m = re.search(r"\[download\]\s+([\d.]+)%", line)
        if m:
            job["progress"] = min(0.1, float(m.group(1)) / 1000)
            job["message"] = "downloading " + m.group(1) + "%"
        elif line and Path(line).suffix.lower() in VIDEO_EXTS and Path(line).is_file():
            path = Path(line)
        if line:
            last = (last + [line])[-6:]
    proc.wait()
    styles.step(job, "downloaded")
    if proc.returncode or not path:
        raise RuntimeError("couldn't download it: " + " / ".join(last)[-400:])
    return path.name


def transcript_text(words):
    """The words as lines with their time ([m:ss]), a new line at a sentence end, a pause or ~30 words."""
    lines, cur, start = [], [], None
    for i, w in enumerate(words):
        if start is None:
            start = w["start"]
        cur.append(w["text"])
        gap = (words[i + 1]["start"] - w["end"]) if i + 1 < len(words) else 9
        if re.search(r"[.!?]$", w["text"]) or gap > 0.9 or len(cur) >= 30:
            lines.append("[%d:%02d] %s" % (int(start // 60), int(start % 60), " ".join(cur)))
            cur, start = [], None
    return "\n".join(lines) + ("\n" if lines else "")


def lesson_sheets(f: Path, a: Path, duration):
    """Frames from the whole video as contact sheets (5 x 4, left to right, top to bottom), at most ~200 frames."""
    every = max(3, math.ceil((duration or 60) / 200))
    for old in a.glob("sheet_*.jpg"):
        old.unlink()
    run_ffmpeg(["-i", str(f), "-vf", "fps=1/%d,scale=320:-2,tile=%dx%d" % (every, SHEET_COLS, SHEET_ROWS),
                "-fps_mode", "vfr", "-q:v", "4", str(a / "sheet_%02d.jpg")])
    return {"every": every, "cols": SHEET_COLS, "rows": SHEET_ROWS, "files": sorted(x.name for x in a.glob("sheet_*.jpg"))}


def lesson_job(job):
    d = lesson_folder(job["args"]["lesson"])
    if job["args"].get("url") and not job["args"].get("video"):
        styles.step(job, "downloading")
        job["args"]["video"] = download_video(job["args"]["url"], d / "videos", job)
        job["label"] = "Study " + job["args"]["video"]
    f = d / "videos" / job["args"]["video"]
    a = d / "analysis" / f.stem
    a.mkdir(parents=True, exist_ok=True)
    info = probe(f)
    styles.step(job, "transcribing")
    words = read_json(a / "words.json")
    if words is None:
        words = []
        if info["has_audio"]:
            def progress(fr, msg):
                styles.step(job, "transcribing: " + msg)
                job["progress"] = 0.1 + 0.65 * fr
            words = transcribe_media(f, a, progress)
        write_json(a / "words.json", words)
    (a / "transcript.txt").write_text(transcript_text(words), encoding="utf-8")
    job["progress"] = 0.8
    sheets = {"files": []}
    if info["has_video"]:
        styles.step(job, "frames")
        sheets = lesson_sheets(f, a, info["duration"])
    styles.step(job, "saving")
    write_json(a / "study.json", {"video": "videos/" + f.name, "duration": info["duration"], "width": info["width"],
                                  "height": info["height"], "words": len(words), "transcript": "transcript.txt",
                                  "sheets": sheets, "studied": time.strftime("%Y-%m-%d %H:%M")})


def guides_line(folder):
    """For a request run: the styles and lessons switched on for this project, so every request is done by them."""
    g = project_guides(Path(folder))
    styles_on, lessons_on = [], []
    for i in g["styles"]:
        d = styles_dir() / i
        if (d / "style.json").is_file():
            styles_on.append("\"%s\" (%s)" % ((read_json(d / "style.json") or {}).get("name") or i, d))
    for i in g["lessons"]:
        d = lessons_dir() / i
        if (d / LESSON_FILE).is_file():
            lessons_on.append("\"%s\" (%s)" % ((read_json(d / LESSON_FILE) or {}).get("name") or i, d))
    if not styles_on and not lessons_on:
        return ""
    parts = []
    if styles_on:
        parts.append("the style%s %s" % ("" if len(styles_on) == 1 else "s", ", ".join(styles_on)))
    if lessons_on:
        parts.append("the lesson%s %s" % ("" if len(lessons_on) == 1 else "s", ", ".join(lessons_on)))
    return (" This edit uses %s: read them first and do every request by them (CLAUDE.md, Styles and lessons switched on "
            "for an edit)." % " and ".join(parts))


STOPPABLE = ("style", "lesson", "short", "thumb")                      # a stopped study (or Short) leaves nothing half-written that matters
CHILD_NAMES = ("ffmpeg.exe", "ffprobe.exe", "python.exe", "pythonw.exe", "cmd.exe", "node.exe")


def job_processes(job):
    """The server's child processes a running job started (ffmpeg, Python, npx): created after it began. Jobs run one
    at a time on one worker, so those are its; a request's quick ffmpeg (a frame, a waveform) is left alone by name
    and start time only when it began earlier."""
    ps = ("Get-CimInstance Win32_Process -Filter 'ParentProcessId=%d' | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, "
          "$_.Name, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }" % os.getpid())
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, creationflags=NO_WINDOW, timeout=30)
    out = []
    for ln in r.stdout.splitlines():
        pid, name, ms = (ln.split() + ["", "", "0"])[:3]
        if name.lower() in CHILD_NAMES and ms.isdigit() and int(ms) / 1000 >= (job["started"] or 0) - 1:
            out.append(int(pid))
    return out


def stop_job(jid):
    """Stop a study: a queued one never starts; a running one has its processes ended (with their windows), again each
    second until the worker notices, since a step can start a new one in between."""
    job = _jobs.get(jid)
    if job and job["kind"] in ("shorts", "describe", "thumbrev") and job["status"] == "running":   # Finding Shorts: end its Claude Code
        job["stop"] = True
        proc = job["args"].get("_proc")
        if proc:
            if sys.platform == "win32":
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, creationflags=NO_WINDOW)
            else:
                proc.kill()
        activity("job", "stop", "Stopping: " + job["label"], "warn")
        return {"ok": True}
    if not job or job["kind"] not in STOPPABLE:
        return {"error": "nothing to stop"}
    activity("job", "stop", "Stopping: " + job["label"], "warn")
    if job["status"] == "queued":
        job["status"], job["message"], job["finished"] = "stopped", "stopped", time.time()
        return {"ok": True}
    if job["status"] != "running":
        return {"ok": True, "status": job["status"]}
    job["stop"] = True
    if sys.platform != "win32":
        return {"ok": True}
    threading.Thread(target=end_job, args=(job,), daemon=True).start()
    return {"ok": True}


def end_job(job):
    """End a running job's processes (and their windows), again each second until the worker notices it stopped."""
    for _ in range(30):
        if job["status"] != "running":
            return True
        if sys.platform == "win32":
            for pid in job_processes(job):
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)], capture_output=True, creationflags=NO_WINDOW)
        time.sleep(1)
    log_error("job", "%s did not stop within 30 s" % job["label"])
    return False


def cancel_import(p: Path, item_id):
    """Take out an import that isn't ready (waiting its turn, being prepared, or failed): its library entry, the copy the
    upload made in source/ and anything half-made in proxy/. The file it was imported from is not touched."""
    with _lock:
        lib = load_library(p)
        it = lib["items"].get(item_id)
        if it is None:
            return {"error": "no import %r" % item_id}
        if it.get("status") == "ready":
            return {"error": "%s is already imported" % it.get("name")}
        del lib["items"][item_id]
        lib["order"] = [i for i in lib.get("order", []) if i != item_id]
        write_json(p / LIBRARY_FILE, lib)
        shared = any(o.get("file") == it.get("file") for o in lib["items"].values())
        mine = [j for j in _jobs.values() if j["project"] == p.name and j["args"].get("item") == item_id
                and j["status"] in ("queued", "running")]
        for j in mine:
            j["stop"] = True
            if j["status"] == "queued":
                j["status"], j["message"], j["finished"] = "stopped", "cancelled", time.time()
    activity("server", "import", "Cancelled the import of %s in %s" % (it.get("name"), p.name), "warn")
    running = [j for j in mine if j["status"] == "running"]

    def clean():
        for j in running:
            end_job(j)
        files = [] if shared or not it.get("file") else [p / it["file"]]
        files += list((p / "proxy").glob(item_id + "*"))
        for f in files:
            for _ in range(10):                                 # Windows keeps a file locked a moment after ffmpeg ends
                try:
                    f.unlink(missing_ok=True)
                    break
                except OSError:
                    time.sleep(0.5)
            else:
                log_error("server", "could not remove %s after cancelling its import" % f)
    threading.Thread(target=clean, daemon=True).start()
    return {"ok": True}


# ---------- clean up a project after an export: its imported files to the Recycle Bin ----------
def media_usage(p: Path, edit=None):
    """{library id: "timeline" | "backup"} for every file the timeline uses: clips, B-roll, music and what hangs off them
    (re-recorded voice, presenter, green-screen background) count as "timeline"; B-roll alternatives (Swap) and a
    replaced clip kept to put back (`was`) count as "backup"."""
    use = {}

    def walk(x, backup):
        if isinstance(x, dict):
            s = x.get("src")
            if isinstance(s, str) and s:
                if backup:
                    use.setdefault(s, "backup")
                else:
                    use[s] = "timeline"
            for k, v in x.items():
                walk(v, backup or k in ("alts", "was"))
        elif isinstance(x, list):
            for v in x:
                walk(v, backup)
    e = edit if edit is not None else load_edit(p)
    for k in ("main", "broll", "music"):
        walk(e.get(k) or [], False)
    return use


def item_files(p: Path, it, lib_items):
    """Every file an imported item has in the project: its copy in source/ (unless another item shares it), its
    browser copy, filmstrip and waveform in proxy/, and its transcript."""
    files = []
    f = it.get("file")
    if f and not any(o is not it and o.get("file") == f and o.get("status") != "deleted" for o in lib_items.values()):
        files.append(p / f)
    files += sorted((p / "proxy").glob(it["id"] + "*"))
    files.append(p / "transcripts" / (it["id"] + ".json"))
    return [x for x in dict.fromkeys(files) if x.is_file()]


def cleanup_list(p: Path):
    """What Clean up shows: every imported file with its size on disk and whether the timeline uses it."""
    lib = load_library(p)
    items = lib["items"]
    use = media_usage(p)
    busy = {j["args"].get("item") for j in _jobs.values()
            if j["project"] == p.name and j["status"] in ("queued", "running") and j["args"].get("item")}
    out = []
    for iid in reversed([i for i in lib.get("order", []) if i in items]):
        it = items[iid]
        if it.get("status") in ("deleted", "preparing") or iid in busy:
            continue
        files = item_files(p, it, items)
        src = p / it["file"] if it.get("file") else None
        out.append({"id": iid, "name": it.get("name") or iid, "kind": it.get("kind"), "duration": it.get("duration"),
                    "size": sum(f.stat().st_size for f in files), "files": len(files),
                    "source": bool(src and src in files), "use": use.get(iid), "from_library": it.get("from_library"),
                    "version": it.get("version"), "added": it.get("added")})
    return {"items": out, "bin": sys.platform == "win32"}


def recycle(paths, permanent=False):
    """Files to the Recycle Bin (they can be restored from there), or deleted for good. Returns the ones that failed."""
    paths = [Path(x) for x in paths]
    if not paths:
        return []
    if permanent or sys.platform != "win32":
        failed = []
        for f in paths:
            try:
                f.unlink(missing_ok=True)
            except OSError:
                failed.append(f)
        return failed
    ps = ("Add-Type -AssemblyName Microsoft.VisualBasic; foreach ($f in ($env:ES_DEL -split \"`n\")) { if ($f) { try { "
          "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin') } catch {} } }")
    for _ in range(3):                                   # Windows keeps a file locked a moment after it was last read
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, text=True,
                           env=dict(os.environ, ES_DEL="\n".join(str(f) for f in paths)), creationflags=NO_WINDOW,
                           timeout=60 + 5 * len(paths))
        paths = [f for f in paths if f.exists()]
        if not paths:
            return []
        time.sleep(1)
    if r.returncode:
        log_error("server", "Recycle Bin: " + (r.stderr or r.stdout or "").strip()[-300:])
    return paths


def cleanup(p: Path, ids, permanent=False):
    """Take the chosen imports out of the project and their files to the Recycle Bin (or delete them for good). One
    the timeline still uses stays in library.json as status "deleted" (the clip shows "Media deleted"); the rest go."""
    with _lock:
        lib = load_library(p)
        items = lib["items"]
        use = media_usage(p)
        busy = {j["args"].get("item") for j in _jobs.values()
                if j["project"] == p.name and j["status"] in ("queued", "running") and j["args"].get("item")}
        pick = [i for i in dict.fromkeys(ids or []) if i in items and items[i].get("status") != "deleted" and i not in busy]
        plan = {i: item_files(p, items[i], items) for i in pick}
    size = sum(f.stat().st_size for fs in plan.values() for f in fs)
    failed = set(recycle([f for fs in plan.values() for f in fs], permanent))
    done, kept = [], []
    with _lock:
        lib = load_library(p)
        items = lib["items"]
        use = media_usage(p)
        for i, fs in plan.items():
            it = items.get(i)
            if it is None:
                continue
            if any(f in failed for f in fs):
                kept.append(it.get("name") or i)
                continue
            done.append(it.get("name") or i)
            if use.get(i):
                it.update(status="deleted", deleted_at=now_iso(), proxy=None, strip=None, transcript=None, progress=0)
            else:
                del items[i]
                lib["order"] = [x for x in lib.get("order", []) if x != i]
        write_json(p / LIBRARY_FILE, lib)
    freed = size - sum(f.stat().st_size for f in failed if f.exists())
    where = "deleted for good" if permanent or sys.platform != "win32" else "moved to the Recycle Bin"
    if done:
        activity("app", "cleanup", "Cleaned up %s: %d file%s (%.1f MB) %s" % (p.name, len(done), "" if len(done) == 1 else "s",
                 freed / 1e6, where), "warn", ", ".join(done)[:2000])
    if kept:
        log_error("server", "Clean up %s: could not remove %s (in use?)" % (p.name, ", ".join(kept)[:500]))
    return {"removed": done, "kept": kept, "bytes": freed, "where": where}


def deleted_on_timeline(p: Path, edit=None):
    """Names of deleted media the timeline still uses (an export can't render those)."""
    items = load_library(p)["items"]
    return [items[i].get("name") or i for i, u in media_usage(p, edit).items()
            if u == "timeline" and (items.get(i) or {}).get("status") == "deleted"]


def style_grade(name):
    """A grade per source in the open project that matches the style's colour (styles.match_grade)."""
    doc = styles.read_json(style_folder(name) / "style.json") or {}
    target = (doc.get("measured") or {}).get("colour")
    if not target:
        raise ValueError("this style has no colour measurements yet (add a reference video)")
    lib = load_library()["items"]
    out = {}
    for src in dict.fromkeys(c["src"] for c in load_edit().get("main") or []):
        it = lib.get(src)
        if not it or it.get("kind") != "video":
            continue
        f = PROJECT / (it.get("proxy") or it["file"])
        frames = styles.sample_frames(f, every=max(1.0, float(it.get("duration") or 0) / 24), limit=24)
        out[src] = styles.match_grade(target, frames)
    return out


_nvenc = []


def has_nvenc():
    if not _nvenc:
        try:
            r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                                "color=black:s=256x256:d=0.1", "-c:v", "h264_nvenc", "-f", "null", "-"],
                               capture_output=True, timeout=20, creationflags=NO_WINDOW)
            _nvenc.append(r.returncode == 0)
        except Exception:
            _nvenc.append(False)
    return _nvenc[0]


def clip_voice(c, items):
    """A main clip's re-recorded voice (the Clip tab's Re-record the voice): {src, at, gain, on}, used in place of the
    clip's own sound when it's on and its take is a ready import with sound; otherwise None."""
    v = c.get("voice")
    if not isinstance(v, dict) or v.get("on") is False:
        return None
    it = items.get(v.get("src"))
    return v if it and it.get("status") == "ready" and it.get("has_audio") else None


def export_loudness_pass(p: Path, edit, lib, out_path: Path, on_progress=None):
    """First pass of a two-pass loudnorm: render the mix without the loudness pass and measure it. A single-pass
    loudnorm lands about half a LU under -14 and its true peak can creep past -1 dBTP once encoded; with the measured
    values the export lands on -14 LUFS. None when it can't measure (the export then uses the single pass)."""
    tmp = out_path.with_name("." + out_path.stem + ".premix.m4a")
    try:
        export_edit(p, dict(edit, broll=[], text=[], export=dict(edit.get("export") or {}, loudnorm=False)), lib, tmp,
                    on_progress, _mode="audio")
        r = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-nostats", "-i", str(tmp), "-af",
                            "loudnorm=I=-14:TP=-2:LRA=11:print_format=json", "-f", "null", "-"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=NO_WINDOW)
        m = json.loads(r.stderr[r.stderr.rindex("{"):r.stderr.rindex("}") + 1])
        vals = {k: float(m[k]) for k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")}
        if not all(math.isfinite(v) for v in vals.values()) or vals["input_i"] < -70:
            return None   # silence: nothing to measure
        return {k: "%.2f" % v for k, v in vals.items()}
    except Exception as e:
        log_error("export", "Loudness measuring failed, using the single-pass loudness", repr(e))
        return None
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def export_size(opts, first):
    """The export's frame: `height` (720 default, or "source"), and `width` when it's set (a vertical Short: 1080 x 1920),
    otherwise the first clip's shape."""
    height = opts.get("height") or 720
    if height == "source":
        height = min(int(first.get("height") or 1080), 2160)
    height = int(height) // 2 * 2
    if opts.get("width"):
        return max(16, int(opts["width"]) // 2 * 2), height
    aspect = (first.get("width") or 16) / float(first.get("height") or 9)
    return int(round(height * aspect / 2)) * 2, height


def fill_chain(k, it, sp, fps, W, H, rf, label):
    """A main clip filling a frame of another shape (export.fill, the vertical Short): cropped around reframe x (the
    point kept in the middle, e.g. his face) when there is one, else set fitted over a blurred copy of itself."""
    sw, sh = int(it.get("width") or W), int(it.get("height") or H)
    head = "[%d:v]setpts=(PTS-STARTPTS)/%g,fps=%g," % (k, sp, fps)
    if isinstance(rf, dict) and isinstance(rf.get("x"), (int, float)):
        s = max(W / sw, H / sh)
        SW, SH = max(W, int(round(sw * s / 2)) * 2), max(H, int(round(sh * s / 2)) * 2)
        x = int(clamp_num(float(rf["x"]) * SW - W / 2, 0, SW - W))
        y = int(clamp_num(float(rf.get("y", 0.5)) * SH - H / 2, 0, SH - H))
        return ["%sscale=%d:%d,crop=%d:%d:%d:%d,setsar=1,format=yuv420p%s" % (head, SW, SH, W, H, x, y, label)]
    return blur_fit(head, label, W, H, "f" + label.strip("[]"))


def blur_fit(head, label, W, H, tag):
    """The whole picture fitted into the frame over a darkened, blurred copy filling it (the Shorts look for a 16:9
    picture in a 9:16 frame). head = the filters before it, starting with the input label."""
    return ["%ssplit=2[%sa][%sb]" % (head, tag, tag),
            "[%sa]scale=%d:%d:force_original_aspect_ratio=increase,crop=%d:%d,scale=%d:%d,boxblur=8:2,scale=%d:%d,"
            "eq=brightness=-0.12,setsar=1[%sc]" % (tag, W, H, W, H, max(2, W // 8 // 2 * 2), max(2, H // 8 // 2 * 2), W, H, tag),
            "[%sb]scale=%d:%d:force_original_aspect_ratio=decrease,setsar=1[%sd]" % (tag, W, H, tag),
            "[%sc][%sd]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p%s" % (tag, tag, label)]


def export_edit(p: Path, edit, lib, out_path: Path, on_progress=None, _mode="all", _frame=None, _frames=None):
    """Render the timeline: main clips back to back (picture + sound), B-roll over the picture (the main sound keeps
    playing), music mixed under, then loudness to -14 LUFS. Full-quality source files, not the browser copies.
    A long timeline goes in parts (export_in_parts): _mode "video" renders just the picture (to _frames frames at
    _frame = (W, H, fps)), "audio" just the sound."""
    items = lib["items"]
    main = [c for c in edit.get("main") or [] if c.get("src") in items and c["out"] > c["in"]]
    if not main:
        raise ValueError("the timeline is empty: put a clip on it first")
    if _mode == "all" and export_inputs(edit, main, items) > EXPORT_MAX_INPUTS:
        return export_in_parts(p, edit, lib, out_path, on_progress)
    opts = edit.get("export") or {}
    measured = None
    if _mode != "video" and opts.get("loudnorm", True):
        measured = export_loudness_pass(p, edit, lib, out_path, (lambda f: on_progress(0.1 * f)) if on_progress else None)
        if on_progress and measured:
            outer = on_progress
            on_progress = lambda f: outer(0.1 + 0.9 * f)
    first = items[main[0]["src"]]
    fps = float(opts.get("fps") or first.get("fps") or 30)
    W, H = export_size(opts, first)
    if _frame:
        W, H, fps = _frame
    inputs, chains, n_in = [], [], [0]

    def add_input(args):
        # Inputs under the project folder go in as relative paths (ffmpeg runs there): a long timeline's full paths
        # pass Windows' 32k command-line limit (WinError 206).
        root = str(p) + os.sep
        inputs.extend(a[len(root):] if isinstance(a, str) and a.startswith(root) else a for a in args)
        n_in[0] += 1
        return n_in[0] - 1

    def fit(label_in, label_out, cover):
        """Scale to the frame: letterboxed (main clips) or filling it (B-roll)."""
        mode = "increase" if cover else "decrease"
        tail = ",crop=%d:%d" % (W, H) if cover else ",pad=%d:%d:(ow-iw)/2:(oh-ih)/2:black" % (W, H)
        return "%ssetpts=PTS-STARTPTS,fps=%g,scale=%d:%d:force_original_aspect_ratio=%s%s,setsar=1,format=yuv420p%s" % (
            label_in, fps, W, H, mode, tail, label_out)

    lay, total = clip_layout(main, items)
    temps = []                                          # LUTs and vignette masks, removed after the render
    for L in lay:
        i, c, it = L["i"], L["c"], items[L["c"]["src"]]
        sp, ln = L["speed"], L["len"]
        span = c["out"] - c["in"]
        nxt = lay[i + 1] if i + 1 < len(lay) else None
        dip_in = L["trans"] if L["trans"] and not XFADE[L["trans"]["type"]] else None
        dip_out = nxt["trans"] if nxt and nxt["trans"] and not XFADE[nxt["trans"]["type"]] else None
        fi = max(float(c.get("fadeIn") or 0), dip_in["dur"] / 2 if dip_in else 0)
        fo = max(float(c.get("fadeOut") or 0), dip_out["dur"] / 2 if dip_out else 0)
        if _mode != "audio":
            # picture
            key = c.get("key") if isinstance(c.get("key"), dict) and c["key"].get("on") else None
            if it["kind"] == "image":
                k = add_input(["-loop", "1", "-framerate", "%g" % fps, "-t", "%.3f" % ln, "-i", str(p / it["file"])])
            elif it["kind"] != "audio":
                k = add_input(["-ss", "%.3f" % c["in"], "-t", "%.3f" % span, "-i", str(p / it["file"])])
            if it["kind"] == "audio":
                chains.append("color=black:s=%dx%d:r=%g:d=%.3f,format=yuv420p[vb%d]" % (W, H, fps, ln, i))
            elif key and it.get("width"):
                chains.extend(keyed_clip(p, key, it, items, k, i, ln, sp, W, H, fps, add_input, fit,
                                         fill=bool(opts.get("fill")), rf=c.get("reframe")))
            elif opts.get("fill"):
                chains.extend(fill_chain(k, it, sp, fps, W, H, c.get("reframe"), "[vb%d]" % i))
            else:
                chains.append("[%d:v]setpts=(PTS-STARTPTS)/%g,fps=%g,scale=%d:%d:force_original_aspect_ratio=decrease,"
                              "pad=%d:%d:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p[vb%d]" % (k, sp, fps, W, H, W, H, i))
            src_label = "[vb%d]" % i
            gr, legacy = c.get("grade"), c.get("color")
            if not grade.is_plain(gr, legacy):
                cube = out_path.with_name(".lut-%s.cube" % grade.grade_key(gr, legacy))
                if not cube.exists():
                    grade.write_cube(cube, gr, legacy)
                    temps.append(cube)
                chains.append("%sscale=in_color_matrix=auto:in_range=auto,format=gbrp,lut3d=file='%s':interp=trilinear[vg%d]" % (
                    src_label, filter_path(cube), i))
                src_label = "[vg%d]" % i
            vm = grade.vignette_mask(gr, W, H)
            if vm:
                mask = out_path.with_name(".vig-%s-%dx%d.png" % (grade.grade_key({"v": (gr or {}).get("vignette")}), W, H))
                if not mask.exists():
                    vm[0].save(mask)
                    temps.append(mask)
                km = add_input(["-loop", "1", "-framerate", "%g" % fps, "-t", "%.3f" % ln, "-i", str(mask)])
                chains.append("[%d:v]format=gbrp,setsar=1[vm%d]" % (km, i))
                chains.append("%sformat=gbrp[vp%d]" % (src_label, i))
                chains.append("[vp%d][vm%d]blend=all_mode=%s:shortest=1[vv%d]" % (i, i, vm[1], i))
                src_label = "[vv%d]" % i
            post = zoom_filters(c.get("zoom"), ln, W, H)
            if fi > 0:
                post.append("fade=t=in:st=0:d=%.3f:color=%s" % (fi, "white" if dip_in and dip_in["type"] == "dipwhite" else "black"))
            if fo > 0:
                post.append("fade=t=out:st=%.3f:d=%.3f:color=%s" % (max(0, ln - fo), fo, "white" if dip_out and dip_out["type"] == "dipwhite" else "black"))
            post += ["fps=%g" % fps, "trim=duration=%.3f" % ln, "setpts=PTS-STARTPTS", "format=yuv420p", "setsar=1"]
            chains.append("%s%s[v%d]" % (src_label, ",".join(post), i))
        if _mode != "video":
            # sound: its own window, moved by J/L cuts at either end
            a0 = -L["split"]                                   # J (split > 0) starts earlier, L (< 0) later
            a1 = -nxt["split"] if nxt else 0.0                 # the next clip's J ends this earlier, its L carries this on
            alen = ln + a1 - a0
            voice = clip_voice(c, items)                       # a re-recorded voice take replaces the clip's own sound
            gain = float(c.get("volume") or 0) + (float(voice.get("gain") or 0) if voice else 0)
            base = ["asetpts=PTS-STARTPTS", "aresample=48000", "aformat=sample_fmts=fltp:channel_layouts=stereo"]
            rest = []
            if c.get("clean"):                               # Clean up voice: rumble, noise, level (FilmCraft's
                rest += ["highpass=f=80", "afftdn=nf=-25", "acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2"]
            if c.get("mute"):
                rest.append("volume=0")
            elif gain:
                rest.append("volume=%gdB" % gain)
            if not L["split"] and not (nxt and nxt["split"]):
                if fi > 0:
                    rest.append("afade=t=in:st=0:d=%.3f" % fi)
                if fo > 0:
                    rest.append("afade=t=out:st=%.3f:d=%.3f" % (max(0, alen - fo), fo))
            rest += ["apad", "atrim=0:%.3f" % alen, "asetpts=PTS-STARTPTS"]
            if voice:
                # the take was recorded at timeline speed, lined up so its 0 s is source second voice.at of this clip:
                # the window's first source second is (c.in + a0 * speed), which is this far into the take
                vt0 = (c["in"] + a0 * sp - float(voice.get("at") or 0)) / sp
                vdur = float(items[voice["src"]].get("duration") or 0)
                if vt0 < vdur:
                    lead = ["adelay=%d|%d" % (round(-vt0 * 1000), round(-vt0 * 1000))] if vt0 < 0 else []
                    kv = add_input(["-ss", "%.3f" % max(0.0, vt0), "-t", "%.3f" % alen, "-i", str(p / items[voice["src"]]["file"])])
                    chains.append("[%d:a]%s[a%d]" % (kv, ",".join(base + lead + rest), i))
                else:
                    chains.append("aevalsrc=0|0:c=stereo:s=48000:d=%.3f,aformat=sample_fmts=fltp[a%d]" % (alen, i))
            elif it.get("has_audio"):
                af = base + atempo_filters(sp) + rest
                ka = add_input(["-ss", "%.3f" % max(0.0, c["in"] + a0 * sp), "-t", "%.3f" % (alen * sp), "-i", str(p / it["file"])])
                chains.append("[%d:a]%s[a%d]" % (ka, ",".join(af), i))
            else:
                chains.append("aevalsrc=0|0:c=stereo:s=48000:d=%.3f,aformat=sample_fmts=fltp[a%d]" % (alen, i))
    # join: a cross dissolve overlaps (xfade + acrossfade), everything else butts up (concat)
    vacc, aacc = "[v0]", "[a0]"
    for L in lay[1:]:
        i = L["i"]
        if L["trans"] and XFADE[L["trans"]["type"]]:
            d = L["trans"]["dur"]
            if _mode != "audio":
                # both sides on one clock first: concat hands on microseconds, a clip arrives in frames, and xfade refuses a mix
                chains.append("%ssettb=AVTB[xa%d]" % (vacc, i))
                chains.append("[v%d]settb=AVTB[xb%d]" % (i, i))
                chains.append("[xa%d][xb%d]xfade=transition=%s:duration=%.3f:offset=%.3f[jv%d]" % (
                    i, i, XFADE[L["trans"]["type"]], d, L["start"], i))
            if _mode != "video":
                chains.append("%s[a%d]acrossfade=d=%.3f:c1=tri:c2=tri[ja%d]" % (aacc, i, d, i))
        else:
            if _mode != "audio":
                chains.append("%s[v%d]concat=n=2:v=1:a=0[jv%d]" % (vacc, i, i))
            if _mode != "video":
                chains.append("%s[a%d]concat=n=2:v=0:a=1[ja%d]" % (aacc, i, i))
        vacc, aacc = "[jv%d]" % i, "[ja%d]" % i
    if _mode != "audio":
        chains.append("%snull[mv]" % vacc)
    if _mode != "video":
        chains.append("%sanull[ma]" % aacc)
    vlast = "[mv]"
    tpl_texts = []
    if _mode != "audio":
        for j, b in enumerate(edit.get("broll") or []):
            it = items.get(b.get("src"))
            dur = b.get("out", 0) - b.get("in", 0)
            if b.get("template") and not it and b.get("set"):
                continue
            if b.get("template") and not it and 0 < dur and b.get("at", 0) < total:
                # template B-roll: a black card with what to source written on it (the text goes in with the titles)
                dur = min(dur, total - b["at"])
                k = add_input(["-f", "lavfi", "-t", "%.3f" % dur, "-i", "color=c=black:s=%dx%d:r=%g" % (W, H, fps)])
                chains.append(fit("[%d:v]" % k, "[bf%d]" % j, cover=True))
                chains.append("[bf%d]setpts=PTS-STARTPTS+%.3f/TB[b%d]" % (j, b["at"], j))
                chains.append("%s[b%d]overlay=eof_action=pass:enable='between(t,%.3f,%.3f)'[ov%d]" % (
                    vlast, j, b["at"], b["at"] + dur - 0.001, j))
                vlast = "[ov%d]" % j
                tpl_texts.append({"at": b["at"], "in": 0, "out": dur, "text": (b.get("text") or "B-roll").strip(), "style": "tpl",
                                  "kind": styles.BROLL_KINDS.get(b.get("kind"), "")})
                continue
            if not it or dur <= 0 or b.get("at", 0) >= total or it["kind"] not in ("video", "image"):
                continue
            dur = min(dur, total - b["at"])
            if it["kind"] == "image":
                k = add_input(["-loop", "1", "-framerate", "%g" % fps, "-t", "%.3f" % dur, "-i", str(p / it["file"])])
            else:
                k = add_input(["-ss", "%.3f" % b["in"], "-t", "%.3f" % dur, "-i", str(p / it["file"])])
            ar = (it.get("width") or W) / float(it.get("height") or H)
            if opts.get("broll_fit") == "blur" and abs(ar - W / float(H)) > 0.15:
                chains.extend(blur_fit("[%d:v]setpts=PTS-STARTPTS,fps=%g," % (k, fps), "[bf%d]" % j, W, H, "bz%d" % j))
            else:
                chains.append(fit("[%d:v]" % k, "[bf%d]" % j, cover=True))
            # hold the last frame a moment: a 29.97 fps or late-starting clip runs out a frame before its slot,
            # and the main picture would flash through before the next B-roll (the enable window still ends it)
            hold = "tpad=stop_mode=clone:stop_duration=0.25," if it["kind"] == "video" else ""
            chains.append("[bf%d]%ssetpts=PTS-STARTPTS+%.3f/TB[b%d]" % (j, hold, b["at"], j))
            chains.append("%s[b%d]overlay=eof_action=pass:enable='between(t,%.3f,%.3f)'[ov%d]" % (
                vlast, j, b["at"], b["at"] + dur - 0.001, j))
            vlast = "[ov%d]" % j
    if _mode != "audio":
        for L in lay:
            vlast = presenter_overlay(p, L, items, vlast, chains, add_input, W, H, fps) or vlast
    if _mode != "video":
        mixes = ["[ma]"]
        speech = speech_regions(p, lay, items)
        for j, m in enumerate(edit.get("music") or []):
            it = items.get(m.get("src"))
            dur = m.get("out", 0) - m.get("in", 0)
            if not it or not it.get("has_audio") or dur <= 0 or m.get("at", 0) >= total:
                continue
            dur = min(dur, total - m["at"])
            k = add_input(["-ss", "%.3f" % m["in"], "-t", "%.3f" % dur, "-i", str(p / it["file"])])
            ms = int(round(m["at"] * 1000))
            # 1 s fades for music; an entry's own "fade" (sound effects: a few ms, so the hit keeps its attack)
            fade = min(float(m["fade"]) if m.get("fade") is not None else 1.0, dur / 4)
            fades = "afade=t=in:d=%.3f,afade=t=out:st=%.3f:d=%.3f," % (fade, max(0, dur - fade), fade) if fade > 0.001 else ""
            chains.append("[%d:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                          "volume=%gdB,%s%sadelay=%d|%d[m%d]" % (
                              k, float(m.get("gain", -18)), duck_filter(m, speech, dur), fades, ms, ms, j))
            mixes.append("[m%d]" % j)
        alast = "[ma]"
        if len(mixes) > 1:
            chains.append("%samix=inputs=%d:duration=first:normalize=0[mix]" % ("".join(mixes), len(mixes)))
            alast = "[mix]"
        if opts.get("loudnorm", True):
            if measured:   # second pass of a two-pass loudnorm: lands on -14 LUFS, true peak under -1 dBTP after AAC
                ln = "loudnorm=I=-14:TP=-2:LRA=11:measured_I=%(input_i)s:measured_TP=%(input_tp)s:measured_LRA=%(input_lra)s" \
                     ":measured_thresh=%(input_thresh)s:offset=%(target_offset)s" % measured
                # loudnorm runs at 192 kHz, so a sample limiter here catches the odd true peak it lets through
                ln += ",alimiter=limit=0.79:attack=1:release=50:level=false"
            else:
                ln = "loudnorm=I=-14:TP=-1.5:LRA=11"
            chains.append("%s%s,aresample=48000[aout]" % (alast, ln))
            alast = "[aout]"
    ass = out_path.with_name("." + out_path.stem + ".text.ass")
    texts = [] if _mode == "audio" else tpl_texts + [x for x in edit.get("text") or [] if isinstance(x, dict) and (x.get("text") or "").strip()
                                                 and x.get("at", 0) < total and x.get("out", 0) > x.get("in", 0)] \
        + broll_credit_texts(edit.get("broll"), items, total)
    if texts:
        ass.write_text(make_ass(texts, W, H), encoding="utf-8")
        chains.append("%ssubtitles=filename='%s':fontsdir='%s'[vtx]" % (vlast, filter_path(ass), filter_path(FONTS_DIR)))
        vlast = "[vtx]"
    if _mode == "video" and _frames:
        # a part: hold its last frame, then -frames:v cuts it to exactly its share of the whole video's frames
        # (its clips' own frame rounding can leave it one short, and every part after it would play a frame early)
        chains.append("%stpad=stop_mode=clone:stop_duration=1,format=yuv420p[vout]" % vlast)
    elif _mode != "audio":
        chains.append("%sformat=yuv420p[vout]" % vlast)
    graph = out_path.with_name("." + out_path.stem + ".filters.txt")
    graph.write_text(";\n".join(chains), encoding="utf-8")
    enc = (["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "19", "-b:v", "0"] if has_nvenc()
           else ["-c:v", "libx264", "-preset", "medium", "-crf", "18"])
    tmp = out_path.with_name("." + out_path.name)
    vargs = enc + ["-r", "%g" % fps, "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"]
    aargs = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
    if _mode == "video":
        outargs = ["-map", "[vout]"] + vargs + (["-frames:v", str(_frames)] if _frames else ["-t", "%.3f" % total]) + ["-an", "-f", "mp4"]
    elif _mode == "audio":
        outargs = ["-map", alast] + aargs + ["-t", "%.3f" % total, "-vn", "-f", "mp4"]
    else:
        outargs = ["-map", "[vout]", "-map", alast] + vargs + aargs + ["-t", "%.3f" % total, "-movflags", "+faststart", "-f", "mp4"]
    try:
        run_ffmpeg(inputs + ["-/filter_complex", str(graph)] + outargs + [str(tmp)], total, on_progress, cwd=str(p))
        os.replace(tmp, out_path)
    finally:
        for f in [graph, tmp, ass] + temps:
            try:
                f.unlink()
            except OSError:
                pass
    return {"file": "exports/" + out_path.name, "duration": round(total, 3), "width": W, "height": H, "fps": fps}


# ---------- the Library: Alex's own sound effects, music, B-roll, reaction images... reusable in every project ----------
# <projects>/_library/<category>/<file>. Any folder in it is a category (he can add his own in Explorer); files dropped
# straight in there show up too. index.json keeps what was read from each file (kind, length, size) and his tags.
ASSET_CATEGORIES = ["Sound effects", "Music", "B-roll", "Reactions", "Graphics", "Other"]
_assets_lock = threading.Lock()


def assets_dir():
    return PROJECTS / "_library"


def asset_categories():
    root = assets_dir()
    extra = sorted(d.name for d in (root.iterdir() if root.is_dir() else [])
                   if d.is_dir() and not d.name.startswith((".", "_")) and d.name not in ASSET_CATEGORIES)
    return ASSET_CATEGORIES + extra


def asset_category(name):
    """A category folder name, made safe; a new one is created."""
    name = re.sub(r"[^A-Za-z0-9 ._()-]+", "", str(name or "")).strip(" .") or "Other"
    d = assets_dir() / name[:60]
    d.mkdir(parents=True, exist_ok=True)
    return d


def asset_path(rel):
    """A file inside the library folder, refusing anything outside it."""
    rel = unquote(str(rel or "")).replace("\\", "/")
    if not rel or rel.startswith("/") or ".." in rel.split("/"):
        return None
    root = assets_dir().resolve()
    f = (root / rel).resolve()
    try:
        f.relative_to(root)
    except ValueError:
        return None
    return f if f.is_file() else None


def asset_kind(f: Path):
    ext = f.suffix.lower()
    ctype = mimetypes.guess_type(f.name)[0] or ""
    if ext in IMAGE_EXT:
        return "image"
    if ctype.startswith("audio/") or ext in BROWSER_AUDIO or ext in (".wav", ".flac", ".aif", ".aiff", ".ogg", ".opus", ".m4a", ".mp3"):
        return "audio"
    if ctype.startswith("video/") or ext in (".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"):
        return "video"
    return None


def read_asset(f: Path, rel):
    """What a library file is: kind, length, size, and a small picture for videos (in .thumbs/)."""
    kind = asset_kind(f)
    meta = {"kind": kind, "duration": None, "width": None, "height": None, "thumb": None}
    if kind == "image":
        try:
            from PIL import Image
            with Image.open(f) as im:
                meta["width"], meta["height"] = im.size
        except Exception:
            pass
    elif kind in ("audio", "video"):
        try:
            info = probe(f)
        except Exception:
            return meta
        meta.update(duration=info.get("duration"), width=info.get("width"), height=info.get("height"))
        if kind == "video" and not info.get("has_video"):
            meta["kind"] = "audio"
        elif kind == "video":
            th = assets_dir() / ".thumbs" / ("%s.jpg" % uuid.uuid5(uuid.NAMESPACE_URL, rel).hex[:16])
            th.parent.mkdir(exist_ok=True)
            t = min(1.0, (info.get("duration") or 0) / 3)
            r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "%.2f" % t, "-i", str(f), "-frames:v", "1",
                                "-vf", "scale=-2:120", "-q:v", "5", str(th)], capture_output=True, creationflags=NO_WINDOW)
            if r.returncode == 0 and th.is_file():
                meta["thumb"] = ".thumbs/" + th.name
    return meta


def list_assets():
    root = assets_dir()
    for c in ASSET_CATEGORIES:
        (root / c).mkdir(parents=True, exist_ok=True)
    with _assets_lock:
        idx = read_json(root / "index.json") or {}
        files = idx.get("files") if isinstance(idx.get("files"), dict) else {}
        out, seen, changed = [], set(), False
        cats = asset_categories()
        places = [(c, root / c) for c in cats] + [("Other", root)]
        for cat, d in places:
            for f in sorted(d.iterdir() if d.is_dir() else [], key=lambda x: x.name.lower()):
                if not f.is_file() or f.name.startswith((".", "~")) or f.name == "index.json" or not asset_kind(f):
                    continue
                rel = f.relative_to(root).as_posix()
                st = f.stat()
                m = files.get(rel)
                if not m or m.get("size") != st.st_size or m.get("mtime") != st.st_mtime_ns:
                    m = dict(read_asset(f, rel), size=st.st_size, mtime=st.st_mtime_ns, tags=(m or {}).get("tags") or [],
                             added=(m or {}).get("added") or now_iso())
                    files[rel] = m
                    changed = True
                seen.add(rel)
                out.append(dict(m, file=rel, name=f.name, category=cat))
        for rel in [r for r in files if r not in seen]:
            del files[rel]
            changed = True
        if changed:
            write_json(root / "index.json", {"files": files})
    return {"folder": str(root), "categories": cats, "items": out}


def save_asset(rel, tags=None, category=None):
    """His tags on a library file, and moving it to another category."""
    f = asset_path(rel)
    if not f:
        raise ValueError("no library file %r" % rel)
    root = assets_dir()
    with _assets_lock:
        idx = read_json(root / "index.json") or {}
        files = idx.get("files") if isinstance(idx.get("files"), dict) else {}
        m = files.pop(rel, None) or {}
        if tags is not None:
            m["tags"] = [t.strip()[:40] for t in (tags if isinstance(tags, list) else str(tags).split(",")) if t.strip()][:20]
        if category and category != (rel.split("/")[0] if "/" in rel else "Other"):
            target = unique_path(asset_category(category), f.name)
            f.rename(target)
            m["mtime"] = target.stat().st_mtime_ns
            rel = target.relative_to(root).as_posix()
        files[rel] = m
        write_json(root / "index.json", {"files": files})
    return rel


def remove_asset(rel):
    """Out of the library, into _library/.removed/ (not deleted: he can take it back from there)."""
    f = asset_path(rel)
    if not f:
        raise ValueError("no library file %r" % rel)
    bin_ = assets_dir() / ".removed"
    bin_.mkdir(exist_ok=True)
    f.rename(unique_path(bin_, f.name))
    activity("app", "library", "Removed %s from the library (kept in _library/.removed)" % rel)


def asset_from_project(item_id, category="B-roll", tags=None):
    """A file of the open project into his Library (a found B-roll he kept), tagged. The same file already there is
    kept as it is (its tags get the new ones)."""
    it = load_library(PROJECT)["items"].get(item_id)
    if not it:
        raise ValueError("no item %r in this project" % item_id)
    if it.get("from_library"):
        return it["from_library"]
    src = PROJECT / it["file"]
    name = safe_name(it.get("name") or src.name)
    d = asset_category(category)
    same = next((f for f in d.iterdir() if f.is_file() and f.name == name and f.stat().st_size == src.stat().st_size), None)
    if same:
        rel = same.relative_to(assets_dir()).as_posix()
    else:
        target = unique_path(d, name)
        shutil.copy2(src, target)
        rel = target.relative_to(assets_dir()).as_posix()
        activity("app", "library", "Added %s to the library from %s (%s)" % (target.name, PROJECT.name, d.name))
    list_assets()
    if tags:
        old = next((a.get("tags") or [] for a in list_assets()["items"] if a["file"] == rel), [])
        save_asset(rel, list(dict.fromkeys(old + [t for t in tags if t])))
    return rel


def broll_keys(new=None):
    """Which free stock keys Find B-roll has (Pexels, Pixabay), saving new ones to ~/.edit-studio/keys.json."""
    sys.path.insert(0, str(HERE))
    import broll_finder
    k = broll_finder.keys()
    if new:
        cur = {}
        try:
            cur = json.loads(broll_finder.KEYS.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        for name in ("pexels", "pixabay"):
            v = str(new.get(name) or "").strip()
            if v:
                cur[name] = v
        broll_finder.KEYS.parent.mkdir(parents=True, exist_ok=True)
        broll_finder.KEYS.write_text(json.dumps(cur, indent=1), encoding="utf-8")
        activity("app", "broll", "Saved stock footage keys: " + ", ".join(n for n in ("pexels", "pixabay") if new.get(n)))
        k = broll_finder.keys()
    return {"pexels": bool(k.get("pexels")), "pixabay": bool(k.get("pixabay"))}


def use_asset(rel):
    """A library file into the open project (copied into source/, like an import). The same file used again in this
    project is the item it already has."""
    f = asset_path(rel)
    if not f:
        raise ValueError("no library file %r" % rel)
    size = f.stat().st_size
    for it in load_library(PROJECT)["items"].values():
        if it.get("from_library") == rel and it.get("size") == size and it.get("status") != "error":
            return it
    target = unique_path(PROJECT / "source", f.name)
    shutil.copy2(f, target)
    activity("app", "library", "Used %s from the library in %s" % (rel, PROJECT.name))
    cat = rel.split("/")[0] if "/" in rel else "Other"
    return register_source(PROJECT, target, f.name, {"from_library": rel, "library_category": cat})


def register_source(p: Path, target: Path, name, extra=None):
    """A file now in <project>/source/: add it to library.json and queue its preparation."""
    ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    ext = target.suffix.lower()
    kind = "image" if ext in IMAGE_EXT else "audio" if ctype.startswith("audio/") or ext in BROWSER_AUDIO else "video"
    item_id = "s" + uuid.uuid4().hex[:8]
    item = {"id": item_id, "name": name, "file": "source/" + target.name, "kind": kind, "size": target.stat().st_size,
            "added": now_iso(), "status": "preparing", "progress": 0.0}
    item.update(extra or {})
    with _lock:
        lib = load_library(p)
        lib["items"][item_id] = item
        lib.setdefault("order", []).append(item_id)
        write_json(p / LIBRARY_FILE, lib)
    activity("server", "import", "Imported %s (%s, %.1f MB) into %s" % (name, kind, item["size"] / 1e6, p.name))
    add_job("prepare", p, "Import: " + name, item=item_id)
    return item


def run_queued_jobs():
    """Command-line use: run what is queued (and what those jobs queue) right here, printing each result."""
    while not _job_queue.empty():
        jid = _job_queue.get()[2]
        job = _jobs[jid]
        print("  %s ..." % job["label"], flush=True)
        job["status"], job["started"] = "running", time.time()
        p = PROJECTS / job["project"] if job["project"] != CLI_PROJECT[0].name else CLI_PROJECT[0]
        try:
            {"prepare": prepare, "transcribe": transcribe}[job["kind"]](p, job)
            job["status"] = "done"
        except Exception as e:
            job["status"], job["message"] = "error", str(e)[-400:]
            key = "status" if job["kind"] == "prepare" else "transcript_status"
            update_item(p, job["args"]["item"], **{key: "error", "message": str(e)[-400:]})
            print("    failed: " + job["message"], flush=True)


CLI_PROJECT = [Path(".")]


def r3(x):
    return round(x + 1e-9, 3)


# engine.js TRANSITIONS: the transition into a clip -> its ffmpeg xfade name (None: a dip, no overlap)
XFADE = {"dissolve": "fade", "dip": None, "dipwhite": None, "wipeleft": "wipeleft", "wiperight": "wiperight",
         "wipeup": "wipeup", "wipedown": "wipedown", "slideleft": "slideleft", "slideright": "slideright",
         "circleopen": "circleopen", "zoomin": "zoomin"}


def clip_layout(main, items):
    """The main track the way engine.js lays it out: lengths at each clip's speed, cross dissolves overlapping their
    neighbours (each at most half of either clip), J/L sound splits limited to the footage there is."""
    spd = lambda c: clamp_num(float(c.get("speed") or 1), 0.1, 8)
    ln = lambda c: max(0.0, (c["out"] - c["in"]) / spd(c))

    def trans(i):
        t = main[i].get("trans") if i else None
        if not isinstance(t, dict) or t.get("type") not in XFADE:
            return None
        d = min(float(t.get("dur") or 0.5), ln(main[i - 1]) / 2, ln(main[i]) / 2)
        return {"type": t["type"], "dur": r3(d)} if d > 0.02 else None

    def split(i):
        c = main[i]
        sv = float(c.get("split") or 0) if i else 0.0
        tr = trans(i)
        if not sv or (tr and XFADE[tr["type"]]):
            return 0.0
        prev = main[i - 1]
        if sv > 0:
            return r3(max(0.0, min(sv, c["in"] / spd(c), ln(prev) - 0.05)))
        dur = (items.get(prev["src"]) or {}).get("duration") or 0
        room = (dur - prev["out"]) / spd(prev) if dur else 0
        return -r3(max(0.0, min(-sv, room, ln(c) - 0.05)))
    out, t = [], 0.0
    for i, c in enumerate(main):
        tr = trans(i)
        start = t - tr["dur"] if tr and XFADE[tr["type"]] else t
        out.append({"c": c, "i": i, "start": start, "end": start + ln(c), "len": ln(c), "trans": tr, "speed": spd(c)})
        t = start + ln(c)
    for i, L in enumerate(out):
        L["split"] = split(i)
    return out, t


DUCK_BRIDGE, DUCK_MIN = 0.6, 0.2       # app.js speechRegions: the same numbers


def speech_regions(p, lay, items):
    """Where someone is talking on the timeline: the transcripts' words placed where their clips sit, gaps under
    DUCK_BRIDGE joined, blips under DUCK_MIN dropped (app.js speechRegions)."""
    words = []
    cache = {}
    for L in lay:
        it = items.get(L["c"]["src"]) or {}
        if not it.get("transcript"):
            continue
        tr = cache.setdefault(it["id"], read_json(p / it["transcript"]) or [])
        c, sp = L["c"], L["speed"]
        for w in tr:
            if c["in"] <= w["start"] < c["out"]:
                words.append((L["start"] + (w["start"] - c["in"]) / sp, L["start"] + (min(w["end"], c["out"]) - c["in"]) / sp))
    words.sort()
    out = []
    for a, b in words:
        if out and a - out[-1][1] < DUCK_BRIDGE:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out if b - a >= DUCK_MIN]


def duck_keyframes(regions, c0, c1, reduce_db, fade):
    """FilmCraft's duck_keyframes (audio-dsp/src/ducking.rs): (time, dB offset) points that pull a music item down by
    reduce_db under each region, ramping over fade seconds; regions whose ramps touch are merged."""
    fade = max(fade, 1e-3)
    down = -abs(reduce_db)
    groups = []
    for a, b in sorted(r for r in regions if r[1] > c0 and r[0] < c1):
        if groups and a - fade <= groups[-1][1] + fade:
            groups[-1][1] = max(groups[-1][1], b)
        else:
            groups.append([a, b])
    out = []

    def push(t, v):
        if t < c0 or t > c1:
            return
        if out and t <= out[-1][0] + 1e-9:
            out[-1] = (out[-1][0], v)
        else:
            out.append((t, v))
    dn = lambda a, t: down * min(max((t - (a - fade)) / fade, 0.0), 1.0)
    up = lambda b, t: down - down * min(max((t - b) / fade, 0.0), 1.0)
    for a, b in groups:
        if a - fade >= c0:
            push(a - fade, 0.0)
        else:
            push(c0, dn(a, c0))
        push(max(a, c0), down)
        if b < c1:
            push(b, down)
            if b + fade <= c1:
                push(b + fade, 0.0)
            else:
                push(c1, up(b, c1))
        else:
            push(c1, down)
    return out


def duck_filter(m, regions, dur):
    """The music item's ducking as a volume expression over its own time (0 at its start), or ''."""
    d = m.get("duck")
    if not isinstance(d, dict) or not d.get("on") or not regions:
        return ""
    at = float(m.get("at", 0))
    keys = duck_keyframes(regions, at, at + dur, float(d.get("amount") or 12), float(d.get("fade") or 0.4))
    terms = []
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t1 - t0 < 1e-6 or (abs(v0) < 1e-9 and abs(v1) < 1e-9):
            continue
        a, b = t0 - at, t1 - at
        terms.append("gte(t\\,%.3f)*lt(t\\,%.3f)*(%.3f+(%.3f)*(t-%.3f)/%.3f)" % (a, b, v0, v1 - v0, a, b - a))
    if not terms:
        return ""
    return "volume='pow(10\\,(%s)/20)':eval=frame," % "+".join(terms)


def measure_loudness(path: Path, start, length):
    """Integrated loudness (LUFS) of a stretch of a file's sound (ffmpeg ebur128), or None."""
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-ss", "%.3f" % start, "-t", "%.3f" % length, "-i", str(path),
                        "-vn", "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True, creationflags=NO_WINDOW)
    m = re.findall(r"I:\s+(-?[0-9.]+) LUFS", r.stderr)
    return float(m[-1]) if m else None


def edit_version(p: Path, rel):
    """A version (a render Claude made, or an export) becomes the timeline: one clip of the whole video, exported at
    its own size, so it can be trimmed, added to and asked about. The timeline before it is kept in history/ (never
    pruned) and `from_version.timeline` remembers the one to go back to (the cut the versions were made from)."""
    f = (p / str(rel)).resolve()
    if f.suffix.lower() != ".mp4" or f.parent not in ((p / "renders").resolve(), (p / "exports").resolve()) or not f.is_file():
        raise ValueError("no version %r" % rel)
    rel = "%s/%s" % (f.parent.name, f.name)
    it = next((i for i in load_library(p)["items"].values() if i.get("version") == rel and (p / i["file"]).exists()), None)
    if not it:
        (p / "source").mkdir(exist_ok=True)
        target = unique_path(p / "source", f.name)
        try:
            os.link(f, target)                                  # same drive: no second copy
        except OSError:
            shutil.copy2(f, target)
        it = register_source(p, target, f.name, {"version": rel})
    info = probe(f)
    cur = load_edit(p)
    h = p / "history"
    h.mkdir(exist_ok=True)
    before = None
    if cur.get("main"):
        before = "history/before-%s-%s.json" % (f.stem, datetime.now().strftime("%Y%m%d-%H%M%S"))
        write_json(p / before, cur)
    prev = cur.get("from_version") or {}
    side = read_json(f.with_suffix(".json")) or {}            # what the version was built from (Claude writes it)
    fps = info.get("fps") or 30
    new = {"version": 1, "main": [{"id": "c" + uuid.uuid4().hex[:6], "src": it["id"], "in": 0, "out": round(info["duration"], 3)}],
           "broll": [], "music": [], "text": [], "markers": [],
           "export": {"height": int(info.get("height") or 720), "fps": round(fps) if 10 <= fps <= 61 else 30, "loudnorm": True},
           "from_version": {"file": rel, "name": f.name, "source": side.get("source"), "opened": now_iso(),
                            "timeline": prev.get("timeline") or before, "before": before},
           "updated": now_iso()}
    snapshot_history(p)
    new = save_doc(p / EDIT_FILE, new)
    activity("server", "version", "Editing the version %s (the timeline before it is in %s)" % (f.name, before or "-"))
    return new


def version_back(p: Path):
    """Back to the timeline the versions were made from (the version's own edits are kept in history/)."""
    cur = load_edit(p)
    back = (cur.get("from_version") or {}).get("timeline")
    doc = read_json(p / back) if back else None
    if not doc:
        raise ValueError("there's no earlier timeline to go back to")
    write_json(p / "history" / ("before-back-%s.json" % datetime.now().strftime("%Y%m%d-%H%M%S")), cur)
    snapshot_history(p)
    doc = save_doc(p / EDIT_FILE, doc)
    activity("server", "version", "Back to the timeline from %s" % back)
    return doc


def snapshot_history(p: Path):
    """Keep the timeline as it was before this save, at most every 2 minutes, the last 60 (FilmCraft-style
    rolling versions)."""
    src = p / EDIT_FILE
    if not src.exists():
        return
    h = p / "history"
    h.mkdir(exist_ok=True)
    snaps = sorted(h.glob("edit-*.json"))
    if snaps and time.time() - snaps[-1].stat().st_mtime < 120:
        return
    shutil.copy2(src, h / ("edit-%s.json" % datetime.now().strftime("%Y%m%d-%H%M%S")))
    for old in sorted(h.glob("edit-*.json"))[:-60]:
        old.unlink()


def zoom_filters(z, ln, W, H):
    """Scale about a point (x, y) from `from` to `to` over the clip, like the preview's CSS transform."""
    if not isinstance(z, dict):
        return []
    z0, z1 = float(z.get("from") or 1), float(z.get("to") or 1)
    x, y = float(z.get("x") if z.get("x") is not None else 0.5), float(z.get("y") if z.get("y") is not None else 0.5)
    if z0 == 1 and z1 == 1:
        return []
    if abs(z1 - z0) < 1e-4:
        sw, sh = int(round(W * z0 / 2)) * 2, int(round(H * z0 / 2)) * 2
        return ["scale=%d:%d" % (sw, sh), "crop=%d:%d:%d:%d" % (W, H, int((sw - W) * x), int((sh - H) * y))]
    zt = "(%g+(%g)*min(t/%g\\,1))" % (z0, z1 - z0, max(ln, 0.001))
    return ["scale=w='trunc(%d*%s/2)*2':h='trunc(%d*%s/2)*2':eval=frame" % (W, zt, H, zt),
            "crop=%d:%d:x='(in_w-%d)*%g':y='(in_h-%d)*%g'" % (W, H, W, x, H, y)]


def atempo_filters(sp):
    if abs(sp - 1) < 1e-6:
        return []
    out, f = [], sp
    while f > 2:
        out.append("atempo=2")
        f /= 2
    while f < 0.5:
        out.append("atempo=0.5")
        f /= 0.5
    return out + ["atempo=%.5f" % f]


def filter_path(path: Path):
    """A path inside a filter graph option: forward slashes, the drive colon escaped."""
    return str(path).replace("\\", "/").replace(":", "\\:")


TEXT_ASS = {   # (size, alignment, margin V, bold, box) relative to the frame height; matches text.js / app.css
    "title": (0.085, 5, 0.0, True, False),
    "lower": (0.048, 1, 0.10, False, True),
    "caption": (0.06, 2, 0.09, True, False),
    "top": (0.055, 8, 0.07, True, False),
    "tpl": (0.05, 5, 0.0, True, False),           # a B-roll placeholder's description, centred on black
    "short": (0.05, 2, 0.30, True, False),        # a vertical Short's captions: big, above the Shorts buttons (render only)
    "shorthook": (0.04, 8, 0.12, True, True),     # a vertical Short's hook line, top centre on a bar (render only)
}
FONTS_DIR = Path(__file__).resolve().parent / "studio" / "fonts"   # Press Start 2P (the credit); system fonts still load


def credit_ass(x, W, H, ts):
    """The credit on B-roll from someone else's video, in Alex's credit look (the Retro Game Corps credit, build_credit.py):
    capitals in Press Start 2P on a burgundy chip with a gold left edge, bottom left. At 720p the chip is 34 px from the
    left and bottom, 46 px tall, the text 20 px and 20 px in. The font is monospaced (each letter 1 em wide), so the
    chip's width is known without measuring. Matches app.css .tx-credit."""
    s = H / 720.0
    text = " ".join((x.get("text") or "").split()).upper()
    fs, ch = round(20 * s), round(46 * s)
    X, Y = round(34 * s), H - round(34 * s) - ch
    cw = round(len(text) * 20 * s + 36 * s)
    a, e = ts(x["at"]), ts(x["at"] + x["out"] - x["in"])
    body = text.replace("\\", "\\\\").replace("{", "(").replace("}", ")")
    rect = lambda w, h: "m 0 0 l %d 0 l %d %d l 0 %d" % (w, w, h, h)
    return ["Dialogue: 0,%s,%s,creditbox,,0,0,0,,{\\an7\\pos(%d,%d)\\1c&H150167&\\1a&H14&\\fad(150,150)\\p1}%s" % (a, e, X, Y, rect(cw, ch)),
            "Dialogue: 1,%s,%s,creditbox,,0,0,0,,{\\an7\\pos(%d,%d)\\1c&H3DC2FF&\\fad(150,150)\\p1}%s" % (a, e, X, Y, rect(max(2, round(6 * s)), ch)),
            "Dialogue: 2,%s,%s,credit,,0,0,0,,{\\an4\\pos(%d,%d)\\fad(150,150)}%s" % (a, e, X + round(20 * s), Y + ch / 2.0 + round(1 * s), body)]


def broll_on_screen(b):
    """The bottom-left credit a B-roll entry carries (found/source .on_screen), or "" (matches text.js brollOnScreen)."""
    f = b.get("found") or b.get("source")
    if not isinstance(f, dict) or f.get("hide_credit") or not isinstance(f.get("on_screen"), str):
        return ""
    return f["on_screen"].strip()


def broll_credit_texts(broll, items, total):
    """Text entries (style "credit") for the B-roll that carries an on-screen credit, for the stretches where that clip
    is the one on top (a later entry covering it hides its credit too)."""
    def span(b):
        it = items.get(b.get("src"))
        drawn = (it and it.get("kind") in ("video", "image")) or (b.get("template") and not it and not b.get("set"))
        a, d = float(b.get("at", 0)), float(b.get("out", 0)) - float(b.get("in", 0))
        return (a, min(a + d, total)) if drawn and d > 0 and a < total else None
    spans = [span(b) if isinstance(b, dict) else None for b in broll or []]
    out = []
    for j, b in enumerate(broll or []):
        text = spans[j] and items.get(b.get("src")) and broll_on_screen(b)
        if not text:
            continue
        parts = [spans[j]]
        for s in spans[j + 1:]:
            if s:
                parts = [q for a, e in parts for q in ((a, min(e, s[0])), (max(a, s[1]), e)) if q[1] - q[0] > 0.05]
        out += [{"at": a, "in": 0, "out": e - a, "text": text, "style": "credit"} for a, e in parts]
    return out
TPL_LABEL = "B-ROLL TO SOURCE"


def make_ass(texts, W, H):
    def ts(t):
        t = max(0.0, t)
        return "%d:%02d:%05.2f" % (int(t // 3600), int(t % 3600 // 60), t % 60)
    lines = ["[Script Info]", "ScriptType: v4.00+", "PlayResX: %d" % W, "PlayResY: %d" % H, "WrapStyle: 0", "",
             "[V4+ Styles]",
             "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
             "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, "
             "MarginR, MarginV, Encoding"]
    for name, (size, align, mv, bold, box) in TEXT_ASS.items():
        if box:
            lines.append("Style: %s,Segoe UI Semibold,%d,&H00FFFFFF,&H00FFFFFF,&H60000000,&H60000000,0,0,0,0,100,100,0,0,3,%d,0,%d,%d,%d,%d,1" % (
                name, round(size * H), max(2, round(0.011 * H)), align, round(0.06 * W),
                round(0.07 * W), round(mv * H)))
        else:
            lines.append("Style: %s,Segoe UI,%d,&H00FFFFFF,&H00FFFFFF,&H00000000,&H90000000,%d,0,0,0,100,100,0,0,1,%.1f,%.1f,%d,%d,%d,%d,1" % (
                name, round(size * H), -1 if bold else 0, max(1.0, 0.0045 * H), 0.002 * H, align, round(0.07 * W),
                round(0.07 * W), round(mv * H)))
    lines.append("Style: credit,Press Start 2P,%d,&H00E3F3FF,&H00FFFFFF,&H00000000,&H0009002B,0,0,0,0,100,100,0,0,1,0,%d,4,0,0,0,1" % (
        round(20 * H / 720.0), max(1, round(2 * H / 720.0))))
    lines.append("Style: creditbox,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1")
    lines += ["", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]
    for x in sorted(texts, key=lambda x: x["at"]):
        if x.get("style") == "credit":
            lines += credit_ass(x, W, H, ts)
            continue
        style = x.get("style") if x.get("style") in TEXT_ASS else "title"
        body = (x.get("text") or "").replace("\\", "\\\\").replace("{", "(").replace("}", ")").replace("\r", "").replace("\n", "\\N")
        if style == "tpl":
            label = TPL_LABEL + (" · " + x["kind"].upper() if x.get("kind") else "")
            body = "{\\fs%d\\c&HA6A09A&}%s\\N{\\r}" % (round(0.03 * H), label) + body
        col = x.get("color")
        if isinstance(col, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", col):
            body = "{\\c&H%s%s%s&}" % (col[5:7], col[3:5], col[1:3]) + body
        left = x.get("left")                     # a lower third moved right (beside a presenter): share of the width
        ml = round(min(max(float(left), 0), 0.8) * W) if isinstance(left, (int, float)) and style == "lower" else 0
        lines.append("Dialogue: 0,%s,%s,%s,,%d,0,0,,%s" % (ts(x["at"]), ts(x["at"] + x["out"] - x["in"]), style, ml, body))
    return "\n".join(lines) + "\n"


def make_wave(p: Path, it):
    """The sound's shape for the timeline: the loudest sample of every 10 ms, scaled 0-255 (cached in proxy/)."""
    import array
    out = p / "proxy" / ("%s-wave.json" % it["id"])
    if out.exists():
        return read_json(out)
    src = p / (it.get("proxy") or it["file"])
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "-"],
                       capture_output=True, creationflags=NO_WINDOW)
    a = array.array("h", r.stdout[: len(r.stdout) // 2 * 2])
    peaks = [max(abs(min(a[k:k + 40], default=0)), abs(max(a[k:k + 40], default=0))) for k in range(0, len(a), 40)]
    top = max(peaks or [1]) or 1
    wave = [min(255, int(255 * v / top)) for v in peaks]
    write_json(out, wave)
    return wave


def key_yuv(rgb):
    """A key colour as BT.709 limited-range Y, U, V (0-255): what ffmpeg chromakey compares an HD frame's chroma to.
    The app's live preview uses the same maths, so the export matches what was tuned there."""
    r, g, b = (v / 255.0 for v in rgb)
    y = 16 + 219 * (0.2126 * r + 0.7152 * g + 0.0722 * b)
    u = 128 + 224 * (-0.1146 * r - 0.3854 * g + 0.5 * b)
    v = 128 + 224 * (0.5 * r - 0.4542 * g - 0.0458 * b)
    return [int(round(clamp_num(x, 0, 255))) for x in (y, u, v)]


def clamp_num(x, lo, hi):
    return max(lo, min(hi, x))


EXPORT_MAX_INPUTS = 60      # more files than this in one ffmpeg run and a long 1080p timeline runs out of memory
EXPORT_PART_SECONDS = 45    # picture parts of about this long (cut only where two clips butt together)
EXPORT_PART_CLIPS = 12      # and at most this many main clips each


def export_inputs(edit, main, items):
    """About how many files one ffmpeg run would open for this timeline (each clip twice: picture and sound)."""
    n = 2 * len(main) + sum(1 for c in main if isinstance(c.get("key"), dict) and c["key"].get("on") and (c["key"].get("bg") or {}).get("src"))
    n += sum(1 for b in edit.get("broll") or [] if b.get("src") in items or b.get("template"))
    n += sum(1 for c in main if isinstance(c.get("presenter"), dict) and c["presenter"].get("on") is not False
             and c["presenter"].get("src") in items)
    return n + len(edit.get("music") or [])


def _window(entries, t0, t1):
    """B-roll / text entries cut to the window t0..t1 and moved to start at 0 (each keeps its other fields)."""
    out = []
    for e in entries or []:
        if not isinstance(e, dict):
            continue
        a, d = float(e.get("at", 0)), float(e.get("out", 0)) - float(e.get("in", 0))
        s0, s1 = max(a, t0), min(a + d, t1)
        if d <= 0 or s1 - s0 < 0.02:
            continue
        x = dict(e)
        x["at"] = round(s0 - t0, 3)
        x["in"] = round(float(e.get("in", 0)) + (s0 - a), 3)
        x["out"] = round(x["in"] + (s1 - s0), 3)
        out.append(x)
    return out


def export_in_parts(p: Path, edit, lib, out_path: Path, on_progress=None):
    """A long timeline: the picture rendered in parts (each its own small ffmpeg run, cut only where two clips butt
    together with no transition), the sound rendered once for the whole video (J/L cuts, music, ducking and loudness
    exactly as in one piece), then joined without re-encoding."""
    items = lib["items"]
    main = [c for c in edit.get("main") or [] if c.get("src") in items and c["out"] > c["in"]]
    lay, total = clip_layout(main, items)
    opts = edit.get("export") or {}
    first = items[main[0]["src"]]
    fps = float(opts.get("fps") or first.get("fps") or 30)
    W, H = export_size(opts, first)
    # where the parts start: a clip with no transition into it, once the part so far is long enough
    starts = [0]
    for L in lay[1:]:
        cur = starts[-1]
        if L["trans"]:
            continue
        if L["start"] - lay[cur]["start"] >= EXPORT_PART_SECONDS or L["i"] - cur >= EXPORT_PART_CLIPS:
            starts.append(L["i"])
    bounds = [lay[k]["start"] for k in starts] + [total]
    work = out_path.with_name("." + out_path.stem + ".parts")
    work.mkdir(exist_ok=True)
    done = [0.0]
    weight_audio = 0.08

    def step(base, share):
        return (lambda f: on_progress(min(0.99, base + share * f))) if on_progress else None
    activity("server", "export", "Long timeline (%d clips, %d B-roll, %.0f s): exporting in %d parts" % (
        len(main), len(edit.get("broll") or []), total, len(starts)))
    try:
        audio = work / "sound.m4a"
        sub = dict(edit, broll=[], text=[])
        export_edit(p, sub, lib, audio, step(0, weight_audio), _mode="audio")
        parts = []
        # each part starts on a frame of the whole video (the first frame at or after its first clip's start), so the
        # parts' frames are the one-piece export's frames: no drift, and no part a frame early or late
        tick = lambda t: int(math.ceil(t * fps - 1e-6))
        ticks = [0] + [tick(t) for t in bounds[1:-1]] + [int(round(total * fps))]
        for n, k in enumerate(starts):
            g0, g1 = ticks[n] / fps, ticks[n + 1] / fps
            end = starts[n + 1] if n + 1 < len(starts) else len(main)
            sub = {"version": 1, "main": [dict(c) for c in main[k:end]], "broll": _window(edit.get("broll"), g0, g1),
                   "text": _window(edit.get("text"), g0, g1), "music": [], "export": dict(opts, loudnorm=False)}
            c0 = sub["main"][0]
            c0.pop("trans", None)
            c0.pop("split", None)
            late = g0 - bounds[n]                                   # under a frame: start the first clip that much in
            if late > 0.0005 and c0["out"] - c0["in"] > late * float(c0.get("speed") or 1) + 0.02:
                c0["in"] = round(c0["in"] + late * float(c0.get("speed") or 1), 4)
            frames = ticks[n + 1] - ticks[n]
            t0, t1 = g0, g1
            part = work / ("part-%03d.mp4" % n)
            base = weight_audio + (1 - weight_audio - 0.02) * t0 / total
            export_edit(p, sub, lib, part, step(base, (1 - weight_audio - 0.02) * (t1 - t0) / total), _mode="video",
                        _frame=(W, H, fps), _frames=frames)
            parts.append(part)
        lst = work / "parts.txt"
        lst.write_text("".join("file '%s'\n" % q.name for q in parts), encoding="utf-8")
        tmp = out_path.with_name("." + out_path.name)
        run_ffmpeg(["-f", "concat", "-safe", "0", "-i", str(lst), "-i", str(audio), "-map", "0:v", "-map", "1:a",
                    "-c", "copy", "-t", "%.3f" % total, "-movflags", "+faststart", "-f", "mp4", str(tmp)], total, None, cwd=str(work))
        os.replace(tmp, out_path)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {"file": "exports/" + out_path.name, "duration": round(total, 3), "width": W, "height": H, "fps": fps,
            "parts": len(starts)}


def presenter_box(pr, it, W, H):
    """Where a clip's presenter sits: (x, y, w, h) in pixels. h = its height as a share of the frame; x, y = 0 left/top
    ... 1 right/bottom edge (like the key's fg)."""
    h = int(round(min(max(float(pr.get("h") or 0.42), 0.1), 1.0) * H / 2)) * 2
    w = int(round(h * float(it.get("width") or 16) / float(it.get("height") or 9) / 2)) * 2
    x = int(round(min(max(float(pr.get("x", 0)), 0), 1) * (W - w)))
    y = int(round(min(max(float(pr.get("y", 1)), 0), 1) * (H - h)))
    return x, y, w, h


def presenter_overlay(p, L, items, vlast, chains, add_input, W, H, fps):
    """A main clip's presenter (edit.json "presenter": {src, at, x, y, h, key, on}): a video of the presenter on a flat
    key colour, drawn keyed over everything but the text while the clip is on screen. Like a re-recorded voice it is
    in step with the clip's source: at source second s it shows (s - at) / speed of its own file, so trims and splits
    keep it in sync. Returns the new picture label, or None when the clip has none."""
    c, i = L["c"], L["i"]
    pr = c.get("presenter")
    if not isinstance(pr, dict) or pr.get("on") is False:
        return None
    it = items.get(pr.get("src"))
    if not it or it.get("kind") != "video" or not it.get("duration"):
        return None
    sp, ln, start = L["speed"], L["len"], L["start"]
    t0 = (c["in"] - float(pr.get("at") or 0)) / sp            # its own second at the clip's first frame
    skip = max(0.0, -t0)                                       # it starts later than the clip
    t0 = max(0.0, t0)
    dur = min(ln - skip, float(it["duration"]) - t0)
    if dur <= 0.02:
        return None
    x, y, w, h = presenter_box(pr, it, W, H)
    col = pr.get("key") or [0, 255, 0]
    k = add_input(["-ss", "%.3f" % t0, "-t", "%.3f" % (dur + 0.1), "-i", str(p / it["file"])])
    # colorkey (RGB distance), not chromakey: chromakey let white and black go part see-through (the eyes, the pupils).
    # despill after it takes the key colour off the half-keyed edge pixels (they showed as a green outline, r279)
    # tpad holds its last frame a moment: a render that ends at the clip's end gives a frame too few after the seek,
    # and the presenter blinked out on the cut's last frame (r301); the enable window still ends it
    chains.append("[%d:v]setpts=PTS-STARTPTS,fps=%g,tpad=stop_mode=clone:stop_duration=0.25,"
                  "scale=%d:%d:flags=lanczos,format=rgba,"
                  "colorkey=color=0x%02X%02X%02X:similarity=%.4f:blend=%.4f,format=gbrap,"
                  "despill=type=%s:mix=0.5:expand=0,setpts=PTS-STARTPTS+%.3f/TB[pr%d]" % (
                      k, fps, w, h, int(col[0]), int(col[1]), int(col[2]),
                      clamp_num(float(pr.get("similarity") or 0.3), 0.01, 1),
                      clamp_num(float(pr.get("blend") or 0.1), 0, 1),
                      "blue" if int(col[2]) > int(col[1]) else "green", start + skip, i))
    chains.append("%s[pr%d]overlay=x=%d:y=%d:eof_action=pass:format=auto:enable='between(t,%.3f,%.3f)'[po%d]" % (
        vlast, i, x, y, start + skip, start + skip + dur - 0.001, i))
    return "[po%d]" % i


def keyed_clip(p, key, it, items, k, i, dur, sp, W, H, fps, add_input, fit, fill=False, rf=None):
    """A green-screen clip: the picture fitted into the frame, cropped (garbage matte), keyed and de-spilled, over its
    background (an image or a looping video filling the frame; black without one). Returns filter chains for [v<i>]."""
    sw, sh = int(it["width"]), int(it["height"])
    fg = key.get("fg") if isinstance(key.get("fg"), dict) else {}          # where you sit: size and place (key.js fgPlace)
    fs = clamp_num(float(fg.get("scale") or 1), 0.2, 1)
    fx = clamp_num(float(0.5 if fg.get("x") is None else fg["x"]), -1, 2)   # past 0..1 the picture runs off the frame
    fy = clamp_num(float(0.5 if fg.get("y") is None else fg["y"]), -1, 2)
    f = (max if fill else min)(W / sw, H / sh) * fs                     # fill: a vertical Short, cropped to the frame
    fw, fh = int(round(sw * f / 2)) * 2, int(round(sh * f / 2)) * 2
    crop = [clamp_num(float(x or 0), 0, 0.45) for x in (key.get("crop") or [0, 0, 0, 0])]
    cx, cy = int(fw * crop[0]), int(fh * crop[1])
    cw, ch = max(2, fw - cx - int(fw * crop[2])), max(2, fh - cy - int(fh * crop[3]))
    ox, oy = int(round((W - fw) * fx)) + cx, int(round((H - fh) * fy)) + cy
    if fill and fw > W and isinstance(rf, dict) and isinstance(rf.get("x"), (int, float)) and not fg:
        ox = int(clamp_num(W / 2 - float(rf["x"]) * fw, W - fw, 0)) + cx  # his face (reframe x) in the middle
    color = key.get("color") or [0, 177, 64]
    yy, uu, vv = key_yuv(color)
    blue = color[2] > color[1]
    sim = clamp_num(float(key.get("similarity", 0.12)), 0.01, 1)
    blend = clamp_num(float(key.get("blend", 0.06)), 0, 1)
    spill = clamp_num(float(key.get("spill", 0.6)), 0, 1)
    chains = ["[%d:v]setpts=(PTS-STARTPTS)/%g,fps=%g,scale=%d:%d:out_color_matrix=bt709:out_range=tv,crop=%d:%d:%d:%d,"
              "format=yuva444p,chromakey=color=0x%02X%02X%02X:similarity=%.4f:blend=%.4f:yuv=1,format=gbrap,"
              "despill=type=%s:mix=0.5:expand=0:%s=%.3f[kf%d]" % (
                  k, sp, fps, fw, fh, cw, ch, cx, cy, yy, uu, vv, sim, blend, "blue" if blue else "green",
                  "blue" if blue else "green", -spill, i)]
    bg = key.get("bg") or {}
    b = items.get(bg.get("src")) if isinstance(bg, dict) else None
    if b and b.get("kind") == "image":
        kb = add_input(["-loop", "1", "-framerate", "%g" % fps, "-t", "%.3f" % dur, "-i", str(p / b["file"])])
        chains.append(fit("[%d:v]" % kb, "[kb%d]" % i, cover=True))
    elif b and b.get("kind") == "video":
        kb = add_input(["-stream_loop", "-1", "-ss", "%.3f" % float(bg.get("in") or 0), "-t", "%.3f" % dur, "-i", str(p / b["file"])])
        chains.append(fit("[%d:v]" % kb, "[kb%d]" % i, cover=True))
    else:
        chains.append("color=black:s=%dx%d:r=%g:d=%.3f,format=yuv420p[kb%d]" % (W, H, fps, dur, i))
    chains.append("[kb%d][kf%d]overlay=x=%d:y=%d:format=auto:eof_action=pass,format=yuv420p,setsar=1,"
                  "trim=duration=%.3f[vb%d]" % (i, i, ox, oy, dur, i))
    return chains


def export_xml(p: Path):
    """The timeline as Final Cut Pro 7 XML for Premiere Pro / DaVinci Resolve, in exports/."""
    out = unique_path(p / "exports", "%s-premiere-resolve.xml" % p.name)
    return interchange.export_fcp7(p, load_edit(p), load_library(p), out, clip_layout, speech_regions, duck_keyframes)


def export_name(p: Path):
    return unique_path(p / "exports", "%s-%s.mp4" % (p.name, datetime.now().strftime("%Y%m%d-%H%M")))


def export_job(p: Path, job):
    out = export_name(p)
    job["message"] = "rendering " + out.name
    return export_edit(p, load_edit(p), load_library(p), out, lambda f: job.update(progress=f))


# ---------- the Short analyzer: the best moments for vertical Shorts (shorts.py), and making one ----------
SHORTS_FILE = "shorts.json"                      # what the Shorts tab shows: the moments found, and the versions made
SHORT_SIZES = {"1080": (1080, 1920), "720": (720, 1280)}
_face_cascade = []


def timeline_words(p: Path, main, items, energy=False):
    """Every word said on these main clips, on their timeline: [{t, end, text, energy?}] (energy: how loud that word
    is, 0-255, from the cached waveform), the layout and the length. Muted clips say nothing."""
    lay, total = clip_layout(main, items)
    cache, waves, out = {}, {}, []
    for L in lay:
        c = L["c"]
        src = c.get("src")
        it = items.get(src) or {}
        if src not in cache:
            d = read_json(p / "transcripts" / (str(src) + ".json")) or []
            if isinstance(d, dict):
                d = d.get("words") or []
            cache[src] = [w for w in d if isinstance(w, dict) and str(w.get("text") or "").strip()]
        if energy and src not in waves:
            try:
                waves[src] = make_wave(p, it) if it.get("status") == "ready" and it.get("has_audio") else None
            except Exception as e:                           # no energy for this one: the words still count
                waves[src] = None
                log_error("shorts", "Couldn't read the sound of %s" % it.get("name"), repr(e))
        if c.get("mute"):
            continue
        for w in cache[src]:
            ws = float(w.get("start") or 0)
            if not (c["in"] <= ws < c["out"]):
                continue
            t = L["start"] + (ws - c["in"]) / L["speed"]
            if out and t < out[-1]["t"] + 0.01:                 # a dissolve shows both clips: each word once
                continue
            we = float(w.get("end") or ws)
            end = min(L["end"], L["start"] + (we - c["in"]) / L["speed"])
            x = {"t": r3(t), "end": r3(max(end, t + 0.05)), "text": str(w["text"]).strip()}
            wv = waves.get(src)
            if wv:
                seg = wv[int(ws * 100):max(int(ws * 100) + 1, int(we * 100))]
                if seg:
                    x["energy"] = sum(seg) / len(seg)
            out.append(x)
    return out, lay, total


def short_assets(edit, lib):
    """The pictures this video already has, for cutaways: its B-roll (with what each shows) and the imported videos and
    images the timeline doesn't use. Ids A1, A2… for Claude."""
    items, out = lib["items"], []
    for b in edit.get("broll") or []:
        it = items.get(b.get("src")) if isinstance(b, dict) else None
        if not it or it.get("status") != "ready" or it.get("kind") not in ("video", "image"):
            continue
        dur = float(b.get("out") or 0) - float(b.get("in") or 0)
        if dur < 1:
            continue
        f = b.get("found") or b.get("source") or {}
        f = f if isinstance(f, dict) else {}
        desc = f.get("for") or b.get("was") or f.get("title") or b.get("text") or it.get("name") or ""
        out.append({"kind": b.get("kind") or ("picture" if it["kind"] == "image" else "B-roll"), "len": round(dur, 2),
                    "desc": " ".join(str(desc).split())[:140], "src": b["src"], "in": float(b.get("in") or 0),
                    "at": float(b.get("at") or 0), "ref": b.get("id")})
    used = {c.get("src") for c in edit.get("main") or []} | {a["src"] for a in out}
    for iid in lib.get("order") or list(items):
        it = items.get(iid)
        if not it or iid in used or it.get("status") != "ready" or it.get("kind") not in ("video", "image") or it.get("version"):
            continue
        out.append({"kind": "imported " + it["kind"], "len": round(float(it.get("duration") or 0) or 4.0, 2),
                    "desc": str(it.get("name") or iid)[:140], "src": iid, "in": 0.0, "at": None, "ref": None})
    out = out[:120]
    for n, a in enumerate(out):
        a["id"] = "A%d" % (n + 1)
    return out


def claude_answer(prompt, folder, job, settings, doing="picking the moments", tools=""):
    """One question to Claude Code with no tools (the transcript is all in the prompt; tools "Read" lets it look at
    pictures in the project): its answer and cost. The model and effort chosen for Ask Claude."""
    cmd = [claude_exe(), "-p", "--model", settings.get("model") or CLAUDE_DEFAULTS["model"]]
    if settings.get("effort"):
        cmd += ["--effort", settings["effort"]]
    cmd += ["--output-format", "json", "--tools", tools, "--no-session-persistence", "--append-system-prompt", shorts.SYSTEM]
    if tools:
        cmd += ["--allowedTools", tools]
    proc = subprocess.Popen(cmd, cwd=folder, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, encoding="utf-8", errors="replace", creationflags=NO_WINDOW)
    job["args"]["_proc"] = proc
    res = {}
    t = threading.Thread(target=lambda: res.update(zip(("out", "err"), proc.communicate(prompt))), daemon=True)
    t.start()
    t0 = time.time()
    while t.is_alive():
        t.join(1)
        el = time.time() - t0
        job["progress"] = 0.3 + 0.62 * (1 - math.exp(-el / 90))
        job["message"] = "Claude is %s (%s, %d s)" % (doing, claude_choice_text(settings), el)
        if el > 1500 and t.is_alive():
            proc.kill()
            raise RuntimeError("Claude took over 25 minutes")
    job["args"].pop("_proc", None)
    if job.get("stop"):
        raise RuntimeError("stopped")
    raw = (res.get("out") or "").strip()
    try:
        ev = json.loads(raw)
    except ValueError:
        raise RuntimeError("Claude Code said: " + (raw or res.get("err") or "nothing")[-300:])
    if isinstance(ev, list):
        ev = next((e for e in reversed(ev) if isinstance(e, dict) and e.get("type") == "result"), {})
    if ev.get("is_error") or ev.get("subtype") != "success":
        raise RuntimeError(str(ev.get("result") or ev.get("subtype") or "it stopped")[:300])
    return str(ev.get("result") or ""), ev.get("total_cost_usd")


def unused_takes(p: Path, edit, lib):
    """The lines in the imported footage that aren't on the timeline (other takes, cut material) as sentences, each
    with its file (src, name), times in that file and its loudness. Only videos with sound: a line from a sound-only
    recording would have no picture."""
    items = lib["items"]
    covered = {}
    for c in edit.get("main") or []:
        covered.setdefault(c.get("src"), []).append((float(c.get("in") or 0), float(c.get("out") or 0)))
    out = []
    for iid in lib.get("order") or list(items):
        it = items.get(iid)
        if not it or it.get("status") != "ready" or it.get("kind") != "video" or not it.get("has_audio") or it.get("version"):
            continue
        tr = read_json(p / "transcripts" / (str(iid) + ".json")) or []
        if isinstance(tr, dict):
            tr = tr.get("words") or []
        if not tr:
            continue
        try:
            wave = make_wave(p, it)
        except Exception:
            wave = None
        spans, ws, prev = covered.get(iid, []), [], None
        for k, w in enumerate(tr):
            if not isinstance(w, dict) or not str(w.get("text") or "").strip():
                continue
            st, en = float(w.get("start") or 0), float(w.get("end") or 0)
            if any(a - 0.05 <= st < b + 0.05 for a, b in spans):
                continue
            x = {"t": st, "end": max(en, st + 0.05), "text": str(w["text"]).strip()}
            if prev is not None and k != prev + 1:
                x["brk"] = True                              # the words between are on the timeline
            if wave:
                seg = wave[int(st * 100):max(int(st * 100) + 1, int(en * 100))]
                if seg:
                    x["energy"] = sum(seg) / len(seg)
            ws.append(x)
            prev = k
        for st in shorts.sentences(ws, rank=False) if len(ws) >= 3 else []:
            if st["n"] >= 2:
                out.append(dict(st, src=iid, name=str(it.get("name") or iid)))
    for n, st in enumerate(out):
        st["i"], st["id"] = n, "U%d" % n
    return out


def short_sounds(edit, lib):
    """The music and sound effects the project has: on the timeline (with the stretch used) and imported. M1, M2…"""
    items, out, seen = lib["items"], [], set()
    voice = {c.get("src") for c in edit.get("main") or []} | {(c.get("voice") or {}).get("src") for c in edit.get("main") or []
                                                               if isinstance(c.get("voice"), dict)}
    for m in edit.get("music") or []:
        it = items.get(m.get("src")) if isinstance(m, dict) else None
        if not it or it.get("status") != "ready" or not it.get("has_audio"):
            continue
        ln = float(m.get("out") or 0) - float(m.get("in") or 0)
        if ln < 0.2 or (m["src"], round(float(m.get("in") or 0))) in seen:
            continue
        seen.add((m["src"], round(float(m.get("in") or 0))))
        out.append({"kind": "sound effect" if m.get("sfx") else "music", "len": round(ln, 2), "src": m["src"],
                    "in": float(m.get("in") or 0), "desc": str(it.get("name") or m["src"])[:100]})
    used = {x["src"] for x in out}
    for iid in lib.get("order") or list(items):
        it = items.get(iid)
        if (not it or iid in used or iid in voice or it.get("status") != "ready" or it.get("kind") != "audio"
                or not it.get("has_audio") or str(it.get("name") or "").startswith("Voice - ")):
            continue
        d = float(it.get("duration") or 0)
        if d >= 0.2:
            out.append({"kind": "sound effect" if d < 8 else "music", "len": round(d, 2), "src": iid, "in": 0.0,
                        "desc": str(it.get("name") or iid)[:100]})
    out = out[:60]
    for n, m in enumerate(out):
        m["id"] = "M%d" % (n + 1)
    return out


def short_moments(sents, takes, lay, items):
    """The picture at each line ("S12", "U3"), for a cutaway showing another moment of the video."""
    out = {}
    for st in sents:
        L = next((L for L in lay if L["start"] <= st["start"] < L["end"]), None)
        it = items.get(L["c"]["src"]) if L else None
        if it and it.get("kind") == "video":
            src_t = L["c"]["in"] + (st["start"] - L["start"]) * L["speed"]
            out["S%d" % st["i"]] = {"src": L["c"]["src"], "in": src_t, "len": min(5.0, float(it.get("duration") or 0) - src_t),
                                    "desc": "the picture at %s: %s" % (shorts.fmt(st["start"]), st["text"][:60])}
    for u in takes:
        out[u["id"]] = {"src": u["src"], "in": u["start"], "len": 5.0,
                        "desc": "the picture in %s at %s: %s" % (u["name"], shorts.fmt(u["start"]), u["text"][:50])}
    return out


def shorts_find(p: Path, job):
    """Go through the whole project and keep the best Shorts in shorts.json: Claude plans each as an edit decision
    list (whole sentences from anywhere in the timeline and the unused takes, in the order that works, with the
    project's pictures, music and sound effects over them), or a quick guess of single stretches without Claude."""
    q = job["args"]
    job["message"] = "reading the transcript"
    edit, lib = load_edit(p), load_library(p)
    items = lib["items"]
    main = [c for c in edit.get("main") or [] if c.get("src") in items and c["out"] > c["in"]]
    if not main:
        raise ValueError("the timeline is empty: put your video on it first")
    job.update(progress=0.05, message="measuring how loud each moment is")
    words, lay, total = timeline_words(p, main, items, energy=True)
    if len(words) < 25:
        raise ValueError("there's hardly anything said on the timeline (is the transcript still being made?): "
                         "the Short analyzer goes by what you say")
    sents = shorts.sentences(words, rank=False)
    job.update(progress=0.15, message="reading the unused takes")
    takes = unused_takes(p, edit, lib)[:max(0, 1500 - len(sents))]
    shorts.rank_energy(sents + takes)
    count = int(q.get("count") or 0)
    want = count or max(3, min(8, int(total // 120) + 3))
    assets, sounds = short_assets(edit, lib), short_sounds(edit, lib)
    moments = short_moments(sents, takes, lay, items)
    focus = str(q.get("focus") or "").strip()[:300]
    by, note, model, cost, picks = "quick", "", "", None, None
    job.update(progress=0.25)
    if not q.get("quick"):
        job["message"] = "checking Claude Code"
        st = claude_status()
        if st.get("ready"):
            cs = claude_settings()
            model = claude_choice_text(cs)
            try:
                text, cost = claude_answer(shorts.prompt(p.name, sents, assets, total, count, focus, takes, sounds), str(p), job, cs)
                picks = shorts.parse_answer(text, sents, takes)
                by = "claude"
            except Exception as e:
                if job.get("stop"):
                    raise
                note = "Claude couldn't plan them (%s), so these are a quick guess." % str(e)[:200]
                log_error("shorts", "Short analyzer: Claude failed, using the quick guess: %s" % str(e)[:300], traceback.format_exc())
        else:
            note = "Claude Code isn't %s, so these are a quick guess." % ("installed" if st.get("why") == "missing" else "signed in")
    if picks is None:
        job.update(progress=0.9, message="making a quick guess")
        picks = shorts.from_quick(shorts.quick_pick(sents, want))
    found = shorts.finish(picks, sents, words, total, assets, takes, sounds, moments)
    old = read_json(p / SHORTS_FILE) or {}
    earlier, matched = [], set()

    def same(o, x):
        if o.get("sig") and x.get("sig"):
            return o["sig"] == x["sig"]
        return (o.get("start") is not None and x.get("start") is not None and abs(float(o["start"]) - x["start"]) < 0.6
                and abs(float(o.get("end") or -9) - float(x.get("end") or -9)) < 0.6 and len(x.get("pieces") or []) <= 1)
    for x in found:                                      # the same Short found again keeps the versions made of it
        for o in (old.get("shorts") or []) + (old.get("earlier") or []):
            if same(o, x):
                x["made"] = o.get("made") or []
                if o.get("thumbs"):
                    x["thumbs"] = o["thumbs"]
                matched.add(id(o))
    for o in (old.get("shorts") or []) + (old.get("earlier") or []):
        if o.get("made") and id(o) not in matched:       # a Short made earlier but not found this time stays listed
            earlier.append(dict(o, id="e%d" % (len(earlier) + 1)))
    doc = {"version": 2, "analyzed": now_iso(), "by": by, "model": model if by == "claude" else "", "note": note,
           "focus": focus, "cost": cost, "edit_rev": edit.get("rev"), "edit_updated": edit.get("updated"),
           "duration": r3(total), "sentences": len(sents), "takes": len(takes), "pictures": len(assets),
           "sounds": len(sounds), "shorts": found, "earlier": earlier[:20]}
    write_json(p / SHORTS_FILE, doc)
    activity("server", "shorts", "Short analyzer planned %d Shorts (%s) from %d lines on the timeline and %d in unused takes%s" % (
        len(found), model if by == "claude" else "quick guess", len(sents), len(takes), ": " + note if note else ""), "info",
        "\n".join("%d %s (%s): %s" % (x["score"], x["title"], shorts.fmt(x["len"]), "; ".join(q_["label"] for q_ in x["pieces"]))
                  for x in found))
    return {"count": len(found), "by": by}


def start_short_describe(p: Path, q):
    """A description and hashtags for one Short that has none (found before they were asked for, or by a quick
    guess; that one gets a real title too): one question to Claude, on a thread of its own like Find Shorts."""
    sh = find_short(p, q.get("id"))
    with _lock:
        cur = next((j for j in _jobs.values() if j["kind"] == "describe" and j["project"] == p.name
                    and j["args"].get("short") == sh["id"] and j["status"] in ("queued", "running")), None)
        if cur:
            return cur
        job = {"id": uuid.uuid4().hex[:10], "kind": "describe", "project": p.name,
               "label": "Description: " + (sh.get("title") or sh["id"])[:50], "status": "running", "progress": 0.0,
               "message": "", "started": time.time(), "finished": None, "result": None, "args": {"short": sh["id"]}}
        _jobs[job["id"]] = job
    activity("job", "start", "Started: " + job["label"])

    def go():
        try:
            st = claude_status()
            if not st.get("ready"):
                raise ValueError("Claude Code isn't %s" % ("installed" if st.get("why") == "missing" else "signed in"))
            quick = (read_json(p / SHORTS_FILE) or {}).get("by") != "claude"
            text, _ = claude_answer(shorts.describe_prompt(p.name, sh), str(p), job, claude_settings(), "writing the description")
            d = shorts.parse_description(text)
            with _lock:
                doc = read_json(p / SHORTS_FILE) or {}
                for x in (doc.get("shorts") or []) + (doc.get("earlier") or []):
                    if x.get("id") == sh["id"] and x.get("sig") == sh.get("sig") and x.get("start") == sh.get("start"):
                        x.update(description=d["description"], hashtags=d["hashtags"])
                        if quick and d["title"]:                 # a quick guess's "title" is just its first line
                            x["title"] = d["title"]
                write_json(p / SHORTS_FILE, doc)
            job["result"] = {"short": sh["id"]}
            job["status"], job["progress"] = "done", 1.0
            activity("job", "done", "Finished: %s (%.0f s)" % (job["label"], time.time() - job["started"]), "info",
                     d["description"] + " " + " ".join(d["hashtags"]))
        except Exception as e:
            if job.get("stop"):
                job["status"], job["message"] = "stopped", "stopped"
                activity("job", "stop", "Stopped: " + job["label"], "warn")
            else:
                job["status"], job["message"] = "error", str(e)[-600:]
                log_error("job", "%s (%s) failed: %s" % (job["label"], p.name, str(e)[-300:]), traceback.format_exc())
        finally:
            job["finished"] = time.time()
    threading.Thread(target=go, daemon=True).start()
    return job


def start_shorts_find(p: Path, q):
    """The analysis runs on a thread of its own (so imports and exports don't wait for Claude), shown with the jobs."""
    with _lock:
        cur = next((j for j in _jobs.values() if j["kind"] == "shorts" and j["project"] == p.name
                    and j["status"] in ("queued", "running")), None)
        if cur:
            return cur
        job = {"id": uuid.uuid4().hex[:10], "kind": "shorts", "project": p.name, "label": "Finding Shorts",
               "status": "running", "progress": 0.0, "message": "", "started": time.time(), "finished": None,
               "result": None, "args": {"count": q.get("count"), "focus": q.get("focus"), "quick": bool(q.get("quick"))}}
        _jobs[job["id"]] = job
    activity("job", "start", "Started: Finding Shorts" + (" (looking for: %s)" % q["focus"] if q.get("focus") else ""))

    def go():
        try:
            job["result"] = shorts_find(p, job)
            job["status"], job["progress"] = "done", 1.0
            activity("job", "done", "Finished: Finding Shorts (%.0f s)" % (time.time() - job["started"]))
        except Exception as e:
            if job.get("stop"):
                job["status"], job["message"] = "stopped", "stopped"
                activity("job", "stop", "Stopped: Finding Shorts", "warn")
            else:
                job["status"], job["message"] = "error", str(e)[-600:]
                log_error("job", "Finding Shorts (%s) failed: %s" % (p.name, str(e)[-300:]), traceback.format_exc())
        finally:
            job["finished"] = time.time()
    threading.Thread(target=go, daemon=True).start()
    return job


def subject_x(p: Path, it, t0, t1, crop):
    """Where to centre a 9:16 crop of a stretch of video: the middle of his face when OpenCV has a face model, else
    of what moves and stands out (frame differences and OpenCV's spectral-residual saliency, no model files), as a
    share of the width. crop = the crop's width as a share of the picture's. None when nothing stands out (the
    Short then fits the whole picture over a blur)."""
    try:
        import cv2
        import numpy as np
    except ImportError:
        return None
    if not _face_cascade:
        f = Path(getattr(getattr(cv2, "data", None), "haarcascades", "") or ".") / "haarcascade_frontalface_default.xml"
        _face_cascade.append(cv2.CascadeClassifier(str(f)) if f.is_file() else None)
        _face_cascade.append(cv2.saliency.StaticSaliencySpectralResidual_create() if hasattr(cv2, "saliency") else None)
    face, sal = _face_cascade
    src = p / (it.get("proxy") or it["file"])

    def frame(t):
        r = subprocess.run(["ffmpeg", "-v", "error", "-ss", "%.3f" % max(0.0, t), "-i", str(src), "-frames:v", "1",
                            "-vf", "scale=320:-2", "-f", "image2pipe", "-vcodec", "png", "-"],
                           capture_output=True, creationflags=NO_WINDOW, timeout=60)
        return cv2.imdecode(np.frombuffer(r.stdout, np.uint8), cv2.IMREAD_GRAYSCALE) if r.stdout else None
    faces, profile = [], None
    for f in ((0.5,) if t1 - t0 < 2 else (0.2, 0.5, 0.8)):
        t = t0 + (t1 - t0) * f
        a, b = frame(t), frame(min(t + 0.33, t1 - 0.05))
        if a is None:
            continue
        if face is not None:
            m = max(16, a.shape[0] // 10)
            found = face.detectMultiScale(a, 1.1, 6, minSize=(m, m))
            if len(found):
                x, y, w, h = max(found, key=lambda q: q[2] * q[3])
                faces.append((x + w / 2.0) / a.shape[1])
                continue
        weight = np.zeros(a.shape, np.float32)
        if b is not None and b.shape == a.shape:
            mo = cv2.GaussianBlur(cv2.absdiff(a, b), (9, 9), 0).astype(np.float32)
            if mo.max() > 8:                                  # something moved (not just noise)
                weight += 0.6 * mo / mo.max()
        if sal is not None:
            ok, sm = sal.computeSaliency(a)
            if ok and sm.max() > 0:
                weight += 0.4 * sm.astype(np.float32) / sm.max()
        col = weight.sum(axis=0)
        profile = col if profile is None else profile + col
    if faces:
        return round(shorts.median(faces), 3)
    if profile is None or profile.sum() <= 0:
        return None
    n = len(profile)
    win = max(1, int(round(n * min(1.0, crop))))
    sums = np.convolve(profile, np.ones(win), "valid")
    k = int(sums.argmax())
    if sums[k] / profile.sum() < 1.25 * win / n:          # nothing stands out: better to show it all
        return None
    return round((k + win / 2.0) / n, 3)


def short_pieces(sh):
    """A Short's pieces; one from before edit lists (a single stretch) becomes one timeline piece."""
    if sh.get("pieces"):
        return sh["pieces"]
    return [{"kind": "timeline", "segs": [[float(sh["start"]), float(sh["end"])]], "label": "Whole stretch from %s" % shorts.fmt(sh["start"])}]


def find_short(p: Path, sid):
    doc = read_json(p / SHORTS_FILE) or {}
    sh = next((x for x in (doc.get("shorts") or []) + (doc.get("earlier") or []) if x.get("id") == sid), None)
    if not sh:
        raise ValueError("that Short isn't in the list any more: find Shorts again")
    return sh


def short_timeline(p: Path, sh, W, H, edit, lib, captions=True, hook=True, job=None):
    """A Short's own timeline from its edit list: each piece's stretches (from the timeline, with everything on its
    clips and the B-roll over them, or from an unused take) back to back, a punch-in where two pieces of the same
    footage meet, the cutaways, music bed and sound effects, captions from the transcript and the hook line; each
    clip cropped around him (his face, or what moves; fitted over a blur where nothing stands out). -> (sub, pieces)"""
    job = job if job is not None else {"args": {}}
    items = lib["items"]
    main = [c for c in edit.get("main") or [] if c.get("src") in items and c["out"] > c["in"]]
    lay, total = clip_layout(main, items)
    pieces = short_pieces(sh)
    ready = lambda b: (items.get(b.get("src")) or {}).get("status") == "ready" and not b.get("template")
    tpl = {}
    for c in main:                                       # an unused take gets the key and grade its footage has
        tpl.setdefault(c["src"], c)
    job["message"] = "cutting %d piece%s" % (len(pieces), "" if len(pieces) == 1 else "s")
    runs = []                                            # pieces that carry straight on play as one stretch
    for pc in pieces:
        for a, e in pc.get("segs") or []:
            a, e = float(a), float(e)
            r = runs[-1] if runs else None
            if r and r[0].get("kind") == pc.get("kind") and r[0].get("src") == pc.get("src") and abs(a - r[2]) < 0.06:
                r[2] = max(r[2], e)
            else:
                runs.append([pc, a, e])
    sub_main, sub_broll, cursor, prev_src, zoomed, used = [], [], 0.0, None, False, []
    cursor0, trims = 0.0, []                             # the edit list's own clock, and what snapping took off it
    for pc, a, e in runs:
        if pc.get("kind") != "source":
            # a piece that starts or ends a hair past a cut would carry a scrap of the clip beyond it (a breath, the
            # start of the next word: a stutter in the sound, or a black flash with nothing on it): use the cut
            a0, e0 = a, e
            for L in lay:
                if a < L["start"] < e and L["start"] - a < 0.25:
                    a = L["start"]
                if a < L["end"] < e and e - L["end"] < 0.25:
                    e = L["end"]
            trims += [(cursor0, a - a0), (cursor0 + e0 - a0, e0 - e)]
            cursor0 += e0 - a0
        else:
            cursor0 += e - a
        if pc.get("kind") == "source":
            it = items.get(pc.get("src"))
            if not it or it.get("status") != "ready":
                raise ValueError("a line of this Short comes from %s, which isn't in the project any more: find Shorts again"
                                 % (pc.get("name") or "an import"))
            e = min(e, float(it.get("duration") or e))
            if e - a < 0.2:
                continue
            c = {"src": pc["src"], "in": round(a, 3), "out": round(e, 3)}
            for k in ("key", "grade", "color", "clean", "volume"):
                if k in tpl.get(pc["src"], {}):
                    c[k] = copy.deepcopy(tpl[pc["src"]][k])
            clips = [c]
        else:
            a, e = max(0.0, a), min(total, e)
            if e - a < 0.2:
                continue
            clips = shorts.slice_main(lay, a, e)
            for b in shorts.slice_track(edit.get("broll"), a, e, ready):     # its B-roll comes along
                b["at"] = round(b["at"] + cursor, 3)
                sub_broll.append(b)
        if not clips:
            continue
        if [c for c in clips if (items.get(c["src"]) or {}).get("status") == "deleted"]:
            raise ValueError("this Short uses media you deleted: put other clips in their place first")
        for c in clips:
            c["id"] = "c" + uuid.uuid4().hex[:6]
        # a jump cut (the same footage either side): alternate a punch-in, so it reads as a cut, not a glitch
        zoomed = (not zoomed) if prev_src == clips[0]["src"] and sub_main else False
        if zoomed:
            for c in clips:
                c.setdefault("zoom", {"from": 1.12, "to": 1.12, "x": 0.5, "y": 0.4})
        sub_main += clips
        cursor += clip_layout(clips, items)[1]
        prev_src = clips[-1]["src"]
        used.append((pc.get("kind"), a, e))
    if not sub_main:
        raise ValueError("none of this Short's lines are in the project any more: find Shorts again")
    _, sub_total = clip_layout(sub_main, items)
    sub = {"version": 1, "main": sub_main, "broll": sub_broll, "music": [], "text": [], "markers": []}
    by_id = {b.get("id"): b for b in edit.get("broll") or [] if isinstance(b, dict)}
    legacy0 = float(sh.get("start") or 0)
    shift = lambda t: t - sum(d for at_, d in trims if at_ <= t + 1e-3 and d > 0)   # edit-list time -> the Short's
    for cu in sh.get("cutaways") or []:                  # other pictures of the project, over the words that name them
        it = items.get(cu.get("src"))
        if not it or it.get("status") != "ready" or it.get("kind") not in ("video", "image"):
            continue
        at = round(shift(float(cu["t"]) if "t" in cu else float(cu["at"]) - legacy0), 3)
        ln = round(min(float(cu["len"]), sub_total - 0.3 - at), 3)
        if at < 1.0 or ln < 1.0 or any(not (at + ln <= b["at"] or at >= b["at"] + b["out"] - b["in"]) for b in sub["broll"]):
            continue
        inn = float(cu.get("in") or 0)
        if it["kind"] == "video":
            inn = max(0.0, min(inn, float(it.get("duration") or 0) - ln))
        src_info = {"from": "this video", "title": cu.get("name") or it.get("name"), "note": cu.get("why") or ""}
        orig = by_id.get(cu.get("from"))
        f = (orig.get("found") or orig.get("source")) if orig else None
        if isinstance(f, dict):                          # its credit comes along (drawn bottom left)
            src_info = {k: v for k, v in f.items() if k != "alts"}
        sub["broll"].append({"id": "b" + uuid.uuid4().hex[:6], "src": cu["src"], "at": at, "in": round(inn, 3),
                             "out": round(inn + ln, 3), "source": src_info})
    bs = sorted(sub["broll"], key=lambda b: b["at"])     # a frame or two between two B-rolls plays black: close it
    for b0, b1 in zip(bs, bs[1:]):
        gap = round(b1["at"] - (b0["at"] + b0["out"] - b0["in"]), 3)
        if 0 < gap < 0.1 and b1["in"] >= gap:
            b1["at"], b1["in"] = round(b1["at"] - gap, 3), round(b1["in"] - gap, 3)
        elif 0 < gap < 0.1:
            b1["at"], b1["out"] = round(b1["at"] - gap, 3), round(b1["out"] + gap, 3)
    m = sh.get("music") if isinstance(sh.get("music"), dict) else None
    one_span =len(used) == 1 and used[0][0] != "source"
    if not m and not one_span:                           # no bed chosen: the timeline's own music, if it has one
        beds = [x for x in edit.get("music") or [] if isinstance(x, dict) and not x.get("sfx") and ready(x)]
        if beds:
            x = max(beds, key=lambda x: x["out"] - x["in"])
            m = {"src": x["src"], "in": x["in"], "name": (items.get(x["src"]) or {}).get("name")}
    mi = items.get((m or {}).get("src"))
    if mi and mi.get("status") == "ready" and mi.get("has_audio"):
        inn = float(m.get("in") or 0)
        ln = min(sub_total, float(mi.get("duration") or 0) - inn)
        if ln > 1:
            sub["music"].append({"id": "m" + uuid.uuid4().hex[:6], "src": m["src"], "at": 0, "in": round(inn, 3),
                                 "out": round(inn + ln, 3), "gain": -18})
    elif one_span:                                       # a single stretch keeps the music it had on the timeline
        a, e = used[0][1], used[0][2]
        sub["music"] = shorts.slice_track(edit.get("music"), a, e, ready)
    for fx in sh.get("sfx") or []:
        it = items.get(fx.get("src"))
        ft = shift(float(fx["t"]))
        if it and it.get("status") == "ready" and it.get("has_audio") and ft < sub_total - 0.2:
            ln = min(float(fx.get("len") or 1), float(it.get("duration") or 0) - float(fx.get("in") or 0), sub_total - ft)
            if ln > 0.1:
                sub["music"].append({"id": "m" + uuid.uuid4().hex[:6], "src": fx["src"], "at": round(ft, 3),
                                     "in": round(float(fx.get("in") or 0), 3), "out": round(float(fx.get("in") or 0) + ln, 3),
                                     "gain": -6, "fade": 0.01, "sfx": True})
    if captions:
        words, _, _ = timeline_words(p, sub_main, items)
        sub["text"] += shorts.caption_entries(words, sub_total)
    if hook:
        sub["text"] = shorts.hook_entry(sh.get("hook"), sub_total) + sub["text"]
    job.update(progress=0.02, message="finding you in each shot")
    faces = {}
    for n, c in enumerate(sub_main):
        it = items[c["src"]]
        if c.get("reframe") or it.get("kind") != "video":
            continue
        k = (c["src"], round(c["in"]), round(c["out"]))
        crop = (W / float(H)) / ((it.get("width") or 16) / float(it.get("height") or 9))
        if k not in faces:
            try:
                faces[k] = 0.5 if crop >= 0.95 else subject_x(p, it, c["in"], c["out"], crop)
            except Exception as e:
                faces[k] = None
                log_error("shorts", "Couldn't find the subject in %s" % it.get("name"), repr(e))
        c["reframe"] = {"x": faces[k]} if faces[k] is not None else {"fit": "blur"}
        job["progress"] = 0.02 + 0.08 * (n + 1) / len(sub_main)
    sub["export"] = {"height": H, "width": W, "fps": 30, "loudnorm": True, "fill": True, "broll_fit": "blur"}
    return sub, pieces


def short_make(p: Path, job):
    """Make one Short from its edit list (short_timeline) and render it vertical into renders/."""
    q = job["args"]
    sh = find_short(p, q.get("short"))
    W, H = SHORT_SIZES.get(str(q.get("size") or "1080"), SHORT_SIZES["1080"])
    edit, lib = load_edit(p), load_library(p)
    items = lib["items"]
    sub, pieces = short_timeline(p, sh, W, H, edit, lib, q.get("captions", True), q.get("hook", True), job)
    sub_main = sub["main"]
    _, sub_total = clip_layout(sub_main, items)
    (p / "renders").mkdir(exist_ok=True)
    base = "%s-short-%s" % (slug(p.name), slug(sh.get("title") or sh["id"]).lower()[:40].strip("-") or sh["id"])
    n = 1
    while (p / "renders" / ("%s-v%d.mp4" % (base, n))).exists():
        n += 1
    out = p / "renders" / ("%s-v%d.mp4" % (base, n))
    job["message"] = "rendering " + out.name
    job["args"]["file"] = "renders/" + out.name          # the app knows it's its own Short, not a version from Claude
    export_edit(p, sub, lib, out, lambda f: job.update(progress=0.1 + 0.9 * f))
    rel = "renders/" + out.name
    faced = sum(1 for c in sub_main if isinstance(c.get("reframe"), dict) and "x" in c["reframe"])
    extras = [x for x in (", captions" if q.get("captions", True) else "",
                          ", %d cutaway%s" % (len(sub["broll"]), "" if len(sub["broll"]) == 1 else "s") if sub["broll"] else "",
                          ", music" if any(not x.get("sfx") for x in sub["music"]) else "",
                          ", %d sound effect%s" % (len(sh.get("sfx") or []), "" if len(sh.get("sfx") or []) == 1 else "s") if sh.get("sfx") else "")]
    write_json(out.with_suffix(".json"), {
        "source": str(p / SHORTS_FILE),
        "how": "Edit Studio's Short analyzer (studio_server.py short_make): its edit list (%s) built into its own timeline "
               "(\"edit\" below) and rendered by export_edit at %dx%d" % ("; ".join(pc.get("label") or "" for pc in pieces), W, H),
        "about": "Vertical Short %dx%d, %s, %d piece%s: %s%s" % (W, H, shorts.fmt(sub_total), len(pieces), "" if len(pieces) == 1 else "s",
                                                             sh.get("title") or "", "".join(extras)),
        "request": "Short analyzer: make this Short (%s)" % (sh.get("title") or sh["id"]),
        "short": {k: sh.get(k) for k in ("id", "title", "hook", "why", "score", "pieces")},
        "edit": sub})
    with _lock:                                          # note the version on its Short
        d = read_json(p / SHORTS_FILE) or {}
        for x in (d.get("shorts") or []) + (d.get("earlier") or []):
            if x.get("id") == sh["id"] and x.get("sig") == sh.get("sig") and x.get("start") == sh.get("start"):
                x["made"] = [m_ for m_ in x.get("made") or [] if m_ != rel] + [rel]
        write_json(p / SHORTS_FILE, d)
    activity("server", "shorts", "Made the Short %s (%s from %d pieces, %d of %d shots cropped around you, the rest fitted over a blur)" % (
        out.name, shorts.fmt(sub_total), len(pieces), faced, len(sub_main)))
    return {"file": rel, "short": sh["id"], "duration": r3(sub_total), "width": W, "height": H}


# ---------- a Short's thumbnail: the best frames inside it, with its hook on top (thumbnails.py) ----------
THUMBS_DIR = "renders/thumbnails"                # a folder of its own, so Versions doesn't list them
THUMB_SIZE = (1080, 1920)                        # what YouTube asks for a Short's thumbnail


def thumb_sub(sub):
    """The Short's timeline for its thumbnails: just the picture (no words, no credits, no sound)."""
    sub = copy.deepcopy(sub)
    sub.update(text=[], music=[], export=dict(sub["export"], loudnorm=False))
    for b in sub.get("broll") or []:
        for k in ("found", "source"):
            if isinstance(b.get(k), dict):
                b[k]["hide_credit"] = True
    return sub


def short_frame_edit(sub, items, t):
    """One moment of a Short's picture (thumb_sub) as a tiny timeline of its own: exactly what the Short shows there."""
    lay, total = clip_layout(sub["main"], items)
    t = max(0.0, min(t, total - 0.55))
    main = shorts.slice_main(lay, t, t + 0.5)
    L = next((L for L in lay if L["start"] <= t < L["end"]), None)
    z = L["c"].get("zoom") if L else None
    if main and isinstance(z, dict) and z.get("from") != z.get("to"):   # a slow push: hold the size it has at t
        f = (t - L["start"]) / max(0.01, L["len"])
        v = round(float(z.get("from") or 1) + (float(z.get("to") or 1) - float(z.get("from") or 1)) * f, 4)
        main[0]["zoom"] = dict(z, **{"from": v, "to": v})
    return dict(sub, main=main, broll=shorts.slice_track(sub.get("broll"), t, t + 0.5, lambda b: True))


def scan_frames(p: Path, sub, lib, out: Path, fps, size, on_progress=None):
    """The Short's whole picture rendered small at a few frames a second (what a viewer sees: crop, presenter, B-roll,
    zoom), as BGR arrays; frame k is second k / fps."""
    import numpy as np
    w, h = size
    export_edit(p, sub, lib, out, on_progress, _mode="video", _frame=(w, h, fps))
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(out), "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                       capture_output=True, creationflags=NO_WINDOW, timeout=600)
    out.unlink(missing_ok=True)
    n = len(r.stdout) // (w * h * 3)
    return list(np.frombuffer(r.stdout[:n * w * h * 3], np.uint8).reshape(n, h, w, 3)) if n else []


def thumb_text(sh, q):
    t = q.get("text")
    return " ".join(str(t if isinstance(t, str) else (sh.get("hook") or sh.get("title") or "")).split())[:80]


def save_thumbs(p: Path, sh, thumbs):
    with _lock:
        d = read_json(p / SHORTS_FILE) or {}
        for x in (d.get("shorts") or []) + (d.get("earlier") or []):
            if x.get("id") == sh["id"] and x.get("sig") == sh.get("sig") and x.get("start") == sh.get("start"):
                x["thumbs"] = thumbs
        write_json(p / SHORTS_FILE, d)


def short_retext(p: Path, q):
    """New words on a Short's thumbnails, on the frames already picked (a second, no new render)."""
    sh = find_short(p, q.get("id"))
    th = sh.get("thumbs") if isinstance(sh.get("thumbs"), dict) else None
    if not th or not th.get("list"):
        raise ValueError("make its thumbnails first")
    text = thumb_text(sh, q)
    for x in th["list"]:
        frame = p / x.get("frame", "")
        if not x.get("frame") or not frame.is_file():
            raise ValueError("its frames are gone: click Make thumbnails again")
        thumbnails.compose(frame, text, p / x["file"] if text else None, p / x["clean"])
        x["recipe"] = thumbnails.recipe(x.get("recipe"), text=text, t=x.get("t"))
    th.update(text=text, made=now_iso())
    save_thumbs(p, sh, th)
    activity("server", "shorts", "New words on the thumbnails of %s: %s" % (sh.get("title") or sh["id"], text or "(none)"))
    return th


def thumb_frame(p: Path, pic, lib, t, png: Path):
    """One moment of a Short's picture (thumb_sub), full size, as a PNG: what the Short shows at second t."""
    W, H = THUMB_SIZE
    tmp = png.with_suffix(".mp4")
    export_edit(p, short_frame_edit(pic, lib["items"], t), lib, tmp, None, _mode="video", _frame=(W, H, 30), _frames=1)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(tmp), "-frames:v", "1", str(png)],
                   capture_output=True, creationflags=NO_WINDOW, timeout=120)
    tmp.unlink(missing_ok=True)
    return png.is_file()


def moments_sheet(imgs, moments, out: Path):
    """The moments a revision can switch to, numbered with their second in the Short, 8 across, for Claude to look at."""
    try:
        import cv2
        import numpy as np
        tw, th, cols = 135, 240, 8
        rows = (len(imgs) + cols - 1) // cols
        sheet = np.full((rows * (th + 26), cols * tw, 3), 24, np.uint8)
        for i, (img, m) in enumerate(zip(imgs, moments)):
            r, k = divmod(i, cols)
            y = r * (th + 26)
            sheet[y:y + th, k * tw:(k + 1) * tw] = cv2.resize(img, (tw, th), interpolation=cv2.INTER_AREA)
            cv2.putText(sheet, "%d  %.1fs" % (m["n"], m["t"]), (k * tw + 6, y + th + 19), cv2.FONT_HERSHEY_SIMPLEX,
                        0.55, (255, 255, 255), 1, cv2.LINE_AA)
        ok, buf = cv2.imencode(".jpg", sheet, [cv2.IMWRITE_JPEG_QUALITY, 85])
        if ok:
            out.write_bytes(buf.tobytes())
            return out
    except Exception as e:
        log_error("shorts", "Couldn't make the moments sheet for the thumbnails", repr(e))
    return None


def thumb_versions(x, th):
    """A pick's versions: the original (0), then each revision. Each {file, frame, recipe}."""
    first = {"file": x["file"] if th.get("text") else x["clean"], "frame": x.get("frame"),
             "recipe": x.get("recipe") or thumbnails.recipe(text=th.get("text") or "", t=x.get("t"))}
    return [first] + [r for r in x.get("revs") or [] if isinstance(r, dict)]


REVISE_PROMPT = """You're revising the thumbnail of a YouTube Short (a 1080 x 1920 JPG) for Alex, from Edit Studio.
The Short: "%(title)s" (its hook line: "%(hook)s").

Look at these with the Read tool before you answer:
- the thumbnail as it is now: %(now)s
%(sheet)s
Alex asks: "%(ask)s"

The thumbnail is drawn by Edit Studio from a recipe, on the frame at second t of the Short. Its recipe now:
%(recipe)s

%(help)s

Change what Alex asks for and keep everything else. Positions are fractions of the frame (x across, y down), so look
at the picture to place arrows, circles, the zoom point and the words. If he asks for something the recipe can't do
(redraw his face, add a picture that isn't in the Short, ...), do the nearest thing it can and say so in the note.

Answer with exactly this JSON and nothing else:
{"recipe": {only the fields you change}, "note": "one short sentence for Alex: what you changed (and what you couldn't)"}"""


def update_pick(p: Path, sh, n, fn):
    """Change thumbnail pick n of a Short in shorts.json as it is now (fn(pick)), under the lock."""
    with _lock:
        d = read_json(p / SHORTS_FILE) or {}
        for x in (d.get("shorts") or []) + (d.get("earlier") or []):
            if x.get("id") == sh["id"] and x.get("sig") == sh.get("sig") and x.get("start") == sh.get("start"):
                lst = (x.get("thumbs") or {}).get("list") or []
                if n < len(lst):
                    fn(lst[n])
        write_json(p / SHORTS_FILE, d)


def thumb_revise(p: Path, job):
    """A revision of one thumbnail: Claude looks at it (and at the Short's other moments) and changes its recipe the
    way Alex asked; the new version is drawn on that frame, or on the new moment's, as <thumb>-r<N>.jpg."""
    q = job["args"]
    sh = find_short(p, q.get("short"))
    th = sh.get("thumbs") if isinstance(sh.get("thumbs"), dict) else None
    n, v = int(q.get("n") or 0), int(q.get("v") or 0)
    if not th or n >= len(th.get("list") or []):
        raise ValueError("that thumbnail isn't there any more: click Thumbnail again")
    pick = th["list"][n]
    vers = thumb_versions(pick, th)
    base = vers[min(max(0, v), len(vers) - 1)]
    now = p / base["file"]
    frame = p / (base.get("frame") or pick.get("frame") or "")
    if not now.is_file() or not frame.is_file():
        raise ValueError("its files are gone: click Thumbnail again")
    sheet = p / th["sheet"] if th.get("sheet") else None
    moments = th.get("moments") or []
    prompt = REVISE_PROMPT % {
        "title": sh.get("title") or "", "hook": sh.get("hook") or "", "now": str(now), "ask": q["ask"],
        "sheet": ("- the other moments of the Short it can be taken from, numbered, with their second in the Short "
                  "(set t to that second): %s" % sheet) if sheet and sheet.is_file() else
                 "(Its other moments aren't available for this set: t stays as it is.)",
        "recipe": json.dumps(base["recipe"], indent=1), "help": thumbnails.RECIPE_HELP}
    text, _ = claude_answer(prompt, str(p), job, claude_settings(), "revising the thumbnail", tools="Read")
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    a, b = s.find("{"), s.rfind("}")
    if a < 0 or b < a:
        raise ValueError("Claude didn't answer with a recipe: " + text[-200:])
    ans = json.loads(s[a:b + 1])
    note = " ".join(str(ans.get("note") or "").split())[:300]
    new = thumbnails.recipe(base["recipe"], **(ans.get("recipe") if isinstance(ans.get("recipe"), dict) else {}))
    if not sheet or not moments:
        new["t"] = base["recipe"].get("t")
    if new == thumbnails.recipe(base["recipe"]):
        raise ValueError(note or "Claude didn't change anything")
    job.update(progress=0.8, message="drawing the new version")
    k = len(pick.get("revs") or []) + 1                   # Rev k, as the card calls it
    stem = pick["file"][:-4]
    if new["t"] is not None and abs(new["t"] - float(base["recipe"].get("t") or pick.get("t") or 0)) > 0.05:
        W, H = THUMB_SIZE                                # another moment: render that frame of the Short
        edit, lib = load_edit(p), load_library(p)
        sub, _ = short_timeline(p, sh, W, H, edit, lib, captions=False, hook=False, job={"args": {}})
        pic = thumb_sub(sub)
        new["t"] = max(0.0, min(new["t"], clip_layout(pic["main"], lib["items"])[1] - 0.6))
        frame = p / THUMBS_DIR / ".frames" / (Path(stem).name + "-r%d.png" % k)
        if not thumb_frame(p, pic, lib, new["t"], frame):
            raise RuntimeError("couldn't render the frame at %.1f s" % new["t"])
    rel = "%s-r%d.jpg" % (stem, k)
    thumbnails.render(frame, new, p / rel)
    rev = {"file": rel, "frame": frame.relative_to(p).as_posix(), "recipe": new, "ask": q["ask"], "note": note,
           "from": v, "made": now_iso()}
    update_pick(p, sh, n, lambda x: x.setdefault("revs", []).append(rev))
    activity("server", "shorts", "Revised thumbnail %d of %s: %s" % (n + 1, sh.get("title") or sh["id"], q["ask"][:120]),
             "info", note + "\n" + json.dumps(new))
    return {"short": sh["id"], "n": n, "file": rel, "note": note}


def start_thumb_revise(p: Path, q):
    """A revision runs on a thread of its own (it waits on Claude), shown with the jobs like Find Shorts."""
    sh = find_short(p, q.get("id"))
    ask = " ".join(str(q.get("ask") or "").split())[:600]
    if not ask:
        raise ValueError("say what to change")
    with _lock:
        cur = next((j for j in _jobs.values() if j["kind"] == "thumbrev" and j["project"] == p.name
                    and j["args"].get("short") == sh["id"] and j["status"] in ("queued", "running")), None)
        if cur:
            raise ValueError("a revision of this Short's thumbnail is still being made")
        job = {"id": uuid.uuid4().hex[:10], "kind": "thumbrev", "project": p.name,
               "label": "Thumbnail revision: " + (sh.get("title") or sh["id"])[:40], "status": "running",
               "progress": 0.0, "message": "", "started": time.time(), "finished": None, "result": None,
               "args": {"short": sh["id"], "n": int(q.get("n") or 0), "v": int(q.get("v") or 0), "ask": ask}}
        _jobs[job["id"]] = job
    activity("job", "start", "Started: %s (%s)" % (job["label"], ask[:100]))

    def go():
        try:
            job["result"] = thumb_revise(p, job)
            job["status"], job["progress"] = "done", 1.0
            activity("job", "done", "Finished: %s (%.0f s)" % (job["label"], time.time() - job["started"]))
        except Exception as e:
            if job.get("stop"):
                job["status"], job["message"] = "stopped", "stopped"
                activity("job", "stop", "Stopped: " + job["label"], "warn")
            else:
                job["status"], job["message"] = "error", str(e)[-600:]
                log_error("job", "%s (%s) failed: %s" % (job["label"], p.name, str(e)[-300:]), traceback.format_exc())
        finally:
            job["finished"] = time.time()
    threading.Thread(target=go, daemon=True).start()
    return job


def short_thumbs(p: Path, job):
    """The Short's best frames as thumbnails: render its picture small at a few frames a second, score each frame (a
    face, eyes open, a smile, sharp, colourful, well exposed, a loud moment), keep a few different ones, render each
    full size exactly as the Short shows it and set the hook on it. Saved in renders/thumbnails/, listed on the Short."""
    q = job["args"]
    sh = find_short(p, q.get("short"))
    W, H = THUMB_SIZE
    edit, lib = load_edit(p), load_library(p)
    items = lib["items"]
    job["message"] = "putting the Short together"
    sub, pieces = short_timeline(p, sh, W, H, edit, lib, captions=False, hook=False, job=job)
    pic = thumb_sub(sub)
    lay, total = clip_layout(pic["main"], items)
    words, _, _ = timeline_words(p, pic["main"], items, energy=True)
    frames = p / THUMBS_DIR / ".frames"
    frames.mkdir(parents=True, exist_ok=True)
    base = "%s-%s" % (slug(p.name), slug(sh.get("title") or sh["id"]).lower()[:40].strip("-") or sh["id"])
    fps = round(1.0 / max(0.33, total / 80.0), 3)
    job["message"] = "looking through the Short"
    imgs = scan_frames(p, pic, lib, frames / (base + "-scan.mp4"), fps, (360, 640),
                       lambda f: job.update(progress=0.1 + 0.35 * f))
    if job.get("stop"):
        raise RuntimeError("stopped")
    if not imgs:
        raise ValueError("couldn't read the pictures in this Short")
    cuts = [L["start"] for L in lay] + [float(b["at"]) + k * (float(b["out"]) - float(b["in"]))
                                         for b in pic.get("broll") or [] for k in (0, 1)]

    def energy(t):
        w = next((w for w in words if w["t"] <= t <= w["end"]), None)
        if w:
            return w.get("energy") or 0
        near = [w for w in words if abs(w["t"] - t) < 0.4 or abs(w["end"] - t) < 0.4]
        return 0.6 * max((w.get("energy") or 0) for w in near) if near else 0

    def role(t):
        pc = next((pc for pc in pieces if float(pc.get("at") or 0) <= t < float(pc.get("at") or 0) + float(pc.get("len") or 0)), None)
        return (pc or {}).get("role") or ""
    cands = []
    for k, img in enumerate(imgs):
        t = round(k / fps, 3)
        if t < 0.2 or t > total - 0.4 or any(abs(t - c) < 0.2 for c in cuts):   # a cut or a transition: skip it
            continue
        cands.append({"t": t, "energy": energy(t), "role": role(t), "m": thumbnails.score(img), "k": k})
        job.update(progress=0.45 + 0.1 * (k + 1) / len(imgs), message="scoring %d moments" % len(imgs))
    best = thumbnails.pick(cands, n=4, gap=max(1.5, total / 12.0))
    if not best:
        raise ValueError("couldn't read the pictures in this Short")
    text = thumb_text(sh, q)
    old = (sh.get("thumbs") or {}).get("list") or [] if isinstance(sh.get("thumbs"), dict) else []
    step = max(1, int(math.ceil(len(cands) / 40.0)))     # the moments a revision can switch to, numbered on a sheet
    moments = [{"n": i + 1, "t": c["t"]} for i, c in enumerate(cands[::step])]
    sheet = moments_sheet([imgs[c["k"]] for c in cands[::step]], moments, frames / (base + "-moments.jpg"))
    made = []
    for n, c in enumerate(sorted(best, key=lambda c: -c["total"])):
        job.update(progress=0.55 + 0.43 * n / len(best), message="rendering thumbnail %d of %d" % (n + 1, len(best)))
        png = frames / ("%s-%d.png" % (base, n + 1))
        if not thumb_frame(p, pic, lib, c["t"], png):
            continue
        rel = "%s/%s-thumb%d" % (THUMBS_DIR, base, n + 1)
        thumbnails.compose(png, text, p / (rel + ".jpg") if text else None, p / (rel + "-clean.jpg"))
        made.append({"file": rel + ".jpg", "clean": rel + "-clean.jpg", "frame": png.relative_to(p).as_posix(),
                     "t": c["t"], "score": c["total"], "why": c["why"], "recipe": thumbnails.recipe(text=text, t=c["t"]),
                     "revs": []})
    if not made:
        raise RuntimeError("couldn't render the thumbnails (see studio-errors.log)")
    keep = {f for x in made for f in (x["file"], x["clean"], x["frame"])}
    for x in old:                                        # the set before: drop what isn't reused (and its revisions)
        for f in [x.get("file"), x.get("clean"), x.get("frame")] + [f for r in x.get("revs") or [] for f in (r.get("file"), r.get("frame"))]:
            if f and f not in keep and f.startswith(THUMBS_DIR + "/"):
                (p / f).unlink(missing_ok=True)
    th = {"made": now_iso(), "text": text, "list": made, "looked": len(cands), "moments": moments,
          "sheet": sheet.relative_to(p).as_posix() if sheet else None}
    save_thumbs(p, sh, th)
    activity("server", "shorts", "Made %d thumbnails for the Short %s from %d moments" % (len(made), sh.get("title") or sh["id"], len(cands)),
             "info", "\n".join("%s at %s (%d): %s" % (x["file"], shorts.fmt(x["t"]), x["score"], x["why"]) for x in made))
    return {"short": sh["id"], "count": len(made), "file": made[0]["file"] if text else made[0]["clean"]}


# ---------- HTTP ----------
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "EditStudio/1.0"

    def log_request(self, code="-", size="-"):
        if str(code)[:1] in ("4", "5"):
            super().log_request(code, size)
            if str(code) not in ("409", "416"):
                log_error("http", "%s %s -> %s" % (self.command, self.path, code))
        elif not urlparse(self.path).path.startswith(QUIET_PATHS) and urlparse(self.path).path not in APP_FILES:
            activity("server", "request", "%s %s -> %s" % (self.command, self.path[:200], code), "debug")

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_text(self, code, msg):
        body = msg.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_small_file(self, path: Path, ctype):
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def send_ranged_file(self, path: Path):
        size = path.stat().st_size
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        start, end, status = 0, size - 1, 200
        if rng:
            m = re.fullmatch(r"\s*bytes=(\d*)-(\d*)\s*", rng.split(",")[0])
            if not m or (m.group(1) == "" and m.group(2) == ""):
                return self._unsatisfiable(size)
            if m.group(1) == "":
                n = int(m.group(2))
                if n == 0:
                    return self._unsatisfiable(size)
                start = max(0, size - n)
            else:
                start = int(m.group(1))
                if m.group(2):
                    end = min(int(m.group(2)), size - 1)
            if start >= size or start > end:
                return self._unsatisfiable(size)
            status = 206
        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        self.send_header("Last-Modified", self.date_time_string(path.stat().st_mtime))
        self.send_header("Cache-Control", "no-cache")
        if status == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(CHUNK, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def _unsatisfiable(self, size):
        self.send_response(416)
        self.send_header("Content-Range", "bytes */%d" % size)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def project_file(self, rel):
        """A file inside the open project (any subfolder), refusing anything outside it."""
        rel = unquote(rel or "").replace("\\", "/")
        if not rel or rel.startswith("/") or ".." in rel.split("/"):
            return None
        p = (PROJECT / rel).resolve()
        try:
            p.relative_to(PROJECT.resolve())
        except ValueError:
            return None
        return p if p.is_file() else None

    def read_body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n).decode("utf-8")) if n else {}

    def read_body_json_once(self):
        """The body, read once and kept (for a route that looks at it before deciding where it goes)."""
        if not hasattr(self, "_body"):
            self._body = self.read_body_json()
        return self._body

    def state(self):
        return {
            "edit_mtime": mtime(PROJECT / EDIT_FILE),
            "notes_mtime": mtime(PROJECT / NOTES_FILE),
            "library_mtime": mtime(PROJECT / LIBRARY_FILE),
            "renders": renders_in(PROJECT),
            "jobs": jobs_for(PROJECT.name),
            "style_jobs": jobs_for(styles_dir().name),
            "lesson_jobs": jobs_for(lessons_dir().name),
            "claude": runs_for(PROJECT),
            "claude_live": [public_run(r) for r in list(_runs.values()) if r["status"] in ("queued", "running")],
        }

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        _last_request[0] = time.monotonic()
        try:
            self._get()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            pass
        except Exception as e:                                   # a bug: logged with its traceback, the app gets the message
            self.server_error(e)

    def server_error(self, e):
        log_error("server", "%s %s failed: %s: %s" % (self.command, self.path, type(e).__name__, e), traceback.format_exc())
        self.close_connection = True
        try:
            self.send_json({"error": "%s: %s (logged in studio-errors.log)" % (type(e).__name__, e)}, 500)
        except Exception:
            pass

    def _get(self):
        path = urlparse(self.path).path
        if path in APP_FILES:
            f = APP_DIR / APP_FILES[path]
            return self.send_small_file(f, APP_TYPES[f.suffix]) if f.is_file() else self.send_error_text(404, "not found")
        if path == "/api/projects":
            return self.send_json({"current": PROJECT.name if PROJECT else None, "root": str(PROJECTS),
                                   "projects": list_projects()})
        if path == "/api/version":
            return self.send_json({"code": CODE_VERSION, "current": code_version(), "started": STARTED, "boot": BOOT})
        if path == "/api/update":
            if parse_qs(urlparse(self.path).query).get("check"):
                su.check(force=True)
            return self.send_json(su.status())
        if path == "/api/dev":
            return self.send_json(sd.status())
        if path == "/api/assets":
            return self.send_json(list_assets())
        if path == "/api/broll-keys":
            return self.send_json(broll_keys())
        if path.startswith("/a/"):
            f = asset_path(path[3:])
            return self.send_ranged_file(f) if f else self.send_error_text(404, "not found")
        if path == "/api/activity":
            q = parse_qs(urlparse(self.path).query)
            after = int((q.get("after") or ["0"])[0] or 0) if (q.get("boot") or [""])[0] == BOOT else 0
            with _lock:
                ev = [e for e in _activity if e["seq"] > after]
            return self.send_json({"boot": BOOT, "last": _act_seq[0], "events": ev[-1500:], "file": str(ACTIVITY_LOG),
                                   "project": PROJECT.name if PROJECT else None, "server": {"started": STARTED, "code": CODE_VERSION},
                                   "jobs": [public_job(j) for j in list(_jobs.values()) if j["status"] in ("queued", "running")]})
        if path == "/api/lessons":   # lessons belong to no project (a project only follows them)
            return self.send_json({"lessons": list_lessons(), "folder": str(lessons_dir()), "project": PROJECT.name if PROJECT else None})
        if path.startswith("/l/"):
            f = self.lesson_file(path[3:])
            return self.send_ranged_file(f) if f else self.send_error_text(404, "not found")
        if PROJECT is None:
            if path == "/api/project":
                return self.send_json({"pick": True})
            return self.send_json({"error": "no project open"}, 409)
        if path == "/api/project":
            return self.send_json({"name": PROJECT.name, "folder": str(PROJECT), "studio": str(HERE), "library": load_library(),
                                   "edit": serve_doc(PROJECT / EDIT_FILE, load_edit()),
                                   "notes": serve_doc(PROJECT / NOTES_FILE, load_notes()), "state": self.state()})
        if path == "/api/state":
            return self.send_json(self.state())
        if path == "/api/lut":
            q = json.loads(parse_qs(urlparse(self.path).query).get("g", ["{}"])[0] or "{}")
            key = grade.grade_key(q.get("grade"), q.get("color"))
            png = _luts.get(key)
            if png is None:
                png = grade.lut_png(q.get("grade"), q.get("color"))
                if len(_luts) > 200:
                    _luts.clear()
                _luts[key] = png
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(png)))
            self.send_header("Cache-Control", "max-age=86400")
            self.end_headers()
            return self.wfile.write(png)
        if path == "/api/history":
            h = PROJECT / "history"
            files = sorted(h.glob("edit-*.json"), reverse=True) if h.is_dir() else []
            return self.send_json({"versions": [{"file": "history/" + f.name, "mtime": f.stat().st_mtime_ns // 1_000_000,
                                                 "clips": len((read_json(f) or {}).get("main") or [])} for f in files]})
        if path == "/api/presets":
            return self.send_json({"looks": grade.LOOKS, "presets": grade.presets_json()})
        if path == "/api/wave":
            it = load_library()["items"].get(parse_qs(urlparse(self.path).query).get("id", [""])[0])
            if not it or it.get("status") != "ready" or not it.get("has_audio"):
                return self.send_json(None)
            return self.send_json(make_wave(PROJECT, it))
        if path == "/api/library":
            return self.send_json(load_library())
        if path == "/api/cleanup":
            return self.send_json(cleanup_list(PROJECT))
        if path == "/api/edit":
            return self.send_json(serve_doc(PROJECT / EDIT_FILE, load_edit()))
        if path == "/api/notes":
            return self.send_json(serve_doc(PROJECT / NOTES_FILE, load_notes()))
        if path.startswith("/f/"):
            f = self.project_file(path[3:])
            return self.send_ranged_file(f) if f else self.send_error_text(404, "not found")
        if path == "/api/guides":
            return self.send_json(list_guides())
        if path == "/api/shorts":
            doc = read_json(PROJECT / SHORTS_FILE) or {}
            e = load_edit()
            doc["stale"] = bool(doc.get("shorts")) and (e.get("rev"), e.get("updated")) != (doc.get("edit_rev"), doc.get("edit_updated"))
            doc["claude_choice"] = claude_choice_text(claude_settings())
            return self.send_json(doc)
        if path == "/api/styles":
            return self.send_json({"styles": list_styles(), "folder": str(styles_dir())})
        if path == "/api/claude-status":
            return self.send_json(claude_status())
        if path == "/api/claude-settings":
            return self.send_json(claude_settings_public())
        if path.startswith("/s/"):
            f = self.style_file(path[3:])
            return self.send_ranged_file(f) if f else self.send_error_text(404, "not found")
        self.send_error_text(404, "not found")

    def lesson_file(self, rel):
        """A file inside the lessons folder (tutorial videos, frame sheets), refusing anything outside it."""
        rel = unquote(rel or "").replace("\\", "/")
        if not rel or rel.startswith("/") or ".." in rel.split("/"):
            return None
        root = lessons_dir().resolve()
        p = (root / rel).resolve()
        try:
            p.relative_to(root)
        except ValueError:
            return None
        return p if p.is_file() else None

    def style_file(self, rel):
        """A file inside the styles folder (reference videos, contact sheets), refusing anything outside it."""
        rel = unquote(rel or "").replace("\\", "/")
        if not rel or rel.startswith("/") or ".." in rel.split("/"):
            return None
        root = styles_dir().resolve()
        p = (root / rel).resolve()
        try:
            p.relative_to(root)
        except ValueError:
            return None
        return p if p.is_file() else None

    def do_POST(self):
        _last_request[0] = time.monotonic()
        url = urlparse(self.path)
        path = url.path
        try:
            if path == "/api/new":
                name = new_project(str(self.read_body_json().get("name") or "New project"))
                open_project(name)
                return self.send_json({"ok": True, "name": name})
            if path == "/api/open":
                open_project(self.read_body_json().get("name"))
                return self.send_json({"ok": True, "name": PROJECT.name})
            if path == "/api/close":
                close_project()
                return self.send_json({"ok": True})
            if path == "/api/activity":
                for e in (self.read_body_json().get("events") or [])[:60]:
                    if isinstance(e, dict) and e.get("msg"):
                        activity("app", str(e.get("cat") or "app")[:20], e["msg"],
                                 e.get("level") if e.get("level") in ("debug", "info", "warn", "error") else "info", e.get("detail") or "")
                return self.send_json({"ok": True})
            if path == "/api/reveal-activity":
                if sys.platform == "win32":
                    subprocess.Popen(["explorer", "/select,", str(ACTIVITY_LOG)])
                return self.send_json({"ok": True})
            if path == "/api/client-log":
                q = self.read_body_json()
                log_error("app:" + str(q.get("kind") or "error")[:20], str(q.get("message") or "")[:600], str(q.get("detail") or "")[:3000])
                return self.send_json({"ok": True})
            if path == "/api/report":
                return self.send_json({"report": problem_report(self.read_body_json()), "log": str(ERROR_LOG)})
            if path == "/api/reveal-log":
                if sys.platform == "win32":
                    target = ERROR_LOG if ERROR_LOG.exists() else SERVER_LOG
                    subprocess.Popen(["explorer", "/select,", str(target)])
                return self.send_json({"ok": True})
            if path == "/api/restart":
                busy = server_busy()
                if busy:
                    return self.send_json({"error": "wait for these to finish first: " + ", ".join(busy[:3])}, 409)
                restart_server(self.server)
                return self.send_json({"ok": True})
            if path == "/api/update/install":
                su.start_install(server_busy)
                return self.send_json(su.status())
            if path == "/api/update/undo":
                return self.send_json({"ok": True, "version": su.undo(server_busy)})
            if path in ("/api/dev/publish", "/api/dev/republish", "/api/dev/set-aside", "/api/dev/bring-back", "/api/dev/suggest"):
                q = self.read_body_json()
                if path == "/api/dev/suggest":
                    sd.start_suggest(claude_exe(), claude_settings()["model"])
                elif path == "/api/dev/publish":
                    sd.publish(q.get("notes"))
                elif path == "/api/dev/republish":
                    sd.republish(str(q.get("tag") or ""), q.get("reason"))
                elif path == "/api/dev/set-aside":
                    sd.set_aside()
                else:
                    sd.bring_back()
                return self.send_json(sd.status())
            if path == "/api/asset-import":
                q = parse_qs(url.query)
                target = unique_path(asset_category(q.get("category", ["Other"])[0]), q.get("name", ["file"])[0])
                if not asset_kind(target):
                    raise ValueError("the library takes video, sound and image files")
                self.receive_upload(target)
                activity("app", "library", "Added %s to the library (%s)" % (target.name, target.parent.name))
                rel = target.relative_to(assets_dir()).as_posix()
                return self.send_json(next((a for a in list_assets()["items"] if a["file"] == rel), {"file": rel}))
            if path == "/api/asset-save":
                q = self.read_body_json()
                rel = save_asset(q.get("file"), q.get("tags"), q.get("category"))
                return self.send_json(next((a for a in list_assets()["items"] if a["file"] == rel), {"file": rel}))
            if path == "/api/broll-keys":
                return self.send_json(broll_keys(self.read_body_json()))
            if path == "/api/asset-remove":
                remove_asset(self.read_body_json().get("file"))
                return self.send_json({"ok": True})
            if path == "/api/asset-reveal":
                f = asset_path(self.read_body_json().get("file"))
                if sys.platform == "win32":
                    subprocess.Popen(["explorer", "/select,", str(f)] if f else ["explorer", str(assets_dir())])
                return self.send_json({"ok": True})
            if path == "/api/style-new":
                return self.send_json({"id": new_style(str(self.read_body_json().get("name") or "New style"))})
            if path == "/api/style-import":
                q = parse_qs(url.query)
                d = style_folder(q.get("style", [""])[0])
                if not (d / "style.json").is_file():
                    raise ValueError("no style %r" % d.name)
                (d / "refs").mkdir(exist_ok=True)
                target = unique_path(d / "refs", safe_name(q.get("name", ["reference.mp4"])[0]))
                self.receive_upload(target)
                return self.send_json(public_job(add_job("style", styles_dir(), "Study " + target.name, style=d.name, ref=target.name)))
            if path == "/api/style-analyze":
                q = self.read_body_json()
                d = style_folder(q.get("style") or "")
                refs = [q["ref"]] if q.get("ref") else [f.name for f in sorted((d / "refs").glob("*")) if f.is_file()]
                for r in refs:
                    if (d / "refs" / r).is_file():
                        add_job("style", styles_dir(), "Study " + r, style=d.name, ref=r)
                return self.send_json({"ok": True, "queued": len(refs)})
            if path == "/api/claude-ask" and self.read_body_json_once().get("kind") == "study":
                q = self.read_body_json_once()
                d = style_folder(q.get("style") or "")
                if not (d / "style.json").is_file():
                    raise ValueError("no style %r" % d.name)
                st = claude_status()
                if not st["ready"]:
                    return self.send_json(st)
                name = (styles.read_json(d / "style.json") or {}).get("name") or d.name
                return self.send_json({"ready": True, "run": public_run(ask_claude("study", d.name, d, "Study the style " + name,
                                                                                    style_name=name))})
            if path == "/api/claude-ask" and self.read_body_json_once().get("kind") == "lesson":
                d = lesson_or_fail(self.read_body_json_once().get("lesson"))
                st = claude_status()
                if not st["ready"]:
                    return self.send_json(st)
                name = (read_json(d / LESSON_FILE) or {}).get("name") or d.name
                return self.send_json({"ready": True, "run": public_run(ask_claude("lesson", d.name, d, "Study the lesson " + name,
                                                                                    lesson_name=name))})
            if path == "/api/lesson-new":
                return self.send_json({"id": new_lesson(str(self.read_body_json().get("name") or "New lesson"))})
            if path == "/api/lesson-import":
                q = parse_qs(url.query)
                d = lesson_or_fail(q.get("lesson", [""])[0])
                (d / "videos").mkdir(exist_ok=True)
                target = unique_path(d / "videos", safe_name(q.get("name", ["tutorial.mp4"])[0]))
                if target.suffix.lower() not in VIDEO_EXTS:
                    raise ValueError("lessons learn from videos (.mp4, .mov, .mkv, .webm)")
                self.receive_upload(target)
                activity("app", "lesson", "Added %s to the lesson %s" % (target.name, d.name))
                return self.send_json(public_job(add_job("lesson", lessons_dir(), "Study " + target.name, lesson=d.name, video=target.name)))
            if path == "/api/lesson-link":
                q = self.read_body_json()
                return self.send_json(public_job(lesson_link(lesson_or_fail(q.get("lesson")), q.get("url"))))
            if path == "/api/lesson-analyze":
                q = self.read_body_json()
                d = lesson_or_fail(q.get("lesson"))
                f = (d / "videos" / safe_name(q.get("video") or "")).resolve()
                f.relative_to((d / "videos").resolve())
                if not f.is_file():
                    raise ValueError("that video isn't in the lesson any more")
                shutil.rmtree(d / "analysis" / f.stem, ignore_errors=True)       # a fresh transcript and frames
                return self.send_json(public_job(add_job("lesson", lessons_dir(), "Study " + f.name, lesson=d.name, video=f.name)))
            if path == "/api/lesson-remove-video":
                q = self.read_body_json()
                d = lesson_or_fail(q.get("lesson"))
                f = (d / "videos" / safe_name(q.get("video") or "")).resolve()
                f.relative_to((d / "videos").resolve())
                if f.is_file():
                    f.unlink()
                shutil.rmtree(d / "analysis" / f.stem, ignore_errors=True)
                return self.send_json({"ok": True})
            if path == "/api/lesson-save":
                q = self.read_body_json()
                d = lesson_or_fail(q.get("lesson"))
                doc = read_json(d / LESSON_FILE) or {}
                if str(q.get("name") or "").strip():
                    doc["name"] = str(q["name"]).strip()[:80]
                write_json(d / LESSON_FILE, doc)
                return self.send_json({"ok": True})
            if path == "/api/lesson-delete":
                d = lesson_or_fail(self.read_body_json().get("lesson"))
                busy = [j["label"] for j in list(_jobs.values()) if j["kind"] == "lesson" and j["args"].get("lesson") == d.name
                        and j["status"] in ("queued", "running")]
                busy += [r["label"] for r in list(_runs.values()) if r["kind"] == "lesson" and r["folder"] == str(d)
                         and r["status"] in ("queued", "running")]
                if busy:
                    raise ValueError("it's still being studied (%s): stop that first" % ", ".join(busy[:2]))
                name = (read_json(d / LESSON_FILE) or {}).get("name") or d.name
                delete_to_bin(d)
                activity("server", "lesson", "Deleted the lesson %s (to the Recycle Bin)" % name)
                return self.send_json({"ok": True})
            if path == "/api/lesson-reveal":
                d = lesson_folder(self.read_body_json().get("lesson") or "")
                if sys.platform == "win32":
                    subprocess.Popen(["explorer", str(d if d.is_dir() else lessons_dir())])
                return self.send_json({"ok": True})
            if path == "/api/claude-stop":
                return self.send_json(stop_run(str(self.read_body_json().get("id") or "")))
            if path == "/api/claude-settings":
                save_claude_settings(self.read_body_json())
                return self.send_json(claude_settings_public())
            if path == "/api/claude-signin":
                claude_sign_in()
                return self.send_json({"ok": True})
            if path == "/api/claude-open":
                claude_open(str(self.read_body_json().get("session") or ""))
                return self.send_json({"ok": True})
            if path == "/api/job-stop":
                return self.send_json(stop_job(str(self.read_body_json().get("id") or "")))
            if path == "/api/style-save":
                q = self.read_body_json()
                d = style_folder(q.get("style") or "")
                doc = styles.read_json(d / "style.json") or {}
                for k in ("name", "apply", "notes", "locked"):
                    if k in q:
                        doc[k] = q[k]
                styles.write_json(d / "style.json", doc)
                return self.send_json({"ok": True})
            if path == "/api/style-my-notes":
                q = self.read_body_json()
                d = style_folder(q.get("style") or "")
                if not (d / "style.json").is_file():
                    return self.send_json({"error": "no such style"}, 404)
                try:
                    save_my_notes(d, str(q.get("text") or ""))
                except OSError as e:
                    log_error("style", "Could not save MY-NOTES.md for " + d.name, str(e))
                    return self.send_json({"error": str(e)}, 500)
                activity("app", "style", "Style notes saved: " + d.name, "debug")
                return self.send_json({"ok": True})
            if path == "/api/style-remove-ref":
                q = self.read_body_json()
                d = style_folder(q.get("style") or "")
                f = (d / "refs" / safe_name(q.get("ref") or "")).resolve()
                f.relative_to((d / "refs").resolve())
                if f.is_file():
                    f.unlink()
                shutil.rmtree(d / "analysis" / f.stem, ignore_errors=True)
                styles.aggregate(d)
                return self.send_json({"ok": True})
            if path == "/api/style-delete":
                d = style_folder(self.read_body_json().get("style") or "")
                if not (d / "style.json").is_file():
                    raise ValueError("no style %r" % d.name)
                busy = [j["label"] for j in list(_jobs.values()) if j["kind"] == "style" and j["args"].get("style") == d.name
                        and j["status"] in ("queued", "running")]
                if busy:
                    raise ValueError("it's still studying (%s): stop that first" % ", ".join(busy[:2]))
                name = (styles.read_json(d / "style.json") or {}).get("name") or d.name
                delete_to_bin(d)
                _galleries.difference_update({g for g in _galleries if g[0] == d.name})
                activity("server", "style", "Deleted the style %s (to the Recycle Bin)" % name)
                return self.send_json({"ok": True})
            if path == "/api/style-reveal":
                d = style_folder(self.read_body_json().get("style") or "")
                if sys.platform == "win32":
                    subprocess.Popen(["explorer", str(d if d.is_dir() else styles_dir())])
                return self.send_json({"ok": True})
            if PROJECT is None:
                return self.send_json({"error": "no project open"}, 409)
            if path == "/api/claude-ask":
                st = claude_status()
                if not st["ready"]:
                    return self.send_json(st)
                n = sum(1 for x in load_notes().get("notes") or [] if x.get("status") != "done")
                if not n:
                    raise ValueError("there are no open requests")
                return self.send_json({"ready": True, "run": public_run(ask_claude("requests", PROJECT.name, PROJECT,
                                                                                    "Requests in " + PROJECT.name))})
            if path == "/api/style-grade":
                return self.send_json({"grades": style_grade(self.read_body_json().get("style") or "")})
            if path == "/api/guide-use":
                q = self.read_body_json()
                return self.send_json(guide_use(q.get("kind"), q.get("id"), bool(q.get("on"))))
            if path == "/api/import":
                return self.send_json(self.import_upload(parse_qs(url.query)))
            if path == "/api/asset-from-project":
                q = self.read_body_json()
                rel = asset_from_project(q.get("id"), q.get("category") or "B-roll", q.get("tags") or [])
                return self.send_json(next((a for a in list_assets()["items"] if a["file"] == rel), {"file": rel}))
            if path == "/api/asset-use":
                return self.send_json(use_asset(self.read_body_json().get("file")))
            if path == "/api/proposal-import":
                # an approved clip Claude rendered for a request (renders/…): copied into source/ so it can go on the
                # timeline; the render stays under Versions
                rel = str(self.read_body_json().get("file") or "")
                f = self.project_file(rel)
                if not f or f.parent.name != "renders" or f.suffix.lower() != ".mp4":
                    raise ValueError("no rendered clip %r" % rel)
                target = unique_path(PROJECT / "source", f.name)
                shutil.copy2(f, target)
                activity("app", "claude", "Approved Claude's clip " + f.name + ": putting it on the timeline")
                return self.send_json(register_source(PROJECT, target, f.name))
            if path == "/api/edit":
                doc = self.read_body_json()
                if not isinstance(doc, dict) or not isinstance(doc.get("main"), list):
                    raise ValueError("expected an object with a 'main' list")
                snapshot_history(PROJECT)
                out, merged = save_from_app(PROJECT / EDIT_FILE, doc)
                activity("app", "save", "Timeline saved (%d clips)%s" % (len(out["main"]), ", merged with Claude's change" if merged else ""), "debug")
                # merged: the app takes the merged timeline (its own edits and Claude's)
                return self.send_json({"ok": True, "rev": out["rev"], "merged": out if merged else None, "state": self.state()})
            if path == "/api/notes":
                doc = self.read_body_json()
                if not isinstance(doc, dict) or not isinstance(doc.get("notes"), list):
                    raise ValueError("expected an object with a 'notes' list")
                shape = lambda d: {"status": d.get("status") if d.get("status") in ("draft", "changes", "approved") else "draft",
                                   "notes": d.get("notes") or []}
                out, merged = save_from_app(PROJECT / NOTES_FILE, {"status": doc.get("status"), "notes": doc["notes"],
                                                                   "rev": doc.get("rev")}, shape)
                activity("app", "save", "Requests saved (%d open)" % sum(1 for n in out["notes"] if n.get("status") != "done"), "debug")
                return self.send_json({"notes": out, "rev": out["rev"], "merged": out if merged else None, "state": self.state()})
            if path == "/api/loudness":
                q = self.read_body_json()
                it = load_library()["items"].get(q.get("src"))
                if not it:
                    raise ValueError("no import %r" % q.get("src"))
                lufs = measure_loudness(PROJECT / it["file"], float(q.get("in") or 0), float(q.get("out") or 0) - float(q.get("in") or 0))
                return self.send_json({"lufs": lufs})
            if path == "/api/save-text":
                q = self.read_body_json()
                target = unique_path(PROJECT / "exports", safe_name(q.get("name") or "text.txt"))
                target.write_text(str(q.get("text") or ""), encoding="utf-8")
                return self.send_json({"file": "exports/" + target.name, "path": str(target)})
            if path == "/api/history":
                h = PROJECT / "history"
                files = sorted(h.glob("edit-*.json"), reverse=True) if h.is_dir() else []
                return self.send_json({"versions": [{"file": "history/" + f.name, "mtime": f.stat().st_mtime_ns // 1_000_000,
                                                     "clips": len((read_json(f) or {}).get("main") or [])} for f in files]})
            if path == "/api/version-edit":
                return self.send_json({"edit": edit_version(PROJECT, self.read_body_json().get("file") or "")})
            if path == "/api/version-back":
                return self.send_json({"edit": version_back(PROJECT)})
            if path == "/api/cleanup":
                q = self.read_body_json()
                return self.send_json(cleanup(PROJECT, q.get("ids") or [], bool(q.get("permanent"))))
            if path in ("/api/export", "/api/export-xml") and deleted_on_timeline(PROJECT):
                gone = deleted_on_timeline(PROJECT)
                names = ", ".join(gone[:5]) + (" and %d more" % (len(gone) - 5) if len(gone) > 5 else "")
                raise ValueError("the timeline uses media you deleted (%s): put other clips in their place first" % names)
            if path == "/api/export-xml":
                r = export_xml(PROJECT)
                activity("server", "export", "Exported the timeline for Premiere / Resolve: " + str(r.get("file")))
                return self.send_json(r)
            if path == "/api/export":
                return self.send_json(public_job(add_job("export", PROJECT, "Export")))
            if path == "/api/shorts-find":
                return self.send_json(public_job(start_shorts_find(PROJECT, self.read_body_json())))
            if path == "/api/short-make":
                q = self.read_body_json()
                sh = next((x for x in ((read_json(PROJECT / SHORTS_FILE) or {}).get("shorts") or [])
                           + ((read_json(PROJECT / SHORTS_FILE) or {}).get("earlier") or []) if x.get("id") == q.get("id")), None)
                if not sh:
                    raise ValueError("that Short isn't in the list any more: find Shorts again")
                return self.send_json(public_job(add_job("short", PROJECT, "Short: " + (sh.get("title") or sh["id"])[:50],
                                                         short=sh["id"], size=str(q.get("size") or "1080"),
                                                         captions=q.get("captions", True) is not False,
                                                         hook=q.get("hook", True) is not False)))
            if path == "/api/short-describe":
                return self.send_json(public_job(start_short_describe(PROJECT, self.read_body_json())))
            if path == "/api/thumb-revise":
                return self.send_json(public_job(start_thumb_revise(PROJECT, self.read_body_json())))
            if path == "/api/short-thumbs":
                q = self.read_body_json()
                if q.get("retext"):                          # new words on the frames already picked: right away
                    return self.send_json({"thumbs": short_retext(PROJECT, q)})
                sh = find_short(PROJECT, q.get("id"))
                cur = next((j for j in _jobs.values() if j["kind"] == "thumb" and j["project"] == PROJECT.name
                            and j["args"].get("short") == sh["id"] and j["status"] in ("queued", "running")), None)
                return self.send_json(public_job(cur or add_job("thumb", PROJECT, "Thumbnails: " + (sh.get("title") or sh["id"])[:50],
                                                                short=sh["id"], text=q.get("text"))))
            if path == "/api/import-cancel":
                return self.send_json(cancel_import(PROJECT, str(self.read_body_json().get("id") or "")))
            if path == "/api/retry":
                item = self.read_body_json().get("id")
                if not update_item(PROJECT, item, status="preparing", progress=0, message=""):
                    raise ValueError("no import %r" % item)
                return self.send_json(public_job(add_job("prepare", PROJECT, "Prepare", item=item)))
            if path == "/api/reveal":
                f = self.project_file(self.read_body_json().get("file") or "")
                if sys.platform == "win32":
                    subprocess.Popen(["explorer", "/select,", str(f)] if f else ["explorer", str(PROJECT)])
                return self.send_json({"ok": True})
        except (ValueError, KeyError, UnicodeDecodeError) as e:
            self.close_connection = True
            return self.send_json({"error": str(e)}, 400)
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            return
        except OSError as e:
            self.close_connection = True
            log_error("server", "%s %s: could not save: %s" % (self.command, self.path, e), traceback.format_exc())
            return self.send_json({"error": "could not save: %s" % e}, 500)
        except Exception as e:
            return self.server_error(e)
        self.send_error_text(404, "not found")

    def import_upload(self, q):
        """Stream an uploaded file in. to=source: footage, music and images for the timeline (prepared in the
        background); to=media: a file attached to a request for Claude."""
        n = int(self.headers.get("Content-Length") or -1)
        if n < 0 or n > MAX_UPLOAD:
            raise ValueError("missing or too large Content-Length")
        name = q.get("name", ["file"])[0]
        to = q.get("to", ["source"])[0]
        folder = PROJECT / ("media" if to == "media" else "source")
        folder.mkdir(exist_ok=True)
        if to == "media":
            prefix = re.sub(r"[^A-Za-z0-9]+", "", q.get("note", [""])[0]) or "note"
            target = unique_path(folder, "%s-%s" % (prefix, name))
        else:
            target = unique_path(folder, name)
        self.receive_upload(target, n)
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        major = ctype.split("/")[0]
        rel = "%s/%s" % (folder.name, target.name)
        if to == "media":
            return {"file": rel, "path": str(target), "name": name, "size": n, "type": ctype,
                    "kind": major if major in ("image", "video", "audio") else "file"}
        return register_source(PROJECT, target, name)

    def receive_upload(self, target: Path, n=None):
        """Stream the request body into target (a temp file in the same folder, renamed when complete)."""
        if n is None:
            n = int(self.headers.get("Content-Length") or -1)
            if n < 0 or n > MAX_UPLOAD:
                raise ValueError("missing or too large Content-Length")
        fd, tmp = tempfile.mkstemp(prefix=".upload-", suffix=".tmp", dir=target.parent)
        try:
            with os.fdopen(fd, "wb") as f:
                remaining = n
                while remaining > 0:
                    chunk = self.rfile.read(min(CHUNK, remaining))
                    if not chunk:
                        activity("server", "import", "Upload stopped before it finished: " + target.name, "warn")
                        raise ValueError("upload cut short")
                    f.write(chunk)
                    remaining -= len(chunk)
            os.replace(tmp, target)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


# ---------- Claude Code in the background: Ask Claude starts it on its own (no copy and paste) ----------
CLAUDE_RUNS = HERE / "claude-runs"                # each run's raw output (<id>.jsonl), the newest 40 kept
_runs = {}                                       # id -> run (one at a time, in the order asked)
_run_queue = queue.Queue()
_signed_in = [0.0]                               # when `claude auth status` last said signed in


CLAUDE_ALONE = ("Edit Studio's Ask Claude button started you in the background: nobody is watching this conversation and nobody "
                "can answer a question until you finish. Don't stop to ask: where a request is unclear, make the sensible choice, "
                "do it, and say what you chose in that request's reply (CLAUDE.md, Running on your own). A step that needs "
                "permission is refused rather than asked about: find another way or leave that part and say so in the reply.")


# Which Claude model and effort Ask Claude runs with: chosen on the Ask Claude tab, kept for every project in the
# projects folder (a test copy with --projects keeps its own). An alias always means that family's latest model.
CLAUDE_MODELS = [
    ("opus", "Opus", "the most capable for long, careful edits (the default)"),
    ("fable", "Fable", "Claude Code's newest model family"),
    ("sonnet", "Sonnet", "faster and cheaper, good for most requests"),
    ("haiku", "Haiku", "fastest and cheapest, for small, simple requests"),
]
CLAUDE_EFFORTS = [
    ("", "Default", "Claude Code's own setting for that model"),
    ("low", "Low", "quickest: fine for small, clear requests"),
    ("medium", "Medium", "a balance of speed and care"),
    ("high", "High", "thinks more before acting"),
    ("xhigh", "Extra high", "thinks a lot: slower, uses more of your plan"),
    ("max", "Max", "as much thinking as it can: slowest, uses the most"),
]
CLAUDE_DEFAULTS = {"model": "opus", "effort": ""}


def claude_settings_file():
    return PROJECTS / ".studio-claude.json"


def valid_model(m):
    m = str(m or "").strip()
    return m if m in {k for k, _, _ in CLAUDE_MODELS} or re.fullmatch(r"claude-[a-z0-9][a-z0-9.\-]{1,60}", m) else None


def claude_settings():
    doc = read_json(claude_settings_file()) or {}
    model = valid_model(doc.get("model")) or CLAUDE_DEFAULTS["model"]
    effort = doc.get("effort") if doc.get("effort") in {k for k, _, _ in CLAUDE_EFFORTS} else CLAUDE_DEFAULTS["effort"]
    return {"model": model, "effort": effort}


def save_claude_settings(q):
    cur = claude_settings()
    if "model" in q:
        m = valid_model(q.get("model"))
        if not m:
            raise ValueError("unknown model %r" % q.get("model"))
        cur["model"] = m
    if "effort" in q:
        if q.get("effort") not in {k for k, _, _ in CLAUDE_EFFORTS}:
            raise ValueError("unknown effort %r" % q.get("effort"))
        cur["effort"] = q.get("effort")
    PROJECTS.mkdir(parents=True, exist_ok=True)
    write_json(claude_settings_file(), cur)
    activity("app", "claude", "Ask Claude will use " + claude_choice_text(cur))
    return cur


def claude_choice_text(s):
    name = next((n for k, n, _ in CLAUDE_MODELS if k == s.get("model")), s.get("model") or "default model")
    eff = next((n for k, n, _ in CLAUDE_EFFORTS if k == (s.get("effort") or "")), "")
    return name + (", " + eff.lower() + " effort" if s.get("effort") else "")


def claude_settings_public():
    return {**claude_settings(),
            "models": [{"id": k, "name": n, "about": a} for k, n, a in CLAUDE_MODELS],
            "efforts": [{"id": k, "name": n, "about": a} for k, n, a in CLAUDE_EFFORTS]}


def claude_exe():
    """Claude Code's own program (the npm install's claude.cmd only starts it): run directly, so the request goes in
    on stdin with no cmd.exe quoting in the way."""
    c = shutil.which("claude")
    if not c:
        return None
    exe = Path(c).parent / "node_modules" / "@anthropic-ai" / "claude-code" / "bin" / "claude.exe"
    return str(exe) if exe.is_file() else c


def claude_status():
    """Whether Claude Code can be started: installed, and signed in (checked again each time until it is, then every 10 min)."""
    exe = claude_exe()
    if not exe:
        return {"ready": False, "why": "missing"}
    if time.time() - _signed_in[0] < 600:
        return {"ready": True}
    try:
        r = subprocess.run([exe, "auth", "status"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                           creationflags=NO_WINDOW, timeout=30)
        ok = bool(json.loads(r.stdout or "{}").get("loggedIn"))
    except (OSError, ValueError, subprocess.TimeoutExpired):
        ok = False
    if ok:
        _signed_in[0] = time.time()
    return {"ready": ok} if ok else {"ready": False, "why": "signin"}


def claude_prompt(run):
    """What Claude Code is asked: the same sentence the app used to have you paste, made when the run starts (so
    requests added while an earlier run worked are in it)."""
    if run["kind"] == "study":
        mine = (" Alex wrote what he likes and doesn't in %s: read it first and let it lead." % MY_NOTES
                if (Path(run["folder"]) / MY_NOTES).is_file() else "")
        return ("Edit Studio style \"%s\" (%s): study its reference videos and write STYLE.md, following %s\\CLAUDE.md (Styles).%s"
                % (run["style_name"], run["folder"], HERE, mine))
    if run["kind"] == "lesson":
        return ("Edit Studio lesson \"%s\" (%s): study its tutorial videos and write LESSON.md and the rules in lesson.json, "
                "following %s\\CLAUDE.md (Lessons)." % (run["lesson_name"], run["folder"], HERE))
    notes = read_json(Path(run["folder"]) / NOTES_FILE) or {}
    n = sum(1 for x in notes.get("notes") or [] if x.get("status") != "done")
    if not n:
        return None
    return ("Edit Studio project \"%s\" (%s): make the %d open request%s in review-notes.json, following %s\\CLAUDE.md.%s"
            % (run["project"], run["folder"], n, "" if n == 1 else "s", HERE, guides_line(run["folder"])))


def ask_claude(kind, project, folder, label, **extra):
    """Queue a run; a project's requests already waiting to start aren't queued twice (the waiting run takes them all)."""
    with _lock:
        same = next((r for r in _runs.values() if r["status"] == "queued" and r["kind"] == kind and r["folder"] == str(folder)), None)
        if same:
            return same
        run = {"id": uuid.uuid4().hex[:10], "kind": kind, "project": project, "folder": str(folder), "label": label,
               "status": "queued", "asked": time.time(), "started": None, "finished": None, "now": "waiting its turn",
               "session": None, "reply": "", "cost": None, "error": "", **claude_settings(), **extra}
        run["choice"] = claude_choice_text(run)
        _runs[run["id"]] = run
    _run_queue.put(run["id"])
    activity("claude", "run", "Asked Claude: %s (%s)" % (label, run["choice"]))
    return run


def public_run(r):
    return {**{k: r[k] for k in ("id", "kind", "project", "label", "status", "asked", "started", "finished", "now", "session",
                                 "reply", "cost", "error", "model", "effort", "choice")},
            "notes": r.get("notes") or [], "progress": run_progress(r)}


# ---------- how far a run has got, and about how long it has left ----------
# Claude says which request it is on (`studio_cli.py working`, written to NOW_FILE in the project) and marks each done as
# it goes; the time left comes from how long earlier runs took: about A s to start plus B s a request, fitted to
# the last runs (claude-runs/stats.json, first filled from the activity log).
NOW_FILE = ".claude-now.json"
_eta = {"stats": None}
_notes_cache = {}


def run_stats():
    with _lock:
        if _eta["stats"] is None:
            _eta["stats"] = (read_json(CLAUDE_RUNS / "stats.json") or {}).get("runs") or stats_from_activity()
        return _eta["stats"]


def stats_from_activity():
    """Earlier runs' request counts and times, from the activity log (before stats.json existed)."""
    out, asked = [], {}
    for f in (ACTIVITY_LOG.with_suffix(".1.jsonl"), ACTIVITY_LOG):
        try:
            lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for line in lines:
            if '"cat": "run"' not in line and '"cat":"run"' not in line:
                continue
            try:
                e = json.loads(line)
            except ValueError:
                continue
            msg = e.get("msg") or ""
            if msg.startswith("Claude is working: "):
                m = re.search(r"make the (\d+) open request", e.get("detail") or "")
                if m:
                    asked[msg[len("Claude is working: "):]] = int(m.group(1))
            elif msg.startswith("Claude finished: "):
                m = re.match(r"Claude finished: (.*) \((\d+) s", msg)
                if m and m.group(1) in asked:
                    out.append({"n": asked.pop(m.group(1)), "s": int(m.group(2)), "t": e.get("t")})
    return out[-60:]


def record_run_stats(run):
    if run.get("kind") != "requests" or run.get("status") != "done" or not run.get("notes") or not run.get("started"):
        return
    stats = run_stats() + [{"n": len(run["notes"]), "s": round(run["finished"] - run["started"]), "model": run.get("model"),
                            "t": round(run["finished"])}]
    with _lock:
        _eta["stats"] = stats[-60:]
    try:
        CLAUDE_RUNS.mkdir(exist_ok=True)
        write_json(CLAUDE_RUNS / "stats.json", {"runs": _eta["stats"]})
    except OSError:
        pass


def eta_model(model):
    """(start-up seconds, seconds a request) from earlier runs: the same model's when there are enough of them."""
    st = [x for x in run_stats() if x.get("n") and x.get("s")]
    same = [x for x in st if x.get("model") == model]
    st = (same if len(same) >= 4 else st)[-30:]
    if len(st) < 3:
        return 60.0, 150.0
    med = lambda v: sorted(v)[len(v) // 2]
    b = max(20.0, med([x["s"] / x["n"] for x in st]) * 0.75)
    a = max(20.0, med([x["s"] - b * x["n"] for x in st]))
    return a, b


def notes_status(folder):
    f = Path(folder) / NOTES_FILE
    m = mtime(f)
    hit = _notes_cache.get(str(f))
    if not hit or hit[0] != m:
        doc = read_json(f) or {}
        hit = (m, {n.get("id"): n for n in doc.get("notes") or [] if isinstance(n, dict)})
        _notes_cache[str(f)] = hit
    return hit[1]


def run_progress(r):
    """A request run: which requests it has, how many are done, the one Claude is on, and the seconds left (a guess)."""
    if r.get("kind") != "requests" or r["status"] not in ("queued", "running"):
        return None
    notes = notes_status(r["folder"])
    ids = r.get("notes") or []
    if r["status"] == "queued":                       # waiting: what's open and not in the run working now
        busy = {i for x in list(_runs.values()) if x["folder"] == r["folder"] and x["status"] == "running" for i in x.get("notes") or []}
        ids = [i for i, x in notes.items() if x.get("status") != "done" and i not in busy]
    if not ids:
        return None
    done = [i for i in ids if (notes.get(i) or {}).get("status") == "done"]
    a, b = eta_model(r.get("model"))
    n, k = len(ids), len(done)
    if r["status"] == "queued":
        return {"total": n, "done": 0, "ids": ids, "on": None, "eta": round(a + b * n), "estimate": round(a + b * n)}
    elapsed = time.time() - (r.get("started") or time.time())
    est = a + b * n
    left = (elapsed / k) * (n - k) if k else est - elapsed
    if k:                                             # blend with the usual pace while only a few are done
        left = (left * k + max(0.0, est - elapsed) * (n - k)) / n
    on = read_json(Path(r["folder"]) / NOW_FILE) or {}
    on_id = on.get("id") if on.get("id") in ids and on.get("id") not in done and (on.get("t") or 0) >= (r.get("started") or 0) else None
    return {"total": n, "done": k, "done_ids": done, "on": on_id, "on_what": on.get("what") if on_id else None,
            "eta": max(0, round(left)), "estimate": round(est), "late": elapsed > est * 1.25 and not k}


def runs_for(folder):
    """The runs the app shows for one project (or style): waiting, working, and the last finished one."""
    with _lock:
        mine = [r for r in _runs.values() if r["folder"] == str(folder)]
    live = [public_run(r) for r in mine if r["status"] in ("queued", "running")]
    # a waiting run starts when the one working finishes: its time left counts from then
    ahead = sum((x["progress"] or {}).get("eta") or 0 for x in live if x["status"] == "running")
    for x in live:
        if x["status"] == "queued" and x["progress"]:
            x["progress"]["eta"] += ahead
    ended = sorted((r for r in mine if r["finished"]), key=lambda r: r["finished"])
    return {"runs": live, "last": public_run(ended[-1]) if ended else None}


def runs_busy():
    return [r["label"] for r in list(_runs.values()) if r["status"] in ("queued", "running")]


def server_busy():
    """Jobs and Claude runs going now: a restart or an update waits for them."""
    return [j["label"] for j in list(_jobs.values()) if j["status"] in ("queued", "running")] + runs_busy()


def short_path(p):
    return Path(str(p)).name or str(p)


def tool_line(name, inp):
    """One readable line for a tool Claude used."""
    inp = inp if isinstance(inp, dict) else {}
    if name in ("Bash", "PowerShell"):
        return inp.get("description") or ("Running " + str(inp.get("command") or "")[:160])
    if name in ("Edit", "MultiEdit"):
        return "Editing " + short_path(inp.get("file_path", ""))
    if name == "Write":
        return "Writing " + short_path(inp.get("file_path", ""))
    if name == "Read":
        return "Reading " + short_path(inp.get("file_path", ""))
    if name in ("Grep", "Glob"):
        return "Searching for " + str(inp.get("pattern") or "")[:100]
    if name in ("Task", "Agent"):
        return "Handing part of it to a helper: " + str(inp.get("description") or "")[:100]
    if name == "TodoWrite":
        doing = next((t for t in inp.get("todos") or [] if t.get("status") == "in_progress"), None)
        return "Plan: " + (doing.get("activeForm") or doing.get("content")) if doing else "Updating its plan"
    return name


def run_event(run, ev):
    """One line of Claude Code's stream-json output into the live log and the run's "now"."""
    t = ev.get("type")
    if t == "system" and ev.get("subtype") == "init":
        run["session"] = ev.get("session_id")
        activity("claude", "run", "Claude Code started (%s, %s)" % (ev.get("model") or "default model", ev.get("permissionMode") or ""),
                 "debug", "session %s\nfolder %s" % (run["session"], ev.get("cwd")))
    elif t == "assistant":
        for c in (ev.get("message") or {}).get("content") or []:
            if c.get("type") == "text" and c.get("text", "").strip():
                run["now"] = c["text"].strip().splitlines()[0][:200]
                activity("claude", "says", c["text"].strip()[:600], "info", c["text"] if len(c["text"]) > 600 else "")
            elif c.get("type") == "tool_use":
                run["acted"] = True
                run["now"] = tool_line(c.get("name"), c.get("input"))
                activity("claude", "tool", run["now"], "info", json.dumps(c.get("input"), ensure_ascii=False)[:3000])
    elif t == "user":
        for c in (ev.get("message") or {}).get("content") or []:
            if isinstance(c, dict) and c.get("type") == "tool_result" and c.get("is_error"):
                body = c.get("content")
                body = " ".join(x.get("text", "") for x in body if isinstance(x, dict)) if isinstance(body, list) else str(body or "")
                activity("claude", "tool", "That didn't work: " + body.strip()[:300], "warn", body[:3000])
    elif t == "result":
        run["cost"] = ev.get("total_cost_usd")
        run["reply"] = str(ev.get("result") or "")[:4000]
        if ev.get("is_error") or ev.get("subtype") != "success":
            run["error"] = run["reply"] or ev.get("subtype") or "it stopped"
        for d in ev.get("permission_denials") or []:
            activity("claude", "tool", "Not allowed without you: " + tool_line(d.get("tool_name"), d.get("tool_input")), "warn")


def run_worker():
    while True:
        run = _runs.get(_run_queue.get())
        if not run or run["status"] != "queued":
            continue
        prompt = claude_prompt(run)
        if not prompt:
            run.update(status="done", finished=time.time(), now="", reply="Nothing was open by the time it started.")
            continue
        run.update(status="running", started=time.time(), now="starting Claude Code", prompt=prompt)
        if run["kind"] == "requests":                     # the requests this run has (the app shows each one's progress)
            run["notes"] = [n.get("id") for n in (read_json(Path(run["folder"]) / NOTES_FILE) or {}).get("notes") or []
                            if isinstance(n, dict) and n.get("id") and n.get("status") != "done"]
            (Path(run["folder"]) / NOW_FILE).unlink(missing_ok=True)
        activity("claude", "run", "Claude is working: " + run["label"], "info", prompt)
        CLAUDE_RUNS.mkdir(exist_ok=True)
        for old in sorted(CLAUDE_RUNS.glob("*.jsonl"))[:-40]:
            old.unlink(missing_ok=True)
        try:
            for attempt in range(3):
                if attempt:                                      # a hiccup before it did anything: try again shortly
                    wait = 20 if attempt == 1 else 60
                    run.update(now="Claude Code hit a temporary problem: trying again in %d s" % wait, error="", reply="")
                    activity("claude", "run", run["now"], "warn")
                    for _ in range(wait):
                        if run.get("stop"):
                            break
                        time.sleep(1)
                    if run.get("stop"):
                        break
                code = claude_once(run, prompt)
                if run.get("stop") or not (run["error"] or code) or run.get("acted") or not TRANSIENT.search(run["error"] or ""):
                    break
            if run.get("stop"):
                run.update(status="stopped", now="", error="stopped")
                activity("claude", "run", "Stopped Claude: " + run["label"], "warn")
            elif run["error"] or code:
                if SIGNED_OUT.search(run["error"] or "") and not TRANSIENT.search(run["error"] or ""):
                    _signed_in[0] = 0
                    run["error"] = "Claude Code isn't signed in: " + run["error"]
                run.update(status="error", now="", error=run["error"] or "Claude Code exited with code %s" % code)
                log_error("claude", "%s failed: %s" % (run["label"], run["error"][:300]))
            else:
                run.update(status="done", now="")
                activity("claude", "run", "Claude finished: %s (%.0f s%s)" % (run["label"], time.time() - run["started"],
                         ", $%.2f" % run["cost"] if run["cost"] else ""), "info", run["reply"])
        except Exception as e:
            run.update(status="error", now="", error="%s: %s" % (type(e).__name__, e))
            log_error("claude", "%s could not run: %s" % (run["label"], e), traceback.format_exc())
        finally:
            run["finished"] = time.time()
            run.pop("proc", None)
            record_run_stats(run)
            if run["kind"] == "requests":
                (Path(run["folder"]) / NOW_FILE).unlink(missing_ok=True)


# Claude Code's own wording: a signed-out one, and the hiccups worth one more try (only when nothing was done yet)
SIGNED_OUT = re.compile(r"not logged in|/login|session expired|invalid api key|authentication_error|failed to authenticate", re.I)
TRANSIENT = re.compile(r"another Claude Code process is refreshing|overloaded|server_error|internal server error|"
                       r"\b5\d\d\b|timed? ?out|ECONNRESET|socket hang up|network", re.I)


def claude_once(run, prompt):
    """One go of Claude Code at a run: its output into the live log and claude-runs/. Returns its exit code."""
    raw = open(CLAUDE_RUNS / ("%s-%s.jsonl" % (time.strftime("%Y%m%d-%H%M%S"), run["id"])), "w", encoding="utf-8")
    # auto: Claude Code's own safety check approves the routine steps and refuses risky ones; nobody is there to
    # ask, so anything that would need asking is refused (it says so in the log) rather than waiting forever
    # the model and effort chosen on the Ask Claude tab when this run was asked for
    for d in (styles_dir(), lessons_dir()):                   # --add-dir needs folders that exist
        d.mkdir(parents=True, exist_ok=True)
    cmd = [claude_exe(), "-p", "--model", run.get("model") or CLAUDE_DEFAULTS["model"]]
    if run.get("effort"):
        cmd += ["--effort", run["effort"]]
    cmd += ["--output-format", "stream-json", "--verbose", "--permission-mode", "auto",
            "--permission-prompts", "none", "--add-dir", run["folder"], "--add-dir", str(PROJECTS),
            "--add-dir", str(styles_dir()), "--add-dir", str(lessons_dir()), "-n", "Edit Studio: " + run["label"],
            "--append-system-prompt", CLAUDE_ALONE]
    try:
        proc = subprocess.Popen(cmd, cwd=str(HERE), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, encoding="utf-8", errors="replace", creationflags=NO_WINDOW)
        run["proc"] = proc
        proc.stdin.write(prompt)
        proc.stdin.close()
        for line in proc.stdout:
            raw.write(line)
            raw.flush()
            try:
                ev = json.loads(line)
            except ValueError:
                if line.strip():
                    activity("claude", "run", line.strip()[:300], "debug")
                continue
            if isinstance(ev, dict):
                run_event(run, ev)
        return proc.wait()
    finally:
        raw.close()


def stop_run(rid):
    """Stop a run: one waiting never starts; a working one has Claude Code and everything it started ended."""
    run = _runs.get(rid)
    if not run or run["status"] not in ("queued", "running"):
        return {"ok": True}
    if run["status"] == "queued":
        run.update(status="stopped", finished=time.time(), now="", error="stopped")
        return {"ok": True}
    run["stop"] = True
    proc = run.get("proc")
    if proc:
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, creationflags=NO_WINDOW)
        else:
            proc.kill()
    return {"ok": True}


def claude_sign_in():
    """A console window running `claude auth login`: you sign in in your browser (the app never sees it)."""
    exe = claude_exe()
    if not exe or sys.platform != "win32":
        raise ValueError("Claude Code isn't installed here")
    _signed_in[0] = 0
    subprocess.Popen(["cmd", "/c", "start", "Sign in to Claude Code", "cmd", "/k", exe, "auth", "login"], creationflags=NO_WINDOW)


def claude_open(session):
    """Carry on a finished run's conversation in the Claude desktop app."""
    if not re.fullmatch(r"[0-9a-f-]{36}", session or ""):
        raise ValueError("no such conversation")
    # --desktop won't run with its output redirected: it gets a console of its own, hidden
    si = None
    if sys.platform == "win32":
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 0
    subprocess.Popen([claude_exe(), "--desktop", "--resume", session], cwd=str(HERE), startupinfo=si,
                     creationflags=subprocess.CREATE_NEW_CONSOLE if sys.platform == "win32" else 0)


# ---------- the watcher: what changes in the open project from outside the app (Claude Code) ----------
DIFF_TRACKS = (("main", "clip", "clips"), ("broll", "B-roll", "B-roll"), ("music", "music", "music"),
               ("text", "text", "text"), ("markers", "marker", "markers"))


def edit_diff(a, b, lib):
    """What changed between two edit.json docs: a one-line summary and a line per change."""
    items = (lib or {}).get("items", {})
    parts, lines = [], []
    for tr, one, many in DIFF_TRACKS:
        la = [x for x in a.get(tr) or [] if isinstance(x, dict)]
        lb = [x for x in b.get(tr) or [] if isinstance(x, dict)]
        A, B = {x.get("id"): x for x in la}, {x.get("id"): x for x in lb}

        def name(x, lst):
            label = x.get("text") or x.get("label") or (items.get(x.get("src")) or {}).get("name") or x.get("id")
            label = str(label).replace("\n", " ")[:50]
            return "%s %d (%s)" % (one, lst.index(x) + 1, label) if tr == "main" else "%s “%s”" % (one, label)
        added = [k for k in B if k not in A]
        removed = [k for k in A if k not in B]
        changed = [k for k in B if k in A and B[k] != A[k]]
        bits = []
        if added:
            bits.append("+%d" % len(added))
            lines += ["added %s" % name(B[k], lb) for k in added]
        if removed:
            bits.append("-%d" % len(removed))
            lines += ["removed %s" % name(A[k], la) for k in removed]
        if changed:
            bits.append("%d changed" % len(changed))
            for k in changed:
                keys = sorted(x for x in set(A[k]) | set(B[k]) if A[k].get(x) != B[k].get(x))
                lines.append("%s: %s" % (name(B[k], lb), ", ".join(keys)))
        if tr == "main" and not added and not removed and [x.get("id") for x in la] != [x.get("id") for x in lb]:
            bits.append("reordered")
        if bits:
            parts.append("%s %s (%d now)" % (many, ", ".join(bits), len(lb)))
    other = sorted(k for k in set(a) | set(b) if k not in {t[0] for t in DIFF_TRACKS} | {"updated", "version", "rev"} and a.get(k) != b.get(k))
    if other:
        parts.append(", ".join(other) + " changed")
    return "; ".join(parts) or "no visible change", "\n".join(lines[:80])


def watch_project():
    seen = {}
    while True:
        time.sleep(1.0)
        try:
            watch_once(seen)
        except Exception as e:
            log_error("server", "the project watcher failed: %s" % e, traceback.format_exc())
            time.sleep(10)


def watch_once(seen):
    p = PROJECT
    if p is None:
        seen.clear()
        return
    ef, nf = p / EDIT_FILE, p / NOTES_FILE
    renders = {f.name for f in (p / "renders").glob("*") if f.is_file() and not f.name.startswith(".")} if (p / "renders").is_dir() else set()
    if seen.get("project") != p:
        seen.update(project=p, edit=read_json(ef) or {}, edit_m=mtime(ef), notes=read_json(nf) or {}, notes_m=mtime(nf), renders=renders)
        for f, d in ((ef, seen["edit"]), (nf, seen["notes"])):
            if d:
                revs(f).remember(d)
        return
    m = mtime(ef)
    if m != seen["edit_m"]:
        doc = read_json(ef)
        if doc is not None:
            if _own.get(str(ef)) != m:
                summary, detail = edit_diff(seen["edit"], doc, load_library(p))
                activity("claude", "timeline", "Timeline changed outside the app: " + summary, "info", detail)
                doc = merge_outside(ef, doc)
                m = mtime(ef)
            seen.update(edit=doc, edit_m=m)
    m = mtime(nf)
    if m != seen["notes_m"]:
        doc = read_json(nf)
        if doc is not None:
            if _own.get(str(nf)) != m:
                old = {n.get("id"): n for n in (seen["notes"].get("notes") or [])}
                for n in doc.get("notes") or []:
                    o = old.get(n.get("id"))
                    if o is None:
                        activity("claude", "request", "New request %s: %s" % (n.get("id"), str(n.get("text") or "")[:200]))
                    elif n.get("status") == "done" and o.get("status") != "done":
                        activity("claude", "request", "Request %s done: %s" % (n.get("id"), str(n.get("reply") or "")[:300]))
                    elif n.get("reply") and n.get("reply") != o.get("reply"):
                        activity("claude", "request", "Reply on %s: %s" % (n.get("id"), str(n["reply"])[:300]))
                doc = merge_outside(nf, doc)
                m = mtime(nf)
            seen.update(notes=doc, notes_m=m)
    for f in sorted(renders - seen["renders"]):
        activity("claude", "version", "New version: renders/" + f)
    seen["renders"] = renders


class StudioHTTPServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        """The browser dropping a connection (scrubbing a video cancels its requests) is routine: not logged."""
        if isinstance(sys.exc_info()[1], (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            return
        log_error("server", "request from %s failed" % (client_address,), traceback.format_exc())
        super().handle_error(request, client_address)


def main():
    global PROJECT, PROJECTS, ERROR_LOG, SERVER_LOG, ACTIVITY_LOG
    ap = argparse.ArgumentParser(description="Edit Studio: local AI-assisted video editor")
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--projects", help="the folder of projects (default: ~/Videos/Edit Studio Projects)")
    ap.add_argument("--idle-exit", type=float, default=0, help="stop after this many minutes with no requests (0 = never)")
    ap.add_argument("--wait-port", action="store_true", help="keep trying the port for a while (a restart: the old copy is stopping)")
    ap.add_argument("--export", metavar="PROJECT", help="render this project folder's edit.json to its exports/ and exit")
    ap.add_argument("--export-xml", metavar="PROJECT", help="write a project's timeline as FCP 7 XML (Premiere / Resolve) and exit")
    ap.add_argument("--import", dest="import_to", nargs="+", metavar=("PROJECT", "FILE"),
                    help="copy files into a project's source/, add them to its library and prepare them, then exit "
                         "(use the running app's /api/import instead while the app has that project open)")
    a = ap.parse_args()
    if a.projects:
        PROJECTS = Path(a.projects).resolve()
        ERROR_LOG = PROJECTS / "studio-errors.log"              # a test copy keeps its own logs
        SERVER_LOG = PROJECTS / "studio-server.log"
        ACTIVITY_LOG = PROJECTS / "studio-activity.jsonl"
    load_activity()
    mimetypes.add_type("video/mp4", ".mp4")
    mimetypes.add_type("audio/mp4", ".m4a")
    if a.export_xml:
        print(json.dumps(export_xml(Path(a.export_xml).resolve()), indent=1))
        return
    if a.import_to:
        if len(a.import_to) < 2:
            ap.error("--import needs a project folder and at least one file")
        p = Path(a.import_to[0]).resolve()
        CLI_PROJECT[0] = p
        project_folders(p)
        if not (p / LIBRARY_FILE).exists():
            write_json(p / LIBRARY_FILE, {"items": {}, "order": []})
        out = []
        for f in a.import_to[1:]:
            src = Path(f).resolve()
            target = unique_path(p / "source", src.name)
            shutil.copy2(src, target)
            out.append(register_source(p, target, src.name)["id"])
        run_queued_jobs()
        lib = load_library(p)
        print(json.dumps([{k: lib["items"][i].get(k) for k in ("id", "name", "kind", "status", "duration", "width",
                                                               "height", "transcript", "message")} for i in out], indent=1))
        return
    if a.export:
        p = Path(a.export).resolve()
        last = [-1]

        def show(f):
            if int(f * 10) != last[0]:
                last[0] = int(f * 10)
                print("  %d%%" % (f * 100), flush=True)
        print(json.dumps(export_edit(p, load_edit(p), load_library(p), export_name(p), show)))
        return
    PROJECTS.mkdir(parents=True, exist_ok=True)
    if last_file().is_file():
        try:
            open_project(last_file().read_text(encoding="utf-8").strip())
        except ValueError:
            PROJECT = None
    if not (APP_DIR / "index.html").is_file():
        print("missing app files in %s" % APP_DIR)
        sys.exit(1)
    threading.Thread(target=job_worker, daemon=True).start()
    threading.Thread(target=watch_project, daemon=True).start()
    threading.Thread(target=run_worker, daemon=True).start()
    su.log = lambda message, level="info": activity("server", "update", message, level)
    sd.log = lambda message, level="info": activity("server", "publish", message, level)
    threading.Thread(target=su.background, daemon=True).start()
    StudioHTTPServer.allow_reuse_address = sys.platform != "win32"
    httpd = None
    for _ in range(60 if a.wait_port else 1):
        try:
            httpd = StudioHTTPServer(("127.0.0.1", a.port), Handler)
            break
        except OSError:
            time.sleep(0.25)
    if httpd is None:
        print("Port %d is already in use: is Edit Studio already running?" % a.port)
        log_error("start", "port %d is already in use" % a.port)
        sys.exit(1)
    _restart_args[:] = sys.argv[1:]
    log_error("start", "server started (code %s, port %d, projects %s)" % (CODE_VERSION, a.port, PROJECTS))
    httpd.daemon_threads = True
    url = "http://localhost:%d" % a.port
    print("Edit Studio: %s   projects in %s" % (url, PROJECTS), flush=True)
    if not a.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    if a.idle_exit > 0:
        _last_request[0] = time.monotonic()

        def watchdog():
            while time.monotonic() - _last_request[0] < a.idle_exit * 60 or any(
                    j["status"] in ("queued", "running") for j in list(_jobs.values())) or runs_busy():
                time.sleep(15)
            print("no requests for %g min: stopping" % a.idle_exit, flush=True)
            httpd.shutdown()
        threading.Thread(target=watchdog, daemon=True).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    httpd.server_close()                      # let go of the port now (a restart's new copy is waiting for it)


if __name__ == "__main__":
    main()
