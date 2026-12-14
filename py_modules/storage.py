"""Storage discovery, ffprobe metadata cache, thumbnail GC, and safe file operations for DeckRec Pro."""
from __future__ import annotations

import base64
import hashlib
import json
import os
try:
    import pwd
except ImportError:  # pragma: no cover - Windows test host fallback
    pwd = None  # type: ignore[assignment]
import re
import shutil
import struct
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from .rust_bridge import find_rust_core_bin, rust_prune_thumbs
from .settings import DEFAULT_OUTPUT_DIR, USER_HOME

VIDEO_EXTENSIONS = frozenset({".mp4", ".mkv"})
IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif"})
DEFAULT_SNAPSHOTS_DIR = os.path.join(USER_HOME, "Pictures", "DeckRec")
FFMPEG_BIN = "/usr/bin/ffmpeg"
FFPROBE_BIN = "/usr/bin/ffprobe"
MEDIA_ROOT = "/run/media/deck"
_INVALID_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RECOVERABLE_RE = re.compile(r"^\.recording\.tmp\.(\d+)\.(mp4|mkv)$", re.IGNORECASE)
_SNAPSHOT_STEM_RE = re.compile(r"^(.+?)_(?:snap|gif)_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?$")

_PROBE_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def _is_root() -> bool:
    geteuid = getattr(os, "geteuid", None)
    return bool(geteuid is not None and geteuid() == 0)


def deck_uid_gid() -> tuple[int, int]:
    """Return the desktop user UID/GID ('deck' or 1000:1000)."""
    if pwd is None or not hasattr(pwd, "getpwnam"):
        return 1000, 1000
    try:
        pw = pwd.getpwnam("deck")
        return pw.pw_uid, pw.pw_gid
    except KeyError:
        return 1000, 1000


def ensure_user_dir(path: str | Path) -> Path:
    """Create a directory and set deck:deck ownership when running as root."""
    p = Path(path)
    uid, gid = deck_uid_gid()
    missing: list[Path] = []
    cur = p
    while not cur.exists() and cur != cur.parent:
        missing.append(cur)
        cur = cur.parent
    p.mkdir(parents=True, exist_ok=True)
    if _is_root():
        for created in reversed(missing):
            try:
                os.chown(created, uid, gid)
            except OSError:
                pass
    return p


def chown_user_file(path: str | Path) -> None:
    """Ensure recorded/compressed files are readable/writable by deck user."""
    p = Path(path)
    if _is_root() and p.exists():
        uid, gid = deck_uid_gid()
        try:
            os.chown(p, uid, gid)
            p.chmod(0o644)
        except OSError:
            pass


def _disk_free_bytes(path: Path) -> int:
    cur = path
    while not cur.exists() and cur != cur.parent:
        cur = cur.parent
    try:
        return shutil.disk_usage(cur).free
    except OSError:
        return 0


def discover_storage_targets(
    current_output_dir: str | None = None,
    media_root: str | Path = MEDIA_ROOT,
) -> list[dict[str, Any]]:
    """Return available recording directories (internal SSD + removable drives)."""
    targets: list[dict[str, Any]] = []
    seen_resolved: set[str] = set()

    def add_target(path_str: str, label: str, kind: str) -> None:
        p = Path(path_str)
        res = str(p.resolve(strict=False))
        if res in seen_resolved:
            return
        seen_resolved.add(res)
        free_bytes = _disk_free_bytes(p)
        targets.append({
            "path": str(p),
            "label": label,
            "kind": kind,
            "free_gb": round(free_bytes / (1024**3), 2),
            "free_bytes": free_bytes,
        })

    add_target(DEFAULT_OUTPUT_DIR, "SSD Interno (Videos/DeckRec)", "internal")

    mroot = Path(media_root)
    if mroot.is_dir():
        try:
            for entry in sorted(mroot.iterdir(), key=lambda e: e.name.lower()):
                if entry.name.startswith(".") or entry.is_symlink() or not entry.is_dir():
                    continue
                if os.path.ismount(entry) or any(entry.iterdir()):
                    add_target(str(entry / "DeckRec"), f"{entry.name} (SD / Externo)", "removable")
        except OSError:
            pass

    if current_output_dir:
        add_target(current_output_dir, f"Personalizada ({Path(current_output_dir).name})", "custom")

    return targets


