"""YT Extractor: a small local site for saving YouTube videos (or their audio) with yt-dlp.

Run:  python server.py            (opens http://localhost:4295 in your browser)
      python server.py --no-browser --port 4295
Files land in ./downloads. Only listens on this computer (127.0.0.1).
"""
import argparse
import json
import mimetypes
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEB = HERE / "web"
DOWNLOADS = HERE / "downloads"
DOWNLOADS.mkdir(exist_ok=True)

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
ENV = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}


def python_exe():
    # Under pythonw (the launcher) use the console python next to it so yt-dlp's output can be read.
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe" and (exe.parent / "python.exe").exists():
        return str(exe.parent / "python.exe")
    return str(exe)


YTDLP = [python_exe(), "-m", "yt_dlp", "--no-warnings", "--color", "never"]
URL_RE = re.compile(r"^https?://\S+$", re.I)
TIME_RE = re.compile(r"^(\d+:){0,2}\d+(\.\d+)?$")

jobs = {}
jobs_lock = threading.Lock()


def run_ytdlp(args, timeout=60):
    return subprocess.run(YTDLP + args, capture_output=True, text=True, encoding="utf-8", errors="replace",
                          timeout=timeout, env=ENV, creationflags=NO_WINDOW)


def last_error(text):
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    errs = [l for l in lines if l.startswith("ERROR")]
    msg = (errs or lines or ["yt-dlp failed"])[-1]
    return re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]+:\s*)?", "", msg)


def video_info(url):
    r = run_ytdlp(["-J", "--no-playlist", "--", url], timeout=90)
    if r.returncode != 0:
        raise ValueError(last_error(r.stderr or r.stdout))
    d = json.loads(r.stdout)
    if d.get("_type") == "playlist":
        raise ValueError("That link is a playlist. Paste a link to a single video.")
    heights = sorted({f["height"] for f in d.get("formats") or []
                      if f.get("height") and f.get("vcodec") not in (None, "none")}, reverse=True)
    thumbs = [t for t in d.get("thumbnails") or [] if t.get("url")]
    thumb = d.get("thumbnail") or (thumbs[-1]["url"] if thumbs else "")
    return {
        "id": d.get("id"), "title": d.get("title"), "channel": d.get("channel") or d.get("uploader"),
        "duration": d.get("duration"), "views": d.get("view_count"), "upload_date": d.get("upload_date"),
        "thumbnail": thumb, "url": d.get("webpage_url") or url, "heights": heights,
        "is_live": bool(d.get("is_live")),
    }


def to_seconds(t):
    secs = 0.0
    for part in t.split(":"):
        secs = secs * 60 + float(part)
    return secs


