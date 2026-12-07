"""Edit Studio: the app and Claude Code both write edit.json and review-notes.json. This merges their changes clip by
clip (and request by request) instead of the last save replacing the whole file, so Alex can keep cutting while Claude
works and neither side loses the other's work.

- `doc_hash(doc)`: the content's identity (everything but "rev" and "updated"). The server keeps recent versions by it.
- `merge(base, ours, theirs, lists)`: a three-way merge. `base` is the version both sides started from, `ours` the
  write coming in (it wins where both changed the same field), `theirs` what is on disk now. Lists of entries with ids
  (`lists`, e.g. main, broll, music, text, markers) merge entry by entry and field by field; everything else field by field.
- `file_lock(path)`: a lock file beside the document (the server and studio_cli.py take it around read-change-write).
- `write_doc(path, doc)`: stamps "rev" (its hash) and "updated", then writes atomically.
"""
import contextlib, copy, hashlib, json, os, tempfile, time
from datetime import datetime, timezone
from pathlib import Path

EDIT_LISTS = ("main", "broll", "music", "text", "markers")
NOTES_LISTS = ("notes",)
_MISSING = object()


def doc_hash(doc):
    body = {k: v for k, v in (doc or {}).items() if k not in ("rev", "updated")}
    return "h" + hashlib.sha1(json.dumps(body, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]


def _key(x, i):
    return x.get("id") if isinstance(x, dict) and x.get("id") is not None else "#%s" % json.dumps(x, sort_keys=True)


def merge_value(b, o, t):
    """One field: whoever changed it from base wins; both changed it: ours, recursing into objects."""
    if o == t:
        return o
    if o == b:
        return t
    if t == b:
        return o
    if isinstance(b, dict) and isinstance(o, dict) and isinstance(t, dict):
        return merge_obj(b, o, t)
    return o


def merge_obj(b, o, t):
    out = {}
    for k in list(o) + [k for k in t if k not in o]:
        v = merge_value(b.get(k, _MISSING), o.get(k, _MISSING), t.get(k, _MISSING))
        if v is not _MISSING:
            out[k] = v
    return out


def _order(base_ids, ours_ids, theirs_ids, keep):
    """The merged order: the side that reordered the entries both had leads; the other side's new entries go in after
    the entry they followed there."""
    B = set(base_ids)
    in_both = lambda seq, other: [i for i in seq if i in B and i in other]
    S_o, S_t = set(ours_ids), set(theirs_ids)
    ours_moved = in_both(ours_ids, S_t) != in_both(base_ids, S_o & S_t)
    primary, secondary = (ours_ids, theirs_ids) if ours_moved else (theirs_ids, ours_ids)
    out = [i for i in primary if i in keep]
    for n, i in enumerate(secondary):
        if i in keep and i not in out:
            j = n - 1
            while j >= 0 and secondary[j] not in out:
                j -= 1
            out.insert(out.index(secondary[j]) + 1 if j >= 0 else 0, i)
    for i in keep:                                      # anything left (shouldn't happen) at the end
        if i not in out:
            out.append(i)
    return out


def merge_list(base, ours, theirs):
    base, ours, theirs = (x if isinstance(x, list) else [] for x in (base, ours, theirs))
    B = {_key(x, n): x for n, x in enumerate(base)}
    O = {_key(x, n): x for n, x in enumerate(ours)}
    T = {_key(x, n): x for n, x in enumerate(theirs)}
    items = {}
    for k in list(O) + [k for k in T if k not in O]:
        b, o, t = B.get(k), O.get(k), T.get(k)
        if b is None:                                   # new on one side (or both: ours)
            items[k] = o if o is not None else t
        elif o is None and t is None:
            continue
        elif o is None:                                 # ours deleted it: gone (ours wins, even if theirs changed it)
            continue
        elif t is None:                                 # theirs deleted it: gone, unless ours changed it
            if o != b:
                items[k] = o
        else:
            items[k] = merge_value(b, o, t) if isinstance(o, dict) else o
    order = _order(list(B), list(O), list(T), set(items))
    return [items[k] for k in order]


def merge(base, ours, theirs, lists=EDIT_LISTS):
    """Three-way merge of two whole documents (ours wins a field both changed). Returns (doc, conflicts)."""
    base, ours, theirs = base or {}, ours or {}, theirs or {}
    out = {}
    for k in list(ours) + [k for k in theirs if k not in ours]:
        if k in ("rev", "updated"):
            continue
        if k in lists:
            out[k] = merge_list(base.get(k), ours.get(k), theirs.get(k))
        else:
            v = merge_value(base.get(k, _MISSING), ours.get(k, _MISSING), theirs.get(k, _MISSING))
            if v is not _MISSING:
                out[k] = v
    return out


def conflicts(base, ours, theirs, lists=EDIT_LISTS):
    """Entries both sides changed differently (for the log): ["broll b12: at", …]."""
    out = []
    for k in lists:
        B = {_key(x, n): x for n, x in enumerate(base.get(k) or [])}
        T = {_key(x, n): x for n, x in enumerate(theirs.get(k) or [])}
        for n, o in enumerate(ours.get(k) or []):
            kk = _key(o, n)
            b, t = B.get(kk), T.get(kk)
            if isinstance(b, dict) and isinstance(t, dict) and isinstance(o, dict):
                keys = [f for f in set(o) | set(t) if o.get(f) != t.get(f) and o.get(f) != b.get(f) and t.get(f) != b.get(f)]
                if keys:
                    out.append("%s %s: %s" % (k, kk, ", ".join(sorted(keys))))
    return out


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextlib.contextmanager
def file_lock(path, timeout=20.0, stale=30.0):
    """A lock file beside `path` (<name>.lock), for the few milliseconds of a read-change-write. One left behind by a
    crash is taken over after `stale` seconds."""
    lock = Path(str(path) + ".lock")
    t0 = time.time()
    fd = None
    while fd is None:
        try:
            fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime > stale:
                    lock.unlink()
                    continue
            except OSError:
                continue
            if time.time() - t0 > timeout:
                raise TimeoutError("%s is locked (another save is stuck): try again" % Path(path).name)
            time.sleep(0.02)
    try:
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
        yield
    finally:
        try:
            lock.unlink()
        except OSError:
            pass


def read_doc(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_doc(path, doc):
    """Stamp rev and updated, then write atomically (temp file in the same folder, then rename). Returns the doc."""
    path = Path(path)
    doc = dict(doc)
    doc.pop("rev", None)
    doc["updated"] = now_iso()
    doc["rev"] = doc_hash(doc)
    fd, tmp = tempfile.mkstemp(prefix="." + path.stem + "-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            json.dump(doc, f, indent=1, ensure_ascii=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        for attempt in range(40):                       # Windows refuses the rename while someone reads the file
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                if attempt == 39:
                    raise
                time.sleep(0.05)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return doc


class Revisions:
    """Recent versions of a document by content hash, so a write that started from an older one can be merged.
    `seq` orders them; `app_seq` is the last write the app made (a write from outside that started before it would
    otherwise wipe it out)."""

    def __init__(self, keep=80):
        self.keep, self.docs, self.seq, self.n, self.latest, self.app_seq = keep, {}, {}, 0, None, 0

    def remember(self, doc, app=False):
        h = doc_hash(doc)
        if h not in self.docs:
            self.n += 1
            self.docs[h] = json.dumps(doc, ensure_ascii=False)
            self.seq[h] = self.n
            if len(self.docs) > self.keep:
                old = min(self.seq, key=self.seq.get)
                self.docs.pop(old, None)
                self.seq.pop(old, None)
        if app:
            self.n += 1
            self.seq[h] = self.n
            self.app_seq = self.n
        self.latest = h
        return h

    def get(self, h):
        s = self.docs.get(h)
        return json.loads(s) if s else None
