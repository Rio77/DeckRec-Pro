"""Unit tests for DeckRec Pro v4.0.0 features."""
from __future__ import annotations

import base64
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from py_modules.editor import export_gif, merge_recordings  # noqa: E402
from py_modules.settings import DEFAULT_SETTINGS, SettingsStore, sanitize_settings  # noqa: E402
from py_modules.storage import (  # noqa: E402
    FFMPEG_BIN,
    FFPROBE_BIN,
    CustomThumbnailStore,
    get_thumbnail_data_url,
    list_snapshots,
    probe_video,
)

HAS_FFMPEG = os.path.isfile(FFMPEG_BIN) and os.path.isfile(FFPROBE_BIN)


def _make_mp4(dst: Path, *, width: int = 320, height: int = 180, duration: float = 1.5, color: str = "blue") -> None:
    proc = subprocess.run(
        [
            FFMPEG_BIN,
            "-y",
            "-v", "error",
            "-f", "lavfi",
            "-i", f"color=c={color}:s={width}x{height}:r=30:d={duration}",
            "-f", "lavfi",
            "-i", f"anullsrc=channel_layout=stereo:sample_rate=48000:d={duration}",
            "-shortest",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            str(dst),
        ],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed making {dst}: {proc.stderr}")


def _make_png(dst: Path, *, width: int = 320, height: int = 180, color: str = "red") -> None:
    proc = subprocess.run(
        [
            FFMPEG_BIN,
            "-y",
            "-v", "error",
            "-f", "lavfi",
            "-i", f"color=c={color}:s={width}x{height}:d=0.1",
            "-frames:v", "1",
            str(dst),
        ],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed making {dst}: {proc.stderr}")


class DeckRecV4Tests(unittest.TestCase):
    def test_sidebar_shortcut_setting_default_and_persistence(self) -> None:
        self.assertFalse(DEFAULT_SETTINGS["sidebar_shortcut"])
        s_true = sanitize_settings({"sidebar_shortcut": True})
        self.assertTrue(s_true["sidebar_shortcut"])
        s_false = sanitize_settings({"sidebar_shortcut": False}, s_true)
        self.assertFalse(s_false["sidebar_shortcut"])

        with tempfile.TemporaryDirectory() as tmp:
            store = SettingsStore(tmp)
            self.assertFalse(store.get()["sidebar_shortcut"])
            updated = store.update({"sidebar_shortcut": True})
            self.assertTrue(updated["sidebar_shortcut"])
            reloaded = SettingsStore(tmp)
            self.assertTrue(reloaded.get()["sidebar_shortcut"])

    @unittest.skipUnless(HAS_FFMPEG, "ffmpeg/ffprobe required")
    def test_custom_thumbnail_store_and_override(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rec_dir = root / "videos"
            rec_dir.mkdir()
            snap_dir = root / "snaps"
            snap_dir.mkdir()
            cache_dir = root / "cache"
            settings_dir = root / "settings"

            vid = rec_dir / "Hades_2026-12-14_00-10-00.mp4"
            _make_mp4(vid, color="blue", duration=1.5)
            img = snap_dir / "Hades_2026-12-14_00-10-00_snap_2026-12-14_00-11-00.png"
            _make_png(img, width=200, height=200, color="red")

            store = CustomThumbnailStore(settings_dir)
            self.assertIsNone(store.get_path(vid.name))
            self.assertEqual(store.versions(), {})

            # Baseline auto thumbnail
            auto_url = get_thumbnail_data_url(str(vid), [rec_dir], cache_dir)
            self.assertTrue(auto_url.startswith("data:image/jpeg;base64,"))

            # Set custom thumbnail from PNG
            ct_path, ver1 = store.set_from_image(vid, img)
            self.assertTrue(ct_path.is_file())
            self.assertGreater(ver1, 0)
            self.assertEqual(store.versions().get(vid.name), ver1)

            custom_url = get_thumbnail_data_url(
                str(vid),
                [rec_dir],
                cache_dir,
                custom_thumb_path=store.get_path(vid.name),
            )
            self.assertTrue(custom_url.startswith("data:image/jpeg;base64,"))
            self.assertNotEqual(auto_url, custom_url)
            raw_bytes = base64.b64decode(custom_url.partition(",")[2])
            self.assertGreater(len(raw_bytes), 200)

            # Set from video frame replaces previous custom thumb file cleanly
            ct2_path, _ver2 = store.set_from_video_frame(vid, 0.5)
            self.assertTrue(ct2_path.is_file())
            self.assertNotEqual(ct2_path, ct_path)
            self.assertFalse(ct_path.exists())

            # Rename propagates
            store.rename(vid.name, "Hades_Renamed.mp4")
            self.assertIsNone(store.get_path(vid.name))
            self.assertEqual(store.get_path("Hades_Renamed.mp4"), ct2_path)

            # Clear removes mapping and unlinks file
            self.assertTrue(store.clear("Hades_Renamed.mp4"))
            self.assertIsNone(store.get_path("Hades_Renamed.mp4"))
            self.assertFalse(ct2_path.exists())

    @unittest.skipUnless(HAS_FFMPEG, "ffmpeg/ffprobe required")
    def test_export_gif_and_snapshot_discovery(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rec_dir = root / "videos"
            rec_dir.mkdir()
            snap_dir = root / "snaps"
            vid = rec_dir / "Celeste_2026-12-14_00-20-00.mp4"
            _make_mp4(vid, duration=2.0, color="green")

            res = export_gif(str(vid), 0.1, 1.4, [rec_dir], snapshots_dir=snap_dir)
            gif_path = Path(res["path"])
            self.assertTrue(gif_path.is_file())
            self.assertEqual(gif_path.suffix.lower(), ".gif")
            self.assertGreater(res["size_bytes"], 200)

            listed = list_snapshots(snap_dir, video_stem="Celeste_2026-12-14_00-20-00")
            self.assertEqual(len(listed), 1)
            self.assertEqual(listed[0]["filename"], res["filename"])
            self.assertEqual(listed[0]["width"], 480)
            self.assertGreater(listed[0]["height"], 0)
            self.assertEqual(listed[0]["source_stem"], "Celeste_2026-12-14_00-20-00")

            # Passing end - start > 15s on a >15s recording triggers GIF_MAX_15S
            with patch("py_modules.editor.probe_video", return_value={"duration_sec": 30.0}):
                with self.assertRaises(ValueError) as cm:
                    export_gif(str(vid), 0.0, 16.5, [rec_dir], snapshots_dir=snap_dir)
                self.assertEqual(str(cm.exception), "GIF_MAX_15S")

    @unittest.skipUnless(HAS_FFMPEG, "ffmpeg/ffprobe required")
    def test_merge_recordings_lossless_and_validation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rec_dir = Path(tmp)
            c1 = rec_dir / "GameA_2026-12-14_00-01-00.mp4"
            c2 = rec_dir / "GameA_2026-12-14_00-02-00.mp4"
            mismatch = rec_dir / "GameA_2026-12-14_00-03-00.mp4"
            _make_mp4(c1, width=320, height=180, duration=1.2, color="red")
            _make_mp4(c2, width=320, height=180, duration=1.5, color="blue")
            _make_mp4(mismatch, width=640, height=360, duration=1.0, color="green")

            os.utime(c1, (1000, 1000))
            os.utime(c2, (2000, 2000))

            with self.assertRaises(ValueError) as cm1:
                merge_recordings([str(c1)], [rec_dir])
            self.assertEqual(str(cm1.exception), "NEED_TWO_CLIPS")

            with self.assertRaises(ValueError) as cm2:
                merge_recordings([str(c1), str(mismatch)], [rec_dir])
            self.assertEqual(str(cm2.exception), "INCOMPATIBLE_CLIPS")

            merged = merge_recordings([str(c2), str(c1)], [rec_dir])
            self.assertEqual(merged["merged_count"], 2)
            out_path = Path(merged["recording"]["path"])
            self.assertTrue(out_path.is_file())
            self.assertIn("_merged_", out_path.name)
            meta = probe_video(out_path)
            self.assertGreater(float(meta.get("duration_sec") or 0.0), 2.3)


if __name__ == "__main__":
    unittest.main()
