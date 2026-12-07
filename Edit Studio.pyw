"""Edit Studio launcher: double-click (or the desktop / Start menu shortcut) to open the editor.

Starts studio_server.py in the background if it is not running (no console window; it stops by itself 15 minutes
after the app window is closed), then opens the app in its own window (Chrome or Edge app mode). A server that is
still running from before an update (its code differs from the files here) is restarted first, unless it is busy
with an export or an import. Log: studio-server.log next to this file.
"""
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("EDIT_STUDIO_PORT", "4290"))       # the variables are for testing beside a running copy
PROJECTS = os.environ.get("EDIT_STUDIO_PROJECTS")
URL = "http://localhost:%d" % PORT
LOG = Path(PROJECTS) / "studio-server.log" if PROJECTS else HERE / "studio-server.log"
IDLE_EXIT_MIN = 15


def message(title, text):
    try:
        import tkinter
        from tkinter import messagebox
        root = tkinter.Tk(); root.withdraw()
        messagebox.showwarning(title, text)
        root.destroy()
    except Exception:
        print(title + ": " + text)


def server_state():
    """'ours' = the Edit Studio server; 'other' = something else on the port; None = free."""
    try:
        urllib.request.urlopen(URL + "/api/projects", timeout=3).read()
        return "ours"
    except urllib.error.HTTPError:
        return "other"
    except urllib.error.URLError as e:
        return None if isinstance(e.reason, ConnectionRefusedError) else "other"
    except ConnectionRefusedError:
        return None
    except Exception:                       # accepted but no answer in time: something is there
        return "other"


def start_server():
    py = Path(sys.executable)
    pyw = py.with_name("pythonw.exe")
    exe = str(pyw if pyw.exists() else py)
    log = open(LOG, "a", encoding="utf-8")
    log.write("\n--- %s: starting the Edit Studio server ---\n" % time.strftime("%Y-%m-%d %H:%M:%S")); log.flush()
    flags = 0
    if sys.platform == "win32":
        flags = subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    subprocess.Popen([exe, "-u", str(HERE / "studio_server.py"), "--no-browser", "--idle-exit", str(IDLE_EXIT_MIN),
                      "--port", str(PORT)] + (["--projects", PROJECTS] if PROJECTS else []),
                     cwd=str(HERE), stdout=log, stderr=log, stdin=subprocess.DEVNULL, creationflags=flags, close_fds=True)


def get_json(path, data=None):
    req = urllib.request.Request(URL + path, data=data, method="POST" if data is not None else "GET")
    return json.loads(urllib.request.urlopen(req, timeout=5).read() or b"{}")


def server_version():
    """{code, current} from the running server; {"old": True} for one from before versions existed."""
    try:
        return get_json("/api/version")
    except urllib.error.HTTPError as e:
        return {"old": True} if e.code == 404 else {}
    except Exception:
        return {}


def busy_jobs():
    try:
        st = get_json("/api/state")
        return [j["label"] for j in st.get("jobs", []) + st.get("claude_live", []) if j.get("status") in ("queued", "running")]
    except Exception:                       # 409: no project open, so nothing running for one
        return []


def listening_pid():
    """The process listening on PORT, if it is a Python (the Edit Studio server), else None."""
    out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True,
                         creationflags=subprocess.CREATE_NO_WINDOW).stdout
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[1].endswith(":%d" % PORT) and parts[3] == "LISTENING":
            pid = parts[4]
            name = subprocess.run(["tasklist", "/FI", "PID eq " + pid, "/FO", "CSV", "/NH"], capture_output=True, text=True,
                                  creationflags=subprocess.CREATE_NO_WINDOW).stdout.lower()
            return pid if "python" in name else None
    return None


def update_server(v):
    """Restart an out-of-date server so the app gets the new code. Returns a note for the log."""
    busy = busy_jobs()
    if busy:
        return "out of date but busy (%s): left running; the app offers Restart now later" % ", ".join(busy[:3])
    if not v.get("old"):                                       # it can restart itself
        try:
            get_json("/api/restart", b"{}")
        except Exception as e:
            return "could not restart: %s" % e
        for _ in range(80):
            time.sleep(0.25)
            nv = server_version()
            if nv.get("code") and nv["code"] == nv.get("current") and nv["code"] != v.get("code"):
                return "restarted with the new code"
        return "asked to restart, but it did not come back in time"
    pid = listening_pid()                                      # too old to restart itself: stop it and start a new one
    if not pid:
        return "out of date, but could not find its process"
    subprocess.run(["taskkill", "/PID", pid, "/F"], capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    for _ in range(40):
        time.sleep(0.25)
        if server_state() is None:
            break
    start_server()
    for _ in range(60):
        time.sleep(0.25)
        if server_state() == "ours":
            return "stopped the old server (pid %s) and started the new one" % pid
    return "stopped the old server, but the new one did not start"


def note(text):
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write("--- %s: launcher: %s ---\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), text))
    except OSError:
        pass


def browser():
    cands = [shutil.which("chrome"),
             os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
             os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
             os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
             os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
             os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe")]
    return next((c for c in cands if c and os.path.isfile(c)), None)


def main():
    state = server_state()
    if state == "other":
        message("Edit Studio",
                "Something else is using port %d: probably the Edit Studio server started by hand in a command window. "
                "Close that window (or press Ctrl+C in it), then open Edit Studio again." % PORT)
        return
    if state == "ours":
        v = server_version()
        if v.get("old") or (v.get("code") and v["code"] != v.get("current")):
            note(update_server(v))
            if server_state() != "ours":
                tail = LOG.read_text(encoding="utf-8", errors="replace")[-1200:] if LOG.exists() else ""
                message("Edit Studio", "Edit Studio could not restart after an update.\n\nLast lines of %s:\n%s" % (LOG.name, tail))
                return
    if state is None:
        start_server()
        for _ in range(60):                      # up to 15 s
            time.sleep(0.25)
            if server_state() == "ours":
                break
        else:
            tail = LOG.read_text(encoding="utf-8", errors="replace")[-1200:] if LOG.exists() else ""
            message("Edit Studio", "The Edit Studio server did not start.\n\nLast lines of %s:\n%s" % (LOG.name, tail))
            return
    exe = browser()
    if os.environ.get("EDIT_STUDIO_NO_WINDOW"):                  # testing: start the server only
        print("server up at %s; would open %s" % (URL, exe))
        return
    if exe:
        subprocess.Popen([exe, "--app=" + URL, "--window-size=1600,1000"], close_fds=True)
    else:
        webbrowser.open(URL)


if __name__ == "__main__":
    main()
