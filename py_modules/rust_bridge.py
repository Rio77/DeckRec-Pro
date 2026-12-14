"""Bridge to the optional native Rust binary `bin/deckrec-core` with safe Python fallback."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
from typing import Any, Callable


PLUGIN_ROOT = Path(__file__).resolve().parents[1]


def find_rust_core_bin(plugin_dir: str | Path | None = None) -> Path | None:
    """Return path to executable `bin/deckrec-core` if compiled for the current OS."""
    base = Path(plugin_dir) if plugin_dir else PLUGIN_ROOT
    candidates = [base / "bin" / "deckrec-core"]
    if os.name == "nt":
        candidates.insert(0, base / "bin" / "deckrec-core.exe")
    for cand in candidates:
        if cand.is_file() and os.access(cand, os.X_OK):
            # Avoid accidentally running an ELF Linux binary on Windows or vice versa
            try:
                head = cand.read_bytes()[:4]
            except OSError:
                continue
            if os.name == "nt" and head[:2] != b"MZ":
                continue
            if os.name != "nt" and head != b"\x7fELF":
                continue
            return cand
    return None


def rust_copy_verify(
    core_bin: Path,
    src: Path,
    dst_tmp: Path,
    *,
    cancel_event: threading.Event,
    on_progress: Callable[[int, float, bool], None],
    check_device: Callable[[], None],
) -> bool:
    """Run `deckrec-core copy-verify <src> <dst_tmp>` streaming progress to callback.

    Returns True on verified success, raises ValueError/InterruptedError on failure.
    """
    proc = subprocess.Popen(
        [str(core_bin), "copy-verify", str(src), str(dst_tmp)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    ok_verified = False
    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            if cancel_event.is_set():
                proc.terminate()
                raise InterruptedError()
            check_device()
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("ok"):
                ok_verified = True
                on_progress(int(msg.get("done") or 0), 0.0, False)
            elif "done" in msg:
                on_progress(
                    int(msg.get("done") or 0),
                    float(msg.get("speed") or 0.0),
                    bool(msg.get("verifying")),
                )
        rc = proc.wait()
        if cancel_event.is_set():
            raise InterruptedError()
        if rc != 0 or not ok_verified:
            err = (proc.stderr.read() if proc.stderr else "").strip()
            if "HASH" in err:
                raise ValueError("HASH")
            raise OSError(err or f"deckrec-core copy-verify failed ({rc})")
        return True
    finally:
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2.0)
            except (OSError, subprocess.TimeoutExpired):
                try:
                    proc.kill()
                except OSError:
                    pass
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


def rust_prune_thumbs(
    core_bin: Path,
    cache_dir: Path,
    keep_names: set[str],
    min_age_sec: int = 300,
) -> dict[str, Any] | None:
    """Delegate orphan thumbnail cleanup to `deckrec-core prune-thumbs`."""
    fd, tmp_name = tempfile.mkstemp(prefix="deckrec-keep-", suffix=".txt")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            for name in sorted(keep_names):
                fp.write(f"{name}\n")
        res = subprocess.run(
            [str(core_bin), "prune-thumbs", str(cache_dir), str(tmp_path), str(int(min_age_sec))],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            data = json.loads(res.stdout.strip().splitlines()[-1])
            if isinstance(data, dict):
                return data
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None
    finally:
        tmp_path.unlink(missing_ok=True)
    return None
