# Edit Studio

A local video editor for Windows, with Ask Claude for the edits you'd rather describe than do by hand.

## Install

1. Right-click **EditStudio.zip** and choose **Extract All** (don't run it from inside the zip).
2. Open the extracted folder and double-click **Install.bat**.
   If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**.
3. Type `y` and press Enter.

It needs internet: it downloads Python, ffmpeg and the Python packages Edit Studio uses (about 1 GB), so give it a
while. If Windows asks for permission while those install, click Yes.

At the end it checks that everything starts: every line should say **OK**. If one says FAIL, run `Install.bat` again;
it only fills in what's missing and never deletes anything.

Python comes straight from python.org (no Microsoft Store, winget or admin rights needed). If it still won't install,
send `install-log.txt` (it's next to `Install.bat`) to whoever gave you the kit: it has everything the window showed.

Then open **Edit Studio** from the desktop or the Start menu. Your projects go in `Videos\Edit Studio Projects`.

## Updating

Edit Studio updates itself: when a new version is out, a banner at the top offers **Update now**, and it restarts
on its own when it's done. Your projects aren't touched. Help (`?`) has **Check for updates** and **Undo last update**
at the bottom.

You can also download the newer EditStudio.zip and run its Install.bat again: it updates the app and keeps your
projects.

## Ask Claude

Ask Claude and the video skills use Claude Code with your own Claude account. The installer offers to install it;
afterwards open a terminal, type `claude` and sign in.
