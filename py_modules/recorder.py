"""Hardware screen & audio recorder process manager for DeckRec Pro."""
from __future__ import annotations

from datetime import datetime
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from typing import Any, Callable

from .settings import sanitize_settings
from .storage import (
    _build_recording_item,
    chown_user_file,
    deck_uid_gid,
    ensure_user_dir,
    is_safe_recoverable_path,
)

FFMPEG_BIN = "/usr/bin/ffmpeg"
LOW_DISK_GUARD_BYTES = 512 * 1024 * 1024  # 512 MB safety floor during active capture

PROFILE_EXT = {
    "balanced_mp4": ".mp4",
    "high_quality_mp4": ".mp4",
    "master_ultra": ".mkv",
}

_SAFE_PREFIX_RE = re.compile(r"[^A-Za-z0-9._-]+")


def sanitize_game_prefix(app_name: str | None) -> str:
    """Convert a Steam game display name into a clean, filesystem-safe filename prefix."""
    if not app_name:
        return "DeckRec"
    cleaned = _SAFE_PREFIX_RE.sub("_", app_name.strip()).strip("._-")
    cleaned = re.sub(r"_+", "_", cleaned)
    if len(cleaned) > 44:
        cleaned = cleaned[:44].rstrip("._-")
    return cleaned or "DeckRec"


def _find_proc_cmdlines(names: set[str]) -> list[tuple[str, list[str]]]:
    """Scan /proc for matching process comm names and return (comm, argv)."""
    found: list[tuple[str, list[str]]] = []
    proc_dir = Path("/proc")
    if not proc_dir.is_dir():
        return found
    for entry in proc_dir.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            comm = (entry / "comm").read_text(encoding="utf-8", errors="ignore").strip()
            if comm not in names:
                continue
            raw_cmd = (entry / "cmdline").read_bytes()
            argv = [part.decode("utf-8", errors="ignore") for part in raw_cmd.split(b"\x00") if part]
            found.append((comm, argv))
        except OSError:
            continue
    return found


def _desktop_session_env() -> dict[str, str]:
    """Build environment suitable for querying the desktop user's Wayland/X11 session."""
    env = dict(os.environ)
    uid, _ = deck_uid_gid()
    runtime_dir = env.get("XDG_RUNTIME_DIR") or f"/run/user/{uid}"
    if os.path.isdir(runtime_dir):
        env["XDG_RUNTIME_DIR"] = runtime_dir
        if not env.get("WAYLAND_DISPLAY"):
            for sock in sorted(Path(runtime_dir).glob("wayland-*")):
                if not sock.name.endswith(".lock") and sock.is_socket():
                    env["WAYLAND_DISPLAY"] = sock.name
                    break
    if not env.get("DISPLAY"):
        x11_dir = Path("/tmp/.X11-unix")
        if x11_dir.is_dir():
            for xs in sorted(x11_dir.glob("X*")):
                num = xs.name[1:]
                if num.isdigit():
                    env["DISPLAY"] = f":{num}"
                    break
    return env


