# Edit Studio help

<!-- The app's Help panel reads this file. Each topic starts with "## id | Title", then optional lines:
     tab: the side tab "Show me" opens   show: a CSS selector "Show me" highlights   keywords: extra search words
     Body: paragraphs, "- " bullets, "1. " steps, **bold**, `keys`, and [[topic-id]] links to other topics.
     When a feature is added or changed, update its topic here in the same change (see CLAUDE.md). -->

## start | Start, switch or close a project
show: #projectName
keywords: new, open, project, folder, switch, close, exit, quit, leave

A project is one video you're editing: its footage, its timeline and its versions, in one folder.

1. Click the project name at the top left to see all your projects.
2. Type a name and click **New project**, or click a project to open it.
3. Or just drop a video anywhere in the window: if no project is open, one starts named after the file.

Everything saves as you go, so there's nothing to save before switching.

- **Close project** (in that same list) closes the one you have open: the app waits on the project list, and starts there next time.
- Closing the Edit Studio window ends the session; next time it reopens the last project you had open (unless you closed it).

Projects live in Videos\Edit Studio Projects.

## import | Import video, music and images
tab: media
show: #importBtn
keywords: add, drop, files, footage, upload, media, bin, cancel, stop, stuck, waiting

1. Drop files anywhere in the window, or click **+ Import** in the Media tab.
2. Each file gets a smooth-playback copy and, for videos, a transcript. You can keep working while that runs. One job runs at a time; new imports go ahead of transcripts, and a card that's waiting says what it's waiting for.
3. When it's ready, use the buttons on its card:
- **+ Timeline** puts a video at the end of the timeline.
- **Insert here** puts it at the playhead (splitting the clip there).
- **B-roll here** lays it over the picture from the playhead, see [[broll]].
- **Music here** mixes a song under, see [[music]].

The first video you drop into an empty project goes straight onto the timeline.

**Cancel an import**: click **Cancel** on its card in the Media tab, while it's uploading, waiting or being prepared.
It's taken out of the project; the file on your PC is not touched. A file that failed to prepare has **Remove** instead.

## library | Your library: sound effects, music, B-roll and reactions for every video
tab: assets
show: #tab-assets
keywords: library, assets, sound effects, sfx, whoosh, music, b-roll, reaction, meme, image, graphics, logo, reuse, every project, stock

The **Library** tab keeps what you use again and again, so you add it once and use it in any project.

1. Open the **Library** tab and click **+ Add to library**, or drop files on the tab. Each file goes into a category (**Sound effects**, **Music**, **B-roll**, **Reactions**, **Graphics**, **Other**): click a category first to add straight into it, otherwise it's guessed from the file (short sounds are sound effects, pictures are reactions, and so on).
2. Find one with the search box (names and tags) or the category buttons. Click its picture or **Preview** to hear or see it.
3. Put the playhead where it goes and click:
- **Sound here**: a sound effect at the playhead, at full level with no fade. It goes on the **Sounds** lane under Music: drag it to move it, and change its level like music.
- **Music here**: music from the playhead, mixed under your voice.
- **B-roll here**: a picture or video over the picture from the playhead.
- **To Media**: just copies it into this project's Media.

**Edit** on a file adds tags ("whoosh, transition"), moves it to another category, shows it in its folder, or removes it from the library (it goes to `_library\.removed`, and projects that used it keep their copy).

The library is the `_library` folder next to your projects (**Open folder**). Every folder in it is a category, so you can also make your own categories and copy files in with Explorer. Claude can use your library too when you ask for sound effects or B-roll.

## cut | Cut, trim and reorder
show: #timeline
keywords: split, trim, delete, move, reorder, drag, edit, ripple, gap, undo

- **Split**: put the playhead where you want the cut and press `S` (or **✂ Split**).
- **Delete**: click a clip and press `Delete`. The gap closes by itself.
- **Trim**: drag a clip's left or right edge. Or put the playhead on a frame and press `Q` to cut the clip's start to it, `W` to cut its end.
- **Reorder**: drag a clip left or right.
- **Undo** anything with `Ctrl+Z`, redo with `Ctrl+Shift+Z`.

To cut out words or pauses quickly, use the transcript: [[transcript]]. Or ask Claude to do the tightening: [[claude]].

Tiny clips hard to click? Zoom in on the timeline: [[timeline-zoom]].

Right-click anything on the timeline for a quick menu of what you can do to it: [[quick-menu]].

## quick-menu | Right-click for a quick menu
show: #lanes
keywords: right click, right-click, context menu, menu, quick, shortcut, options, replace audio, re-record, mute, speed, delete, keep, swap

Right-click any block on the timeline to get its common actions without going to the Clip tab:

- **A clip**: **🎙 Re-record the voice…** (or **Compare voices…** and **Back to the original voice** once you have a take), **Mute**, **Clean up voice**, **Match loudness**, **Split here**, speed, **Cross dissolve into it**, **Punch in**, **Green screen…**, **Copy grade** / **Paste grade**, **Ask Claude about this clip…** and **Delete**.
- **B-roll**: a placeholder gets **Find it for me…** and **Fill from Media…**; a clip Claude found gets **Keep**, **Swap** and **Replace with something else…**.
- **Music and sound effects**: **Auto-duck under speech** and the volume.
- **Text**: **Edit the text** and the style.
- **A request** on the Requests lane: **Open in Ask Claude**, **Mark done**, **Delete…**.
- **Empty space** on any lane: add text, a B-roll placeholder or a marker at that moment, split the clip there, or ask Claude about it.

A ✓ means it's on: pick it again to turn it off. Use `↑` / `↓` and `Enter` to choose with the keyboard, `Esc` to close. Everything can be undone with `Ctrl+Z`.

