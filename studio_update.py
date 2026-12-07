"""Edit Studio updates from GitHub Releases.

The app asks; this checks the repo's latest release, downloads its EditStudio.zip and puts the new app files and
Claude skills in place, keeping a copy of every file it replaced so the update can be undone. Then the app restarts
the server (the usual "Restart now") to load the new code.

Only an installed copy updates itself: the release kit writes update.json (the repo and the version) into it. The
development copy (a git checkout, no update.json) never does, so an update can't overwrite work in progress.
"""
import json
import os
import py_compile
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
INFO_FILE = HERE / "update.json"                 # {"repo": "owner/name", "version": "v2026.12.07"}: written by the release kit
BACKUP = HERE / "_update" / "backup"             # what the last update replaced (for Undo)
REQS = HERE / ".requirements-installed.txt"      # the package list last installed, so unchanged lists skip pip
CHECK_EVERY = 6 * 3600                           # GitHub allows 60 unauthenticated requests an hour: ask rarely
HEADERS = {"User-Agent": "EditStudio-updater", "Accept": "application/vnd.github+json"}
TEXT = {".md", ".py", ".pyw", ".json", ".txt", ".js", ".html", ".css", ".ps1", ".bat", ".yml", ".yaml", ".toml", ".sh"}
NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0

log = lambda message, level="info": None         # noqa: E731  (the server sets this to its activity log)
_lock = threading.Lock()
_state = {"checked": 0.0, "latest": None, "error": "", "job": None}


# ---------- which version this is, and the latest one ----------
def info():
    try:
        return json.loads(INFO_FILE.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}


def current_version():
    return info().get("version") or "dev"


def is_dev():
    return (HERE / ".git").exists() or not info().get("repo")


def version_key(tag):
    """v2026.12.07 -> (2026, 12, 7); v2026.12.07-2 -> (2026, 12, 7, 2), which sorts after it."""
    return tuple(int(n) for n in re.findall(r"\d+", tag or ""))


def api_url():
    return os.environ.get("EDIT_STUDIO_UPDATE_API") or "https://api.github.com/repos/%s/releases/latest" % info().get("repo")


def _open(url, timeout=20):
    return urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=timeout)


def check(force=False):
    """Ask GitHub for the latest release: at most every 6 hours, or now when forced (the app's Check button)."""
    if is_dev():
        return
    with _lock:
        if not force and time.time() - _state["checked"] < CHECK_EVERY:
            return
        _state["checked"] = time.time()
    try:
        with _open(api_url()) as r:
            rel = json.loads(r.read().decode("utf-8-sig"))
        asset = next((a for a in rel.get("assets") or [] if a.get("name") == "EditStudio.zip"), None)
        notes = (rel.get("body") or "").split("\n\nTo install:")[0].strip()   # the release page's install steps aren't news
        latest = {"version": rel.get("tag_name") or "", "notes": notes[:4000], "page": rel.get("html_url") or "",
                  "published": rel.get("published_at") or "",
                  "zip": asset.get("browser_download_url") if asset else None, "size": asset.get("size") if asset else None}
        with _lock:
            _state.update(latest=latest, error="")
        if latest["zip"] and version_key(latest["version"]) > version_key(current_version()):
            log("Update available: %s (this is %s)" % (latest["version"], current_version()))
    except Exception as e:                       # offline, or GitHub busy: try again later
        msg = "Couldn't check for updates: %s" % e
        if getattr(e, "code", None) == 404:
            msg += " (no releases, or the repo is private)"
        with _lock:
            _state["error"] = msg


def background():
    """Check soon after starting, then every few hours."""
    time.sleep(8)
    while True:
        check()
        time.sleep(1800)


def status():
    with _lock:
        latest = _state["latest"]
        job = dict(_state["job"]) if _state["job"] else None
        err, checked = _state["error"], _state["checked"]
    cur = current_version()
    return {"current": cur, "dev": is_dev(), "latest": latest, "error": err, "checked": checked, "job": job,
            "available": bool(latest and latest.get("zip") and version_key(latest["version"]) > version_key(cur)),
            "undo": backup_version()}


def backup_version():
    try:
        return (BACKUP / "version.txt").read_text(encoding="utf-8").strip() if (BACKUP / "files.json").is_file() else None
    except OSError:
        return None


# ---------- installing ----------
def _job(**kw):
    with _lock:
        _state["job"].update(kw)


def _running():
    j = _state["job"]
    return bool(j and not j.get("done"))


def start_install(busy):
    """busy: the jobs and Claude runs going now (an update waits for them, like a restart)."""
    if is_dev():
        raise ValueError("this is the development copy (a git checkout): it updates through git, not here")
    b = busy()
    if b:
        raise ValueError("wait for these to finish first: " + ", ".join(b[:3]))
    with _lock:
        if _running():
            raise ValueError("an update is already going")
        latest = _state["latest"]
        if not (latest and latest.get("zip")):
            raise ValueError("there's no update to install (check again)")
        _state["job"] = {"stage": "Downloading", "pct": 0, "version": latest["version"], "done": False, "error": "", "ok": False}
    threading.Thread(target=_install, args=(latest,), daemon=True).start()


def python_exe():
    """The Python running Edit Studio (python.exe rather than pythonw, so pip behaves)."""
    p = Path(sys.executable)
    if p.name.lower() == "pythonw.exe" and (p.parent / "python.exe").is_file():
        return str(p.parent / "python.exe")
    return str(p)


