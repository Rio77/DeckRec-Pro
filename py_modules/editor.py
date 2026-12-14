"""Lossless clip trimming and PNG snapshot extraction for DeckRec Pro."""
from __future__ import annotations

from datetime import datetime
import os
from pathlib import Path
import re
import shutil
import subprocess
from typing import Any

from .settings import USER_HOME
from .storage import (
    FFMPEG_BIN,
    FFPROBE_BIN,
    _build_recording_item,
    chown_user_file,
    ensure_user_dir,
    is_safe_video_path,
    probe_video,
)


def trim_recording(
    path_str: str,
    start_sec: float,
    end_sec: float,
    roots: list[Path],
    *,
    replace_original: bool = False,
    ffmpeg_bin: str = FFMPEG_BIN,
    ffprobe_bin: str = FFPROBE_BIN,
) -> dict[str, Any]:
    """Losslessly trim a recording between [start_sec, end_sec] using stream copy."""
    safe = is_safe_video_path(path_str, roots)
    if safe is None:
        raise ValueError("Invalid or disallowed recording path")
    if not os.path.isfile(ffmpeg_bin):
        raise FileNotFoundError(f"ffmpeg not found: {ffmpeg_bin}")

    try:
        start_f = float(start_sec)
        end_f = float(end_sec)
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid trim timestamps") from exc

    if start_f < 0 or end_f <= start_f or (end_f - start_f) < 0.25:
        raise ValueError("Trim range must be at least 0.25 seconds")

    meta = probe_video(safe, ffprobe_bin=ffprobe_bin)
    dur = float(meta.get("duration_sec") or 0.0)
    if dur > 0 and start_f >= dur:
        raise ValueError("Start timestamp exceeds video duration")
    if dur > 0 and end_f > dur + 0.5:
        end_f = dur

    orig_size = safe.stat().st_size
    free = shutil.disk_usage(safe.parent).free
    if free < max(64 * 1024 * 1024, orig_size):
        raise RuntimeError("Insufficient free space to trim recording")

    ext = safe.suffix.lower()
    tmp = safe.with_name(f".{safe.stem}.trim.tmp.{os.getpid()}{ext}")
    tmp.unlink(missing_ok=True)

    if replace_original:
        final_out = safe
    else:
        final_out = safe.with_name(f"{safe.stem}_clip{ext}")
        idx = 1
        while final_out.exists():
            final_out = safe.with_name(f"{safe.stem}_clip_{idx}{ext}")
            idx += 1

    cmd = [
        ffmpeg_bin,
        "-y",
        "-v", "error",
        "-ss", f"{start_f:.3f}",
        "-to", f"{end_f:.3f}",
        "-i", str(safe),
        "-map", "0:v:0",
        "-map", "0:a?",
        "-c", "copy",
        "-avoid_negative_ts", "make_zero",
    ]
    if ext == ".mp4":
        cmd += ["-movflags", "+faststart"]
    cmd.append(str(tmp))

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180, check=False)
        if proc.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
            raise RuntimeError((proc.stderr or "").strip() or f"Trim failed (code {proc.returncode})")

        out_meta = probe_video(tmp, ffprobe_bin=ffprobe_bin)
        if os.path.isfile(ffprobe_bin) and (
            not out_meta.get("video_codec") or float(out_meta.get("duration_sec") or 0.0) <= 0.0
        ):
            raise RuntimeError("Trimmed clip verification failed")

        os.replace(tmp, final_out)
        chown_user_file(final_out)
        item = _build_recording_item(final_out, final_out.parent, ffprobe_bin=ffprobe_bin)
        return {
            "recording": item,
            "replaced": bool(replace_original),
            "start_sec": round(start_f, 2),
            "end_sec": round(end_f, 2),
        }
    finally:
        tmp.unlink(missing_ok=True)