## timeline-zoom | Zoom into the timeline (grab tiny clips)
show: .zoom-box
keywords: zoom, zoom in, zoom out, magnify, closer, bigger, small clip, tiny clip, short clip, hard to click, fit, scroll, pinch, frame

Zoom in to see short clips and cut on the exact frame. Use the **Zoom** controls at the right of the timeline bar:

1. Click a clip and press `Z` (or **⤢ Clip**): it fills the middle of the timeline. With nothing selected, `Z` zooms to the 10 s around the playhead.
2. Or drag the **Zoom** slider, click **−** / **+**, or press `−` / `+`. Hold `Ctrl` and scroll over the timeline (or pinch on a trackpad) to zoom in where the mouse is.
3. Scroll over the timeline to move left and right while you're zoomed in.
4. **Fit** (or `Shift+Z`) shows the whole video again.

Zoomed all the way in, one frame is about as wide as your fingertip. Zoomed out, a very short clip is still drawn as a thin bright sliver you can click: click it to select it, then press `Z` to zoom in on it and trim it.

## transcript | Find moments with the transcript
tab: transcript
show: .tabs button[data-tab=transcript]
keywords: words, text, search, pauses, jump, speech, find

Every imported video is transcribed automatically. The Transcript tab shows the words of the clips on your timeline,
in timeline order, and highlights the word being spoken.

- Click a word to jump to it.
- To cut a sentence out: click its first word, press `S`, click just after its last word, press `S`, then click the piece and press `Delete`.
- For lots of pauses or retakes, ask Claude: "tighten the pauses" or "remove the retakes" ([[claude]]). It cuts between words, never mid-word.

## cliptab | Change a clip (the Clip tab)
tab: clip
show: .tabs button[data-tab=clip]
keywords: inspector, selected, settings, properties

Click anything on the timeline (a clip, a piece of B-roll, music or text) and the Clip tab shows what you can change:

- **Speed**: slow motion to 4× fast.
- **Sound**: volume, mute, clean up voice, match loudness. See [[sound]].
- **Fades** and **Into this clip** (transitions, J and L cuts). See [[transitions]].
- **Zoom**: punch-ins and slow pushes. See [[zoom]].
- **Colour grade**. See [[colour]].
- For text: the words, style, colour and how long it stays.

With nothing selected, it offers text, captions and markers for the whole video.

## broll | Add B-roll over the picture
tab: media
show: #tab-media
keywords: cutaway, overlay, image, picture in picture, cover, broll

B-roll covers the picture while your voice keeps playing.

1. Import the clip or image ([[import]]).
2. Put the playhead where it should start.
3. Click **B-roll here** on its card in the Media tab.
4. On the B-roll lane, drag it to move it or drag its edges to change how long it shows.

## placeholders | B-roll placeholders (template B-roll)
tab: clip
show: .tabs button[data-tab=clip]
keywords: template, placeholder, broll, b-roll, source, shot list, find footage, suggest, black screen, todo

Placeholders mark where B-roll should go before you have it: a black card with the shot written on it.

- **Let Claude suggest them**: in the Styles tab tick **Template B-roll for you to source** and Apply (it uses the style's
  rhythm), or ask Claude for "template B-roll". Claude picks the moments and writes exactly what to find or film.
- **Add your own**: with nothing selected, the Clip tab has **+ Placeholder at the playhead**. Type the shot.
- **Shot list**: in the Clip tab, every placeholder with its time, to copy or save as a file.
- **Fill one**: import the footage, click the placeholder on the B-roll lane, then **Fill with this** on the footage in
  Media. It takes the placeholder's place and length.
- **Let Claude fill it**: select the placeholder and click **Find it for me…**. Claude finds a clip and puts it there for
  you to keep or swap (see [[find-broll]]).
- **Let Claude fill them all**: with nothing selected, click **Fill all placeholders for me** in the Clip tab. Every blank
  placeholder gets real footage, put straight in with no review. Select any of them and click **Swap** to try another.

Exports show unfilled placeholders as their black cards; Premiere / Resolve get them as markers.

## music | Add music and duck it under your voice
tab: media
show: #tab-media
keywords: song, soundtrack, bed, background music, duck, ducking, volume, audio

1. Import a song ([[import]]), put the playhead where it should start, click **Music here**.
2. Click the music on the timeline. In the Clip tab set its **Volume** (-18 dB sits well under talking).
3. Tick **Lower the music while someone talks** under Auto-duck: it dips whenever you speak and comes back up in the gaps, so you can run it louder (-12 dB) between lines.

Music fades in and out by itself. Only use music you own or have a licence for.

## sound | Fix the sound
tab: clip
show: .tabs button[data-tab=clip]
keywords: audio, volume, loud, quiet, noise, voice, clean, loudness, lufs, mute, re-record

Select a clip, then in the Clip tab under **Sound**:

- **Volume** up or down (boosts are allowed).
- **Mute this clip**.
- **Clean up voice** takes out rumble and background noise and evens the level (heard on export).
- **Match loudness** sets this clip to a standard level; **Match all clips** does every clip so nothing jumps.

Export keeps the whole video at YouTube's loudness (-14 LUFS, peaks under -1 dB) unless you turn that off. It measures the mix first, so the start of an export spends a moment on the sound.

Fluffed a line, or the sound is bad? Say it again over the same picture: [[revoice]].

## revoice | Re-record my voice on a clip
tab: clip
show: .tabs button[data-tab=clip]
keywords: re-record, rerecord, record, microphone, mic, voice over, voiceover, adr, dub, redo, retake, replace audio, new take, compare, a/b, before and after

Say a clip again over the same picture, then hear both before you choose.