def _detect_compositor_fallback_rotation(display_name: str, is_external: bool = False) -> int:
    """Detect compositor-level rotation (0, 90, 180, 270) when DRM panel orientation is normal."""
    _ = is_external
    try:
        procs = _find_proc_cmdlines({"kwin_wayland", "gamescope"})
        comms = {name for name, _ in procs}
        uid, gid = deck_uid_gid()
        geteuid = getattr(os, "geteuid", None)
        user_kwargs: dict[str, Any] = {"user": uid, "group": gid} if (geteuid and geteuid() == 0) else {}

        if "kwin_wayland" in comms and shutil.which("kscreen-doctor"):
            env = _desktop_session_env()
            if env.get("WAYLAND_DISPLAY"):
                res = subprocess.run(
                    ["kscreen-doctor", "-j"],
                    capture_output=True,
                    text=True,
                    timeout=1.5,
                    env=env,
                    check=False,
                    **user_kwargs,
                )
                if res.returncode == 0 and res.stdout.strip():
                    data = json.loads(res.stdout)
                    outputs = data.get("outputs") if isinstance(data, dict) else []
                    if isinstance(outputs, list):
                        norm_target = display_name.lower()
                        chosen = None
                        for out in outputs:
                            if not isinstance(out, dict) or not out.get("enabled"):
                                continue
                            oname = str(out.get("name") or "")
                            if oname.lower() == norm_target:
                                chosen = out
                                break
                            if chosen is None:
                                chosen = out
                        if chosen is not None:
                            rot_val = int(chosen.get("rotation") or 1)
                            return {1: 0, 2: 270, 4: 180, 8: 90}.get(rot_val, 0)

        if "gamescope" in comms:
            for name, argv in procs:
                if name != "gamescope":
                    continue
                for idx, arg in enumerate(argv):
                    val = ""
                    if arg == "--force-orientation" and idx + 1 < len(argv):
                        val = argv[idx + 1]
                    elif arg.startswith("--force-orientation="):
                        val = arg.split("=", 1)[1]
                    if val:
                        val_l = val.strip().lower()
                        if val_l == "left":
                            return 90
                        if val_l == "right":
                            return 270
                        if val_l in ("upsidedown", "upside_down", "inverted"):
                            return 180
                        return 0

        env = _desktop_session_env()
        if env.get("DISPLAY") and shutil.which("xrandr"):
            res = subprocess.run(
                ["xrandr", "--query"],
                capture_output=True,
                text=True,
                timeout=1.5,
                env=env,
                check=False,
                **user_kwargs,
            )
            if res.returncode == 0 and res.stdout:
                target_prefix = f"{display_name.lower()} connected"
                for line in res.stdout.splitlines():
                    low = line.lower()
                    if not low.startswith(target_prefix):
                        continue
                    m = re.search(r"\b(normal|left|right|inverted)\s*\(", low)
                    if m:
                        tok = m.group(1)
                        return {"normal": 0, "left": 270, "inverted": 180, "right": 90}.get(tok, 0)
    except Exception:
        pass
    return 0


