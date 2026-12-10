import sys, time, subprocess, os, glob
# Make the pip-installed NVIDIA DLLs (cuBLAS, cuDNN) visible to CTranslate2 on Windows.
for d in glob.glob(os.path.join(sys.prefix, "Lib", "site-packages", "nvidia", "*", "bin")):
    os.add_dll_directory(d)
    os.environ["PATH"] = d + os.pathsep + os.environ["PATH"]
import numpy as np
from pathlib import Path
from faster_whisper import WhisperModel

src = Path(sys.argv[1])
out_dir = Path(sys.argv[2])
model_name = sys.argv[3] if len(sys.argv) > 3 else "turbo"
raw = subprocess.run(["ffmpeg","-nostdin","-v","error","-i",str(src),"-f","s16le","-ac","1","-ar","16000","-"],capture_output=True,check=True).stdout
audio = np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0

def load():
    try:
        m = WhisperModel(model_name, device="cuda", compute_type="float16")
        # force a CUDA op so missing cuBLAS/cuDNN shows up now
        list(m.transcribe(audio[:16000*5], language="en")[0])
        print("device: cuda", flush=True)
        return m
    except Exception as e:
        print(f"cuda unavailable ({e}); using cpu", flush=True)
        return WhisperModel(model_name, device="cpu", compute_type="int8")

def ts(t, sep=","):
    h, r = divmod(t, 3600); m, s = divmod(r, 60)
    return f"{int(h):02}:{int(m):02}:{int(s):02}{sep}{int((s % 1) * 1000):03}"

t0 = time.time()
model = load()
segments, info = model.transcribe(audio, language="en", vad_filter=True, beam_size=5,
    initial_prompt="Hello, and welcome back. Today, we're talking about YouTube.")
segs = []
for s in segments:
    segs.append(s)
    print(f"[{ts(s.start)}] {s.text.strip()}", flush=True)

stem = src.stem
(out_dir / f"{stem}.txt").write_text(" ".join(s.text.strip() for s in segs) + "\n", encoding="utf-8")
(out_dir / f"{stem}.timestamped.txt").write_text(
    "\n".join(f"[{ts(s.start)[:8]}] {s.text.strip()}" for s in segs) + "\n", encoding="utf-8")
(out_dir / f"{stem}.srt").write_text(
    "\n".join(f"{i}\n{ts(s.start)} --> {ts(s.end)}\n{s.text.strip()}\n" for i, s in enumerate(segs, 1)),
    encoding="utf-8")
print(f"done: {len(segs)} segments, audio {info.duration:.0f}s, took {time.time() - t0:.0f}s")
