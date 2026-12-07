"""Edit Studio's owner tools: only in the development copy (the git checkout the releases are made from).

- What's changed since the last release (the files friends don't have yet).
- Publish update: runs release/make_release.ps1 (commit, push, build EditStudio.zip, GitHub release). Only offered when
  the GitHub sign-in on this PC can write to the repo; GitHub refuses anyone else anyway.
- Put back the published version: sets your changes aside (git stash) and makes this copy match the last release, so
  you run what everyone runs. Bring my changes back undoes that.
- Go back to an older version for everyone: republishes an older release as a new one (make_release.ps1 -FromTag), so
  every copy's Update now takes it. Your own copy keeps its code.

Installed copies (friends') never have a .git folder, so none of this shows there.
"""
import json
import os
import shutil
import subprocess
import sys
import threading
import time

import studio_update as su

HERE = su.HERE
SET_ASIDE = HERE / "_update" / "dev-set-aside.json"
NO_WINDOW = su.NO_WINDOW
log = lambda message, level="info": None         # noqa: E731  (the server sets this to its activity log)
_lock = threading.Lock()
_job = {"j": None}
_perm = {"t": 0.0, "value": None}


def is_dev():
    return (HERE / ".git").exists()


def fresh_env():
    """This process's environment with PATH as Windows has it now (git or gh installed after Edit Studio started)."""
    env = dict(os.environ)
    if sys.platform == "win32":
        import winreg
        parts = []
        for root, key in ((winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
                          (winreg.HKEY_CURRENT_USER, "Environment")):
            try:
                with winreg.OpenKey(root, key) as k:
                    parts.append(os.path.expandvars(winreg.QueryValueEx(k, "Path")[0]))
            except OSError:
                pass
        env["PATH"] = ";".join(parts + [env.get("PATH", "")])
    return env


def tool(name):
    env = fresh_env()
    return shutil.which(name, path=env["PATH"]), env


def run(name, *args, timeout=60):
    exe, env = tool(name)
    if not exe:
        raise ValueError("%s isn't installed" % name)
    return subprocess.run([exe, *args], cwd=str(HERE), capture_output=True, text=True, encoding="utf-8", errors="replace",
                          env=env, timeout=timeout, creationflags=NO_WINDOW, stdin=subprocess.DEVNULL)


def git(*args):
    r = run("git", *args)
    if r.returncode:
        raise ValueError("git %s failed: %s" % (args[0], (r.stderr or r.stdout).strip()[-400:]))
    return r.stdout


def tags():
    """Release tags, newest first."""
    return sorted((t.strip() for t in git("tag", "-l", "v*").splitlines() if t.strip()), key=su.version_key, reverse=True)


def commit_of(ref):
    return git("rev-parse", ref + "^{commit}").strip()


def has_updater(tag):
    """Only versions with Update now in them can be republished: an older one would leave everyone unable to update."""
    return run("git", "cat-file", "-e", tag + ":studio_update.py").returncode == 0


def changed_since(tag):
    """Files that differ from the release (committed since, edited, new): what friends don't have yet."""
    files = set(git("diff", "--name-only", commit_of(tag)).splitlines()) if tag else set()
    files |= set(git("ls-files", "--others", "--exclude-standard").splitlines())
    return sorted(f.strip().strip('"') for f in files if f.strip())


def permission():
    """Who's signed in to GitHub here and whether they can publish (asked at most every 10 minutes)."""
    if time.time() - _perm["t"] < 600 and _perm["value"]:
        return _perm["value"]
    v = {"can": False, "who": None, "repo": None, "why": ""}
    try:
        r = run("gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner", timeout=30)
        if r.returncode:
            v["why"] = ("GitHub isn't signed in on this PC (open a terminal and run: gh auth login)"
                        if run("gh", "auth", "status", timeout=30).returncode else "this folder isn't linked to a GitHub repo")
        else:
            v["repo"] = r.stdout.strip()
            v["who"] = run("gh", "api", "user", "-q", ".login", timeout=30).stdout.strip() or None
            push = run("gh", "api", "repos/" + v["repo"], "-q", ".permissions.push", timeout=30).stdout.strip()
            v["can"] = push == "true"
            if not v["can"]:
                v["why"] = "%s can't publish to %s" % (v["who"] or "This GitHub account", v["repo"])
    except (ValueError, OSError, subprocess.SubprocessError) as e:
        v["why"] = str(e)
    _perm.update(t=time.time(), value=v)
    return v


def read_set_aside():
    try:
        return json.loads(SET_ASIDE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def status():
    if not is_dev():
        return {"dev": False}
    with _lock:
        job = dict(_job["j"], lines=list(_job["j"]["lines"])) if _job["j"] else None
    with _lock:
        sug = dict(_suggest["s"]) if _suggest["s"] else None
    out = {"dev": True, "job": job, "set_aside": read_set_aside(), "suggest": sug}
    try:
        tg = tags()
        latest = tg[0] if tg else None
        out.update(latest=latest, changed=changed_since(latest),
                   older=[{"tag": t, "date": git("log", "-1", "--format=%cs", t).strip()} for t in tg[1:12] if has_updater(t)])
    except (ValueError, OSError, subprocess.SubprocessError) as e:
        out["error"] = str(e)
    out["publish"] = permission()
    return out


# ---------- Claude's suggested update message, written from the changes ----------
NOTES_FILE = HERE / "_update" / "release-notes.md"      # the message Publish update hands make_release.ps1 (-NotesFile)
SUGGEST_PROMPT = """You're writing the update notes for a new version of Edit Studio, a video editor. The people \
reading them are the friends who use it, not programmers. They see the first line in a "New update available" banner \
and all of it under "What's new".

Below are the changes since the last version: commits, changed files and the diff. If you need to understand what a \
change does for the person using the app, you can read files in this folder (Read, Grep, Glob); studio/help.md \
describes the features in plain words.

Write:
- Line 1: one short sentence (under 90 characters) with the most important change, in plain words. No version \
number, no "This update".
- A blank line, then the details, grouped under "New:", "Improved:" and "Fixed:" (leave out a group with nothing in \
it), one item per line starting with "- ". For each, say what it does for the person and where to find it, using the \
exact names shown in the app (buttons, tabs, menus) in quotes.
- Leave out what the person using the app can't see or use: code reorganising, tests, build and release scripts, \
tools only the developer has (such as publishing). If that leaves nothing, say in one line what the update is for.
- Plain text only: no markdown headings, bold, links or code. Friendly, direct and short. Talk to "you".

Reply with the notes only, nothing before or after them."""
_suggest = {"s": None}


def change_summary(tag):
    """The changes since a release, for Claude: commits, the files, the diff and new files (cut to a sane size)."""
    parts = []
    diff = ""
    if tag:
        tc = commit_of(tag)
        commits = git("log", "--format=- %s", tc + "..HEAD").strip()
        if commits:
            parts.append("Commits since %s:\n%s" % (tag, commits))
        parts.append("Files changed since %s:\n%s" % (tag, git("diff", "--stat=120", tc).strip()))
        diff = git("diff", "--unified=2", tc)
    for f in git("ls-files", "--others", "--exclude-standard").splitlines():
        try:
            diff += "\n--- new file: %s\n%s" % (f, (HERE / f.strip()).read_text(encoding="utf-8")[:6000])
        except (OSError, UnicodeDecodeError):
            pass
    if len(diff) > 120000:
        diff = diff[:120000] + "\n...(cut short)"
    parts.append("The changes:\n" + diff)
    return "\n\n".join(parts)


def start_suggest(claude, model):
    """claude: Claude Code's program; model: the one chosen on the Ask Claude tab."""
    if not is_dev():
        raise ValueError("only the development copy publishes")
    if not claude:
        raise ValueError("Claude Code isn't installed on this PC")
    tg = tags()
    if not changed_since(tg[0] if tg else None):
        raise ValueError("nothing has changed since the last version")
    with _lock:
        if _suggest["s"] and _suggest["s"]["running"]:
            raise ValueError("Claude is already writing it")
        _suggest["s"] = {"running": True, "text": "", "error": "", "started": time.time()}
    threading.Thread(target=_suggest_run, args=(claude, model, tg[0] if tg else None), daemon=True).start()


def _suggest_run(claude, model, tag):
    s = _suggest["s"]
    try:
        prompt = SUGGEST_PROMPT + "\n\n" + change_summary(tag)
        cmd = [claude, "-p", "--output-format", "text", "--permission-mode", "default", "--permission-prompts", "none",
               "--allowedTools", "Read,Grep,Glob", "-n", "Edit Studio: update notes"]
        if model:
            cmd[2:2] = ["--model", model]
        r = subprocess.run(cmd, input=prompt, cwd=str(HERE), capture_output=True, text=True, encoding="utf-8",
                           errors="replace", env=fresh_env(), timeout=420, creationflags=NO_WINDOW)
        text = (r.stdout or "").strip()
        if text.startswith("```"):
            text = text.strip("`").split("\n", 1)[-1].strip()
        if r.returncode or not text:
            raise RuntimeError((r.stderr or r.stdout or "Claude Code gave no answer").strip()[-400:])
        with _lock:
            s.update(running=False, text=text[:6000])
        log("Claude wrote a suggested update message")
    except Exception as e:
        with _lock:
            s.update(running=False, error=str(e)[:600])
        log("Couldn't write the update message: %s" % e, "warn")


# ---------- publishing (a background job: its output shows in the app) ----------
def _running():
    j = _job["j"]
    return bool(j and not j["done"])


def _start(label, args):
    with _lock:
        if _running():
            raise ValueError("%s is still going" % _job["j"]["label"])
        _job["j"] = {"label": label, "lines": [], "done": False, "ok": False, "started": time.time()}
    threading.Thread(target=_run_job, args=(args,), daemon=True).start()


def _run_job(args):
    j = _job["j"]
    try:
        exe, env = tool("powershell")
        p = subprocess.Popen([exe or "powershell"] + args, cwd=str(HERE), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace", env=env,
                             creationflags=NO_WINDOW)
        for line in p.stdout:
            line = line.rstrip()
            if line:
                with _lock:
                    j["lines"] = (j["lines"] + [line])[-200:]
        p.wait()
        ok = p.returncode == 0
        url = next((ln.split("Done:", 1)[1].strip() for ln in reversed(j["lines"]) if "Done:" in ln), "")
        with _lock:
            j.update(done=True, ok=ok, url=url)
        log(("%s: done %s" % (j["label"], url)) if ok else "%s failed (see the Publish window)" % j["label"], "info" if ok else "error")
    except Exception as e:
        with _lock:
            j.update(done=True, ok=False, lines=j["lines"] + ["%s: %s" % (type(e).__name__, e)])
        log("%s failed: %s" % (j["label"], e), "error")


def _clean(text):
    return " ".join(str(text or "").replace('"', "'").split())[:300]


def _script(*args):
    return ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(HERE / "release" / "make_release.ps1"), *args]


def _need_publisher():
    if not is_dev():
        raise ValueError("publishing is only for the development copy")
    _perm["t"] = 0                                    # ask GitHub again, it's about to matter
    p = permission()
    if not p["can"]:
        raise ValueError(p["why"] or "this GitHub account can't publish")


def publish(notes):
    _need_publisher()
    if read_set_aside():
        raise ValueError("you have changes set aside: bring them back first (or they'd be left out of every release after)")
    if not changed_since(tags()[0] if tags() else None):
        raise ValueError("nothing to publish: this copy is the published version")
    # the whole message (a title line, then the details) goes in a file: command-line quoting would mangle it
    text = "\n".join(ln.rstrip() for ln in str(notes or "").strip().replace("\r\n", "\n").splitlines()).strip()
    NOTES_FILE.parent.mkdir(parents=True, exist_ok=True)
    NOTES_FILE.write_text(text or "Updates and fixes.", encoding="utf-8")
    _start("Publishing", _script("-NotesFile", str(NOTES_FILE)))


def republish(tag, reason):
    _need_publisher()
    if tag not in tags():
        raise ValueError("there's no release called %s" % tag)
    if not has_updater(tag):
        raise ValueError("%s is from before Update now: everyone would be stuck on it" % tag)
    note = "Back to %s" % tag + (": " + _clean(reason) if _clean(reason) else "")
    _start("Going back to %s" % tag, _script("-FromTag", tag, "-Notes", note))


# ---------- putting back the published version on this PC ----------
def set_aside():
    """Stash your changes and make the files match the last release (HEAD stays put, so publishing keeps working)."""
    if not is_dev():
        raise ValueError("only the development copy has changes to set aside")
    with _lock:
        if _running():
            raise ValueError("wait for %s to finish" % _job["j"]["label"])
    if read_set_aside():
        raise ValueError("there are changes set aside already: bring them back first")
    tg = tags()
    if not tg:
        raise ValueError("nothing has been published yet")
    if not changed_since(tg[0]):
        raise ValueError("nothing to set aside: this copy is already the published version")
    stamp = time.strftime("%Y-%m-%d %H:%M")
    rec = {"when": stamp, "to": tg[0], "stash": None}
    if git("status", "--porcelain", "-uall").strip():
        msg = "Edit Studio: set aside " + stamp
        git("stash", "push", "--include-untracked", "-m", msg)
        rec["stash"] = msg
    try:
        git("restore", "--source=" + commit_of(tg[0]), "--staged", "--worktree", "--", ".")
    except ValueError:
        if rec["stash"]:
            git("stash", "pop")
        raise
    SET_ASIDE.parent.mkdir(parents=True, exist_ok=True)
    SET_ASIDE.write_text(json.dumps(rec), encoding="utf-8")
    log("Set your changes aside: this copy is %s again; restart to run it" % tg[0])
    return rec


def bring_back():
    rec = read_set_aside()
    if not rec:
        raise ValueError("there are no changes set aside")
    if changed_since(rec["to"]):
        raise ValueError("you've changed things since: publish or set those aside first")
    git("restore", "--source=HEAD", "--staged", "--worktree", "--", ".")
    if rec.get("stash"):
        refs = [ln.split(":", 1)[0] for ln in git("stash", "list").splitlines() if rec["stash"] in ln]
        if not refs:
            raise ValueError("the set-aside changes aren't in git's stash any more")
        git("stash", "pop", refs[0])
    SET_ASIDE.unlink()
    log("Brought your changes back; restart to run them")
