# Edit Studio: how Claude Code works on a project

Edit Studio is a local video editor (this folder: `studio_server.py` + `studio/`). Alex edits by hand in the app (trim,
split, reorder, B-roll, music) and asks for everything else in **Ask Claude**. The request reads like:
"Edit Studio project "X" (<folder>): make the open requests in review-notes.json, following this file."

**Running on your own.** Ask Claude usually starts you in the background (`claude -p` from the server, working folder
this one, auto permission mode, nothing that needs asking): nobody is watching or can answer until you finish. So:
- don't ask questions or wait for a go-ahead. Where a request is unclear, take the sensible reading, do it, and say what
  you chose in that request's `reply`, so Alex can ask again for something else;
- a step that would need permission is refused, not asked about. Find another way, or leave that part and say so in the reply;
- every request still ends marked done with its reply (the app shows them, plus your final message, when you finish);
- the live log shows each step you take, so keep tool descriptions plain ("Cutting the pauses", not a command line).
Alex can still paste the line into Claude Code instead (Copy instead); then you can ask as usual.

Box-head (Binko) videos do not belong here: they go through the Binko route in `C:\Users\alext\binko-tracker` and the
youtube-edit skill. This app is for any other video.

## A project folder

| File | Who writes it | What it is |
|---|---|---|
| `source/` | the server | imported footage, music, images. Never modify or delete these. |
| `proxy/` | the server | 720p browser copies (`<id>.mp4`) and filmstrips. Never use them for output. |
| `transcripts/<id>.json` | the server | `[{text, start, end}]` per imported video, in that file's own seconds |
| `library.json` | **the server only** | `items[id]` = `{name, file, kind: video/audio/image, duration, width, height, fps, has_audio, status, transcript}` |
| `edit.json` | the app **and you** | the timeline (below) |
| `review-notes.json` | the app **and you** | the requests (below) |
| `media/` | the app | files Alex attached to requests (references, B-roll to use) |
| `renders/` | **you** | finished versions you make; the app lists them under Versions and plays them |
| `exports/` | the server | what Export renders from the timeline |
| `guides.json` | **the app only** | the styles and lessons switched on for this edit (see "Styles and lessons switched on for an edit") |
| `lesson-checks.json` | **you** | scorecards from checking this video against a lesson (see Lessons) |

## edit.json (the timeline)

```json
{"version": 1,
 "main":  [{"id": "c1", "src": "<library id>", "in": 12.0, "out": 20.5}],
 "broll": [{"id": "b1", "src": "<library id>", "at": 3.0, "in": 0, "out": 4.0}],
 "music": [{"id": "m1", "src": "<library id>", "at": 0, "in": 0, "out": 60, "gain": -18}],
 "export": {"height": 720, "fps": 30, "loudnorm": true}}
```