def allowed_storage_roots(
    current_output_dir: str | None = None,
    media_root: str | Path = MEDIA_ROOT,
) -> list[Path]:
    """Return resolved directory Paths permitted for listing/deletion/compression."""
    roots: list[Path] = []
    for t in discover_storage_targets(current_output_dir=current_output_dir, media_root=media_root):
        roots.append(Path(t["path"]).resolve(strict=False))
    return roots


def is_safe_video_path(path_str: str, roots: list[Path]) -> Path | None:
    """Validate that path_str resolves to a regular .mp4/.mkv file inside allowed roots."""
    if not path_str:
        return None
    raw = Path(path_str)
    if raw.is_symlink():
        return None
    try:
        resolved = raw.resolve(strict=True)
    except OSError:
        return None
    if not resolved.is_file() or resolved.suffix.lower() not in VIDEO_EXTENSIONS:
        return None
    for r in roots:
        if resolved == r:
            continue
        try:
            if resolved.is_relative_to(r):
                return resolved
        except ValueError:
            continue
    return None


def is_safe_recoverable_path(path_str: str, roots: list[Path]) -> Path | None:
    """Validate that path_str is an orphaned .recording.tmp.<pid>.(mp4|mkv) inside allowed roots."""
    safe = is_safe_video_path(path_str, roots)
    if safe is None:
        return None
    if not _RECOVERABLE_RE.match(safe.name):
        return None
    return safe


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        return pid == os.getpid()
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def list_recoverable_recordings(
    dirs: list[str | Path],
    *,
    active_temp_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Find interrupted .recording.tmp.<pid>.(mp4|mkv) files whose process is no longer alive."""
    active_res = str(active_temp_path.resolve(strict=False)) if active_temp_path else ""
    found: list[dict[str, Any]] = []
    seen: set[str] = set()
    for d in dirs:
        dp = Path(d)
        if not dp.is_dir():
            continue
        try:
            entries = list(dp.iterdir())
        except OSError:
            continue
        for p in entries:
            m = _RECOVERABLE_RE.match(p.name)
            if not m or p.is_symlink() or not p.is_file():
                continue
            res = str(p.resolve(strict=False))
            if res in seen or res == active_res:
                continue
            seen.add(res)
            pid = int(m.group(1))
            if _pid_alive(pid):
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            if st.st_size <= 0:
                continue
            found.append({
                "path": str(p),
                "filename": p.name,
                "directory": str(dp),
                "size_bytes": st.st_size,
                "size_mb": round(st.st_size / (1024 * 1024), 2),
                "mtime": st.st_mtime,
            })
    found.sort(key=lambda x: x["mtime"], reverse=True)
    return found


def _parse_fps(rate_str: str | None) -> float:
    if not rate_str or rate_str in ("0/0", "N/A"):
        return 0.0
    if "/" in rate_str:
        num_s, den_s = rate_str.split("/", 1)
        try:
            den = float(den_s)
            return round(float(num_s) / den, 2) if den > 0 else 0.0
        except ValueError:
            return 0.0
    try:
        return round(float(rate_str), 2)
    except ValueError:
        return 0.0


def probe_video(path: Path, ffprobe_bin: str = FFPROBE_BIN) -> dict[str, Any]:
    """Return cached ffprobe video/audio/duration metadata."""
    try:
        st = path.stat()
    except OSError:
        return {}
    key = (str(path), st.st_mtime_ns, st.st_size)
    cached = _PROBE_CACHE.get(key)
    if cached is not None:
        return dict(cached)

    meta: dict[str, Any] = {
        "duration_sec": 0.0,
        "width": 0,
        "height": 0,
        "fps": 0.0,
        "video_codec": "",
        "audio_codec": "",
        "bitrate_kbps": 0,
    }
    if not os.path.isfile(ffprobe_bin):
        return meta

    try:
        proc = subprocess.run(
            [
                ffprobe_bin,
                "-v", "quiet",
                "-print_format", "json",
                "-show_format",
                "-show_streams",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            data = json.loads(proc.stdout)
            fmt = data.get("format") or {}
            try:
                meta["duration_sec"] = round(float(fmt.get("duration") or 0.0), 2)
            except (TypeError, ValueError):
                pass
            try:
                br = int(fmt.get("bit_rate") or 0)
                meta["bitrate_kbps"] = br // 1000 if br > 0 else 0
            except (TypeError, ValueError):
                pass
            for stream in data.get("streams") or []:
                ctype = stream.get("codec_type")
                if ctype == "video" and not meta["video_codec"]:
                    meta["video_codec"] = str(stream.get("codec_name") or "")
                    meta["width"] = int(stream.get("width") or 0)
                    meta["height"] = int(stream.get("height") or 0)
                    fps = _parse_fps(stream.get("avg_frame_rate")) or _parse_fps(stream.get("r_frame_rate"))
                    meta["fps"] = fps
                elif ctype == "audio" and not meta["audio_codec"]:
                    meta["audio_codec"] = str(stream.get("codec_name") or "")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass

    if len(_PROBE_CACHE) > 256:
        _PROBE_CACHE.clear()
    _PROBE_CACHE[key] = dict(meta)
    return meta


def _build_recording_item(
    p: Path,
    directory: Path,
    *,
    ffprobe_bin: str = FFPROBE_BIN,
) -> dict[str, Any]:
    """Serialize a recording Path with cached ffprobe metadata."""
    st = p.stat()
    meta = probe_video(p, ffprobe_bin=ffprobe_bin)
    name = p.name
    vcodec = str(meta.get("video_codec") or "").lower()
    return {
        "path": str(p),
        "filename": name,
        "directory": str(directory),
        "size_bytes": st.st_size,
        "size_mb": round(st.st_size / (1024 * 1024), 2),
        "mtime": st.st_mtime,
        "already_compressed": (
            ".compressed." in name
            or "_compressed" in p.stem
            or vcodec in ("hevc", "h265", "av1")
        ),
        **meta,
    }


def list_recordings(
    dirs: list[str | Path],
    *,
    ffprobe_bin: str = FFPROBE_BIN,
    limit: int = 200,
) -> list[dict[str, Any]]:
    """List recorded video files sorted newest first."""
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for d in dirs:
        dp = Path(d)
        if not dp.is_dir():
            continue
        try:
            entries = list(dp.iterdir())
        except OSError:
            continue
        for p in entries:
            name = p.name
            if ".tmp." in name or name.startswith(".") or p.is_symlink() or not p.is_file():
                continue
            if p.suffix.lower() not in VIDEO_EXTENSIONS:
                continue
            res = str(p.resolve(strict=False))
            if res in seen:
                continue
            seen.add(res)
            try:
                items.append(_build_recording_item(p, dp, ffprobe_bin=ffprobe_bin))
            except OSError:
                continue
    items.sort(key=lambda x: x["mtime"], reverse=True)
    return items[:limit]


def thumbnail_cache_filename(path: Path) -> str | None:
    """Return the deterministic cached JPEG filename for a recording path."""
    try:
        st = path.stat()
    except OSError:
        return None
    digest = hashlib.sha256(f"{path}:{st.st_mtime_ns}:{st.st_size}:v2_640".encode("utf-8")).hexdigest()[:24]
    return f"{digest}.jpg"


def prune_orphan_thumbnails(
    dirs: list[str | Path],
    cache_dir: Path,
    *,
    min_age_sec: int = 300,
) -> dict[str, int]:
    """Remove cached .jpg thumbnails and strip_* dirs that no longer match any active recording."""
    if not cache_dir.is_dir():
        return {"removed": 0, "kept": 0}

    keep: set[str] = set()
    keep_strips: set[str] = set()
    for d in dirs:
        dp = Path(d)
        if not dp.is_dir():
            continue
        try:
            for p in dp.iterdir():
                if p.name.startswith(".") or ".tmp." in p.name or p.is_symlink() or not p.is_file():
                    continue
                if p.suffix.lower() not in VIDEO_EXTENSIONS:
                    continue
                fn = thumbnail_cache_filename(p.resolve(strict=False))
                if fn:
                    keep.add(fn)
                    keep_strips.add(f"strip_{fn[:-4]}")
        except OSError:
            continue

    core_bin = find_rust_core_bin()
    removed = 0
    kept = 0
    if core_bin is not None:
        res = rust_prune_thumbs(core_bin, cache_dir, keep, min_age_sec=min_age_sec)
        if res is not None:
            removed = int(res.get("removed") or 0)
            kept = int(res.get("kept") or 0)
            # Also prune orphan strip_* dirs below
            now = time.time()
            try:
                for entry in cache_dir.iterdir():
                    if entry.is_dir() and entry.name.startswith("strip_") and entry.name not in keep_strips:
                        try:
                            age = now - entry.stat().st_mtime
                            if min_age_sec <= 0 or age >= min_age_sec:
                                shutil.rmtree(entry, ignore_errors=True)
                        except OSError:
                            pass
            except OSError:
                pass
            return {"removed": removed, "kept": kept}

    now = time.time()
    try:
        for entry in cache_dir.iterdir():
            name = entry.name
            if entry.is_dir() and name.startswith("strip_"):
                if name in keep_strips:
                    continue
                try:
                    age = now - entry.stat().st_mtime
                    if min_age_sec <= 0 or age >= min_age_sec:
                        shutil.rmtree(entry, ignore_errors=True)
                except OSError:
                    pass
                continue
            if not name.endswith(".jpg") or name.startswith(".") or not entry.is_file():
                continue
            if name in keep:
                kept += 1
                continue
            try:
                age = now - entry.stat().st_mtime
                if min_age_sec > 0 and age < min_age_sec:
                    kept += 1
                    continue
                entry.unlink(missing_ok=True)
                removed += 1
            except OSError:
                continue
    except OSError:
        pass
    return {"removed": removed, "kept": kept}


def generate_thumbnail(
    path: Path,
    cache_dir: Path,
    *,
    ffmpeg_bin: str = FFMPEG_BIN,
    ffprobe_bin: str = FFPROBE_BIN,
) -> Path | None:
    """Generate and cache a JPEG thumbnail for a recording file."""
    fname = thumbnail_cache_filename(path)
    if not fname:
        return None
    digest = fname[:-4]

    cache_dir.mkdir(parents=True, exist_ok=True)
    dst = cache_dir / fname
    if dst.is_file() and dst.stat().st_size > 0:
        return dst

    if not os.path.isfile(ffmpeg_bin):
        return None

    meta = probe_video(path, ffprobe_bin=ffprobe_bin)
    duration = float(meta.get("duration_sec") or 0.0)
    seek_sec = min(2.0, duration * 0.15) if duration > 0.2 else 0.0

    tmp = cache_dir / f".{digest}.tmp.{os.getpid()}.jpg"
    for attempt_seek in ([seek_sec, 0.0] if seek_sec > 0.0 else [0.0]):
        tmp.unlink(missing_ok=True)
        try:
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-v", "error",
                    "-ss", f"{attempt_seek:.2f}",
                    "-i", str(path),
                    "-frames:v", "1",
                    "-vf", "scale=640:-2",
                    "-q:v", "4",
                    str(tmp),
                ],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            if proc.returncode == 0 and tmp.is_file() and tmp.stat().st_size > 0:
                os.replace(tmp, dst)
                chown_user_file(dst)
                return dst
        except (OSError, subprocess.TimeoutExpired):
            pass
        finally:
            tmp.unlink(missing_ok=True)
    return None


def get_thumbnail_data_url(
    path_str: str,
    roots: list[Path],
    cache_dir: Path,
    *,
    custom_thumb_path: Path | None = None,
    ffmpeg_bin: str = FFMPEG_BIN,
    ffprobe_bin: str = FFPROBE_BIN,
) -> str:
    """Return base64 JPEG data URL for a validated recording path."""
    safe = is_safe_video_path(path_str, roots)
    if safe is None:
        return ""
    if custom_thumb_path is not None and custom_thumb_path.is_file() and custom_thumb_path.stat().st_size > 0:
        try:
            raw = custom_thumb_path.read_bytes()
            if raw:
                return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
        except OSError:
            pass
    thumb = generate_thumbnail(safe, cache_dir, ffmpeg_bin=ffmpeg_bin, ffprobe_bin=ffprobe_bin)
    if thumb is None or not thumb.is_file():
        return ""
    try:
        raw = thumb.read_bytes()
    except OSError:
        return ""
    if not raw:
        return ""
    return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")


def rename_recording(
    path_str: str,
    new_name: str,
    roots: list[Path],
    *,
    ffprobe_bin: str = FFPROBE_BIN,
) -> dict[str, Any]:
    """Safely rename a recording file within the same directory, preserving extension."""
    safe = is_safe_video_path(path_str, roots)
    if safe is None:
        raise ValueError("Invalid or disallowed recording path")

    cleaned = (new_name or "").strip()
    if not cleaned or len(cleaned) > 180 or cleaned.startswith(".") or ".." in cleaned:
        raise ValueError("Invalid recording name")
    if _INVALID_FILENAME_RE.search(cleaned):
        raise ValueError("Recording name contains invalid characters")

    orig_ext = safe.suffix
    if cleaned.lower().endswith(orig_ext.lower()):
        stem = cleaned[: len(cleaned) - len(orig_ext)].strip()
    else:
        stem = cleaned

    if not stem or stem.startswith(".") or ".." in stem:
        raise ValueError("Invalid recording name")

    target_name = f"{stem}{orig_ext}"
    target = safe.with_name(target_name)
    if target == safe:
        return _build_recording_item(safe, safe.parent, ffprobe_bin=ffprobe_bin)
    if target.exists():
        raise FileExistsError("A recording with that name already exists")

    os.rename(safe, target)
    chown_user_file(target)
    return _build_recording_item(target, target.parent, ffprobe_bin=ffprobe_bin)


def delete_recording(path_str: str, roots: list[Path]) -> bool:
    """Safely delete a recording validated inside allowed roots."""
    safe = is_safe_video_path(path_str, roots)
    if safe is None:
        raise ValueError("Invalid or disallowed recording path")
    safe.unlink()
    return True


def delete_recordings(paths: list[str], roots: list[Path]) -> dict[str, Any]:
    """Safely delete multiple recordings inside allowed roots."""
    deleted: list[str] = []
    failed: list[dict[str, str]] = []
    seen: set[str] = set()
    for p in paths:
        if not isinstance(p, str) or p in seen:
            continue
        seen.add(p)
        try:
            delete_recording(p, roots)
            deleted.append(p)
        except Exception as exc:
            failed.append({"path": p, "error": str(exc)})
    return {"deleted": deleted, "failed": failed}


def is_safe_snapshot_path(
    path_str: str,
    snapshots_dir: str | Path = DEFAULT_SNAPSHOTS_DIR,
) -> Path | None:
    """Validate that path_str resolves to an image file inside snapshots_dir."""
    if not path_str:
        return None
    raw = Path(path_str)
    if raw.is_symlink():
        return None
    try:
        root_res = Path(snapshots_dir).resolve(strict=False)
        resolved = raw.resolve(strict=True)
    except OSError:
        return None
    if not resolved.is_file() or resolved.suffix.lower() not in IMAGE_EXTENSIONS:
        return None
    if resolved == root_res:
        return None
    try:
        if resolved.is_relative_to(root_res):
            return resolved
    except ValueError:
        return None
    return None


def _read_image_dimensions(path: Path) -> tuple[int, int]:
    """Read width and height from PNG IHDR or GIF header without external dependencies."""
    try:
        with path.open("rb") as fp:
            hdr = fp.read(24)
        if len(hdr) >= 24 and hdr[:8] == b"\x89PNG\r\n\x1a\n" and hdr[12:16] == b"IHDR":
            w, h = struct.unpack(">II", hdr[16:24])
            return int(w), int(h)
        if len(hdr) >= 10 and hdr[:6] in (b"GIF87a", b"GIF89a"):
            w, h = struct.unpack("<HH", hdr[6:10])
            return int(w), int(h)
    except (OSError, struct.error):
        pass
    return 0, 0


def _extract_snapshot_source_stem(filename: str) -> str:
    stem = Path(filename).stem
    m = _SNAPSHOT_STEM_RE.match(stem)
    return m.group(1) if m else ""


def _build_snapshot_item(p: Path, directory: Path) -> dict[str, Any]:
    st = p.stat()
    w, h = _read_image_dimensions(p)
    return {
        "path": str(p),
        "filename": p.name,
        "directory": str(directory),
        "size_bytes": st.st_size,
        "size_mb": round(st.st_size / (1024 * 1024), 2),
        "mtime": st.st_mtime,
        "width": w,
        "height": h,
        "source_stem": _extract_snapshot_source_stem(p.name),
    }


def list_snapshots(
    snapshots_dir: str | Path = DEFAULT_SNAPSHOTS_DIR,
    *,
    video_stem: str | None = None,
    limit: int = 300,
) -> list[dict[str, Any]]:
    """List captured snapshot images sorted newest first."""
    dp = Path(snapshots_dir)
    if not dp.is_dir():
        return []
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    stem_filter = str(video_stem or "").strip()
    try:
        entries = list(dp.iterdir())
    except OSError:
        return []
    for p in entries:
        name = p.name
        if ".tmp." in name or name.startswith(".") or p.is_symlink() or not p.is_file():
            continue
        if p.suffix.lower() not in IMAGE_EXTENSIONS:
            continue
        if stem_filter:
            src_stem = _extract_snapshot_source_stem(name)
            if src_stem != stem_filter and not p.stem.startswith((f"{stem_filter}_snap_", f"{stem_filter}_gif_")):
                continue
        res = str(p.resolve(strict=False))
        if res in seen:
            continue
        seen.add(res)
        try:
            items.append(_build_snapshot_item(p, dp))
        except OSError:
            continue
    items.sort(key=lambda x: x["mtime"], reverse=True)
    return items[:limit]


def rename_snapshot(
    path_str: str,
    new_name: str,
    snapshots_dir: str | Path = DEFAULT_SNAPSHOTS_DIR,
) -> dict[str, Any]:
    """Safely rename a snapshot image within snapshots_dir, preserving extension."""
    safe = is_safe_snapshot_path(path_str, snapshots_dir)
    if safe is None:
        raise ValueError("Invalid or disallowed snapshot path")

    cleaned = (new_name or "").strip()
    if not cleaned or len(cleaned) > 180 or cleaned.startswith(".") or ".." in cleaned:
        raise ValueError("Invalid snapshot name")
    if _INVALID_FILENAME_RE.search(cleaned):
        raise ValueError("Snapshot name contains invalid characters")

    orig_ext = safe.suffix
    if cleaned.lower().endswith(orig_ext.lower()):
        stem = cleaned[: len(cleaned) - len(orig_ext)].strip()
    else:
        stem = cleaned

    if not stem or stem.startswith(".") or ".." in stem:
        raise ValueError("Invalid snapshot name")

    target = safe.with_name(f"{stem}{orig_ext}")
    if target == safe:
        return _build_snapshot_item(safe, safe.parent)
    if target.exists():
        raise FileExistsError("A snapshot with that name already exists")

    os.rename(safe, target)
    chown_user_file(target)
    return _build_snapshot_item(target, target.parent)


def delete_snapshot(
    path_str: str,
    snapshots_dir: str | Path = DEFAULT_SNAPSHOTS_DIR,
) -> bool:
    """Safely delete a snapshot image inside snapshots_dir."""
    safe = is_safe_snapshot_path(path_str, snapshots_dir)
    if safe is None:
        raise ValueError("Invalid or disallowed snapshot path")
    safe.unlink()
    return True


def delete_snapshots(
    paths: list[str],
    snapshots_dir: str | Path = DEFAULT_SNAPSHOTS_DIR,
) -> dict[str, Any]:
    """Safely delete multiple snapshots inside snapshots_dir."""
    deleted: list[str] = []
    failed: list[dict[str, str]] = []
    seen: set[str] = set()
    for p in paths:
        if not isinstance(p, str) or p in seen:
            continue
        seen.add(p)
        try:
            delete_snapshot(p, snapshots_dir)
            deleted.append(p)
        except Exception as exc:
            failed.append({"path": p, "error": str(exc)})
    return {"deleted": deleted, "failed": failed}


def filmstrip_cache_dir(path: Path, cache_dir: Path) -> Path | None:
    """Return the deterministic filmstrip subdirectory for a recording path."""
    fn = thumbnail_cache_filename(path)
    if not fn:
        return None
    return cache_dir / f"strip_{fn[:-4]}"


def generate_filmstrip(
    path: Path,
    cache_dir: Path,
    *,
    count: int = 6,
    ffmpeg_bin: str = FFMPEG_BIN,
    ffprobe_bin: str = FFPROBE_BIN,
) -> list[Path]:
    """Generate and cache `count` uniformly sampled JPEG frames for animated preview & trim bar."""
    strip_dir = filmstrip_cache_dir(path, cache_dir)
    if strip_dir is None:
        return []
    count = max(1, min(12, int(count)))
    existing = [strip_dir / f"f{i}.jpg" for i in range(count)]
    if all(p.is_file() and p.stat().st_size > 0 for p in existing):
        return existing

    if not os.path.isfile(ffmpeg_bin):
        return []

    strip_dir.mkdir(parents=True, exist_ok=True)
    meta = probe_video(path, ffprobe_bin=ffprobe_bin)
    duration = float(meta.get("duration_sec") or 0.0)
    if duration > 0.5:
        timestamps = [
            round(duration * (0.06 + (0.88 * i / max(1, count - 1))), 2)
            for i in range(count)
        ]
    else:
        timestamps = [0.0 for _ in range(count)]

    out_paths: list[Path] = []
    for i, ts in enumerate(timestamps):
        dst = strip_dir / f"f{i}.jpg"
        if dst.is_file() and dst.stat().st_size > 0:
            out_paths.append(dst)
            continue
        tmp = strip_dir / f".f{i}.tmp.{os.getpid()}.jpg"
        tmp.unlink(missing_ok=True)
        try:
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-v", "error",
                    "-ss", f"{ts:.2f}",
                    "-i", str(path),
                    "-frames:v", "1",
                    "-vf", "scale=280:-2",
                    "-q:v", "6",
                    str(tmp),
                ],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            if proc.returncode == 0 and tmp.is_file() and tmp.stat().st_size > 0:
                os.replace(tmp, dst)
                chown_user_file(dst)
                out_paths.append(dst)
        except (OSError, subprocess.TimeoutExpired):
            pass
        finally:
            tmp.unlink(missing_ok=True)
    return out_paths


class MarkerStore:
    """Thread-safe JSON store for per-recording key moment bookmarks."""

    def __init__(self, settings_dir: str | Path) -> None:
        self.settings_dir = Path(settings_dir)
        self.file_path = self.settings_dir / "markers.json"
        self._lock = threading.Lock()
        self._data: dict[str, list[dict[str, Any]]] = self._load()

    def _load(self) -> dict[str, list[dict[str, Any]]]:
        if not self.file_path.is_file():
            return {}
        try:
            raw = json.loads(self.file_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(raw, dict):
            return {}
        cleaned: dict[str, list[dict[str, Any]]] = {}
        for k, v in raw.items():
            if not isinstance(k, str) or not k or not isinstance(v, list):
                continue
            cleaned[k] = self._normalize_list(v)
        return cleaned

    def _normalize_list(self, items: list[Any]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for entry in items:
            if not isinstance(entry, dict):
                continue
            try:
                t = round(max(0.0, float(entry.get("t") or 0.0)), 2)
            except (TypeError, ValueError):
                continue
            label = str(entry.get("label") or "").strip()[:60]
            if any(abs(existing["t"] - t) < 0.4 for existing in out):
                continue
            out.append({"t": t, "label": label})
        out.sort(key=lambda m: m["t"])
        return out[:64]

    def _save_locked(self) -> None:
        self.settings_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.file_path.with_name(f"{self.file_path.name}.tmp.{os.getpid()}")
        tmp.write_text(json.dumps(self._data, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self.file_path)

    def get(self, filename: str) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(m) for m in self._data.get(filename, [])]

    def counts(self) -> dict[str, int]:
        with self._lock:
            return {k: len(v) for k, v in self._data.items() if v}

    def set_all(self, filename: str, markers: list[dict[str, Any]]) -> list[dict[str, Any]]:
        with self._lock:
            norm = self._normalize_list(markers)
            if norm:
                self._data[filename] = norm
            else:
                self._data.pop(filename, None)
            self._save_locked()
            return [dict(m) for m in norm]

    def add(self, filename: str, t: float, label: str = "") -> list[dict[str, Any]]:
        with self._lock:
            cur = list(self._data.get(filename, []))
            cur.append({"t": t, "label": label})
            norm = self._normalize_list(cur)
            self._data[filename] = norm
            self._save_locked()
            return [dict(m) for m in norm]

    def remove(self, filename: str, t: float) -> list[dict[str, Any]]:
        with self._lock:
            cur = list(self._data.get(filename, []))
            if not cur:
                return []
            best_idx = -1
            best_diff = 1.01
            for i, m in enumerate(cur):
                diff = abs(float(m["t"]) - float(t))
                if diff <= best_diff:
                    best_diff = diff
                    best_idx = i
            if best_idx >= 0:
                cur.pop(best_idx)
                if cur:
                    self._data[filename] = cur
                else:
                    self._data.pop(filename, None)
                self._save_locked()
            return [dict(m) for m in self._data.get(filename, [])]

    def rename(self, old_name: str, new_name: str) -> None:
        if old_name == new_name:
            return
        with self._lock:
            if old_name in self._data:
                self._data[new_name] = self._data.pop(old_name)
                self._save_locked()

    def delete(self, filename: str) -> None:
        with self._lock:
            if filename in self._data:
                self._data.pop(filename, None)
                self._save_locked()


class CustomThumbnailStore:
    """Thread-safe JSON & JPEG store for custom 16:9 recording thumbnails."""

    def __init__(self, settings_dir: str | Path) -> None:
        self.settings_dir = Path(settings_dir)
        self.thumbs_dir = self.settings_dir / "custom_thumbs"
        self.file_path = self.settings_dir / "custom_thumbs.json"
        self._lock = threading.Lock()
        self._data: dict[str, str] = self._load()

    def _load(self) -> dict[str, str]:
        if not self.file_path.is_file():
            return {}
        try:
            raw = json.loads(self.file_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(raw, dict):
            return {}
        cleaned: dict[str, str] = {}
        for k, v in raw.items():
            if isinstance(k, str) and k and isinstance(v, str) and v and "/" not in v and "\\" not in v:
                cleaned[k] = v
        return cleaned

    def _save_locked(self) -> None:
        self.settings_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.file_path.with_name(f"{self.file_path.name}.tmp.{os.getpid()}")
        tmp.write_text(json.dumps(self._data, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self.file_path)

    def _cleanup_unreferenced_locked(self, thumb_name: str | None) -> None:
        if not thumb_name or thumb_name in self._data.values():
            return
        try:
            (self.thumbs_dir / thumb_name).unlink(missing_ok=True)
        except OSError:
            pass

    def get_path(self, video_filename: str) -> Path | None:
        with self._lock:
            fname = self._data.get(video_filename)
        if not fname:
            return None
        p = self.thumbs_dir / fname
        try:
            if p.is_file() and p.stat().st_size > 0:
                return p
        except OSError:
            pass
        return None

    def versions(self) -> dict[str, int]:
        with self._lock:
            snapshot = dict(self._data)
        out: dict[str, int] = {}
        for vname, fname in snapshot.items():
            p = self.thumbs_dir / fname
            try:
                st = p.stat()
                if st.st_size > 0:
                    out[vname] = int(st.st_mtime_ns)
            except OSError:
                continue
        return out

    def _render_cover_jpeg(
        self,
        cmd_prefix: list[str],
        video_filename: str,
        *,
        ffmpeg_bin: str = FFMPEG_BIN,
    ) -> tuple[Path, int]:
        if not os.path.isfile(ffmpeg_bin):
            raise FileNotFoundError(f"ffmpeg not found: {ffmpeg_bin}")
        ensure_user_dir(self.thumbs_dir)
        seed = f"{video_filename}:{time.time_ns()}:{os.getpid()}".encode("utf-8")
        thumb_name = f"ct_{hashlib.sha256(seed).hexdigest()[:20]}.jpg"
        dst = self.thumbs_dir / thumb_name
        tmp = self.thumbs_dir / f".{thumb_name}.tmp.{os.getpid()}.jpg"
        tmp.unlink(missing_ok=True)
        try:
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-v", "error",
                    *cmd_prefix,
                    "-frames:v", "1",
                    "-vf", "scale=640:360:force_original_aspect_ratio=increase,crop=640:360",
                    "-q:v", "3",
                    str(tmp),
                ],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            if proc.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
                raise RuntimeError((proc.stderr or "").strip() or f"Thumbnail render failed (code {proc.returncode})")
            os.replace(tmp, dst)
            chown_user_file(dst)
        finally:
            tmp.unlink(missing_ok=True)

        with self._lock:
            prev = self._data.get(video_filename)
            self._data[video_filename] = thumb_name
            self._save_locked()
            if prev and prev != thumb_name:
                self._cleanup_unreferenced_locked(prev)
        return dst, int(dst.stat().st_mtime_ns)

    def set_from_image(
        self,
        video_path: Path,
        image_path: Path,
        *,
        ffmpeg_bin: str = FFMPEG_BIN,
    ) -> tuple[Path, int]:
        return self._render_cover_jpeg(["-i", str(image_path)], video_path.name, ffmpeg_bin=ffmpeg_bin)

    def set_from_video_frame(
        self,
        video_path: Path,
        timestamp_sec: float,
        *,
        ffmpeg_bin: str = FFMPEG_BIN,
    ) -> tuple[Path, int]:
        ts = max(0.0, float(timestamp_sec))
        return self._render_cover_jpeg(
            ["-ss", f"{ts:.3f}", "-i", str(video_path)],
            video_path.name,
            ffmpeg_bin=ffmpeg_bin,
        )

    def clear(self, video_filename: str) -> bool:
        with self._lock:
            prev = self._data.pop(video_filename, None)
            if prev is None:
                return False
            self._save_locked()
            self._cleanup_unreferenced_locked(prev)
            return True

    def rename(self, old_name: str, new_name: str) -> None:
        if old_name == new_name:
            return
        with self._lock:
            if old_name in self._data:
                self._data[new_name] = self._data.pop(old_name)
                self._save_locked()

    def delete(self, filename: str) -> None:
        with self._lock:
            prev = self._data.pop(filename, None)
            if prev is not None:
                self._save_locked()
                self._cleanup_unreferenced_locked(prev)