def swap_home(text, old, new):
    """The kit maker's user folder -> this PC's, written as C:\\Users\\x, C:\\\\Users\\\\x (JSON) or C:/Users/x."""
    forms = {old: new, old.replace("\\", "\\\\"): new.replace("\\", "\\\\"), old.replace("\\", "/"): new.replace("\\", "/")}
    low = {k.lower(): v for k, v in forms.items()}
    rx = re.compile("(?:%s)(?![\\w.\\-])" % "|".join(re.escape(k) for k in sorted(forms, key=len, reverse=True)), re.I)
    return rx.sub(lambda m: low[m.group(0).lower()], text)


def _install(latest):
    tmp = Path(tempfile.mkdtemp(prefix="edit-studio-update-"))
    try:
        log("Updating Edit Studio %s -> %s" % (current_version(), latest["version"]))
        # download
        zpath = tmp / "EditStudio.zip"
        with _open(latest["zip"], timeout=60) as r, open(zpath, "wb") as f:
            total = int(r.headers.get("Content-Length") or latest.get("size") or 0)
            got = 0
            while True:
                chunk = r.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
                got += len(chunk)
                if total:
                    _job(pct=min(99, got * 100 // total))
        # unpack (refusing any name that would land outside the folder)
        _job(stage="Unpacking", pct=0)
        kit = tmp / "kit"
        root = str(kit.resolve()) + os.sep
        with zipfile.ZipFile(zpath) as z:
            for n in z.namelist():
                if not str((kit / n).resolve()).startswith(root):
                    raise ValueError("the download has a bad file name in it: %s" % n)
            z.extractall(kit)
        app = kit / "apps" / "edit-studio"
        if not (app / "studio_server.py").is_file() or not (app / "update.json").is_file():
            raise ValueError("the download isn't an Edit Studio kit")
        # check the new code at least compiles before anything changes
        _job(stage="Checking the new version")
        for py in app.glob("*.py"):
            py_compile.compile(str(py), cfile=str(tmp / "pyc" / (py.name + "c")), doraise=True)
        try:
            manifest = json.loads((kit / "kit" / "manifest.json").read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            manifest = {}
        old_home = str(manifest.get("from_home") or "").rstrip("\\/")
        new_home = str(Path.home())
        # new Python packages (only when the list changed)
        req = kit / "kit" / "requirements-python315.txt"
        if req.is_file() and not (REQS.is_file() and REQS.read_bytes() == req.read_bytes()):
            _job(stage="Installing Python packages (this can take a few minutes)")
            r = subprocess.run([python_exe(), "-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", str(req)],
                               capture_output=True, text=True, timeout=1800, creationflags=NO_WINDOW)
            if r.returncode:
                raise RuntimeError("the Python packages didn't install: " + (r.stderr or r.stdout).strip()[-600:])
            shutil.copy2(req, REQS)
        # what goes where
        _job(stage="Installing")
        home = Path.home()
        pairs = [(app, HERE)]
        for sub in (Path(".claude") / "skills", Path(".agents")):
            if (kit / "home" / sub).is_dir():
                pairs.append((kit / "home" / sub, home / sub))
        files = []
        for src, dst in pairs:
            for f in sorted(src.rglob("*")):
                if f.is_file() and "__pycache__" not in f.parts:
                    files.append((f, dst / f.relative_to(src)))
        files.sort(key=lambda p: p[1] == HERE / "update.json")      # update.json last: the version only changes once all is in
        # keep what gets replaced
        if BACKUP.exists():
            shutil.rmtree(BACKUP)
        BACKUP.mkdir(parents=True)
        restore, added = [], []
        for i, (_, target) in enumerate(files):
            if target.is_file():
                keep = BACKUP / "files" / str(i)
                keep.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(target, keep)
                restore.append([str(keep), str(target)])
            else:
                added.append(str(target))
        (BACKUP / "files.json").write_text(json.dumps({"restore": restore, "added": added}), encoding="utf-8")
        (BACKUP / "version.txt").write_text(current_version(), encoding="utf-8")
        # copy the new files in (all or nothing: a failure puts the old ones back)
        try:
            for n, (src, target) in enumerate(files):
                target.parent.mkdir(parents=True, exist_ok=True)
                if old_home and old_home.lower() != new_home.lower() and src.suffix.lower() in TEXT:
                    raw = src.read_bytes()
                    try:
                        text = raw.decode("utf-8")
                    except UnicodeDecodeError:
                        shutil.copy2(src, target)
                    else:
                        target.write_bytes(swap_home(text, old_home, new_home).encode("utf-8"))
                else:
                    shutil.copy2(src, target)
                _job(pct=(n + 1) * 100 // len(files))
        except Exception:
            _restore()
            raise
        log("Updated Edit Studio to %s (%d files); restart to finish" % (latest["version"], len(files)))
        _job(stage="Done", pct=100, done=True, ok=True)
    except Exception as e:
        log("The update failed: %s" % e, "error")
        _job(stage="Failed", done=True, ok=False, error=str(e)[:800])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _restore():
    data = json.loads((BACKUP / "files.json").read_text(encoding="utf-8"))
    for keep, target in data["restore"]:
        Path(target).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(keep, target)
    for target in data["added"]:
        try:
            Path(target).unlink()
        except OSError:
            pass


def undo(busy):
    """Put back what the last update replaced. Returns the version it goes back to (then restart)."""
    b = busy()
    if b:
        raise ValueError("wait for these to finish first: " + ", ".join(b[:3]))
    with _lock:
        if _running():
            raise ValueError("an update is going")
    back = backup_version()
    if not back:
        raise ValueError("there's no update to undo")
    _restore()
    shutil.rmtree(BACKUP, ignore_errors=True)
    with _lock:
        _state["job"] = None
    log("Undid the update: back to %s; restart to finish" % back)
    return back