- `main` plays back to back: clip k starts where clip k-1 ends. `in`/`out` are seconds in the source file
  (0 <= in < out <= the item's duration). A clip lasts `(out - in) / speed` on the timeline. Optional per clip
  (the rules live in `studio/engine.js`; the export follows them exactly):
  - `speed` (default 1; 0.25 slow motion … 4 fast), `volume` (dB, default 0; boosts allowed), `mute: true`
  - `fadeIn`, `fadeOut` (seconds, to and from black, picture and sound)
  - `trans: {"type": "dissolve" | "dip", "dur": s}`: the transition INTO this clip. A dissolve overlaps it with the
    previous clip by `dur` (the timeline gets that much shorter); a dip fades to black and back. Both are limited to
    half of either clip.
  - `split` (seconds): the sound edit at this clip's start. `> 0` J-cut (its sound starts that early, under the
    previous picture; needs footage before its `in`), `< 0` L-cut (the previous clip's sound carries on that long;
    needs footage after the previous clip's `out`). Not used together with a dissolve.
  - `zoom: {"from": 1, "to": 1.12, "x": 0.5, "y": 0.35}`: scale about that point over the clip (equal values = a
    static punch-in, for emphasis; 1 → 1.1 = a slow push in)
  - `grade`: the colour grade (FilmCraft's Lumetri engine, `grade.py`; every field optional): `temperature`, `tint`,
    `contrast`, `highlights`, `shadows`, `whites`, `blacks`, `vibrance` (-100..100), `exposure` (stops), `saturation`
    (0..200, 100 = unchanged), `faded` (0..100), `look` (0 none, 1 Teal & Orange, 2 Warm Film, 3 Cool Blue,
    4 Bleach Bypass, 5 Faded Matte, 6 Monochrome, 7 Golden Hour, 8 Night) with `look_intensity` (100),
    `shadow_tint` / `highlight_tint` ([r, g, b] 0..1, 0.5 = none), `wheel_shadows` / `wheel_midtones` /
    `wheel_highlights` ([hue°, amount 0..1]), `vignette` ([amount -5..5, midpoint 50, roundness 0, feather 50]).
    Named presets are in `grade.py` PRESETS (e.g. "Teal Shadows, Warm Skin", "Golden Dusk", "Faded Print"): copy their
    values. Keep grades subtle on faces (vibrance over saturation; skin should stay on the vectorscope's skin line).
    The old `color` field still works but write `grade`.
  - `clean: true`: clean up the voice (high-pass, noise reduction, compression) on export.
  - `voice: {"src": "<library id>", "at": 11.2, "gain": 3.5, "on": false?, "recorded": "…", "take": 2}`: Alex re-recorded
    this clip's voice (the Clip tab's Re-record the voice). The take (a "Voice - … take N.wav" import) plays **instead
    of** the clip's own sound: its 0 s lines up with source second `at` of the clip's file, it was recorded at timeline
    speed (take time = (source second − at) / speed), `gain` is dB on top of `volume`, and `on: false` means he went back
    to the original (keep the entry). It stays in sync through trims and splits (copy it onto both halves when you
    split); don't remove it or change `at` unless he asks. The transcript is still the original take's words.
  - `presenter: {"src": "<library id>", "at": 9.04, "x": 0.011, "y": 1, "h": 0.417, "key": [0, 255, 0], "on": false?}`:
    a presenter (e.g. Binko) keyed into a corner over everything but the text while this clip is on screen. The video
    is the presenter on flat pure green (`key`, keyed in RGB, so whites and blacks stay solid); like `voice`, its time
    = (source second − `at`) / speed, so trims and splits keep it in sync (a split copies it). `h` = its height as a
    share of the frame, `x`/`y` 0 left/top … 1 right/bottom. For a presenter rendered on the timeline's clock (frame i
    = timeline frame i), each clip's `at` = its `in` − its timeline start × speed. Not in the Premiere / Resolve XML.
  - `trans.type` can be `dissolve`, `dip`, `dipwhite`, `wipeleft`, `wiperight`, `wipeup`, `wipedown`, `slideleft`,
    `slideright`, `circleopen`, `zoomin`. Everything except the two dips overlaps the clips by `dur`.
  Timeline time of a source moment t in clip k = clip k's start + (t - in) / speed, where each start is the previous
  start + its length, minus the dissolve overlap into k.
- `text`: `[{"id": "t1", "at": 3.0, "in": 0, "out": 4.0, "text": "…", "style": "title|lower|caption|top", "color": "#ffffff"}]`
  on screen from `at` for `out - in` seconds: `title` big centred, `lower` a lower third (name / label on a dark bar,
  bottom left), `caption` bottom centre outlined, `top` top centre. `"auto": true` marks captions made from the
  transcript (the app's Auto captions remakes those). Use `\n` for a second line; keep lines short. A `lower` can
  take `"left": 0.27` (its left edge as a share of the width) to sit beside a corner presenter.
- `markers`: `[{"id": "k1", "t": 12.0, "label": "…", "note": "…", "color": "#ffe58a"}]` timeline moments Alex marked, with
  his note on each (often what a request is about: "fix the bits I marked" means read every marker's `note`). The label
  shows on the ruler and titles a YouTube chapter. A marker you add for him: a short `label`, details in `note`.
- `broll` covers the picture from timeline second `at` for `out - in` seconds, showing source seconds `in..out`
  (images: `in` 0, `out` = how long). The main clip's sound keeps playing under it. Later entries are on top.
- **Found B-roll** (what Find B-roll puts in, waiting for Alex): a `broll` entry with `"found": {"for": "<what the spot
  needs>", "query": "…", "from": "library|pexels|pixabay|wikimedia|openverse|youtube|creator", "url": "…", "page": "…", "title": "…",
  "by": "<channel or author>", "licence": "…", "credit": "<credit line, free-licence and creator results>", "credit_required": true,
  "on_screen": "<creator results: the credit drawn bottom left, e.g. Footage: Channel Name>", "hide_credit": false,
  "tags": ["…"], "alts": [{"src", "in", "out", "from", "url", "page", "title", "by", "licence", "credit",
  "credit_required", "on_screen"}]}`. It plays like any B-roll, drawn dashed with a "?". **`on_screen`** (on `found` or
  `source`) is drawn small in the bottom-left corner for exactly as long as that entry is the B-roll on top, in the
  preview and the export (`hide_credit: true` turns it off; Alex can reword it in the Clip tab). Never add it as a `text` entry. **Keep** moves `found` (without `alts`) to `source`;
  **Swap** puts the first alt in; **Remove** deletes the entry. `source` on a kept one says where the footage came from.
  Put straight in (`find_broll.auto`): the same object as `source` instead of `found`, `alts` kept in it, so it plays as
  ordinary B-roll and the Clip tab still offers Swap.
- **Template B-roll** (a placeholder for footage Alex still has to source): a `broll` entry with no `src`:
  `{"id": "b…", "template": true, "kind": "macro", "at": 12.0, "in": 0, "out": 3.0, "text": "Close-up: PS Vita OLED screen, a game running"}`
  (`kind` optional, see Template B-roll below; a filled `greenscreen` one becomes a key with `bg` on the main clips).
  It plays and exports as a black card with “B-ROLL TO SOURCE” over the `text`; the Premiere / Resolve XML makes it a
  marker spanning its time. When Alex fills it (Media > Fill with this) the app sets `src`, drops `template` and keeps
  the description as `was`. A template entry is the one `broll` entry allowed without a ready `src`.
- `music` mixes under from `at` at `gain` dB (-18 is a bed under speech; 1 s fades in and out are automatic, or
  `fade` seconds of its own). A **sound effect** is a music entry with `"sfx": true`, `"fade": 0.01` (keeps the hit's
  attack), `gain` about -6 and `out - in` the effect's length.
  `"duck": {"on": true, "amount": 12, "fade": 0.4}` lowers it by `amount` dB wherever the transcript says someone is
  talking (FilmCraft's auto-ducking), so a music bed can sit higher (-12) between lines.
- A main clip can carry a **green screen** (Alex films in front of a green cloth to be placed somewhere else):
  `"key": {"on": true, "color": [r, g, b], "similarity": 0.048, "blend": 0.021, "spill": 0.6,
  "crop": [left, top, right, bottom], "bg": {"src": "<library id>", "in": 0}}`.
  `color` is the screen's colour; `similarity` how much counts as screen and `blend` the soft edge (keep `similarity`
  near half of the colour's distance from grey, or dark clothes key out: the app's Auto does this); `spill` takes the
  green tint off edges; `crop` (fractions, max 0.45) removes everything outside the cloth (walls, clamps, the door);
  `bg` is the background image or video (cover-fitted, videos loop) or null for black. `fg`:
  `{"scale": 0.62, "x": 1, "y": 1}` sizes and places him over the background (scale 0.2–1; x 0 left … 1 right;
  y 0 top … 1 bottom; default full frame; both run -1..2 so he can sit against an edge when he stood off-centre), so the background can show what he's talking about. Splitting a clip copies its key.
  To put Alex somewhere ("put me in a coffee shop"): get a background image or video (one he owns, a licensed stock
  file, or one you generate), import it (below), and set `bg` on every keyed clip of that shot. Copy `color`,
  `similarity`, `blend` and `crop` from a clip he already tuned when there is one. Choose backgrounds shot at eye level
  with soft light; mention in `reply` that he can fine-tune in the Green screen tab.
- `export`: `height` (720, or "source"), `fps`, `loudnorm`; for a frame of another shape (a vertical Short):
  `width` (e.g. 1080 with `height` 1920), `fill: true` (main clips fill the frame by their `reframe`; keyed clips
  fill its height) and `broll_fit: "blur"` (B-roll of another shape fitted over a blurred copy). These three are
  export only: the preview still shows the 16:9 picture. Text styles `short` (big captions above the Shorts buttons)
  and `shorthook` (the hook line, top) are for vertical renders only.
- Ids are unique strings (`c…`, `b…`, `m…`). Keep the ones you do not change.
- Change it with **`studio_cli.py`** (below) wherever a command does the job. A change it can't make: read, change
  and write it atomically (a temp file in the same folder, then rename) in one script, and **keep the `rev` field you
  read** (never remove or change it; `updated` too): Alex keeps editing while you work, and the app merges your write
  with his edits clip by clip using `rev` (`studio_merge.py`). So never wait for him to stop, and never guard a write on
  `updated` or refuse because the file changed. The open app picks the change up within 2 s and keeps Alex's previous
  version one undo away.

## review-notes.json (the requests)

`{"status": "draft|changes|approved", "notes": [ ... ]}`. Each request:
`{id, on, from, to, anchor, tags, text, about, status, media, links, frame}`.

- `on: "edit"`: `from`/`to` are timeline seconds when Alex wrote it. Clips may have moved since, so trust `anchor`
  (`{src, t}` = the source file and second under the playhead) and find where that frame is now.
- `on: "renders/x.mp4"` or `"exports/x.mp4"`: seconds in that version.
- `about`: the clip Alex had selected (`{track, id, src, name}`), or null for the whole video.
- `media`: attached files (`media/…`, take B-roll or references from them); `links`: videos or pages to take footage from (`use: "reference"` ones are to study only, see `frame`).
- `frame` (from the app's **Edit frame**, `studio/frame.js`): Alex took the frame at timeline second `t` apart and moved,
  resized, rotated or removed what was on it to show the layout he wants. `before_png` / `after_png` (in `media/`) are
  the frame as it was and as he wants it: look at both. `layers` (bottom first) are
  `{name, kind, ref, before, after, removed, changed}`, each box `{x, y, w, h, rot}` = centre and size as fractions of
  the frame (`size` in px), `rot` degrees clockwise; `changes` says it in words. `kind` and how to build it:
  `picture` (a main clip: bigger = `zoom` with equal from/to about the new centre; smaller, moved or rotated = a
  render), `presenter` (the keyed person, `ref.field` `key.fg`: scale it by `after.h / before.h` and place it with
  `fg.x` / `fg.y`), `background` (`key.bg`, always full frame), `broll` and `text` (`ref.id` is the entry; the timeline
  has no size, position or angle for these, so a picture-in-picture, a moved or tilted title is a render through the
  youtube-edit skill, or the nearest text `style` if that's close enough), `box` (no `ref`: a spot he marked, its
  `name` is his label, e.g. where new B-roll, a graphic or a logo goes), `media` (his own picture or video, added
  to the frame: `file` is it in `media/`, `label` what it's for, `after` where and how big he wants it; place it as
  B-roll, a background or a render overlay accordingly) and `sound` (a sound effect or music he added: `file`, and
  `label` says when it plays; no box), `arrow` (a direction he drew: `from` → `to` as fractions of the frame,
  `label` what it means, e.g. a move's path, which way something slides or zooms, "this goes there"; it is drawn on
  the after picture only, it is not something to put in the video), `newtext` (text he added: his own
  words, `text` (newlines are line breaks), `style` (a timeline text style: title / lower / caption / top), `color`,
  `label` = when and how it shows, e.g. "pops in when I say decomp, 2 s"; `after` is where and how big. Use those
  exact words. On the timeline it's a `text` entry with that style and colour, timed from the label (or the request's
  time span); a place, size or angle the styles can't give, or an animation, is a render through the youtube-edit
  skill, or part of the version's composition when Alex is editing a version). `layers` are in his stacking order (bottom first); a captured piece with
  `z_before` was at that place in the original stack, so he changed what's in front (build it in that order).
  `frame.links` (also in the request's `links`, with `use: "reference"`): videos he saw, with `start`/`end` (seconds,
  null = from the start / to the end) and a `note` on what to take from them. Watch just that span (download it
  with yt-dlp's `--download-sections`, look at frames) and copy the technique, never its footage. Match his positions closely; say in `reply`
  what you could do on the timeline and what went into a render.
- When a request is done: `"status": "done"`, `"done_at"` (ISO time) and a one-line `"reply"` saying what you did
  (the app shows it under the request). If you cannot do one, leave it open and put the reason in `reply`.
  Do it with `studio_cli.py reply` / `replies` (below), **as each request is finished**, not all at the end: the app
  shows Alex how many are done and how long is left from that. Alex may add requests while you work: they wait for
  the next run; leave them alone.
- `proposal`: a clip Claude rendered for this request, waiting for Alex's approval (see Doing the work, step 4).

## Edit Studio commands (`studio_cli.py`)

`python C:\Users\alext\edit-studio\studio_cli.py <command> "<project folder>" …` reads and changes a project in one safe
step each: it takes the project's lock, reads the file as it is now, changes only what it names, checks the timeline
stays playable and writes atomically, so it never undoes what Alex did a second ago. Use it instead of writing a
Python one-liner per change (those broke on PowerShell quoting again and again). `--help` lists everything.

| To | Command |
|---|---|
| see the timeline (or a stretch of it) | `show [--from T] [--to T]`: clips with timeline and source spans and the presenter, B-roll, text, markers |
| see what's on screen at a moment | `at T` (clip, source second, presenter, B-roll on top, text, the words said around it) |
| place a request on today's timeline | `request r12`: its span now (its B-roll or clip if it's about one, else its anchor), its files, what's there |
| find a source moment / a line he says | `find SRC SECONDS` · `say "when I say this" [--near T]` · `words --from T --to T` |
| say which request you're on | `working r12 "Finding the Valve clip"` (the app pulses it on the Requests lane). Run it as you start each request |
| mark requests done | `reply r12 "what you did"` · `reply r12 --file reply.txt` · `replies replies.json` (`{"r12": "…", "r13": {"reply": "…", "open": true}}`). For anything with quotes, write the file with the Write tool and use `--file` / `replies` |
| split clips | `split T [T …]` (voice, presenter, key and grade follow, like the app's split) |
| "remove me from this B-roll" / "center me" / back to the corner | `presenter hide --request r12` (or `center`, `corner`, `show`; target `--request r12`, `--clips c1,c2` or `--from T --to T`); it splits the clips at the span's edges first. `center`/`corner` use the spot this project uses most; `place X Y H` for another |
| point clips at a new presenter render (a Binko expression) | import the render, then `presenter-src SRC --clips c1,c2 --offset S` (or `--from-frame F` = F/30 s): waits until it's ready, checks each clip fits inside it |
| move, trim or stretch a B-roll | `broll b12 --to-clip-end` ("to the end of the block") · `--fit-clip` (exactly the clip under it) · `--to-next` (up to the next B-roll) · `--at T` · `--len S` · `--to T` · `--in S` · `--remove` |
| any other field | `set broll:b12 found.on_screen="Footage: X" hide_credit=` (dotted keys reach inside; JSON values; `key=` removes) |
| wait for imports | `wait SRC [SRC …]` |

A request like "remove me from this broll" or "use this B-roll to the end of the block" is then one command and one
reply: don't export, render or write a script for it.

## Doing the work

1. Read `review-notes.json` (open requests), `edit.json` and `library.json`. Read the transcripts for anything about
   words (cuts, captions, pacing). Look at frames (`ffmpeg -ss T -i source/... -frames:v 1`) before judging visuals.
2. **Timeline changes** (cut a section, remove pauses or retakes, reorder, trim, put B-roll or music somewhere, change
   the music level, speed a section up, punch in on a line, dissolve between scenes, J/L cuts in a conversation,
   titles, lower thirds, captions, a colour look): edit `edit.json`. Cross dissolves and dips are for scene or time
   changes, not every cut; J/L cuts smooth talking-head cuts; a punch-in (zoom 1.1–1.2) hides a jump cut. To cut words out of the middle of a clip, split it into two clips around them
   using the transcript's word times (cut in the gap between words, never mid-word).
3. **New media** (B-roll you download or generate, music): add it to the library, never by editing `library.json`:
   - app open on this project: `curl -s -X POST "http://localhost:4290/api/import?name=<file name>" --data-binary @<file>`
   - app closed: `python C:\Users\alext\edit-studio\studio_server.py --import "<project folder>" <file> [file...]`
   Both print the new item with its `id`; wait for `"status": "ready"` (the app shows progress), then place it.
   Only use footage and music Alex owns or that is licensed for the channel; say where it came from in `reply`.
   **Alex's Library comes first**: `<projects>/_library/<category>/` (`Sound effects`, `Music`, `B-roll`, `Reactions`,
   `Graphics`, `Other`, and any folder he adds) holds what he reuses in every video; `_library/index.json` `files`
   has each file's `kind`, `duration` and his `tags`. Pick from there before downloading anything. To use one:
   app open, `curl -s -X POST http://localhost:4290/api/asset-use -d "{\"file\": \"Sound effects/whoosh.wav\"}"`
   (copies it into the project and returns the item, `from_library` set); app closed, `--import` the file's full path.
   Never move, rename or delete files in `_library` yourself.
4. **Bigger edits** (captions, titles, animated overlays, motion graphics, colour grade, sound design): export the
   timeline first (`python C:\Users\alext\edit-studio\studio_server.py --export "<project folder>"`; the result is in
   `exports/`), run the youtube-edit skill's pipeline on that file (its flat-cut route: transcribe, storyboard, compose,
   render at 720p 30 fps), and save the finished video as `renders/<project>-<what>-v<N>.mp4`. It appears under
   Versions with a banner. Do not change `edit.json` for these: the timeline stays the editable base.
   **Beside every version write `renders/<same name>.json`**: `{"source": "<the folder it was built in>", "how": "<the
   script or composition that builds it>", "about": "<one line: what it looks like>", "request": "<what was asked>"}`.
   Build each version in its own folder (`…-v<N>`) so the one before stays rebuildable, and keep that folder.
   **Alex can edit a version** (Versions > Edit this): then `edit.json` has `"from_version": {"file", "name",
   "source", "timeline", "before"}`, its `main` is that version as one clip, and `export` is the version's size.
   - Small changes on top (trim, B-roll, a sound effect, a text card, a request at a moment): edit `edit.json` as usual.
   - A change to what's baked into the picture (captions, titles, the card, the B-roll windows, colour): rebuild from
     `from_version.source` (its `how`) with the change, render a new version (`-v<N+1>`, its own folder and sidecar),
     and say so in the reply; Alex opens it with Edit this. Never cover baked-in graphics with new ones.
   - `from_version.timeline` is the cut the versions were made from (Back to your timeline puts it back). For
     changes to the cut itself (takes, pacing), work on that timeline's file and rebuild.
   **An animation or effect on one clip** that the timeline can't do (he floats in, slides, spins, a moving
   picture-in-picture, a size past the Green screen tab's 100%): the request's `about` (or its `frame` layer's `ref`)
   names the main clip. Render **just that clip**, not the whole video, and leave it for Alex to approve:
   - the clip's own source span with its sound, at timeline speed, with its grade, key and background baked in, and
     exactly its length on the timeline (`(out - in) / speed`), 720p 30 fps, as `renders/<project>-<note id>-<what>-v<N>.mp4`;
   - on the request: `"proposal": {"file": "renders/….mp4", "clip": "<main clip id>", "status": "pending"}`, plus
     `status: "done"` and the `reply` as usual. Do not change `edit.json`.
   The app opens a preview of it; **Use it** imports the file and puts it in that clip's place (keeping its id, fades,
   volume and transition, and the old clip in `was` so he can put it back). **Ask for changes** reopens the request with
   `proposal.status: "changes"`: make a new `-v<N+1>` file and set the proposal back to `pending`. When a placeholder or
   other B-roll covers part of the clip, render the clip itself without it (the B-roll stays on top on the timeline).
5. **Finishing in Premiere Pro or DaVinci Resolve** ("send it to Premiere", "I want to grade it in Resolve"):
   `python C:\Users\alext\edit-studio\studio_server.py --export-xml "<project folder>"` writes Final Cut Pro 7 XML
   (plus a .cube LUT per graded clip) to `exports/`; its printed notes say what does not carry over (green screen,
   text, voice clean-up, vignettes). Pass those notes on.
6. Mark each request done with its `reply` as soon as it's finished (`studio_cli.py reply`, after `working` when you
   started it), and finish with a short summary to Alex: what changed, where, and what to look at.

## Short analyzer (the Shorts tab)

The Shorts tab suggests the moments of the video that make the best vertical Shorts and makes them
(`studio/shorts.js`, `shorts.py`, studio_server.py "Short analyzer"). **Find Shorts** (`POST /api/shorts-find`
`{count, focus, quick}`) maps the transcripts' words onto the timeline, measures each word's loudness from the
waveform, splits it into sentences and asks Claude Code (no tools, the Ask Claude model and effort) to pick whole
sentences 15-60 s long; without Claude it makes a quick guess. The result is `shorts.json`:
`{"analyzed", "by": "claude|quick", "model", "note", "focus", "edit_rev", "duration", "shorts": [{"id": "k1",
"start", "end", "len" (timeline seconds), "from", "to" (sentence numbers), "title", "hook", "why", "score" (0-100),
"scores": {"hook", "complete", "payoff", "energy"} (0-10), "text", "cutaways": [{"at" (timeline second), "len",
"src", "in", "name", "why", "from" (the B-roll id or library id it came from)}], "made": ["renders/….mp4"]}],
"earlier": [Shorts made before the last Find that weren't found again]}`.
**Make this Short** (`POST /api/short-make` `{id, size: "1080|720", captions, hook}`, a "short" job) cuts that stretch
into a timeline of its own (the main clips with everything on them, the B-roll and music over it, the cutaways,
`short` captions from the transcript and the `shorthook` line), finds his face in each shot (OpenCV) for `reframe`,
and renders it with `export` `{width, height, fill, broll_fit: "blur"}` to `renders/<project>-short-<title>-v<N>.mp4`
with its sidecar (the Short's timeline is under `edit` in it). Rebuild one by passing that `edit` to `export_edit`.
When Alex asks for a Short himself ("make a Short of the bit about X"), find the moment in `shorts.json` and start
the same job, or build it the same way through the youtube-edit skill for animated captions and graphics.
Each Short also has `description` (one or two sentences for YouTube) and `hashtags` (`["#shorts", …]`), which the card
copies; one without them gets them from **Write a description** (`POST /api/short-describe` `{id}`, a "describe" job,
`shorts.describe_prompt`; a quick guess's Short gets a real `title` too).
**Thumbnail** (`POST /api/short-thumbs` `{id, text?}`, a "thumb" job; `{id, text, retext: true}` just rewrites the
words) builds the Short's timeline (`short_timeline`, no captions), scores a frame every ~0.4 s in its 9:16 crop
(`thumbnails.py`: face size, eyes, smile, sharpness, colour, exposure, plus loudness and the piece's role), keeps the
4 best that differ, renders each through `export_edit` exactly as the Short shows it and sets the hook on it. Files:
`renders/thumbnails/<project>-<title>-thumb<N>.jpg` (with words) and `…-clean.jpg`, the raw frame in `.frames/`;
listed on the Short as `thumbs: {made, text, looked, moments, sheet, list: [{file, clean, frame, t, score, why, recipe,
revs}]}`. Each is drawn from a `recipe` (`thumbnails.recipe` / `render`: words, font, colours, place, box, zoom,
brightness, arrows and circles, the moment `t`). **Revise** (`POST /api/thumb-revise` `{id, n, v, ask}`, a "thumbrev"
job) shows Claude (Read only) that version and `sheet` (the Short's moments, numbered), takes back a changed recipe and
draws `…-thumb<N>-r<K>.jpg`, appended to `revs` (`{file, frame, recipe, ask, note, from}`). To revise one by hand,
change a recipe and call `thumbnails.render(frame, recipe, out)` the same way.

## Styles (learning from other people's videos)

A style is how someone else edits, learnt from their videos so Alex's can be cut the same way. Styles live outside the
projects, in `<projects>/_styles/<style>/` (the app's Styles tab shows the folder):

| File | Who writes it | What it is |
|---|---|---|
| `refs/` | the app | the reference videos. **Study only**: never import them into a project, never put their footage, music, graphics or branding into Alex's edit |
| `analysis/<ref>/report.json`, `TEARDOWN.md`, `sheet_NN.png` | the server | the youtube-edit skill's `teardown.py`: changes, bursts, quiet stretches, loudness, and contact sheets (a frame every 2 s) |
| `analysis/<ref>/words.json` | the server | the reference's transcript |
| `analysis/<ref>/measure.json` | the server | `styles.py`: every change typed in `cut_list` (`overlay` text or graphic changed, no cut; `jump` same shot, which includes graphics popping on; `punch_in`/`punch_out` with the zoom; `new` a different picture), dips to black, colour stats, words a minute, pauses, music under the voice (`null` = couldn't tell) |
| `style.json` | the server **and you** | `measured` (the references combined), `apply` (what the Apply button does), `locked` (apply keys set by hand that re-measuring must keep), `notes` |
| `STYLE.md` | **you** | your study: what the measurements can't see |
| `MY-NOTES.md` | **Alex** (the Styles tab's "What I like about this style") | his own words on what to take from the style and what to leave out. **Read only**: never edit it. It outranks the measurements and your study |

`apply` keys: `colour {on}` (a grade per clip fitted towards the measured colour), `punch {on, share, scale}` (that share
of the jump cuts become punch-ins at that zoom, alternating in and out), `transition {on, type, dur}` (dips at scene
changes), `captions {on, words, style}` (auto captions, words per caption, a text style), `music {on, gain, duck}`,
`pacing {on, pause_max, cuts_per_min}` (adds a request for you), `study {on}` (adds a request to apply STYLE.md).

**"Study its reference videos and write STYLE.md"**:
0. If the style has `MY-NOTES.md`, read it first: it says what Alex wants from this style. Look hardest at those things
   (find them in the references, note exactly how they're done and how to build them), and mark what he wants left out
   as "Left out (Alex's notes)" in STYLE.md rather than as something to apply. Where his notes and the numbers
   disagree, his notes win; set `apply` and `locked` to match (e.g. he doesn't want captions: `captions.on` false).
   Add a short **What Alex wants** section at the top of STYLE.md saying how each of his points will be done.
1. Read `style.json` and each `measure.json`; treat the numbers as leads, not truth. The automatic cut typing can't
   tell a jump cut from a full-screen graphic popping on, and it can't see what text says.
2. Look at the contact sheets, and at frames around the changes that matter (`ffmpeg -ss T -i refs/<file> -frames:v 1`;
   the first 10 s and a busy stretch in the middle as short strips). Read `words.json` for how they talk and build the hook.
3. Write `STYLE.md`: a one-paragraph summary, then short sections: **Hook** (first 5 s), **Pacing** (real cuts a minute,
   how tight the pauses are, where they let it breathe), **Framing and punch-ins**, **Captions** (position, words per
   line, case, colours, highlighted word, animation), **Graphics and text** (cards, pop-ups, lower thirds: what, how
   often, how long), **B-roll and cutaways**, **Sound** (music bed, sound effects on cuts or pop-ups, risers), **Colour**,
   **How to do it in Edit Studio** (which `edit.json` fields, which youtube-edit skill formats for what the timeline
   can't do). Describe techniques; never copy their wording, logos, characters or assets.
4. **The B-roll profile.** Each reference has `analysis/<ref>/cutaways.jpg` (a numbered sheet, one frame per
   cutaway) and `measure.json` `cutaways` (`n`, `t`, `len`, `frame`, `said`: what was said around it). Look at every
   one and sort it into a kind: `greenscreen` (the presenter keyed in front of / into the picture), `screen` (screen
   recording), `gameplay`, `macro` (a close-up of a device or prop they filmed), `meme` (meme, reaction or someone
   else's clip), `graphic` (chart, text card, box art), `gag` (a staged bit, a costume, a second character),
   `location` (another angle or place), `stock`, `archive` (news, headlines). Leave out what isn't the style's B-roll
   (a sponsor or merch read) and say so. Write `style.json` `broll_profile`:
   `{"studied": "<date>", "counted": N, "skipped": "…", "types": [{"kind": "greenscreen", "share": 0.45, "how": "…",
   "examples": [7, 10, 13]}], "triggers": ["…"], "framing": "…", "entry": "…"}` — `types` by share, `how` saying
   exactly what it looks like so a placeholder can ask for it, `examples` the cutaway numbers, `triggers` what in the
   talking sets each kind off, `framing` full screen / behind the presenter / picture-in-picture, `entry` how it comes
   in. Re-measuring keeps it. Also a "B-roll and cutaways" section in STYLE.md.
5. Correct `style.json` `apply` where the numbers were wrong (e.g. punch-ins the typing missed, a caption `style` and
   `words` that match theirs), and add those keys to `locked` so re-measuring keeps them. Write it atomically.
6. Reply with a few lines on what defines the style.

**Template B-roll** ("add template B-roll", or the style's Apply option, which gives a count and a length): place
placeholders (format above) where the video most needs a picture, for Alex to go and source.
0. If the style has a `broll_profile`, it decides the B-roll: place each kind about as often as its `share`, at its
   `triggers`, and ask for it the way its `how` describes. Without one, use the judgement below.
1. Read the transcript on the timeline (map source word times through the clips). Good spots: a concrete thing named
   (a console, a game, a website, a product), a claim with a number, an example or a list, a story beat, a long stretch
   of talking head with nothing to look at. Not over the first line of the hook, a punchline, or a reaction that
   needs Alex's face; not over another B-roll; at least ~8 s apart unless the style is denser.
2. Start each a beat after the word that names it starts (~0.2 s) and keep the style's length (2–5 s otherwise),
   inside one sentence where possible; never past the end of the timeline.
3. `kind`: one of the profile kinds (`greenscreen`, `screen`, `gameplay`, `macro`, `meme`, `graphic`, `gag`, `location`,
   `stock`, `archive`); it shows on the card and in the shot list. **`greenscreen` is special**: Alex films on a green
   screen, so it needs only the picture. Filling it (Media > Put behind you) splits his clip over the placeholder's time,
   keys out the screen and puts the picture behind him. Its `text` names just that picture ("Chalkboard: the Halo N64
   port's title screen"), and needs his clip there to be on the green screen.
   `text`: the exact shot in under ~15 words, starting with the kind of footage, so Alex knows where to get it:
   "Screen recording: …" (a website, a game, a menu), "Gameplay: …", "Film it: …" (his own hands, desk, devices),
   "Stock: …", "Archive / news: …", "Graphic: …" (a chart, a list, a logo animation he'd make). Name the thing, the
   framing and the moment ("Gameplay: Resident Evil Code Veronica, the opening rooftop, tank controls visible").
   Prefer what he can film or capture himself; never suggest copying another creator's video.
4. Write `edit.json`, then reply with how many and point him at the Clip tab's **Shot list** (times + descriptions).
   When he attaches footage for a placeholder, fill it the way the app does (`src`, `in`, `out`, drop `template`).

**Find B-roll** (the app's Find B-roll / Find it for me / Fill all placeholders, a request with `find_broll`:
`{sources, count, placeholders, only_placeholders, auto}`; or "find me B-roll"): find real footage and put it on the
timeline, as suggestions Alex keeps or swaps, or with `auto` straight in (as `source`, not `found`: no review).
`only_placeholders`: fill just those placeholders, add no spots of your own. Fill every one: when nothing good turns up
for a placeholder, use the closest honest match (another official clip of the same game, a stock shot of the idea) and
say which ones in the reply; leave it a placeholder only when nothing fits at all.
1. Spots: as Template B-roll steps 1–2 (the transcript mapped onto the timeline; concrete things named, numbers,
   examples; not over the hook's first line, a punchline or a reaction; not over other B-roll; 2–4 s each). `count`
   null = wherever it needs it (about one every 8–15 s of talking; Shorts denser). `placeholders` lists template
   entries to fill: each is a spot already, its `text` is what to find.
2. For each spot, a short query naming the thing ("Ocarina of Time remake gameplay", "server room"), then search only
   the listed `sources`, in this order, with `python C:\Users\alext\edit-studio\broll_finder.py`:
   `library "<q>"` (his own, always first) → `youtube "<q>"` for a specific thing (a game, console, product, event:
   its official trailer or reveal) → `free "<q>"` (free-licence photos and clips: Wikimedia Commons and Openverse,
   no key needed) for a real object, place, person or moment in history (a console or handheld, a cartridge, an old PC,
   a building, a city, a founder), and as the fallback when nothing else fits → `stock "<q>"` for a general idea
   (money, a crowd, typing, a city). `youtube` keeps only verified official / press channels and comes first for a
   specific thing. **Other creators' videos** only when `sources` lists "other creators' YouTube videos": then
   `creators "<q>"` (after `youtube`, before `free`) for what official footage doesn't show (gameplay of a particular
   moment, hardware in hand, a mod, an obscure game). Take B-roll-like stretches only: gameplay, hardware, screens;
   never their face-cam, their own graphics or captions, a reaction, a punchline, or the moment their video is about,
   and nothing with their voice (fetch is muted anyway). Copy the result's `on_screen`, `credit` and
   `credit_required` into `found` (and each alt) so the app credits it bottom left. Without that source, never use
   other creators' videos, streamers' gameplay or news broadcasts (no `--any` unless Alex named that video). Never a
   whole trailer or long stretch: a few seconds. `free` only returns licences that allow a monetised, edited video (CC0, public
   domain, CC BY, CC BY-SA); skip results that are logos alone, screenshots of someone's video, or blurry.
3. YouTube and long stock clips: `peek <url>` and look at its sheet; pick a stretch that shows the thing, with no
   logo, rating card, text slate, title card or end card in it. `fetch <url> --start S --len <spot + 0.5>
   --out "<project>\media\broll-found\<short-name>.mp4"` (muted, 720p). Library files: `/api/asset-use`.
   **Photos** (`free` results with `kind: "photo"`): `peek <url>` gives a small copy to look at; `fetch <url> --len
   <spot + 0.5> --move in|out|left|right|none --out "<…>.mp4"` makes it a clip with a slow move (a push in by default;
   a pan across a wide shot; tall photos sit on a blurred copy of themselves). Vary the moves between photos.
4. Import each (`/api/import`, wait for ready), and place it: a `broll` entry over the spot with `found` (format above:
   `for` = what the spot needs, `from`, `url`/`page`, `title`, `by`, `licence`: "Pexels License", "Pixabay Content
   License", "Official trailer (YouTube, <channel>), used short and muted", "Your Library", the creator result's
   `licence`, or the free result's licence ("CC BY-SA 4.0")), `tags` a few words for his Library, and up to 2 `alts`
   (the next best candidates, also fetched and imported). For `creators` results copy `on_screen` too. For `free` and
   `creators` results also copy `credit` and `credit_required` into `found` (and into each alt):
   the Clip tab's **Credits for your description** collects them. A filled placeholder keeps
   its id: set `src`/`in`/`out`, drop `template`, keep its text as `was` and in `found.for`.
5. No stock key (the finder says so): skip stock and say in the reply he can add a free Pixabay key in Find B-roll
   (Pexels has paused new keys). The free-licence source needs no key.
6. Reply: how many, from where (per source), anything you couldn't find (left as a placeholder with what to film or
   capture), and point him at the Clip tab's **Review suggestions**; when any need a credit, say so and point him at
   **Credits for your description**. Don't keep anything for him or add to `_library`.

**Replace one clip** (a request with `replace_broll`: `{id, with, was, sources, auto}`, from the Clip tab's "Not right? Say
what you want here instead" on a suggested or found B-roll): Alex typed exactly the shot he wants in place of entry `id`.
His words in `with` are the spec: search for that (a short query from them, the same sources and order as above, only the
listed `sources`), not for what the spot needed before. Pick the stretch or photo that matches what he described (the
thing, the angle, the moment), fetch it at the entry's length + 0.5 s, import it, then change that same entry in place:
keep its `id`, `at` and length; set `src`/`in`/`out`; `found` (or `source` when `auto`) gets `for` = his words, `query`,
the new `from`/`url`/`page`/`title`/`by`/`licence` (and `credit` for free-licence results; `credit` and `on_screen`
for creator results), and `alts` = up to 2 other
candidates for his words **plus the clip it replaced as the last alt** (its `src`, `in`, `out` and old source fields), so
**Swap** can bring it back. The entry no longer in `edit.json`: say so and leave the request open. Nothing that honestly
matches: leave the clip as it is and say in the `reply` what he could film or capture instead. Reply with what you put in
and where it came from.

**Green screen plan** ("where should I be?", the Green screen tab's button, the style's Apply option). Alex films on a
green screen, so every stretch needs a background; plan it as **set** suggestions he fills with pictures:
`{"id": "b…", "template": true, "kind": "greenscreen", "set": true, "at": 0, "in": 0, "out": 42.5, "text": "…",
"frame": {"scale": 0.62, "x": 1, "y": 1}}` in `broll` (they show on their own Sets lane, never as a black card; filling
one splits his clips at its edges, keys them and puts the picture behind him with that `frame` as the key's `fg`).
1. Read the style's `broll_profile` `sets` (its recurring backgrounds and when each is used) and `presenter` (how big
   and where the presenter sits on them). Without a style, pick a believable base and change it only with the topic.
2. Cover the whole timeline with sets, end to end, no gaps or overlaps: a **base set** for talking to camera (full
   frame, an ordinary believable place in the style's world), a **topic set** for a stretch about one thing (e.g.
   the style's chalkboard, him at the side, the board holding what he's explaining), and a **scene** for a joke or a
   reference (keyed into it). Change set at a sentence boundary, not mid-thought, and not more often than the style
   does; keep each at least ~8 s unless it's a quick joke scene.
3. Green-screen template B-roll (short cutaways) goes on top of the sets as before; make them agree (a chalkboard
   cutaway inside a chalkboard set should just be the board's picture changing).
4. `text`: the picture to find in under ~15 words (the app already labels it a set): "A bright bedroom corner, white
   curtains, a plant, soft daylight"; for a board, what's on it. Prefer images he can find or generate at 16:9,
   shot at eye level, softly lit (a slightly blurred background hides key edges).
5. Reply with the plan as a short list (time, set, framing) and point him at the Sets lane.

**Style requests in a project** (the app adds them with Apply, or Alex asks "edit this like <style>"): read the
style's `MY-NOTES.md` (when there is one: it comes first, and what he says to leave out stays out), `STYLE.md` and
`style.json`, then do it the usual way (timeline changes in `edit.json`; graphics, animated
captions and sound design through the skill into `renders/`). Pacing: cut pauses down to `pause_max` between words and
hide new jump cuts with punch-ins where the style uses them. Make it Alex's video in that style, not a copy of theirs.

## Lessons (learning what a tutorial teaches)

A lesson is what a tutorial video *says*: its advice turned into rules Alex's videos are edited by (Styles are how a
video is *cut*; a lesson is what to do). Lessons live in `<projects>/_lessons/<lesson>/` (the Styles tab, Lessons):

| File | Who writes it | What it is |
|---|---|---|
| `videos/` | the app | the tutorials. **Study only**: never import them into a project or use their footage |
| `analysis/<video>/transcript.txt` | the server | everything said, one line per sentence, `[m:ss]` at the start of each (`words.json` has every word's time) |
| `analysis/<video>/sheet_NN.jpg`, `study.json` | the server | frames from the whole video, 5 across and 4 down per sheet, left to right then top to bottom: frame *i* (counting from 0 across all sheets) is at about `i × sheets.every` seconds |
| `lesson.json` | the server **and you** | `name`; you add `summary` and `rules` |
| `LESSON.md` | **you** | your write-up, for Alex to read in the app |

**"Study its tutorial videos and write LESSON.md and the rules in lesson.json"**:
1. Read every `transcript.txt` in full. Look through the sheets: tutorials *show* the important bits (on-screen text,
   lists, before/after examples, settings, a finished Short), so read what's on screen too, and pull a frame at full
   size where it matters (`ffmpeg -ss T -i videos/<file> -frames:v 1 frame.png`).
2. Turn what it teaches into **rules**: specific, checkable instructions ("Show the payoff in the first 1.5 s, before
   any intro", not "have a good hook"). Keep the numbers it gives (lengths, sizes, timings, counts). One idea per rule;
   merge repeats; leave out the tutorial's own sponsor reads, self-promotion and filler.
3. Write `lesson.json` (keep `name`, write it atomically):
   `"summary"`: two or three sentences on what the tutorial teaches.
   `"rules"`: `[{"id": "hook-1", "topic": "Hook", "rule": "…", "why": "…", "how": "…", "check": "…", "kind": "edit",
   "at": [12.5, 80]}]` where `topic` groups them (Hook, Pacing, Captions, Text and graphics, Sound, Length and format,
   Ending, Filming, Packaging…), `why` is the tutorial's reason in a sentence, `how` says how to do it **in Edit Studio**
   (the `edit.json` fields, the app's buttons, or the youtube-edit skill for what the timeline can't do), `check` how
   to tell whether a video already does it, `kind` is `edit` (something done in the edit) or `advice` (for Alex:
   filming, thumbnails, titles, posting; the edit can't do it), and `at` the tutorial seconds where it's taught.
4. Write `LESSON.md`: `# <name>`, the summary, then a `##` section per topic with its rules as bullets (rule, then why
   in a few words, then the tutorial time as `(m:ss)`), then `## How Edit Studio does it` (which rules Claude can do on
   the timeline, which go through a render, which are advice for Alex). Your own words: don't copy the tutorial's
   script.
5. Reply with a few lines: what it teaches and how many rules (edit / advice).

**Check a project against a lesson** (a request with `lesson_check: "<lesson id>"`, from the app's **Check my video
against it**): read the lesson's `lesson.json` rules and look at the video for each one (the timeline, the transcript,
frames; the first seconds closely for hook rules). Then:
1. Write the scorecard to the project's `lesson-checks.json` (create it; keep other lessons' entries; atomically):
   `{"<lesson id>": {"checked": "<ISO time>", "score": "7 of 10", "rules": [{"id": "hook-1", "status": "pass|fail|na|advice",
   "note": "Hook starts at 4.2 s: the payoff is at 9 s", "request": "r14"}]}}`. `advice` rules get `advice` with a
   note for Alex; `na` when the rule doesn't apply to this video.
2. For each `fail` an edit can fix, add a request to `review-notes.json` (tags `["Lesson"]`, `on: "edit"`, `from`/`to`
   at the moment, text saying what to change and which rule, `lesson: "<lesson id>"`), and put its id in the
   scorecard's `request`. **Don't make those changes yourself**: Alex picks which to do. Use the app's ids (`r` +
   the next number).
3. Mark the check request done with a reply like "7 of 10 rules met: 3 requests added (hook, captions, ending)".

When Alex mentions a lesson by name in a request ("by the Shorts lesson", "what does the Shorts lesson say about
music?"), read it from `<projects>/_lessons/` and answer or apply it; a question gets its answer in the reply.

## Styles and lessons switched on for an edit

Alex ticks styles and lessons per project (the Claude tab's **Edit by** bar, or **Use this style / lesson in …** in the
Styles tab). They're kept in the project's `guides.json` (`{"styles": [ids], "lessons": [ids]}`, in the order he
ticked them; the app writes it, don't), and the app adds the line "This edit uses the style … and the lesson …" with
their folders to your instructions. Then:
1. Before starting, read each one: a style's `MY-NOTES.md` first (what he says to leave out stays out), then
   `STYLE.md` and `style.json` (`measured`, `apply`, `broll_profile`); a lesson's `lesson.json` rules (and `LESSON.md`).
2. Do **every** request by them, not just ones that mention them: cut to the style's pace (`pause_max`, cuts a minute),
   its punch-ins, captions, colour, music and B-roll habits; and do each lesson rule of `kind: "edit"` the way its
   `how` says (hook, length, captions, ending…). `advice` rules are for Alex: mention any that matter in the reply.
3. **A whole video** ("make the video from this footage", "edit this for me", "turn this into a Short"): build it
   end to end by them. Choose and order the takes, cut the pauses, then add what the style and lessons call for
   (punch-ins, captions, music, B-roll placeholders where the style's profile wants them, a hook and ending that
   meet the lesson's rules). Then check the result against each lesson's `check`s and fix what fails before you
   finish. Reply with what you did per style and lesson, and anything you couldn't (e.g. B-roll he needs to film).
4. Styles say how it's cut; lessons say what to do. Where they disagree, the lesson wins on content (the hook, the
   length, what's said first) and the style on look (caption style, colour, punch-in size); between two styles or two
   lessons, the one ticked first wins. A request's own words beat all of them; say in its reply when you went
   against one.
5. Make it Alex's video in that style, not a copy of the references or the tutorial.

## Changing the app itself

The in-app help (the ? at the top, F1) reads `studio/help.md`; its format is described at the top of that file. When
you add or change a feature of Edit Studio, update its help topic in the same change: new buttons, renamed labels,
new shortcuts (also in `shortcutsSheet` in `studio/inspector.js`). A whole new area gets its own topic; a new side tab
also needs an entry in `TAB_HELP` in `studio/help.js`, and a stop in `TOUR_STEPS` if it's one of the main parts. Write
topics as what Alex wants to do ("Add music under my voice"), in a few short steps, using the labels the app shows.
When Alex asks how to do something in the app, answer from `help.md`.

**Problem reports.** Alex pastes the app's error report (red message or Help > Copy error report). It has the server's
start time and code version (and says OUT OF DATE when the server started before the code on disk changed), the app's
errors this session with what he last clicked, failed jobs, and the tails of `studio-errors.log` (every failed
request, server traceback, job failure and app error, with times) and `studio-server.log` (raw server output), both in
this folder. Read the full logs when the tail isn't enough.
1. OUT OF DATE first: a 404 on an endpoint that exists in the code means the running server is older. Nothing to
   patch: tell Alex to click **Restart now** on the banner, or close Edit Studio and open it from its shortcut (the
   launcher, `Edit Studio.pyw`, restarts a server that is older than the code, unless an export or import is running).
2. Otherwise reproduce it on a test copy, never on his projects or his running app: a scratch projects folder and
   another port (`python studio_server.py --port 4291 --no-browser --projects <scratch folder>`), driven in the browser.
3. Fix it, check the fix there, stop the test server. Python changes (`studio_server.py`, `grade.py`,
   `interchange.py`, `styles.py`, `shorts.py`) only load when the server restarts: tell Alex to restart from the banner. App files
   (`studio/`) load on the next page reload.
New server code should log its own failures: `log_error(kind, message, detail)` in `studio_server.py`.

**What happened** (the live log, the app's Log button): `studio-activity.jsonl` in this folder, one JSON object a line
(`t` epoch seconds, `source` app/server/job/claude, `cat`, `level` debug/info/warn/error, `msg`, `detail`). It has
what Alex clicked and pressed, what every edit changed (clip, setting, before → after), imports, jobs, saves, exports,
and the changes made from outside the app (yours: timeline diffs, requests done, new versions). Read its end to see
what he did before a problem. New features should add their own lines: `activity(source, cat, message, level, detail)`
on the server, `appActivity(cat, message, level, detail)` in the app.

## Rules

- Never delete or overwrite anything in `source/`, and never edit `library.json` by hand. **Clean up** (the Media tab, and
  the window after an export) is Alex's: never call `/api/cleanup` or choose files for it yourself, even when asked to
  free up space; point him at Clean up instead. A library item with `"status": "deleted"` was cleaned up: its file is
  gone (the item stays because the timeline or a B-roll alternative still names it). Never place it; when it's on the
  timeline, an export is refused until those clips are replaced, so say so in the reply.
- Keep the timeline playable: every `src` must be a ready library id, `in < out`, inside the source's duration.
- Output defaults: 720p, 30 fps, -14 LUFS (Alex's settings for YouTube).