def extract_snapshot(
    path_str: str,
    timestamp_sec: float,
    roots: list[Path],
    *,
    snapshots_dir: str | Path | None = None,
    ffmpeg_bin: str = FFMPEG_BIN,
) -> dict[str, Any]:
    """Extract a high-quality PNG frame from a recording at timestamp_sec."""
    safe = is_safe_video_path(path_str, roots)
    if safe is None:
        raise ValueError("Invalid or disallowed recording path")
    if not os.path.isfile(ffmpeg_bin):
        raise FileNotFoundError(f"ffmpeg not found: {ffmpeg_bin}")

    try:
        ts = max(0.0, float(timestamp_sec))
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid snapshot timestamp") from exc

    out_dir = ensure_user_dir(
        Path(snapshots_dir) if snapshots_dir else Path(USER_HOME) / "Pictures" / "DeckRec"
    )
    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    stem = f"{safe.stem}_snap_{stamp}"
    final_out = out_dir / f"{stem}.png"
    idx = 1
    while final_out.exists():
        final_out = out_dir / f"{stem}_{idx}.png"
        idx += 1

    tmp = out_dir / f".{stem}.tmp.{os.getpid()}.png"
    tmp.unlink(missing_ok=True)

    try:
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-y",
                "-v", "error",
                "-ss", f"{ts:.3f}",
                "-i", str(safe),
                "-frames:v", "1",
                str(tmp),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if proc.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
            raise RuntimeError((proc.stderr or "").strip() or f"Snapshot failed (code {proc.returncode})")
        os.replace(tmp, final_out)
        chown_user_file(final_out)
        return {
            "path": str(final_out),
            "filename": final_out.name,
            "size_bytes": final_out.stat().st_size,
            "timestamp_sec": round(ts, 2),
        }
    finally:
        tmp.unlink(missing_ok=True)


_MERGE_TS_SUFFIX_RE = re.compile(r"_(?:\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}|clip(?:_\d+)?|merged_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?)$")


def export_gif(
    path_str: str,
    start_sec: float,
    end_sec: float,
    roots: list[Path],
    *,
    snapshots_dir: str | Path | None = None,
    fps: int = 12,
    width: int = 480,
    ffmpeg_bin: str = FFMPEG_BIN,
    ffprobe_bin: str = FFPROBE_BIN,
) -> dict[str, Any]:
    """Export a short recording segment (<= 15 s) as a palette-optimized animated GIF."""
    safe = is_safe_video_path(path_str, roots)
    if safe is None:
        raise ValueError("Invalid or disallowed recording path")
    if not os.path.isfile(ffmpeg_bin):
        raise FileNotFoundError(f"ffmpeg not found: {ffmpeg_bin}")

    try:
        start_f = float(start_sec)
        end_f = float(end_sec)
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid GIF timestamps") from exc

    if start_f < 0 or end_f <= start_f or (end_f - start_f) < 0.25:
        raise ValueError("Trim range must be at least 0.25 seconds")

    meta = probe_video(safe, ffprobe_bin=ffprobe_bin)
    dur = float(meta.get("duration_sec") or 0.0)
    if dur > 0 and start_f >= dur:
        raise ValueError("Start timestamp exceeds video duration")
    if dur > 0 and end_f > dur + 0.5:
        end_f = dur

    if (end_f - start_f) > 15.05:
        raise ValueError("GIF_MAX_15S")

    out_dir = ensure_user_dir(
        Path(snapshots_dir) if snapshots_dir else Path(USER_HOME) / "Pictures" / "DeckRec"
    )
    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    stem = f"{safe.stem}_gif_{stamp}"
    final_out = out_dir / f"{stem}.gif"
    idx = 1
    while final_out.exists():
        final_out = out_dir / f"{stem}_{idx}.gif"
        idx += 1

    tmp = out_dir / f".{stem}.tmp.{os.getpid()}.gif"
    tmp.unlink(missing_ok=True)
    fps_val = max(6, min(24, int(fps)))
    width_val = max(240, min(800, int(width)))
    vf = (
        f"fps={fps_val},scale={width_val}:-1:flags=lanczos,"
        "split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3"
    )
    try:
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-y",
                "-v", "error",
                "-ss", f"{start_f:.3f}",
                "-to", f"{end_f:.3f}",
                "-i", str(safe),
                "-vf", vf,
                "-loop", "0",
                str(tmp),
            ],
            capture_output=True,
            text=True,
            timeout=90,
            check=False,
        )
        if proc.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
            raise RuntimeError((proc.stderr or "").strip() or f"GIF export failed (code {proc.returncode})")
        os.replace(tmp, final_out)
        chown_user_file(final_out)
        sz = final_out.stat().st_size
        return {
            "path": str(final_out),
            "filename": final_out.name,
            "size_bytes": sz,
            "size_mb": round(sz / (1024 * 1024), 2),
            "duration_sec": round(end_f - start_f, 2),
        }
    finally:
        tmp.unlink(missing_ok=True)