1. Click the clip on the timeline. In the Clip tab under **Voice**, click **🎙 Re-record the voice…** (the first time, let the browser use your microphone).
2. Pick your **Microphone** and say something: the bar should go green when you talk (red is too loud). The clip's words are there to read from.
3. Tick **Play the original as a guide** if you want to hear yourself to match the timing (wear headphones, or the mic picks it up). **Start 2 s before the clip** gives you a run-up.
4. Click **● Record**. After a 3-second count the clip plays: speak along with it. It keeps recording until you press **Stop** (or `Space` / `Esc`), so take as long as you need. The picture plays on over the next clips (their words are in the script too), and at the end of the video it stops there while you keep talking.
5. Now compare: click **▶ Play the clip** (it loops) and switch between **1 · Original** and **2 · New take** while it plays (or press `1` and `2`). The new take starts at the original's loudness; change it with **New take level**. If it sounds early or late against your lips, slide **Line it up**.
6. Click **Use the new take**, **Keep the original** or **Record again**.

**Re-record a whole stretch in one go**: keep recording over the next clips. Every clip you got all the way through gets the take (a clip you stopped partway through keeps its own sound). **Use it on** lets you pick fewer of them.

**Kept talking past the end?** If you were still speaking after the last clip ended, you can tick **Lengthen the clip by … s to fit what you said**. It uses more of that clip's footage, so your take isn't cut off, and everything after it moves along. You can hear it before you choose; it only stays if you click **Use the new take**.

A clip with a new take shows 🎙 on the timeline and its new sound's shape. It keeps in step when you trim, split or move the clip, and the export uses it. Later, the same Voice section has **Compare with the original**, **Record again** and **Back to the original voice** (the take is kept, so you can switch back). `Ctrl+Z` undoes it too.

- Each take is saved in Media as "Voice - … take N.wav", including the ones you didn't keep.
- Premiere / Resolve exports keep the clip's original sound; the takes are there to lay in by hand.

## transitions | Transitions, fades, J and L cuts
tab: clip
show: .tabs button[data-tab=clip]
keywords: dissolve, dip, fade, wipe, slide, black, transition, j-cut, l-cut, crossfade

Select the clip **after** the cut. In the Clip tab:

- **Into this clip** picks the transition: a cross dissolve, a dip to black or white, wipes, slides, a circle, a zoom. **Length** sets how long. `Ctrl+D` dissolves at the nearest cut.
- **Fade in / Fade out** fade the clip from and to black.
- **Sound edit**: a **J-cut** starts this clip's sound early, under the previous picture; an **L-cut** lets the previous sound carry on. Both make talking-head cuts feel smoother.

Keep dissolves and dips for changes of scene or time, not every cut.

## zoom | Punch-ins and slow pushes
tab: clip
show: .tabs button[data-tab=clip]
keywords: zoom, punch in, push, scale, closer, ken burns, jump cut

Select a clip and use **Zoom** in the Clip tab:

- **Punch in**: closer for the whole clip. Great for emphasis, and for hiding a jump cut (alternate punched and normal clips).
- **Slow push in** / **Slow pull out**: the camera creeps closer or eases back over the clip.
- Fine-tune **Start**, **End** and **Focus** (where it zooms towards).

## colour | Colour: looks and grading
tab: clip
show: .tabs button[data-tab=clip]
keywords: color, grade, grading, lut, look, preset, brightness, contrast, saturation, warm, cool, vignette, scopes

Select a clip and scroll to **Colour grade** in the Clip tab.

1. Pick a **Preset** for a quick look, or use the sliders: temperature, tint, exposure, contrast, highlights, shadows, saturation, vibrance, faded film, a vignette.
2. The scopes (waveform and vectorscope) show brightness and colour; skin should sit on the vectorscope's skin line.
3. **Copy grade** / **Paste grade** move a look between clips; **Same on this video's clips** grades every clip from that file.

Keep faces subtle: vibrance before saturation. To borrow another creator's look, see [[styles]].

## text | Titles, lower thirds and captions
tab: clip
show: #textBtn
keywords: title, text, caption, subtitles, lower third, srt, vtt, words, burn in

- **Text**: put the playhead where it should appear and press `T` (or **T+ Text**). Type the words in the Clip tab and pick a style: Title, Lower third (a name on a bar), Caption, Top line.
- **Captions**: with nothing selected, the Clip tab has **Auto captions from the transcript**, a few words at a time, burned into the video. Run it again after editing to remake them.
- **Export captions (.srt)** saves them as a subtitle file to upload to YouTube instead.

For animated or word-by-word captions, ask Claude ([[claude]]).

## presenter | You in the corner (presenter over the video)
keywords: corner, picture in picture, pip, presenter, binko, me in the corner, bottom left, facecam, overlay, keyed

Claude can put you in a corner of the whole video, keyed (no background), over the B-roll and under the text: ask
for it in **Ask Claude** ("add me at the bottom left").

- Each clip on the **Video** lane carries its own piece of you, lined up with that clip's sound, so you stay in sync
  when you trim, split, move or delete clips. A clip you add later has no corner until you ask Claude.
- It plays in the preview and is drawn into **Export** the same way.
- Lower thirds can sit to your right instead of under you (Claude moves them when it adds you).
- It doesn't carry over to Premiere / Resolve (.xml).

## sets | Where should I be? (green screen sets)
tab: key
show: .tabs button[data-tab=key]
keywords: green screen plan, background, set, location, where, scene, chalkboard, size, position, frame, suggest

If you film on a green screen, Claude can plan a background for every part of the video: a base set for talking,
a topic set for a stretch about one thing (say, a chalkboard with you at the side), a scene for a joke.

