# Double-click to start YT Extractor (no console window) and open it in your browser.
# If it's already running, this just opens the page. Stop it with "Stop server" at the bottom of the page.
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server  # noqa: E402

sys.argv = [sys.argv[0]]
server.main()