def build_args(opts):
    url = opts.get("url", "").strip()
    if not URL_RE.match(url):
        raise ValueError("That doesn't look like a link.")
    kind = opts.get("kind", "video")
    quality = str(opts.get("quality", "best"))
    start, end = (opts.get("start") or "").strip(), (opts.get("end") or "").strip()

    name = "%(title).120B [%(id)s]"
    args = ["--no-playlist", "--windows-filenames", "--newline", "--progress", "--quiet", "--no-mtime",
            "--progress-template",
            "download:PROG %(progress.downloaded_bytes)s %(progress.total_bytes)s "
            "%(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s",
            "--print", "after_move:FILE %(filepath)s"]

    if start or end:
        for t in (start, end):
            if t and not TIME_RE.match(t):
                raise ValueError(f"Times look like 1:23 or 83 (got “{t}”).")
        if start and end and to_seconds(end) <= to_seconds(start):
            raise ValueError("The clip's end has to be after its start.")
        s, e = start or "0", end or "inf"
        args += ["--download-sections", f"*{s}-{e}", "--force-keyframes-at-cuts"]
        name += " clip " + (start or "0").replace(":", ".") + "-" + (end or "end").replace(":", ".")

    if kind == "video":
        sort = "res,vcodec:h264,acodec:m4a" if quality == "best" else f"res:{int(quality)},vcodec:h264,acodec:m4a"
        args += ["-f", "bv*+ba/b", "-S", sort, "--merge-output-format", "mp4"]
    elif kind == "mp3":
        args += ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
    elif kind == "m4a":
        args += ["-f", "ba[ext=m4a]/ba/b", "-x", "--audio-format", "m4a"]
    else:
        raise ValueError("Unknown format.")

    args += ["-o", str(DOWNLOADS / (name + ".%(ext)s")), "--", url]
    return args


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def run_job(job):
    try:
        proc = subprocess.Popen(YTDLP + job["args"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                encoding="utf-8", errors="replace", env=ENV, creationflags=NO_WINDOW, bufsize=1)
    except Exception as e:  # noqa: BLE001
        job.update(state="error", error=str(e))
        return
    job["proc"] = proc
    tail = []
    last_pct = 0.0
    for line in proc.stdout:
        line = line.rstrip()
        if line.startswith("PROG "):
            done, total, est, speed, eta = (num(x) for x in line.split()[1:6])
            total = total or est
            pct = (done / total * 100) if (done is not None and total) else None
            if pct is not None:
                if pct + 5 < last_pct:  # a new part started (video, then audio)
                    job["part"] += 1
                last_pct = pct
            job.update(state="downloading", percent=pct, speed=speed, eta=eta, downloaded=done, total=total)
        elif line.startswith("FILE "):
            job["file"] = Path(line[5:].strip()).name
        elif line:
            tail.append(line)
            tail = tail[-30:]
    proc.wait()
    if job.get("cancelled"):
        job["state"] = "cancelled"
        for p in DOWNLOADS.glob("*.part"):
            try:
                p.unlink()
            except OSError:
                pass
    elif proc.returncode == 0 and job.get("file") and (DOWNLOADS / job["file"]).exists():
        job.update(state="done", percent=100, size=(DOWNLOADS / job["file"]).stat().st_size)
    else:
        job.update(state="error", error=last_error("\n".join(tail)))
    job.pop("proc", None)


def public(job):
    return {k: v for k, v in job.items() if k not in ("proc", "args")}


def list_files():
    out = []
    for p in DOWNLOADS.iterdir():
        if p.is_file() and not p.name.endswith((".part", ".ytdl")) and not p.name.startswith("."):
            st = p.stat()
            out.append({"name": p.name, "size": st.st_size, "time": st.st_mtime})
    return sorted(out, key=lambda f: f["time"], reverse=True)


def safe_file(name):
    p = (DOWNLOADS / Path(name).name).resolve()
    if p.parent != DOWNLOADS.resolve() or not p.is_file():
        return None
    return p


class Handler(BaseHTTPRequestHandler):
    server_version = "YTExtractor/1.0"

    def log_message(self, *a):  # quiet (and pythonw has no stderr)
        pass

    def send_json(self, data, code=200):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def same_origin(self):
        # Refuse POSTs from other websites open in the browser.
        origin = self.headers.get("Origin")
        return origin is None or urllib.parse.urlparse(origin).hostname in ("localhost", "127.0.0.1")

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/api/info":
            try:
                self.send_json(video_info(q.get("url", [""])[0].strip()))
            except subprocess.TimeoutExpired:
                self.send_json({"error": "YouTube took too long to answer. Try again."}, 504)
            except ValueError as e:
                self.send_json({"error": str(e)}, 400)
            return
        if u.path == "/api/job":
            job = jobs.get(q.get("id", [""])[0])
            return self.send_json(public(job) if job else {"error": "No such job"}, 200 if job else 404)
        if u.path == "/api/files":
            return self.send_json({"files": list_files(), "folder": str(DOWNLOADS)})
        if u.path.startswith("/files/"):
            return self.serve_file(safe_file(urllib.parse.unquote(u.path[7:])), attach="dl" in q)
        return self.serve_static(u.path)

    def do_POST(self):
        if not self.same_origin():
            return self.send_json({"error": "Forbidden"}, 403)
        u = urllib.parse.urlparse(self.path)
        try:
            data = self.read_json()
        except json.JSONDecodeError:
            return self.send_json({"error": "Bad request"}, 400)
        if u.path == "/api/download":
            try:
                args = build_args(data)
            except ValueError as e:
                return self.send_json({"error": str(e)}, 400)
            job = {"id": uuid.uuid4().hex[:10], "state": "starting", "percent": None, "part": 1,
                   "kind": data.get("kind", "video"), "title": data.get("title"), "args": args,
                   "started": time.time()}
            with jobs_lock:
                jobs[job["id"]] = job
            threading.Thread(target=run_job, args=(job,), daemon=True).start()
            return self.send_json(public(job))
        if u.path == "/api/cancel":
            job = jobs.get(data.get("id"))
            if job and job.get("proc"):
                job["cancelled"] = True
                job["proc"].terminate()
            return self.send_json({"ok": True})
        if u.path == "/api/reveal":
            p = safe_file(data.get("name", "")) if data.get("name") else None
            if p:
                subprocess.Popen(["explorer", "/select,", str(p)])
            else:
                os.startfile(DOWNLOADS)  # noqa: S606
            return self.send_json({"ok": True})
        if u.path == "/api/quit":
            self.send_json({"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        self.send_json({"error": "Not found"}, 404)

    def serve_static(self, path):
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        p = (WEB / rel).resolve()
        if WEB.resolve() not in p.parents or not p.is_file():
            return self.send_json({"error": "Not found"}, 404)
        self.serve_file(p)

    def serve_file(self, p, attach=False):
        if not p:
            return self.send_json({"error": "Not found"}, 404)
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        size = p.stat().st_size
        start, end = 0, size - 1
        rng = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        if rng and (rng.group(1) or rng.group(2)):
            if rng.group(1):
                start = int(rng.group(1))
                end = int(rng.group(2)) if rng.group(2) else size - 1
            else:
                start = max(0, size - int(rng.group(2)))
            end = min(end, size - 1)
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if attach:
            self.send_header("Content-Disposition",
                             "attachment; filename*=UTF-8''" + urllib.parse.quote(p.name))
        self.end_headers()
        try:
            with open(p, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(1 << 20, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            pass


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=4295)
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    url = f"http://localhost:{a.port}/"
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    except OSError:
        # Already running: just open it.
        if not a.no_browser:
            webbrowser.open(url)
        return
    if not a.no_browser:
        threading.Timer(0.6, webbrowser.open, args=(url,)).start()
    if sys.stdout:
        print(f"YT Extractor running at {url}  (Ctrl+C to stop)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
