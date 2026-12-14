"""Offline high-efficiency CPU compression manager with batch queue for DeckRec Pro."""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import threading
import time
from typing import Any

from .storage import chown_user_file, is_safe_video_path, probe_video

FFMPEG_BIN = "/usr/bin/ffmpeg"
FFPROBE_BIN = "/usr/bin/ffprobe"

COMPRESSION_PRESETS: dict[str, list[str]] = {
    "hevc_visual_lossless": [
        "-c:v", "libx265",
        "-pix_fmt", "yuv420p10le",
        "-crf", "18",
        "-preset", "medium",
        "-tag:v", "hvc1",
        "-x265-params", "aq-mode=3:log-level=error",
        "-c:a", "aac",
        "-b:a", "256k",
        "-movflags", "+faststart",
    ],
    "hevc_compact": [
        "-c:v", "libx265",
        "-pix_fmt", "yuv420p10le",
        "-crf", "21",
        "-preset", "medium",
        "-tag:v", "hvc1",
        "-x265-params", "log-level=error",
        "-c:a", "aac",
        "-b:a", "192k",
        "-movflags", "+faststart",
    ],
    "h264_compat": [
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-crf", "18",
        "-preset", "medium",
        "-c:a", "aac",
        "-b:a", "256k",
        "-movflags", "+faststart",
    ],
}


TARGET_SIZE_PRESETS_MB: dict[str, float] = {
    "share_discord_10mb": 9.2,
    "share_discord_25mb": 23.5,
    "share_telegram_50mb": 47.5,
}

TARGET_SIZE_SUFFIX: dict[str, str] = {
    "share_discord_10mb": "_10mb",
    "share_discord_25mb": "_25mb",
    "share_telegram_50mb": "_50mb",
}


def _preset_args_with_threads(preset: str, threads: int) -> list[str]:
    """Return ffmpeg preset args optionally capped to a CPU thread count."""
    args = list(COMPRESSION_PRESETS[preset])
    if threads <= 0:
        return args
    if "-x265-params" in args:
        idx = args.index("-x265-params") + 1
        args[idx] = f"{args[idx]}:pools={threads}"
    return ["-threads", str(threads), *args]


def build_compression_args(
    preset: str,
    threads: int,
    *,
    duration_sec: float = 0.0,
    src_height: int = 0,
) -> list[str]:
    """Build ffmpeg encoding args for quality presets or share target-size presets."""
    if preset in COMPRESSION_PRESETS:
        return _preset_args_with_threads(preset, threads)
    if preset not in TARGET_SIZE_PRESETS_MB:
        raise ValueError(f"Unsupported compression preset: {preset}")

    target_mb = TARGET_SIZE_PRESETS_MB[preset]
    dur = max(1.0, float(duration_sec or 30.0))
    total_kbps = (target_mb * 8192.0) / dur
    audio_kbps = 128 if total_kbps >= 1200 else (96 if total_kbps >= 650 else 64)
    video_kbps = max(220, min(14000, int(total_kbps - audio_kbps)))

    vf_args: list[str] = []
    if video_kbps < 800 and src_height > 480:
        vf_args = ["-vf", "scale=-2:480"]
    elif video_kbps < 2200 and src_height > 720:
        vf_args = ["-vf", "scale=-2:720"]

    thread_args = ["-threads", str(threads)] if threads > 0 else []
    return [
        *thread_args,
        *vf_args,
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-preset", "fast",
        "-b:v", f"{video_kbps}k",
        "-maxrate", f"{int(video_kbps * 1.18)}k",
        "-bufsize", f"{int(video_kbps * 2.0)}k",
        "-c:a", "aac",
        "-b:a", f"{audio_kbps}k",
        "-movflags", "+faststart",
    ]


