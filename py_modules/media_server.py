"""Local loopback HTTP Range & compatibility video streaming server for DeckRec Pro."""
from __future__ import annotations

import hmac
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import secrets
import subprocess
import threading
from typing import Any, Callable
from urllib.parse import parse_qs, quote, urlsplit

from .storage import (
    DEFAULT_SNAPSHOTS_DIR,
    FFMPEG_BIN,
    FFPROBE_BIN,
    generate_filmstrip,
    is_safe_snapshot_path,
    is_safe_video_path,
    probe_video,
)

_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
_CHUNK_SIZE = 64 * 1024


class _QuietThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_cls: type[BaseHTTPRequestHandler],
        media_server: "MediaServer",
    ) -> None:
        self.media_server = media_server
        super().__init__(server_address, handler_cls)


class _MediaHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        # Silence per-request HTTP logs
        _ = format, args

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Range")
        self.send_header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length")

    def _send_error_empty(self, status: HTTPStatus) -> None:
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.send_header("Connection", "close")
        self.end_headers()

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle_video(send_body=False)

    def do_GET(self) -> None:  # noqa: N802
        self._handle_video(send_body=True)

    def _handle_video(self, *, send_body: bool) -> None:
        ms: MediaServer = self.server.media_server  # type: ignore[attr-defined]
        parsed = urlsplit(self.path)
        if parsed.path not in ("/video", "/image", "/strip", "/frame"):
            self._send_error_empty(HTTPStatus.NOT_FOUND)
            return

        qs = parse_qs(parsed.query, keep_blank_values=False)
        token = (qs.get("token") or [""])[0]
        if not token or not hmac.compare_digest(token, ms.token):
            self._send_error_empty(HTTPStatus.FORBIDDEN)
            return

        raw_path = (qs.get("path") or [""])[0]
        if parsed.path == "/image":
            safe_img = is_safe_snapshot_path(raw_path, ms.snapshots_dir_provider())
            if safe_img is None:
                self._send_error_empty(HTTPStatus.NOT_FOUND)
                return
            self._serve_image(safe_img, send_body=send_body)
            return

        safe = is_safe_video_path(raw_path, ms.roots_provider())
        if safe is None:
            self._send_error_empty(HTTPStatus.NOT_FOUND)
            return

        if parsed.path == "/strip":
            try:
                idx = max(0, min(11, int((qs.get("i") or ["0"])[0])))
            except ValueError:
                idx = 0
            frames = generate_filmstrip(
                safe,
                ms.thumbs_dir_provider(),
                ffmpeg_bin=ms.ffmpeg_bin,
                ffprobe_bin=ms.ffprobe_bin,
            )
            if idx >= len(frames):
                self._send_error_empty(HTTPStatus.NOT_FOUND)
                return
            self._serve_image(frames[idx], send_body=send_body, max_age=300)
            return

        if parsed.path == "/frame":
            try:
                ts = max(0.0, float((qs.get("t") or ["0"])[0]))
            except ValueError:
                ts = 0.0
            self._serve_video_frame(safe, ms, ts, send_body=send_body)
            return

        compat = (qs.get("compat") or ["0"])[0] == "1"
        if compat:
            raw_t = (qs.get("t") or ["0"])[0]
            try:
                start_sec = max(0.0, float(raw_t))
            except ValueError:
                start_sec = 0.0
            self._serve_compat(safe, ms, send_body=send_body, start_sec=start_sec)
        else:
            self._serve_direct(safe, send_body=send_body)

    def _serve_image(self, safe: Path, *, send_body: bool, max_age: int = 60) -> None:
        try:
            total = safe.stat().st_size
        except OSError:
            self._send_error_empty(HTTPStatus.NOT_FOUND)
            return
        ext = safe.suffix.lower()
        ctype = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".webp": "image/webp",
            ".gif": "image/gif",
        }.get(ext, "application/octet-stream")
        self.send_response(HTTPStatus.OK)
        self._send_cors_headers()
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", f"private, max-age={max_age}")
        self.send_header("Content-Length", str(total))
        self.end_headers()
        if not send_body or total == 0:
            return
        try:
            with safe.open("rb") as fp:
                while True:
                    chunk = fp.read(_CHUNK_SIZE)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _serve_video_frame(
        self,
        safe: Path,
        ms: "MediaServer",
        ts: float,
        *,
        send_body: bool,
    ) -> None:
        if not os.path.isfile(ms.ffmpeg_bin):
            self._send_error_empty(HTTPStatus.SERVICE_UNAVAILABLE)
            return
        if not send_body:
            self.send_response(HTTPStatus.OK)
            self._send_cors_headers()
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Cache-Control", "private, max-age=120")
            self.end_headers()
            return
        try:
            proc = subprocess.run(
                [
                    ms.ffmpeg_bin,
                    "-v", "error",
                    "-ss", f"{ts:.2f}",
                    "-i", str(safe),
                    "-frames:v", "1",
                    "-vf", "scale=320:-2",
                    "-q:v", "5",
                    "-f", "image2pipe",
                    "-vcodec", "mjpeg",
                    "pipe:1",
                ],
                capture_output=True,
                timeout=8,
                check=False,
            )
            data = proc.stdout or b""
            if proc.returncode != 0 or not data:
                self._send_error_empty(HTTPStatus.NOT_FOUND)
                return
            self.send_response(HTTPStatus.OK)
            self._send_cors_headers()
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Cache-Control", "private, max-age=120")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (OSError, subprocess.TimeoutExpired, BrokenPipeError, ConnectionResetError):
            pass

    def _serve_direct(self, safe: Path, *, send_body: bool) -> None:
        try:
            total = safe.stat().st_size
        except OSError:
            self._send_error_empty(HTTPStatus.NOT_FOUND)
            return

        ctype = "video/x-matroska" if safe.suffix.lower() == ".mkv" else "video/mp4"
        range_hdr = self.headers.get("Range")

        start = 0
        end = total - 1 if total > 0 else 0
        is_partial = False

        if range_hdr:
            m = _RANGE_RE.match(range_hdr.strip())
            if not m or total == 0:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self._send_cors_headers()
                self.send_header("Content-Range", f"bytes */{total}")
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "close")
                self.end_headers()
                return
            s_str, e_str = m.groups()
            if not s_str and not e_str:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self._send_cors_headers()
                self.send_header("Content-Range", f"bytes */{total}")
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "close")
                self.end_headers()
                return
            if not s_str:
                suffix_len = int(e_str)
                if suffix_len <= 0:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self._send_cors_headers()
                    self.send_header("Content-Range", f"bytes */{total}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                start = max(0, total - suffix_len)
                end = total - 1
            else:
                start = int(s_str)
                end = int(e_str) if e_str else total - 1
                if end >= total:
                    end = total - 1
                if start >= total or start > end:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self._send_cors_headers()
                    self.send_header("Content-Range", f"bytes */{total}")
                    self.send_header("Content-Length", "0")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    return
            is_partial = True

        length = (end - start + 1) if total > 0 else 0
        self.send_response(HTTPStatus.PARTIAL_CONTENT if is_partial else HTTPStatus.OK)
        self._send_cors_headers()
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        if is_partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
        self.send_header("Content-Length", str(length))
        self.end_headers()

        if not send_body or length == 0:
            return

        try:
            with safe.open("rb") as fp:
                fp.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = fp.read(min(_CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _serve_compat(
        self,
        safe: Path,
        ms: "MediaServer",
        *,
        send_body: bool,
        start_sec: float = 0.0,
    ) -> None:
        if not os.path.isfile(ms.ffmpeg_bin):
            self._send_error_empty(HTTPStatus.SERVICE_UNAVAILABLE)
            return

        if not send_body:
            self.send_response(HTTPStatus.OK)
            self._send_cors_headers()
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            return

        meta = probe_video(safe, ffprobe_bin=ms.ffprobe_bin)
        vcodec = str(meta.get("video_codec") or "").lower()
        v_args = ["-c:v", "copy"] if vcodec == "h264" else [
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"
        ]
        seek_args = ["-ss", f"{start_sec:.3f}"] if start_sec > 0.05 else []
        cmd = [
            ms.ffmpeg_bin,
            "-v", "error",
            *seek_args,
            "-i", str(safe),
            "-map", "0:v:0",
            "-map", "0:a?",
            *v_args,
            "-c:a", "aac",
            "-b:a", "192k",
            "-f", "mp4",
            "-movflags", "frag_keyframe+empty_moov+default_base_moof",
            "pipe:1",
        ]

        proc: subprocess.Popen[bytes] | None = None
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            self.send_response(HTTPStatus.OK)
            self._send_cors_headers()
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()

            assert proc.stdout is not None
            while True:
                chunk = proc.stdout.read(_CHUNK_SIZE)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            self.close_connection = True
            if proc is not None:
                try:
                    if proc.stdout:
                        proc.stdout.close()
                except OSError:
                    pass
                if proc.poll() is None:
                    try:
                        proc.terminate()
                        proc.wait(timeout=2.0)
                    except (OSError, subprocess.TimeoutExpired):
                        try:
                            proc.kill()
                        except OSError:
                            pass
                        try:
                            proc.wait(timeout=1.0)
                        except (OSError, subprocess.TimeoutExpired):
                            pass


class MediaServer:
    """Loopback HTTP server providing tokenized Range & compat playback URLs."""

    def __init__(
        self,
        roots_provider: Callable[[], list[Path]],
        *,
        snapshots_dir_provider: Callable[[], Path] | None = None,
        thumbs_dir_provider: Callable[[], Path] | None = None,
        ffmpeg_bin: str = FFMPEG_BIN,
        ffprobe_bin: str = FFPROBE_BIN,
    ) -> None:
        self.roots_provider = roots_provider
        self.snapshots_dir_provider = snapshots_dir_provider or (lambda: Path(DEFAULT_SNAPSHOTS_DIR))
        self.thumbs_dir_provider = thumbs_dir_provider or (lambda: Path("/tmp/deckrec-thumbs"))
        self.ffmpeg_bin = ffmpeg_bin
        self.ffprobe_bin = ffprobe_bin
        self.token = secrets.token_hex(16)
        self._lock = threading.Lock()
        self._server: _QuietThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def port(self) -> int:
        with self._lock:
            return int(self._server.server_address[1]) if self._server else 0

    def start(self) -> int:
        with self._lock:
            if self._server is not None:
                return int(self._server.server_address[1])
            srv = _QuietThreadingHTTPServer(("127.0.0.1", 0), _MediaHandler, self)
            t = threading.Thread(target=srv.serve_forever, name="deckrec-media-http", daemon=True)
            t.start()
            self._server = srv
            self._thread = t
            return int(srv.server_address[1])

    def video_urls(self, path: str) -> dict[str, str]:
        port = self.start()
        q_tok = quote(self.token, safe="")
        q_path = quote(path, safe="")
        base = f"http://127.0.0.1:{port}/video?token={q_tok}&path={q_path}"
        return {
            "direct_url": base,
            "compat_url": f"{base}&compat=1",
        }

    def image_url(self, path: str) -> str:
        port = self.start()
        q_tok = quote(self.token, safe="")
        q_path = quote(path, safe="")
        return f"http://127.0.0.1:{port}/image?token={q_tok}&path={q_path}"

    def filmstrip_info(self, path: str, count: int = 6) -> dict[str, Any]:
        port = self.start()
        q_tok = quote(self.token, safe="")
        q_path = quote(path, safe="")
        frames = [
            f"http://127.0.0.1:{port}/strip?token={q_tok}&path={q_path}&i={i}"
            for i in range(max(1, int(count)))
        ]
        return {
            "frames": frames,
            "frame_base_url": f"http://127.0.0.1:{port}/frame?token={q_tok}&path={q_path}&t=",
        }

    def shutdown(self) -> None:
        with self._lock:
            srv = self._server
            t = self._thread
            self._server = None
            self._thread = None
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass
            try:
                srv.server_close()
            except Exception:
                pass
        if t is not None and t.is_alive():
            t.join(timeout=2.0)