def merge_recordings(
    paths: list[str],
    roots: list[Path],
    *,
    ffmpeg_bin: str = FFMPEG_BIN,
    ffprobe_bin: str = FFPROBE_BIN,
) -> dict[str, Any]:
    """Losslessly concatenate 2+ compatible recordings chronologically using stream copy."""
    if not os.path.isfile(ffmpeg_bin):
        raise FileNotFoundError(f"ffmpeg not found: {ffmpeg_bin}")

    safe_paths: list[Path] = []
    seen: set[str] = set()
    for raw in paths or []:
        if not isinstance(raw, str):
            continue
        safe = is_safe_video_path(raw, roots)
        if safe is None:
            raise ValueError("Invalid or disallowed recording path")
        res = str(safe)
        if res not in seen:
            seen.add(res)
            safe_paths.append(safe)

    if len(safe_paths) < 2:
        raise ValueError("NEED_TWO_CLIPS")

    safe_paths.sort(key=lambda p: p.stat().st_mtime)

    metas = [probe_video(p, ffprobe_bin=ffprobe_bin) for p in safe_paths]
    ref_vcodec = str(metas[0].get("video_codec") or "").lower()
    ref_w = int(metas[0].get("width") or 0)
    ref_h = int(metas[0].get("height") or 0)
    for m in metas[1:]:
        if (
            str(m.get("video_codec") or "").lower() != ref_vcodec
            or int(m.get("width") or 0) != ref_w
            or int(m.get("height") or 0) != ref_h
        ):
            raise ValueError("INCOMPATIBLE_CLIPS")

    out_dir = safe_paths[0].parent
    total_size = sum(p.stat().st_size for p in safe_paths)
    free = shutil.disk_usage(out_dir).free
    if free < max(64 * 1024 * 1024, total_size):
        raise RuntimeError("Insufficient free space to merge recordings")

    ext = ".mp4" if all(p.suffix.lower() == ".mp4" for p in safe_paths) else ".mkv"
    base_stem = safe_paths[0].stem
    for _ in range(3):
        stripped = _MERGE_TS_SUFFIX_RE.sub("", base_stem)
        if stripped == base_stem:
            break
        base_stem = stripped
    prefix = base_stem.strip("_ ") or "DeckRec"
    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    final_out = out_dir / f"{prefix}_merged_{stamp}{ext}"
    idx = 1
    while final_out.exists():
        final_out = out_dir / f"{prefix}_merged_{stamp}_{idx}{ext}"
        idx += 1

    list_tmp = out_dir / f".merge.list.{os.getpid()}.txt"
    out_tmp = out_dir / f".{final_out.stem}.merge.tmp.{os.getpid()}{ext}"
    list_tmp.unlink(missing_ok=True)
    out_tmp.unlink(missing_ok=True)

    lines = []
    for p in safe_paths:
        escaped = str(p).replace("'", "'\\''")
        lines.append(f"file '{escaped}'\n")
    list_tmp.write_text("".join(lines), encoding="utf-8")

    cmd = [
        ffmpeg_bin,
        "-y",
        "-v", "error",
        "-f", "concat",
        "-safe", "0",
        "-i", str(list_tmp),
        "-map", "0:v:0",
        "-map", "0:a?",
        "-c", "copy",
    ]
    if ext == ".mp4":
        cmd += ["-movflags", "+faststart"]
    cmd.append(str(out_tmp))

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240, check=False)
        if proc.returncode != 0 or not out_tmp.is_file() or out_tmp.stat().st_size == 0:
            raise RuntimeError((proc.stderr or "").strip() or f"Merge failed (code {proc.returncode})")

        out_meta = probe_video(out_tmp, ffprobe_bin=ffprobe_bin)
        if os.path.isfile(ffprobe_bin) and (
            not out_meta.get("video_codec") or float(out_meta.get("duration_sec") or 0.0) <= 0.0
        ):
            raise RuntimeError("Merged video verification failed")

        os.replace(out_tmp, final_out)
        chown_user_file(final_out)
        item = _build_recording_item(final_out, out_dir, ffprobe_bin=ffprobe_bin)
        return {
            "recording": item,
            "merged_count": len(safe_paths),
        }
    finally:
        list_tmp.unlink(missing_ok=True)
        out_tmp.unlink(missing_ok=True)
