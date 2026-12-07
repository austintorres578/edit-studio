# Edit Studio

A local video editor for Windows, with Ask Claude for the edits you'd rather describe than do by hand.

## Install

1. Under **Releases** (on the right of this page), open the latest release and download **EditStudio.zip**.
2. Right-click the zip and choose **Extract All**, then double-click **Install.bat** in the extracted folder.
3. Type `y` and press Enter. It downloads Python, ffmpeg and the packages it needs (about 1 GB).

The README inside the zip has the details.

## Updating

Edit Studio checks this repo's Releases when it opens and every few hours. When there's a newer version, a banner
offers **Update now**: it downloads the new release, swaps in the new files (projects and settings aren't touched)
and restarts. Help (`?`) has **Check for updates** and **Undo last update** at the bottom. The development copy (this
git checkout) never updates itself: it updates through git.

## Publishing a new version

In the app (on this checkout only, signed in to GitHub as the repo owner), click the **Not published: N changes**
note at the top, type a line about what changed and click **Publish update**. The same panel can **Put back the
published version** (sets your changes aside) and **Go back to an older version for everyone** (republishes an older
release as the newest one: `make_release.ps1 -FromTag vX`).

Or double-click **Publish Release.bat** and type a line about what changed. Either way it:

1. commits your changes and pushes them here,
2. builds `release\EditStudio.zip` (the installer, the app and the Claude skills; never `~\.edit-studio`, which holds
   your stock-footage keys),
3. creates a release named by date (`v2026.12.07`, then `v2026.12.07-2` for a second one that day) with the zip
   attached. Everyone's Edit Studio sees it within a few hours (or at once with **Check for updates**).

To only build the zip without publishing: `powershell -File release\make_release.ps1 -NoUpload`.

## What's where

| | |
|---|---|
| `studio_server.py`, `studio/` | the app (Python server on port 4290 + the web UI) |
| `studio_cli.py`, `studio_merge.py` | the commands Claude uses to edit, and the merge that lets you edit while it works |
| `studio_update.py` | Update now: checks Releases, installs the new zip, keeps the old files for Undo |
| `CLAUDE.md` | instructions for Claude when it works on a project |
| `release/` | the installer kit and the release script |
| `usb-kit/` | the older USB-drive kit maker (copies Python and ffmpeg too, for offline installs) |
| `yt-extractor/` | a separate small YouTube download tool |