1. Click **Where should I be? (Ask Claude)** in the Green screen tab (or the Clip tab), or tick **Plan where you are on
   green screen** when you apply a style. Then **Ask Claude**.
2. The plan appears on the **Sets** lane under B-roll: each set says what picture to find and how you sit in it.
3. Fill one: click it, then **Put behind you** on the picture in Media. Your clips are split there, keyed, and you're
   placed in front of it at the planned size and spot.

**You in the frame** in the Green screen tab sets your size and position by hand (Full frame, Left third, Right
third, Small…), so the background can show what you're talking about. **Left ↔ right** and **Top ↕ bottom** go past
0% and 100% so you can sit right against an edge even if you stood off-centre when filming.

## greenscreen | Green screen: put yourself somewhere else
tab: key
show: .tabs button[data-tab=key]
keywords: chroma key, green, background, replace background, keying, location

1. Import a background image or video ([[import]]).
2. Click your green-screen clip on the timeline, open the **Green screen** tab and tick **Remove the green screen**. Auto picks the green and the settings.
3. Choose the background there (or click **Background** on its card in the Media tab).
4. If edges look rough or dark clothes disappear, adjust the sliders and the crop to cut out the walls around the cloth.

Or ask Claude: "put me in a coffee shop".

## claude | Ask Claude to do it
tab: notes
show: #sendBtn
keywords: ai, request, note, claude, automatic, help me, do it for me, prompt, progress, how long, eta, time left, waiting, edit while, merge, both

For anything bigger than a few clicks: tightening, captions, motion graphics, B-roll, sound design.

1. Put the playhead on the moment (or anywhere, for the whole video) and press `N`. Or click a clip on the timeline: the request's start and end fill in with that clip's time, and it's ticked as being about that clip (untick it, or edit the times, if you want something else).
2. Write what should change: "tighten the pauses", "B-roll of a city here", "add animated captions". Attach a file or paste a link if Claude should use it, or show it on the frame with **✎ Edit frame** ([[frame]]).
3. Add as many requests as you like, then click **Ask Claude** at the top. Claude Code starts on them in the background: nothing to copy or paste.

While it works, the top button says **Claude is working…** with about how long is left, and the Claude tab shows how many requests are done (a bar, "2 of 5 requests done · about 4 min left"), which one it's on (click it to jump there) and what it's doing right now, with **Live log** (every step) and **Stop**. Timeline changes appear in the app as Claude makes them (one `Ctrl+Z` puts your version back). Bigger versions appear under [[versions]]; an animation on one clip opens as a preview for you to approve ([[proposal]]). Each request gets a reply when it's done, and a banner says when Claude has finished.

- **On the Requests lane** the one Claude is on pulses, the rest of this run are striped, and ones waiting for the next run are dimmed. In the Claude tab they say **Claude is on it**, **In this run** or **Next run**. Hover one on the lane for the time left. The time is a guess from how long your earlier runs took.
- **Keep editing while Claude works.** Cut, trim, move B-roll, add requests: when Claude saves a change at the same time, the two are merged clip by clip, so neither of you loses anything. If you both changed the same thing on the same clip, the last one to save wins. The top line says **Saved, with Claude's changes merged in** when that happens, and one `Ctrl+Z` takes Claude's change back out.
- Requests you add while Claude works wait for its next run: click **Ask Claude** again and it starts on them when it's done.
- **Continue in Claude** opens that run's conversation in the Claude app, to talk it through or ask for more.
- **Choose which Claude does it**: at the top of the Claude tab, **Model** picks the Claude model (Opus is the default; Sonnet is faster and cheaper; Haiku is fastest, for small jobs) and **Effort** picks how hard it thinks (Low is quickest; High, Extra high and Max think more but take longer and use more of your plan; Default leaves it to Claude Code). It applies from the next time you press **Ask Claude**, in every project, and the run shows which it used. See [[claude-model]].
- The first time, Claude Code may need you to sign in: click **Sign in**, sign in in your browser, and press **Ask Claude** again. **Copy instead** gives you the line to paste into Claude Code yourself, like before.
- Nobody is there to answer Claude's questions, so it makes the sensible choice and says what it chose in the reply. Anything risky it isn't allowed to do on its own; it says so in the reply.

## claude-model | Choose the Claude model and effort
tab: notes
show: #claudePick
keywords: model, opus, sonnet, haiku, fable, effort, thinking, faster, cheaper, smarter, usage, cost, speed, slow

Pick which Claude does your requests, and how hard it thinks, at the top of the **Claude tab**:

1. **Model**: **Opus** (the default) for long, careful edits; **Fable**, Claude Code's newest model family; **Sonnet**, faster and cheaper, good for most requests; **Haiku**, fastest and cheapest, for small, simple requests ("move this title", "lower the music").
2. **Effort**: **Low** for quick, clear jobs; **Medium** in between; **High**, **Extra high** or **Max** for big edits where it should think things through (slower, and they use more of your plan). **Default** leaves it to Claude Code.
3. Press **Ask Claude** as usual.

The choice is remembered for every project and used from the next run on (a run already working keeps what it started with). The Claude tab and the Live log show which model and effort each run used. Style studies use the same choice.

## proposal | Approve an animation Claude made for a clip
tab: notes
keywords: approve, preview, animation, float, slide, effect, replace clip, use it, review, original

When you ask for something on one clip that the timeline can't do (you float in from the side, slide, spin, grow past 100%), Claude makes just that clip and asks you before it goes in.

1. Click the clip, press `N`, say what it should do, and click **Ask Claude**.
2. When Claude finishes, a preview opens and plays the new clip.
3. Click **Use it**: it takes the old clip's place on the timeline (its fades, volume and transition stay). Or click **Ask for changes**: the request opens again, so add what to change and **Ask Claude** again. **Later** closes the preview; **▶ Review** on the request opens it again.

