# Notices

## FilmCraft

Parts of Edit Studio are ported from FilmCraft (https://github.com/storytold/filmcraft):

- `grade.py` and the grade shader in `studio/key.js`: the Lumetri Color maths (white balance, exposure, whites and
  blacks, highlights and shadows, contrast, faded film, split toning, saturation and vibrance, the eight creative
  looks, the colour wheels, the vignette) and the built-in look presets, from `crates/render/src/effects.rs` and
  `crates/render/src/lumetri_presets.rs`.
- The music auto-ducking in `studio/app.js` and `studio_server.py`, from `crates/audio-dsp/src/ducking.rs`.
- The transition list (the subset ffmpeg xfade renders).
- `interchange.py`: the Final Cut Pro 7 XML structure (sequence, tracks, clip items, transitions, Time Remap, Audio
  Levels, Basic Motion, markers), following `crates/interchange/src/fcp7.rs`.

FilmCraft is Copyright (c) 2026 ArtCraft Team and the FilmCraft contributors, licensed under the MIT License or the
Apache License, Version 2.0, at your option. The MIT License text:

```
MIT License

Copyright (c) 2026 ArtCraft Team and the FilmCraft contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

No FilmCraft names, logos, icons, fonts or other assets are used.