class RecorderManager:
    """Spawns and supervises bin/deckrec-engine and finalizes recorded files cleanly."""

    def __init__(
        self,
        engine_bin: str | Path,
        ffmpeg_bin: str = FFMPEG_BIN,
        on_auto_stop: Callable[[str, dict[str, Any] | None], None] | None = None,
    ) -> None:
        self.engine_bin = Path(engine_bin)
        self.ffmpeg_bin = ffmpeg_bin
        self._on_auto_stop = on_auto_stop
        self._lock = threading.RLock()
        self._proc: subprocess.Popen[str] | None = None
        self._monitor_thread: threading.Thread | None = None
        self._status_file: Path | None = None
        self._temp_output: Path | None = None
        self._final_output: Path | None = None
        self._stderr_log: Path | None = None
        self._replay_dir: Path | None = None
        self._replay_sec: int = 0
        self._start_time: float = 0.0
        self._finalizing: bool = False
        self._last_error: str = ""
        self._auto_stop_reason: str = ""
        self._last_completed: dict[str, Any] | None = None
        self._live_status: dict[str, Any] = {}
        self._settings: dict[str, Any] = {}
        self._selftest_active: bool = False
        self._caps_key: tuple[int, int] | None = None
        self._caps_cache: dict[str, Any] = {}

    @property
    def active_temp_output(self) -> Path | None:
        with self._lock:
            return self._temp_output

    def _build_env(self) -> dict[str, str]:
        env = dict(os.environ)
        uid, _ = deck_uid_gid()
        runtime_dir = env.get("XDG_RUNTIME_DIR") or f"/run/user/{uid}"
        if os.path.isdir(runtime_dir):
            env["XDG_RUNTIME_DIR"] = runtime_dir
        pulse_sock = f"{runtime_dir}/pulse/native"
        if not env.get("PULSE_SERVER") and os.path.exists(pulse_sock):
            env["PULSE_SERVER"] = f"unix:{pulse_sock}"
        env.setdefault("LIBVA_DRIVER_NAME", "radeonsi")
        return env

    def capabilities(self) -> dict[str, Any]:
        """Probe Phase 3 capabilities exposed by bin/deckrec-engine --capabilities."""
        default_caps: dict[str, Any] = {
            "fps_options": [30, 60],
            "mic_gain": False,
            "separate_audio_tracks": False,
            "replay_buffer": False,
        }
        if not self.engine_bin.is_file() or os.name == "nt":
            return default_caps
        try:
            st = self.engine_bin.stat()
            key = (st.st_mtime_ns, st.st_size)
            if self._caps_key == key and self._caps_cache:
                return dict(self._caps_cache)
            proc = subprocess.run(
                [str(self.engine_bin), "--capabilities"],
                capture_output=True,
                text=True,
                timeout=1.5,
                env=self._build_env(),
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                data = json.loads(proc.stdout.strip().splitlines()[-1])
                if isinstance(data, dict):
                    merged = {**default_caps, **data}
                    self._caps_key = key
                    self._caps_cache = merged
                    return dict(merged)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
        return default_caps

    def _read_status_file(self) -> dict[str, Any]:
        sf = self._status_file
        if sf is None or not sf.is_file():
            return {}
        try:
            text = sf.read_text(encoding="utf-8", errors="replace").strip()
            if not text:
                return {}
            last_line = text.splitlines()[-1].strip()
            if text.startswith("{") and text.endswith("}") and "\n" not in text:
                last_line = text
            data = json.loads(last_line)
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _finalize_file(self, temp_path: Path, final_path: Path) -> Path:
        if not temp_path.exists() or temp_path.stat().st_size == 0:
            raise RuntimeError("Recording produced an empty file")

        if final_path.suffix.lower() == ".mp4" and os.path.isfile(self.ffmpeg_bin):
            stage = final_path.with_name(f".faststart.tmp.{os.getpid()}.mp4")
            try:
                proc = subprocess.run(
                    [
                        self.ffmpeg_bin,
                        "-y",
                        "-v", "error",
                        "-i", str(temp_path),
                        "-c", "copy",
                        "-movflags", "+faststart",
                        str(stage),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=120,
                    check=False,
                )
                if proc.returncode == 0 and stage.is_file() and stage.stat().st_size > 0:
                    os.replace(stage, final_path)
                    temp_path.unlink(missing_ok=True)
                    chown_user_file(final_path)
                    return final_path
            except (OSError, subprocess.TimeoutExpired):
                pass
            finally:
                stage.unlink(missing_ok=True)

        os.replace(temp_path, final_path)
        chown_user_file(final_path)
        return final_path

    def recover_temp_recording(self, temp_path_str: str, roots: list[Path]) -> dict[str, Any]:
        """Recover an orphaned .recording.tmp.<pid>.(mp4|mkv) into a playable recording."""
        safe = is_safe_recoverable_path(temp_path_str, roots)
        if safe is None:
            raise ValueError("Invalid or disallowed recoverable recording path")
        with self._lock:
            if self._temp_output and safe == self._temp_output.resolve(strict=False):
                raise RuntimeError("Recording is currently active")

        ext = safe.suffix.lower()
        stamp = datetime.fromtimestamp(safe.stat().st_mtime).strftime("%Y-%m-%d_%H-%M-%S")
        stem = f"DeckRec_Recovered_{stamp}"
        final_out = safe.parent / f"{stem}{ext}"
        idx = 1
        while final_out.exists():
            final_out = safe.parent / f"{stem}_{idx}{ext}"
            idx += 1

        saved = self._finalize_file(safe, final_out)
        return _build_recording_item(saved, saved.parent)

    def discard_temp_recording(self, temp_path_str: str, roots: list[Path]) -> dict[str, Any]:
        """Remove an orphaned .recording.tmp.<pid>.(mp4|mkv) file."""
        safe = is_safe_recoverable_path(temp_path_str, roots)
        if safe is None:
            raise ValueError("Invalid or disallowed recoverable recording path")
        with self._lock:
            if self._temp_output and safe == self._temp_output.resolve(strict=False):
                raise RuntimeError("Recording is currently active")
        safe.unlink()
        return {"ok": True}

    def _watch_process(self, proc: subprocess.Popen[str]) -> None:
        auto_reason = ""
        last_guard = time.monotonic()
        while True:
            rc = proc.poll()
            if rc is not None:
                break
            now = time.monotonic()
            if not self._selftest_active and (now - last_guard >= 2.0):
                last_guard = now
                with self._lock:
                    out_dir = self._final_output.parent if self._final_output else None
                    max_dur_min = int(self._settings.get("max_duration_min") or 0)
                    start_t = self._start_time
                if out_dir is not None and out_dir.exists():
                    try:
                        if shutil.disk_usage(out_dir).free < LOW_DISK_GUARD_BYTES:
                            auto_reason = "LOW_DISK"
                    except OSError:
                        pass
                if not auto_reason and max_dur_min > 0 and self._replay_sec == 0:
                    if (now - start_t) >= max_dur_min * 60:
                        auto_reason = "MAX_DURATION"
                if auto_reason:
                    with self._lock:
                        self._auto_stop_reason = auto_reason
                    try:
                        proc.send_signal(signal.SIGINT)
                    except (ProcessLookupError, OSError):
                        pass
                    break
            time.sleep(0.25)

        ret = proc.wait()
        result = self._finish_process(proc, ret)
        if ret in (42, 43):
            auto_reason = "DISPLAY_LOST" if ret == 42 else "CAPTURE_FAILED"
        if auto_reason and self._on_auto_stop is not None:
            try:
                self._on_auto_stop(auto_reason, result)
            except Exception:
                pass

    def _finish_process(self, proc: subprocess.Popen[str], ret: int) -> dict[str, Any] | None:
        with self._lock:
            if self._proc is not proc:
                return self._last_completed
            self._finalizing = True
            temp_out = self._temp_output
            final_out = self._final_output
            status_file = self._status_file
            stderr_log = self._stderr_log
            replay_dir = self._replay_dir
            is_replay = self._replay_sec > 0
            live = self._read_status_file() or dict(self._live_status)

        result: dict[str, Any] | None = None
        err_msg = ""
        try:
            if ret == 41:
                if temp_out:
                    temp_out.unlink(missing_ok=True)
                err_msg = "No usable display image. Check the active screen."
            elif is_replay:
                # Replay buffer session ended cleanly (no single continuous file)
                result = None
            elif temp_out is not None and final_out is not None and temp_out.is_file() and temp_out.stat().st_size > 0:
                saved = self._finalize_file(temp_out, final_out)
                size_bytes = saved.stat().st_size
                result = {
                    "path": str(saved),
                    "filename": saved.name,
                    "size_bytes": size_bytes,
                    "size_mb": round(size_bytes / (1024 * 1024), 2),
                    "frames": int(live.get("frames") or 0),
                    "fps": float(live.get("fps") or 0.0),
                    "elapsed_sec": round(float(live.get("elapsed_sec") or (time.monotonic() - self._start_time)), 2),
                    "width": int(live.get("width") or 0),
                    "height": int(live.get("height") or 0),
                    "codec": str(live.get("codec") or ""),
                    "returncode": ret,
                }
            else:
                if stderr_log and stderr_log.is_file():
                    tail = stderr_log.read_text(encoding="utf-8", errors="replace").strip().splitlines()[-8:]
                    err_msg = " | ".join(tail)
                if not err_msg:
                    err_msg = f"Capture engine exited with code {ret}"
        except Exception as exc:
            err_msg = str(exc)
        finally:
            if ret in (42, 43) and not err_msg:
                err_msg = "Display disconnected." if ret == 42 else "Capture interrupted."
            if status_file:
                status_file.unlink(missing_ok=True)
            if stderr_log and not err_msg:
                stderr_log.unlink(missing_ok=True)
            if temp_out and temp_out.exists() and not final_out:
                temp_out.unlink(missing_ok=True)
            if replay_dir and replay_dir.exists():
                shutil.rmtree(replay_dir, ignore_errors=True)
            with self._lock:
                self._proc = None
                self._status_file = None
                self._temp_output = None
                self._final_output = None
                self._replay_dir = None
                self._replay_sec = 0
                self._finalizing = False
                self._selftest_active = False
                if result is not None:
                    self._last_completed = result
                    self._last_error = err_msg
                elif err_msg:
                    self._last_error = err_msg
                self._live_status = {}
        return result

    def save_replay(self, app_name: str | None = None) -> dict[str, Any]:
        """Trigger instant replay dump from the active replay buffer without stopping capture."""
        with self._lock:
            proc = self._proc
            replay_dir = self._replay_dir
            replay_sec = self._replay_sec
            cfg = dict(self._settings)
        if proc is None or proc.poll() is not None or replay_sec <= 0 or replay_dir is None:
            raise RuntimeError("Replay buffer is not active")
        if not os.path.isfile(self.ffmpeg_bin):
            raise FileNotFoundError(f"ffmpeg not found: {self.ffmpeg_bin}")

        manifest = replay_dir / "replay_concat.txt"
        manifest.unlink(missing_ok=True)
        sigusr1 = getattr(signal, "SIGUSR1", None)
        if sigusr1 is None:
            raise RuntimeError("Replay signal not supported on this OS")
        proc.send_signal(sigusr1)

        deadline = time.monotonic() + 4.0
        while time.monotonic() < deadline:
            if manifest.is_file() and manifest.stat().st_size > 0:
                break
            time.sleep(0.05)

        if not manifest.is_file() or manifest.stat().st_size == 0:
            raise RuntimeError("Replay buffer has no segments ready yet")

        out_dir = ensure_user_dir(cfg["output_dir"])
        prefix = sanitize_game_prefix(app_name) if cfg.get("include_game_name", True) else "DeckRec"
        stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
        stem = f"{prefix}_Replay_{replay_sec}s_{stamp}"
        final_out = out_dir / f"{stem}.mp4"
        idx = 1
        while final_out.exists():
            final_out = out_dir / f"{stem}_{idx}.mp4"
            idx += 1

        stage = out_dir / f".replay.tmp.{os.getpid()}.mp4"
        stage.unlink(missing_ok=True)
        try:
            res = subprocess.run(
                [
                    self.ffmpeg_bin,
                    "-y",
                    "-v", "error",
                    "-f", "concat",
                    "-safe", "0",
                    "-i", str(manifest),
                    "-c", "copy",
                    "-movflags", "+faststart",
                    str(stage),
                ],
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
            if res.returncode != 0 or not stage.is_file() or stage.stat().st_size == 0:
                raise RuntimeError((res.stderr or "").strip() or "Failed to assemble replay clip")
            os.replace(stage, final_out)
            chown_user_file(final_out)
            return _build_recording_item(final_out, out_dir)
        finally:
            stage.unlink(missing_ok=True)
            manifest.unlink(missing_ok=True)

    def probe_display(self, fallback_rotation: int = 0) -> dict[str, Any]:
        """Probe active DRM connector & resolved orientation using deckrec-engine --probe."""
        if not self.engine_bin.is_file() or os.name == "nt":
            return {}
        try:
            proc = subprocess.run(
                [str(self.engine_bin), "--probe", "--fallback-rotation", str(int(fallback_rotation))],
                capture_output=True,
                text=True,
                timeout=2.0,
                env=self._build_env(),
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                data = json.loads(proc.stdout.strip().splitlines()[-1])
                if isinstance(data, dict):
                    return data
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
        return {}

    def start(
        self,
        raw_settings: dict[str, Any],
        *,
        app_name: str | None = None,
        selftest_sec: float | None = None,
        selftest_plane_rot: int | None = None,
        cached_probe: dict[str, Any] | None = None,
        extra_env: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                raise RuntimeError("A recording is already in progress")
            if self._finalizing:
                raise RuntimeError("Previous recording is still finalizing")
            if not self.engine_bin.is_file():
                raise FileNotFoundError(f"Capture engine not found: {self.engine_bin}")

            cfg = sanitize_settings(raw_settings)
            caps = self.capabilities()
            out_dir = ensure_user_dir(cfg["output_dir"])
            free = shutil.disk_usage(out_dir).free
            if free < 256 * 1024 * 1024:
                raise RuntimeError("Insufficient free space (< 256 MB) in output directory")

            allowed_fps = caps.get("fps_options") or [30, 60]
            eff_fps = cfg["fps"] if cfg["fps"] in allowed_fps else (30 if cfg["fps"] <= 35 else 60)

            ext = PROFILE_EXT[cfg["profile"]]
            prefix = sanitize_game_prefix(app_name) if cfg.get("include_game_name", True) else "DeckRec"
            stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            stem = f"{prefix}_{stamp}_{cfg['res_mode']}_{eff_fps}fps"
            final_out = out_dir / f"{stem}{ext}"
            counter = 1
            while final_out.exists():
                final_out = out_dir / f"{stem}_{counter}{ext}"
                counter += 1

            replay_sec = int(cfg.get("replay_sec") or 0) if (caps.get("replay_buffer") and not selftest_sec) else 0
            replay_dir: Path | None = None
            if replay_sec > 0:
                replay_dir = Path(tempfile.mkdtemp(prefix="deckrec-replay-"))
                temp_out = replay_dir / "ring.ts"
            else:
                temp_out = out_dir / f".recording.tmp.{os.getpid()}{ext}"
                temp_out.unlink(missing_ok=True)

            fd_sf, sf_name = tempfile.mkstemp(prefix="deckrec-status-", suffix=".json")
            os.close(fd_sf)
            status_file = Path(sf_name)

            fd_log, log_name = tempfile.mkstemp(prefix="deckrec-engine-", suffix=".log")
            os.close(fd_log)
            stderr_log = Path(log_name)

            effective_rotation = "auto" if cfg.get("auto_rotation", True) else str(cfg.get("manual_rotation") or "0")
            fallback_rot = 0
            if effective_rotation == "auto" and not selftest_sec:
                probed = cached_probe if cached_probe else self.probe_display()
                if probed and int(probed.get("panel_orientation") or 0) == 0:
                    fallback_rot = _detect_compositor_fallback_rotation(
                        str(probed.get("display") or ""),
                        bool(probed.get("is_external")),
                    )

            cmd = [
                str(self.engine_bin),
                "--output", str(temp_out),
                "--res-mode", cfg["res_mode"],
                "--fps", str(eff_fps),
                "--profile", cfg["profile"],
                "--include-overlays", "1" if cfg["include_overlays"] else "0",
                "--include-cursor", "1" if cfg["include_cursor"] else "0",
                "--audio", "1" if cfg["audio_system"] else "0",
                "--mic", "1" if cfg["audio_mic"] else "0",
                "--rotation", effective_rotation,
                "--fallback-rotation", str(fallback_rot),
                "--status-file", str(status_file),
            ]
            if caps.get("mic_gain"):
                cmd += ["--mic-gain", f"{float(cfg.get('mic_gain', 0.9)):.2f}"]
            if caps.get("separate_audio_tracks") and cfg.get("separate_audio_tracks"):
                cmd += ["--separate-audio-tracks", "1"]
            if replay_sec > 0 and replay_dir is not None:
                cmd += ["--replay-sec", str(replay_sec), "--replay-dir", str(replay_dir)]
            if selftest_sec is not None and selftest_sec > 0:
                cmd += ["--selftest", "--selftest-sec", f"{selftest_sec:.2f}"]
                if selftest_plane_rot is not None:
                    cmd += ["--selftest-plane-rot", str(int(selftest_plane_rot))]

            env = self._build_env()
            if extra_env:
                env.update(extra_env)

            log_fp = stderr_log.open("w", encoding="utf-8")
            try:
                proc = subprocess.Popen(
                    cmd,
                    stdout=log_fp,
                    stderr=subprocess.STDOUT,
                    env=env,
                    text=True,
                    start_new_session=True,
                )
            finally:
                log_fp.close()

            self._proc = proc
            self._status_file = status_file
            self._temp_output = temp_out
            self._final_output = final_out
            self._stderr_log = stderr_log
            self._replay_dir = replay_dir
            self._replay_sec = replay_sec
            self._start_time = time.monotonic()
            self._last_error = ""
            self._auto_stop_reason = ""
            self._selftest_active = bool(selftest_sec)
            self._live_status = {"frames": 0, "fps": 0.0, "bytes": 0, "elapsed_sec": 0.0}
            self._settings = cfg

            # Brief startup health check so immediate errors surface cleanly
            for _ in range(100):
                if proc.poll() is not None or (status_file.exists() and status_file.stat().st_size > 0):
                    break
                time.sleep(0.02)
            rc = proc.poll()
            if rc is not None and selftest_sec is None:
                self._finish_process(proc, rc)
                raise RuntimeError(self._last_error or f"Capture engine exited immediately ({rc})")

            if proc.poll() is None:
                t = threading.Thread(target=self._watch_process, args=(proc,), daemon=True)
                t.start()
                self._monitor_thread = t
            else:
                self._finish_process(proc, proc.returncode)

            return self.status()

    def stop(self, timeout_sec: float = 12.0) -> dict[str, Any]:
        with self._lock:
            proc = self._proc
            t = self._monitor_thread
        if proc is None:
            if self._finalizing and t is not None:
                t.join(timeout=timeout_sec)
            return {"stopped": True, "recording": self._last_completed, "error": self._last_error}

        if proc.poll() is None:
            try:
                proc.send_signal(signal.SIGINT)
            except ProcessLookupError:
                pass
            deadline = time.monotonic() + timeout_sec
            while proc.poll() is None and time.monotonic() < deadline:
                time.sleep(0.05)
            if proc.poll() is None:
                try:
                    proc.terminate()
                except ProcessLookupError:
                    pass
                try:
                    proc.wait(timeout=3.0)
                except subprocess.TimeoutExpired:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                    proc.wait(timeout=2.0)

        if t is not None:
            t.join(timeout=max(timeout_sec, 5.0))
        else:
            self._finish_process(proc, proc.returncode or 0)

        with self._lock:
            if self._last_error and self._last_completed is None:
                raise RuntimeError(self._last_error)
            return {"stopped": True, "recording": self._last_completed, "error": self._last_error}

    def status(self) -> dict[str, Any]:
        with self._lock:
            proc = self._proc
            running = proc is not None and proc.poll() is None
            live = self._read_status_file() if running else {}
            if live:
                self._live_status = live
            data = dict(live or self._live_status)
            size_bytes = int(data.get("bytes") or 0)
            if size_bytes == 0 and running and self._temp_output and self._temp_output.is_file():
                try:
                    size_bytes = self._temp_output.stat().st_size
                except OSError:
                    pass
            return {
                "recording": running,
                "finalizing": self._finalizing,
                "replay_active": running and self._replay_sec > 0,
                "replay_sec": self._replay_sec if running else 0,
                "elapsed_sec": round(float(data.get("elapsed_sec") or (time.monotonic() - self._start_time if running else 0.0)), 1),
                "frames": int(data.get("frames") or 0),
                "fps": round(float(data.get("fps") or 0.0), 1),
                "bytes": size_bytes,
                "size_mb": round(size_bytes / (1024 * 1024), 2),
                "width": int(data.get("width") or 0),
                "height": int(data.get("height") or 0),
                "codec": str(data.get("codec") or ""),
                "active_planes": int(data.get("active_planes") or 0),
                "dropped_frames": int(data.get("dropped_frames") or 0),
                "display": str(data.get("display") or ""),
                "detected_rotation": int(data.get("detected_rotation") or 0),
                "output_path": str(self._final_output) if running and self._final_output else "",
                "last_completed": self._last_completed,
                "last_error": self._last_error,
                "auto_stop_reason": self._auto_stop_reason,
            }

    def shutdown(self) -> None:
        with self._lock:
            running = self._proc is not None and self._proc.poll() is None
        if running:
            try:
                self.stop(timeout_sec=8.0)
            except Exception:
                pass