class CompressionManager:
    """Runs background ffmpeg re-encoding (single or batch queue) with live progress and safe replacement."""

    def __init__(self, ffmpeg_bin: str = FFMPEG_BIN, ffprobe_bin: str = FFPROBE_BIN) -> None:
        self.ffmpeg_bin = ffmpeg_bin
        self.ffprobe_bin = ffprobe_bin
        self._lock = threading.RLock()
        self._proc: subprocess.Popen[str] | None = None
        self._thread: threading.Thread | None = None
        self._cancelled = False
        self._queue: list[dict[str, Any]] = []
        self._state: dict[str, Any] = {
            "active": False,
            "source_path": "",
            "output_path": "",
            "current_filename": "",
            "preset": "",
            "threads": 4,
            "percent": 0.0,
            "eta_sec": 0.0,
            "speed": "",
            "original_mb": 0.0,
            "output_mb": 0.0,
            "saved_mb": 0.0,
            "total_saved_mb": 0.0,
            "queue_index": 0,
            "queue_total": 0,
            "queued_paths": [],
            "error": "",
            "completed_result": None,
        }

    def is_path_busy(self, path_str: str) -> bool:
        """Return True if path_str is currently being compressed or waiting in queue."""
        try:
            target = str(Path(path_str).resolve(strict=False))
        except OSError:
            target = path_str
        with self._lock:
            if not self._state.get("active"):
                return False
            cur = self._state.get("source_path") or ""
            if cur and str(Path(cur).resolve(strict=False)) == target:
                return True
            for job in self._queue:
                if str(Path(job["src"]).resolve(strict=False)) == target:
                    return True
            return False

    def start(
        self,
        source_path: str,
        preset: str,
        replace_original: bool,
        roots: list[Path],
        *,
        threads: int = 4,
    ) -> dict[str, Any]:
        """Start compression of a single file (raises if another job is active)."""
        with self._lock:
            if self._state["active"]:
                raise RuntimeError("A compression job is already running")
        return self.enqueue([source_path], preset, replace_original, roots, threads=threads)

    def enqueue(
        self,
        source_paths: list[str],
        preset: str,
        replace_original: bool,
        roots: list[Path],
        *,
        threads: int = 4,
    ) -> dict[str, Any]:
        """Validate and enqueue 1..N recordings for sequential background compression."""
        if preset not in COMPRESSION_PRESETS and preset not in TARGET_SIZE_PRESETS_MB:
            raise ValueError(f"Unsupported compression preset: {preset}")
        if not os.path.isfile(self.ffmpeg_bin):
            raise FileNotFoundError(f"ffmpeg not found: {self.ffmpeg_bin}")

        validated: list[Path] = []
        seen: set[str] = set()
        for raw_p in source_paths:
            if not isinstance(raw_p, str):
                continue
            src = is_safe_video_path(raw_p, roots)
            if src is None:
                raise ValueError("Invalid or disallowed source video path")
            key = str(src)
            if key in seen:
                continue
            seen.add(key)
            validated.append(src)

        if not validated:
            raise ValueError("No valid recordings selected for compression")

        # Validate disk space for at least the first file immediately
        first_size = validated[0].stat().st_size
        free_bytes = shutil.disk_usage(validated[0].parent).free
        needed = min(first_size, max(64 * 1024 * 1024, int(first_size * 0.6)))
        if free_bytes < needed:
            raise RuntimeError("Insufficient free space to compress recording")

        with self._lock:
            existing_busy = {self._state["source_path"]} if self._state["active"] else set()
            existing_busy.update(str(j["src"]) for j in self._queue)

            added = 0
            for src in validated:
                if str(src) in existing_busy:
                    continue
                self._queue.append({
                    "src": src,
                    "preset": preset,
                    "replace_original": bool(replace_original),
                    "threads": max(0, int(threads)),
                })
                existing_busy.add(str(src))
                added += 1

            if added == 0:
                if self._state["active"]:
                    return self.status()
                raise ValueError("Selected recordings are already queued")

            if self._state["active"]:
                self._state["queue_total"] = int(self._state.get("queue_total") or 1) + added
                self._state["queued_paths"] = [str(j["src"]) for j in self._queue]
                return self.status()

            self._cancelled = False
            self._state.update({
                "active": True,
                "source_path": str(self._queue[0]["src"]),
                "output_path": "",
                "current_filename": self._queue[0]["src"].name,
                "preset": preset,
                "threads": max(0, int(threads)),
                "percent": 0.0,
                "eta_sec": 0.0,
                "speed": "",
                "original_mb": round(self._queue[0]["src"].stat().st_size / (1024 * 1024), 2),
                "output_mb": 0.0,
                "saved_mb": 0.0,
                "total_saved_mb": 0.0,
                "queue_index": 0,
                "queue_total": len(self._queue),
                "queued_paths": [str(j["src"]) for j in self._queue],
                "error": "",
                "completed_result": None,
            })

            t = threading.Thread(target=self._run_queue_worker, name="deckrec-compress", daemon=True)
            self._thread = t
            t.start()
            return self.status()

    def _run_queue_worker(self) -> None:
        completed_count = 0
        total_saved_bytes = 0
        last_result: dict[str, Any] | None = None
        last_error = ""

        try:
            while True:
                with self._lock:
                    if self._cancelled or not self._queue:
                        break
                    job = self._queue.pop(0)
                    completed_idx = int(self._state.get("queue_index") or 0) + 1
                    self._state["queue_index"] = completed_idx
                    self._state["queued_paths"] = [str(j["src"]) for j in self._queue]

                res, err = self._compress_one(
                    job["src"],
                    job["preset"],
                    job["replace_original"],
                    job["threads"],
                )
                if self._cancelled:
                    last_error = "Cancelled"
                    break
                if res is not None:
                    completed_count += 1
                    total_saved_bytes += int(res.get("saved_bytes") or 0)
                    last_result = res
                    with self._lock:
                        self._state["total_saved_mb"] = round(total_saved_bytes / (1024 * 1024), 2)
                elif err:
                    last_error = err
                    # Continue remaining queue items if multiple were queued; record last error
                    if completed_count == 0:
                        with self._lock:
                            if not self._queue:
                                break
        finally:
            with self._lock:
                self._queue.clear()
                self._proc = None
                self._state["active"] = False
                self._state["queued_paths"] = []
                self._state["eta_sec"] = 0.0
                if self._cancelled:
                    self._state["error"] = "Cancelled"
                elif last_result is not None:
                    summary = dict(last_result)
                    summary["batch_count"] = completed_count
                    summary["total_saved_mb"] = round(total_saved_bytes / (1024 * 1024), 2)
                    self._state.update({
                        "percent": 100.0,
                        "output_mb": summary["output_mb"],
                        "saved_mb": summary["saved_mb"],
                        "total_saved_mb": summary["total_saved_mb"],
                        "error": last_error if completed_count == 0 else "",
                        "completed_result": summary,
                    })
                elif last_error:
                    self._state["error"] = last_error

    def _compress_one(
        self,
        src: Path,
        preset: str,
        replace_original: bool,
        threads: int,
    ) -> tuple[dict[str, Any] | None, str]:
        if not src.is_file():
            return None, f"Source file missing: {src.name}"

        orig_bytes = src.stat().st_size
        free_bytes = shutil.disk_usage(src.parent).free
        needed = min(orig_bytes, max(64 * 1024 * 1024, int(orig_bytes * 0.6)))
        if free_bytes < needed:
            return None, "Insufficient free space to compress recording"

        meta = probe_video(src, ffprobe_bin=self.ffprobe_bin)
        duration_sec = float(meta.get("duration_sec") or 0.0)
        src_height = int(meta.get("height") or 0)

        temp_out = src.with_name(f".{src.stem}.compressed.tmp.{os.getpid()}.mp4")
        temp_out.unlink(missing_ok=True)

        suffix_tag = TARGET_SIZE_SUFFIX.get(preset, "_compressed")
        if replace_original:
            if src.suffix.lower() == ".mp4":
                final_out = src
            else:
                final_out = src.with_suffix(".mp4")
                if final_out.exists():
                    final_out = src.with_name(f"{src.stem}{suffix_tag}.mp4")
        else:
            final_out = src.with_name(f"{src.stem}{suffix_tag}.mp4")
            idx = 1
            while final_out.exists():
                final_out = src.with_name(f"{src.stem}{suffix_tag}_{idx}.mp4")
                idx += 1

        cmd: list[str] = []
        if shutil.which("ionice"):
            cmd += ["ionice", "-c", "3"]
        if shutil.which("nice"):
            cmd += ["nice", "-n", "15"]
        cmd += [
            self.ffmpeg_bin,
            "-y",
            "-v", "error",
            "-i", str(src),
            "-map", "0:v:0",
            "-map", "0:a?",
            *build_compression_args(preset, threads, duration_sec=duration_sec, src_height=src_height),
            "-progress", "pipe:1",
            "-nostats",
            str(temp_out),
        ]

        with self._lock:
            self._state.update({
                "source_path": str(src),
                "output_path": str(final_out),
                "current_filename": src.name,
                "preset": preset,
                "threads": threads,
                "percent": 0.0,
                "eta_sec": 0.0,
                "speed": "",
                "original_mb": round(orig_bytes / (1024 * 1024), 2),
                "output_mb": 0.0,
                "saved_mb": 0.0,
            })

        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        with self._lock:
            self._proc = proc

        started_at = time.monotonic()
        last_speed = ""
        last_out_us = 0
        try:
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                if k == "out_time_us":
                    try:
                        last_out_us = max(0, int(v))
                    except ValueError:
                        pass
                elif k == "speed":
                    last_speed = v.strip()
                elif k == "progress":
                    pct = 0.0
                    eta = 0.0
                    if duration_sec > 0:
                        done_sec = last_out_us / 1_000_000.0
                        pct = min(99.5, max(0.0, (done_sec / duration_sec) * 100.0))
                        elapsed = time.monotonic() - started_at
                        if pct > 1.0:
                            eta = max(0.0, elapsed * (100.0 - pct) / pct)
                    cur_bytes = temp_out.stat().st_size if temp_out.is_file() else 0
                    with self._lock:
                        self._state["percent"] = round(pct, 1)
                        self._state["eta_sec"] = round(eta, 1)
                        self._state["speed"] = last_speed
                        self._state["output_mb"] = round(cur_bytes / (1024 * 1024), 2)

            rc = proc.wait()
            stderr_text = proc.stderr.read().strip() if proc.stderr else ""
            if self._cancelled:
                temp_out.unlink(missing_ok=True)
                return None, "Cancelled"

            if rc != 0 or not temp_out.is_file() or temp_out.stat().st_size == 0:
                temp_out.unlink(missing_ok=True)
                return None, stderr_text or f"Compression failed (code {rc})"

            out_meta = probe_video(temp_out, ffprobe_bin=self.ffprobe_bin)
            if not out_meta.get("video_codec") or float(out_meta.get("duration_sec") or 0.0) <= 0.0:
                temp_out.unlink(missing_ok=True)
                return None, "Compressed file verification failed"

            out_bytes = temp_out.stat().st_size
            os.replace(temp_out, final_out)
            chown_user_file(final_out)
            if replace_original and final_out != src and src.exists():
                src.unlink(missing_ok=True)

            saved_bytes = max(0, orig_bytes - out_bytes)
            result = {
                "source_path": str(src),
                "output_path": str(final_out),
                "filename": final_out.name,
                "original_mb": round(orig_bytes / (1024 * 1024), 2),
                "output_mb": round(out_bytes / (1024 * 1024), 2),
                "saved_mb": round(saved_bytes / (1024 * 1024), 2),
                "saved_bytes": saved_bytes,
                "replaced": replace_original,
            }
            return result, ""
        except Exception as exc:
            temp_out.unlink(missing_ok=True)
            return None, str(exc)
        finally:
            if proc.stdout:
                try:
                    proc.stdout.close()
                except OSError:
                    pass
            if proc.stderr:
                try:
                    proc.stderr.close()
                except OSError:
                    pass
            with self._lock:
                self._proc = None

    def cancel(self) -> dict[str, Any]:
        with self._lock:
            proc = self._proc
            t = self._thread
            self._cancelled = True
            self._queue.clear()
            self._state["queued_paths"] = []
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except (OSError, subprocess.TimeoutExpired):
                try:
                    proc.kill()
                except OSError:
                    pass
        if t is not None:
            t.join(timeout=5.0)
        return self.status()

    def status(self) -> dict[str, Any]:
        with self._lock:
            out = dict(self._state)
            out["queued_paths"] = list(self._state.get("queued_paths") or [])
            return out

    def shutdown(self) -> None:
        with self._lock:
            active = bool(self._state.get("active"))
        if active:
            self.cancel()
