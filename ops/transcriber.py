# Local Whisper transcription daemon — the quality layer behind phone voice capture.
# Keeps large-v3-turbo (int8) resident in RAM (~1.5GB) so each capture pays only
# inference, not model load. POST audio bytes (any container ffmpeg/PyAV can read —
# Shortcuts sends m4a) to /transcribe, get plain-text back. Whisper-family models are
# robust to whispered/low-volume speech — the whole reason we're not using iOS dictation.
#
# Listens on 127.0.0.1 only; the note-agent server is the public face.

import json
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from faster_whisper import WhisperModel

PORT = 9321
MODEL = "large-v3-turbo"

print(f"[transcriber] loading {MODEL} (int8)…", flush=True)
model = WhisperModel(MODEL, device="cpu", compute_type="int8")
print("[transcriber] model resident", flush=True)


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/transcribe":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 50 * 1024 * 1024:
            self.send_error(400, "bad length")
            return
        audio = self.rfile.read(length)
        try:
            with tempfile.NamedTemporaryFile(suffix=".audio") as f:
                f.write(audio)
                f.flush()
                segments, info = model.transcribe(
                    f.name,
                    language="en",
                    vad_filter=True,  # trims leading/trailing silence from tap-early recordings
                    beam_size=5,
                )
                text = " ".join(s.text.strip() for s in segments).strip()
            body = json.dumps({"text": text, "duration": round(info.duration, 1)}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception as e:  # noqa: BLE001 — report, don't die
            print(f"[transcriber] error: {e}", file=sys.stderr, flush=True)
            self.send_error(500, str(e))

    def log_message(self, fmt, *args):  # quiet the default per-request stderr noise
        pass


ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