`Ctrl+Z` takes it back straight away, and **Put the original back** on the request swaps the old clip in any time later.

## frame | Show Claude exactly where things go (Edit frame)
tab: notes
show: #frameBtn
keywords: frame, mockup, mock-up, arrow, arrows, direction, motion, path, layer, layers, order, bring forward, send back, front, behind, reference, youtube, link, timestamp, guides, guide lines, snap, align, centre, center, drag, move, resize, shrink, rotate, position, place, layout, picture in picture, pip, where, image, picture, logo, sound, sound effect, attach, text, words, title, label, caption, add text, type

When it's easier to show than to say ("make this smaller, up there, tilted a bit"), draw it on the frame.

1. Put the playhead on the moment and press `N` (or just press `F`).
2. Click **✎ Edit frame** in the Claude tab. The frame at the request's time opens with what's on screen as separate pieces: the clip (or, on a green screen, the background and you), each B-roll and each text.
3. Click a piece, then drag it to move it, drag a corner to resize it (hold `Shift` to stretch it freely) and drag the round handle on top to rotate it (`Shift` snaps to 15°). Arrow keys nudge it; `Delete` or **Remove** marks it to come out.
   While you drag, it snaps to the frame's centre and edges and lines up with the other pieces: a blue line means it's on the frame's centre, a pink line that it's level with an edge or another piece. Hold `Alt` to move it freely.
   **▲** / **▼** beside a piece in the list brings it forward or sends it back (`Ctrl+]` / `Ctrl+[`; add `Shift` to go all the way to the front or back), e.g. to put your logo behind you.
4. **+ Box** marks a spot ("the logo goes here"): type its label beside the frame. **+ Arrow** draws a direction: click it, then drag on the frame from where it starts to where it points ("I slide in from here", "zoom towards this"), and say what it means beside the frame. Drag its ends to change it (`Shift` keeps it straight or at 45°), or drag the arrow to move it.
5. **+ Text** adds your own words: type them beside the frame, pick a style (Title, Lower third, Caption, Top line) and a colour, then drag, resize and turn them where they go. Double-click the text to change the words. Say when and how it shows ("pops in when I say decomp, 2 s") and Claude puts it in with those exact words.
6. **+ Picture** adds your own picture or video (a logo, a screenshot, a clip to use): it lands on the frame, so place and size it where it should go, and say what it's for. **+ Sound** adds a sound effect or music: say when it plays ("a whoosh as I fly in"). You can also drop the files on the frame.
7. **Reference videos**: paste a YouTube (or other video) link, type the part to look at (from `1:02` to `1:08`; a YouTube link's own time is used if you leave it empty) and what to take from it ("how the title pops in"), then **+ Add link**. Claude watches just that part for how it's done.
8. Click **Attach to request**, say what you want in a few words, and click **Add request**.

Claude gets a before and an after picture plus the exact positions, sizes and angles, and the files you added, so it can build what you drew. **Edit** on the attached frame opens it again; **×** takes it off. A dashed outline shows where a piece started, and **Reset** puts it back.

## versions | Versions and going back
tab: renders
show: .tabs button[data-tab=renders]
keywords: render, history, watch, restore, previous, backup, compare, versions, edit version, switch version

- **Versions** lists your exports and the finished versions Claude makes. Click one to watch it (the **Watch** button at the top switches back and forth with your timeline).
- **Edit this** on a version makes it your timeline: one clip of the whole video, exported at its own size (a vertical Short stays vertical). Trim it, add B-roll, sounds or text on top, and make requests on it. Its captions and graphics are part of the picture, so ask Claude to change those: it rebuilds the version and makes a new one, which you can open the same way.
- While you edit a version, the timeline bar says so; **Back to your timeline** returns to the cut the versions were made from (the version's edits stay in history).
- **Timeline history** saves the timeline every couple of minutes while you edit. **Restore** puts one back; your current timeline stays one `Ctrl+Z` away.
- You can leave requests while watching a version too: they point at that version's moment.

## shorts | Turn the best moments into Shorts (Short analyzer)
tab: shorts
show: .tabs button[data-tab=shorts]
keywords: shorts, short, vertical, 9:16, reels, tiktok, clips, highlights, best moments, analyzer, portrait, reframe, unused takes, hook, punch-in, thumbnail, cover, cover frame, revise thumbnail, thumbnail changes, title, description, hashtags, upload

The **Shorts** tab goes through your whole video and plans the best vertical Shorts, then builds them for you. A Short isn't just a stretch cut out of the long video: it can take its hook from later on, add the setup from earlier, use a line from a take you didn't keep, and put your other footage, music and sound effects over it.

1. Open the **Shorts** tab and click **Find Shorts**. Claude reads everything you say: on the timeline, and in the takes and footage you imported but didn't use (and how loud each moment is). For each Short it plans an edit of 15 to 60 seconds: a hook first (it can come from anywhere), the lines that set it up, then the payoff, in whole sentences, cut tight. To steer it, type what to look for first ("the funniest bits", "the big reveal") and pick **How many**.
2. Each suggestion is a card: its score, title, how many pieces and how long, the hook line, why it works, and bars for hook, complete, payoff and energy. A Short made of several pieces lists them in order ("Hook from 4:12", "Payoff from 9:30", "Setup from talk.mp4 1:02" for a take that isn't on your timeline); click one from the timeline to go there. **Over it** says which cutaways, music and sound effects it uses. **What's said** shows the words.
3. **▶ Preview** plays its lines in order: lines from your timeline on the player, lines from unused takes on the card. The cutaways, captions and crop are only in the made Short.
4. **Make this Short** builds it as a 9:16 video (1080 × 1920 or 720 × 1280, 30 fps, -14 LUFS): the pieces back to back with the pauses cut, a punch-in where two cuts of the same shot meet, cutaways from your project over the words that name them, a music bed under it (the one Claude chose, or your timeline's music) and any sound effects, big captions and the hook line on screen for the first seconds (untick **Captions** or **Hook line** to leave them off). The picture is cropped around you (your face, or what moves and stands out); shots where nothing stands out (gameplay, screens) and B-roll sit over a blurred copy so nothing important is cut off. It uses only what's in this project: your clips and takes, its B-roll and imports, its music and sound effects.
5. When it's done, **Watch** plays it. It's also under **Versions**, where **Edit this** makes it your timeline to trim or add to, see [[versions]].
6. **For the upload** on each card has what you paste into YouTube: **Copy title**, and the description Claude wrote with its hashtags (#shorts first), which **Copy description** copies together. A Short found before descriptions existed, or by the quick guess, has **Write a description and hashtags** instead: Claude writes them from what's said in it (a quick guess also gets a proper title).
7. **Thumbnail** on a card finds the best frames inside that Short: it looks at a moment every half second or so, as the Short shows it (cropped to 9:16), and scores each for your face (big, eyes open, smiling), sharpness, colour and how loud that moment is. You get the 4 best, different from each other, each made exactly as it looks in the Short (grade, green screen, cutaways) with the colour lifted a little and the Short's hook in big letters, away from your face. Click a small one to see it bigger, click the big one to open it full size. Type other **Words on it** and click **Change words** (or press Enter) to change them on the same frames in a second; leave it empty for none. **Without words** shows the clean one. **Show in folder** finds the JPG (1080 × 1920) to upload as the Short's thumbnail; they're in `renders/thumbnails/`. Click **Thumbnail** again to look again (it replaces the set, revisions too).
8. **Revise a thumbnail**: pick one, type what should change in **Ask for a change** ("bigger words at the bottom", "red words with a black bar behind them", "zoom in on my face", "circle the phone", "an arrow at the screen", "use the moment where I laugh") and click **Revise** (or press Enter). Claude looks at it and at the other moments of the Short and makes a new version in about half a minute; the one you started from stays. The versions show as **Original**, **Rev 1**, **Rev 2**…: click one to see it (hover for what you asked), and ask for a change on any of them. **Show in folder** finds the one you're looking at. It can change the words, font, colours, size and place of the words, a bar behind them, the zoom, the brightness and colour, arrows and circles, and which moment of the Short the picture is; anything else, it does the nearest thing and says so.

- The bar at the top shows the progress; **Stop** stops finding or making one.
- Without Claude Code (not installed or not signed in) it makes a quick guess instead: single stretches of your timeline picked from the words and loudness, and says so.
- If you change the timeline after finding Shorts, the tab says so: **Find again** to be sure the lines still fit.
- Shorts you made stay listed when you find again, under **Shorts you made earlier**.
- Which Claude does it follows the Claude tab's choice, see [[claude-model]].

## styles | Edit like another creator (Styles)
tab: styles
show: .tabs button[data-tab=styles]
keywords: style, reference, creator, copy, like, inspiration, analyse, pacing, look, notes, describe, what I like, brief, doc

A style learns how someone else edits from their videos, then edits yours the same way.

1. In the **Styles** tab click **+ New style** and name it.
2. Under **What I like about this style**, write in your own words what to take from it and what to leave out ("the big yellow word on the punchline", "quick zooms on reactions", "no meme cutaways"). It saves as you type, to `MY-NOTES.md` in the style's folder (**Open folder**), so you can also edit it in Notepad. Claude reads it first when it studies the style and when it applies it.
3. Drop two or three of their videos on the tab. They're studied, never put in your edit. While one is studying, a window shows how far it's got; click **Stop** on that video to stop it, and **Study again** later to finish it.
4. Read **How it's edited**: cuts a minute, punch-ins, captions, pace, music, colour.
5. Click **Ask Claude to study it** for what numbers can't see (caption look, graphics, sounds). Claude studies it in the background, looking hardest at what you said you like; the style updates when it's done.
6. Tick what you want under **Apply** and click **Apply style**. It's one `Ctrl+Z` to undo; pacing and the rest go to Claude as requests, and each one tells Claude to follow your notes.

To get rid of a style, pick it and click **Delete style**. Its copies of the reference videos, its measurements and
Claude's study go to the Recycle Bin; projects keep what you already applied.

For what a tutorial *says* (rather than how it's edited), use a lesson: [[lessons]].

To have Claude edit *everything* in a project this way (a whole video included), tick the style: [[edit-by]].

## edit-by | Pick the styles and lessons for an edit
tab: notes
show: #guidesBar
keywords: edit by, use, enable, toggle, tick, checkbox, style, lesson, whole video, generate, make the video, auto edit

Each project can use any styles and lessons you've made. Claude then does every request in it by them: one small
change, or a whole video ("make the video from this footage", "turn this into a Short").

1. In the **Claude tab**, find **Edit by** above the request box and click **Choose** (or **Change**).
2. Tick the styles (how it's cut) and lessons (what to do) you want. A lesson shows how many rules it has; anything
   **not studied yet** gives Claude less to go on, so study it first.
3. Ask Claude as usual. To remove one, click the **×** on it.

You can also tick **Use this style in …** or **Use this lesson in …** on a style or lesson in the **Styles** tab;
it's the same setting. Each project keeps its own choice. Where a lesson and a style disagree, the lesson wins on
what to do (the hook, the length) and the style on how it looks (captions, colour); your request's own words beat both.

## lessons | Learn from a tutorial (Lessons)
tab: styles
show: #styMode
keywords: lesson, tutorial, learn, teach, rules, advice, course, how to, youtube shorts, tips, check, score, scorecard, follow

A lesson learns what a tutorial video teaches (for example "how to make good YouTube Shorts") and turns it into rules
Claude edits your videos by. Styles copy how a video is edited; lessons follow what a video says.

1. In the **Styles** tab, switch the toggle at the top to **Lessons** and click **+ New lesson**.
2. Drop the tutorial video on the tab, click **+ Add video**, or **+ Add from a link** and paste a YouTube link (it's downloaded in 720p). It's only studied, never put in your edit.
3. Edit Studio transcribes everything that's said (**Transcript**) and takes frames from the whole video (**Frames**), so on-screen examples count too. **Stop** stops it; **Study again** redoes it.
4. Click **Ask Claude to study it**. Claude reads and watches all of it and writes **What it teaches**: each rule, why it matters, and how Edit Studio does it (hover **How in Edit Studio**). Click a time to watch the tutorial where it says it. Rules marked **Advice for you** are about filming or the idea itself, not the edit.
5. With a project open, tick **Use this lesson in …** (or tick it in the Claude tab's **Edit by** bar) and every request you send is done by its rules. See [[edit-by]].
6. Click **Check my video against it**. Claude goes rule by rule, gives the video a score, and adds a request (tagged Lesson) for each rule it misses. It doesn't change anything yet: delete the requests you don't want, then **Ask Claude to fix all**.
7. Questions about a lesson ("what did it say about hooks?") go in a request like anything else; Claude reads the lesson to answer.

**Delete lesson** sends its tutorial copies, transcripts, frames and rules to the Recycle Bin.

## export | Export for YouTube, Premiere or Resolve
show: #exportBtn
keywords: render, save, mp4, output, upload, youtube, premiere, resolve, xml, finish

1. Click **Export**, pick the size, frame rate and loudness (720p, 30 fps, YouTube loudness are your defaults), and click **Export**.
2. Keep editing while it renders. When it's done, **Watch** it or **Show in folder**. It's also under [[versions]].
3. **Clean up this project?** opens when it's done, so you can free up space: see [[cleanup]].

A long video with lots of clips and B-roll exports in parts by itself (the picture in chunks of about 45 seconds, the sound in one go), so it doesn't run out of memory. You get one finished file as usual.

**For Premiere / Resolve (.xml)** in the same window saves the timeline to finish there; it tells you what doesn't carry over (green screen, text, voice clean-up).

## cleanup | Free up space after exporting (Clean up)
tab: media
show: #cleanupBtn
keywords: delete, remove, space, disk, storage, recycle bin, trash, unused, clean up, cleanup, free up, footage

When an export you started with **Export** finishes, **Clean up this project?** opens. You can also open it any time with **Clean up** at the top of the Media tab, or **Clean up project** on the export banner.

1. Look through the list. **Not on the timeline** (takes, B-roll and music you didn't use) starts ticked. **On the timeline** and **Kept as alternatives** start unticked.
2. Click **▶** to check a file before you let it go. Untick anything you want to keep.
3. Click **Move … to the Recycle Bin**. The button shows how many files and how much space. **Keep everything** closes it without deleting anything.

- Only the project's own copies go, with their preview files and transcripts. The files you imported them from, your Library and your exports are not touched.
- The Recycle Bin only frees the space when you empty it. Tick **Delete for good instead** to free it now (that can't be undone).
- If you delete a file that's on the timeline, its clips show **Media deleted** and the timeline can't be exported again until you put other clips in their place.
- Don't want it after every export? Untick **Show this after every export**. Tick it again in Clean up to turn it back on.

## find-broll | Have Claude find B-roll for me
show: #timeline
keywords: b-roll, broll, footage, find, search, stock, pexels, pixabay, youtube, trailer, cutaway, suggestions, keep, swap, wikimedia, commons, openverse, photo, creative commons, credit, attribution, description, replace, instead, different clip, wrong clip, revision, creator, creators, other people's videos, on-screen credit, bottom left, watermark

1. In the **Clip** tab (with nothing selected), under **B-roll**, click **Find B-roll for me…**. For one placeholder, select it and click **Find it for me…**.
2. Tick where to look: **Your Library**, **Free stock video** (Pexels and Pixabay), **Free-licence photos and clips** (Wikimedia Commons and Openverse), **Official trailers and press footage on YouTube** and **Other creators' YouTube videos**. Choose **How many**, then click **Ask Claude**.
3. Claude picks the spots, finds a clip for each and puts it on the B-roll track. Suggestions have a dashed outline and a **?**.
4. Click **Review suggestions** and go through them. For each one, click **Keep**, **Keep + add to Library** (to reuse it in other videos), **Swap** (to try the next clip it found) or **Remove**. **Keep all** keeps the lot.

**Skip the review**: tick **Put them straight in (no review)** in the window, or click **Fill all placeholders for me** (Clip tab, with nothing selected) to fill every blank placeholder in one go. The clips go in as ordinary B-roll. If one isn't right, select it and click **Swap**.

**Say exactly what you want instead**: none of the swaps right? Under the suggestion (or any clip Claude found), type the shot you want in **Not right? Say what you want here instead** ("a close-up of a purple Game Boy Color, someone pressing A"). Then:
- **Replace with this (Ask Claude)** (or `Ctrl+Enter`) starts Claude on it now, or
- **Add as request** saves it with your other requests for the next time you press **Ask Claude**.

Claude finds that shot and puts it in the same spot, the same length. The clip it replaced stays as a **Swap**, so you can go back to it. Until Claude has done it, the card says what you asked for; **Cancel** takes the request back.

- Free stock needs a free key from pixabay.com/api/docs (Pexels has paused new keys), pasted once in the **Find B-roll** window.
- **Free-licence photos and clips** need no key. They're great for real hardware, places and history (a Game Boy, an old PC, a city). Photos become short clips with a slow zoom or pan. Most need a credit: the clip shows it, and **Credits for your description** (Clip tab, nothing selected) lists them all to paste into your YouTube description.
- **Official trailers** come from publishers' own channels and press channels like IGN and The Game Awards. Each is a few seconds long with the sound removed.
- **Other creators' YouTube videos** (reviews, gameplay channels, anyone else) are searched too while that box is ticked (the window remembers). Each clip is a few seconds, muted, and shows **FOOTAGE: CHANNEL NAME** in the bottom-left corner (pixel font on a burgundy chip with a gold edge) for as long as it's on screen, in the preview and the export. The credit moves with the clip when you drag, trim or swap it. Select the clip to reword the credit or untick **On-screen credit**. They're also listed in **Credits for your description**. A credit is good manners, not permission: the creator can still claim or strike it, so use short bits.
- Each suggestion shows where it came from, with a link to the original.

## markers | Leave notes on the timeline (markers and chapters)
show: #timeline
keywords: marker, note, notes, comment, flag, chapters, bookmark, description, timestamps

Leave yourself notes on the timeline: what to fix, an idea, a B-roll to find.

1. Press `M` to drop a marker at the playhead, or **right-click the ruler** (the strip of times above the tracks) to drop one there.
2. Its note opens: type a **label** (it shows on the timeline) and your **note**, and pick a colour. Press `Esc` or click away when you're done.
3. **Click a marker** to jump there and open its note again. **Drag it** along the ruler to move it. **Delete** in its note removes it.

- A dot on a marker's flag means it has a note. Hover it to read the note.
- The Clip tab (with nothing selected) lists every marker with its note.
- `↑` / `↓` jump between markers and cuts.
- **YouTube chapters** turns the markers into timestamps for the video's description, with the labels as chapter titles.
- Claude reads your markers too, so a request can say "fix the bits I marked".

## problems | Something isn't working
keywords: error, bug, broken, problem, crash, not found, log, report, fix, update, restart

1. Click the red message at the top (or **Copy error report** at the bottom of Help's topic list).
2. Click **Copy**, then paste it to Claude Code with a line about what you were doing.

The report holds the app's errors, the server's log and version numbers, no video or personal files. The full log is
studio-errors.log in the Edit Studio folder (**Show log file**). To watch what happens as you reproduce it, open the
[[log]].

If a banner says Edit Studio was updated while it was open, click **Restart now** (your work is saved), or close
Edit Studio and open it again.

## updates | Updating Edit Studio
keywords: update, new version, upgrade, release, github, check for updates, undo update, version, what's new

When a new version is out, a banner says so with a line about what changed. Click **Update now**: Edit Studio
downloads it, puts it in place and restarts on its own. Your projects, library and settings aren't touched, and
anything you were editing is saved first.

- It checks when it opens and every few hours. To check now, open Help (`?`) and click **Check for updates** at the
  bottom; that line also shows which version you have.
- An update waits until exports and Claude runs have finished.
- If the new version gives you trouble, **Undo last update** (same place) puts the previous one back.
- If the update fails partway, nothing changes; you can **Try again**.

**Publishing (only on the copy Edit Studio is made from).** The note at the top (**Not published: 3 changes** or
**Published v…**) opens **Publish update**: the files your friends don't have yet, the message they'll see and
**Publish update**. It only works with the GitHub sign-in that owns the repo.

- **Write it for me** has Claude read everything that changed and write the message: a short title (the first line,
  shown in the banner) and the details under New, Improved and Fixed (shown under What's new). Edit it as you like
  before publishing; the line under the box shows how the banner will read.

- **Put back the published version** sets your changes aside (nothing is deleted) so you run what everyone runs;
  **Bring my changes back** returns them.
- **Go back to an older version for everyone** publishes an older version again as the newest update. Projects are
  never touched by updates: they're in their own folder, and each keeps its own saved versions.

## log | Watch what's happening (live log)
show: #logBtn
keywords: log, activity, live, history, what happened, debug, watch, progress, claude doing, events

Click **Log** at the top. It opens in its own window: put it beside Edit Studio and it follows along live.

- **App**: what you click and press, and what each edit did to the timeline (which clips, which settings, before and after).
- **Server**: projects opened and closed, imports, saves, exports.
- **Jobs**: background work starting and finishing; what's running now shows at the top with its progress.
- **Claude**: changes Claude Code makes while you watch: the timeline, requests marked done with its reply, new versions.

Click a line marked **▸ details** to see everything about it. **Details** adds routine lines (every request, save,
key press); **Problems only** shows warnings and errors. Filter by typing a word. **Copy** copies what's shown, to
paste to Claude Code. The full history is studio-activity.jsonl in the Edit Studio folder (**Log file**).

## shortcuts | Keyboard shortcuts
show: #keysBtn
keywords: keys, keyboard, hotkeys, shortcuts

Press `?` (or **⌨ Keys** on the timeline) for the full list. The ones you'll use most:

- `Space` play / pause, `J` / `L` back and forward 5 s, `←` / `→` one frame
- `S` split, `Delete` delete, `Q` / `W` trim to the playhead
- `T` text, `M` marker, `N` request for Claude, `F` edit the frame for a request
- `Z` zoom to the selected clip, `Shift+Z` show the whole video, `+` / `−` zoom, `Ctrl` + scroll zoom where the mouse is
- `Ctrl+Z` undo, `F1` this help
- Right-click any block on the timeline for its quick menu ([[quick-menu]])
