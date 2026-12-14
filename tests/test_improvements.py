"""Unit tests for DeckRec Pro v3.4 improvements (Phase 1, 2 & Rust/C bridges)."""
from __future__ import annotations

import asyncio
import http.client
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import main as plugin_main  # noqa: E402
from py_modules import export_manager as em  # noqa: E402
from py_modules.compressor import CompressionManager, _preset_args_with_threads, build_compression_args  # noqa: E402
from py_modules.editor import extract_snapshot, trim_recording  # noqa: E402
from py_modules.media_server import MediaServer  # noqa: E402
from py_modules.recorder import RecorderManager, sanitize_game_prefix  # noqa: E402
from py_modules.settings import DEFAULT_SETTINGS, sanitize_settings  # noqa: E402
from py_modules.storage import (  # noqa: E402
    MarkerStore,
    delete_snapshot,
    delete_snapshots,
    filmstrip_cache_dir,
    generate_filmstrip,
    list_recoverable_recordings,
    list_snapshots,
    prune_orphan_thumbnails,
    rename_snapshot,
    thumbnail_cache_filename,
)
from py_modules import transfer_server as ts  # noqa: E402


class ImprovementsTests(unittest.TestCase):
    def test_extended_settings_sanitization(self) -> None:
        s = sanitize_settings({
            "fps": 45,
            "include_game_name": False,
            "start_delay_sec": 3.0,
            "max_duration_min": 30,
            "compression_threads": 2,
            "default_back_button": "l5",
            "mic_gain": 1.5,
            "separate_audio_tracks": True,
            "replay_sec": 60,
        })
        self.assertEqual(s["fps"], 45)
        self.assertFalse(s["include_game_name"])
        self.assertEqual(s["start_delay_sec"], 3.0)
        self.assertEqual(s["max_duration_min"], 30)
        self.assertEqual(s["compression_threads"], 2)
        self.assertEqual(s["default_back_button"], "L5")
        self.assertEqual(s["mic_gain"], 1.5)
        self.assertTrue(s["separate_audio_tracks"])
        self.assertEqual(s["replay_sec"], 60)

        # Invalid values fall back safely
        bad = sanitize_settings({
            "fps": 144,
            "start_delay_sec": 9.9,
            "max_duration_min": 999,
            "compression_threads": 16,
            "default_back_button": "X",
            "mic_gain": 99.0,
            "replay_sec": 999,
        })
        self.assertEqual(bad["fps"], DEFAULT_SETTINGS["fps"])
        self.assertEqual(bad["start_delay_sec"], DEFAULT_SETTINGS["start_delay_sec"])
        self.assertEqual(bad["max_duration_min"], 0)
        self.assertEqual(bad["compression_threads"], 4)
        self.assertEqual(bad["default_back_button"], "")
        self.assertEqual(bad["mic_gain"], 2.0)
        self.assertEqual(bad["replay_sec"], 0)

    def test_sanitize_game_prefix(self) -> None:
        self.assertEqual(sanitize_game_prefix("Elden Ring™: Shadow of the Erdtree"), "Elden_Ring_Shadow_of_the_Erdtree")
        self.assertEqual(sanitize_game_prefix("   "), "DeckRec")
        self.assertEqual(sanitize_game_prefix(None), "DeckRec")
        self.assertLessEqual(len(sanitize_game_prefix("A" * 100)), 44)

    def test_orphan_thumbnail_pruning(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            videos = root / "videos"
            thumbs = root / "thumbs"
            videos.mkdir()
            thumbs.mkdir()

            clip = videos / "game.mp4"
            clip.write_bytes(b"video-data")
            valid_thumb = thumbnail_cache_filename(clip)
            self.assertIsNotNone(valid_thumb)
            assert valid_thumb is not None
            (thumbs / valid_thumb).write_bytes(b"jpg-ok")
            (thumbs / "orphan_dead_hash.jpg").write_bytes(b"jpg-old")

            res = prune_orphan_thumbnails([videos], thumbs, min_age_sec=0)
            self.assertEqual(res["removed"], 1)
            self.assertEqual(res["kept"], 1)
            self.assertTrue((thumbs / valid_thumb).is_file())
            self.assertFalse((thumbs / "orphan_dead_hash.jpg").exists())

    def test_recoverable_temp_detection_and_discard(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            # Use a clearly dead PID (999999)
            orphan = root / ".recording.tmp.999999.mp4"
            orphan.write_bytes(b"fragmented-mp4-data")
            # Current PID should not be listed as dead
            live_tmp = root / f".recording.tmp.{os.getpid()}.mp4"
            live_tmp.write_bytes(b"in-progress")

            items = list_recoverable_recordings([root])
            self.assertEqual(len(items), 1)
            self.assertEqual(Path(items[0]["path"]).name, orphan.name)

            rm = RecorderManager(engine_bin=root / "missing-engine", ffmpeg_bin="missing-ffmpeg")
            recovered = rm.recover_temp_recording(str(orphan), [root])
            self.assertTrue(Path(recovered["path"]).name.startswith("DeckRec_Recovered_"))
            self.assertFalse(orphan.exists())

            orphan2 = root / ".recording.tmp.999998.mp4"
            orphan2.write_bytes(b"discard-me")
            rm.discard_temp_recording(str(orphan2), [root])
            self.assertFalse(orphan2.exists())

    def test_compression_thread_args(self) -> None:
        args = _preset_args_with_threads("hevc_visual_lossless", 4)
        self.assertEqual(args[:2], ["-threads", "4"])
        idx = args.index("-x265-params") + 1
        self.assertIn("pools=4", args[idx])

        auto_args = _preset_args_with_threads("hevc_compact", 0)
        self.assertNotIn("-threads", auto_args)

    def test_ethernet_fallback_in_transfer_server(self) -> None:
        sample_ip = (
            "1: lo    inet 127.0.0.1/8 scope host lo\n"
            "2: enp3s0    inet 192.168.1.42/24 brd 192.168.1.255 scope global dynamic enp3s0\n"
        )
        with patch.object(ts.subprocess, "check_output", side_effect=[sample_ip, "uuid-eth-1"]):
            iface, ip_str, cidr, net_id = ts.address()
            self.assertEqual(iface, "enp3s0")
            self.assertEqual(ip_str, "192.168.1.42")
            self.assertEqual(cidr, "192.168.1.42/24")
            self.assertEqual(net_id, "uuid-eth-1")

    def test_editor_trim_and_snapshot_with_mocked_ffmpeg(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            clip = root / "boss_fight.mp4"
            clip.write_bytes(b"fake-video-bytes" * 64)
            fake_ffmpeg = root / "ffmpeg"
            fake_ffmpeg.write_text("stub", encoding="utf-8")

            def fake_run(cmd, **kwargs):
                out_path = Path(cmd[-1])
                out_path.write_bytes(b"trimmed-output")
                class _Res:
                    returncode = 0
                    stderr = ""
                return _Res()

            with patch("py_modules.editor.subprocess.run", side_effect=fake_run):
                trimmed = trim_recording(
                    str(clip),
                    2.0,
                    8.5,
                    [root],
                    replace_original=False,
                    ffmpeg_bin=str(fake_ffmpeg),
                    ffprobe_bin=str(root / "no-ffprobe"),
                )
                self.assertFalse(trimmed["replaced"])
                self.assertTrue(Path(trimmed["recording"]["path"]).is_file())
                self.assertIn("_clip.mp4", trimmed["recording"]["filename"])

                snap = extract_snapshot(
                    str(clip),
                    4.2,
                    [root],
                    snapshots_dir=root / "snaps",
                    ffmpeg_bin=str(fake_ffmpeg),
                )
                self.assertTrue(Path(snap["path"]).is_file())
                self.assertTrue(snap["filename"].endswith(".png"))

            with self.assertRaises(ValueError):
                trim_recording(str(clip), 5.0, 5.1, [root], ffmpeg_bin=str(fake_ffmpeg))

    def test_skip_display_probe_while_recording(self) -> None:
        plugin = plugin_main.Plugin()
        with tempfile.TemporaryDirectory() as td:
            with patch.object(plugin_main.decky, "DECKY_PLUGIN_SETTINGS_DIR", td):
                plugin._ensure_init()
                assert plugin._recorder is not None
                probe_called = False

                async def fake_probe():
                    nonlocal probe_called
                    probe_called = True
                    return {"display": "eDP-1", "width": 1280, "height": 800}

                with patch.object(plugin, "probe_display", side_effect=fake_probe), \
                     patch.object(plugin._recorder, "status", return_value={
                         "recording": True,
                         "finalizing": False,
                         "display": "eDP-1",
                         "width": 1280,
                         "height": 800,
                         "detected_rotation": 270,
                     }):
                    info = asyncio.run(plugin._get_display_info_cached())
                    self.assertFalse(probe_called)
                    self.assertEqual(info["display"], "eDP-1")
                    self.assertEqual(info["width"], 1280)
                asyncio.run(plugin._unload())

    def test_snapshot_gallery_crud_and_media_server_image(self) -> None:
        # Minimal valid PNG header (1280x800)
        png_stub = b"\x89PNG\r\n\x1a\n" + struct.pack(">II", 13, 0)[:-4] + b"IHDR" + struct.pack(">II", 1280, 800) + b"\x08\x06\x00\x00\x00"
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            snaps = root / "snaps"
            outside = root / "secret.png"
            snaps.mkdir()
            outside.write_bytes(png_stub)

            img1 = snaps / "Elden_Ring_2026-12-13_snap_2026-12-13_22-00-01.png"
            img2 = snaps / "Other_Game_snap_2026-12-13_22-05-00.png"
            img1.write_bytes(png_stub)
            img2.write_bytes(png_stub)

            all_items = list_snapshots(snaps)
            self.assertEqual(len(all_items), 2)
            filtered = list_snapshots(snaps, video_stem="Elden_Ring_2026-12-13")
            self.assertEqual(len(filtered), 1)
            self.assertEqual(filtered[0]["width"], 1280)
            self.assertEqual(filtered[0]["height"], 800)
            self.assertEqual(filtered[0]["source_stem"], "Elden_Ring_2026-12-13")

            ms = MediaServer(lambda: [root], snapshots_dir_provider=lambda: snaps)
            try:
                url = ms.image_url(str(img1))
                from urllib.parse import urlsplit
                parts = urlsplit(url)
                conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=3)
                conn.request("GET", f"{parts.path}?{parts.query}")
                res = conn.getresponse()
                body = res.read()
                conn.close()
                self.assertEqual(res.status, 200)
                self.assertEqual(res.getheader("Content-Type"), "image/png")
                self.assertEqual(body, png_stub)

                # Invalid token rejected
                conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=3)
                conn.request("GET", f"/image?token=bad&path={img1}")
                self.assertEqual(conn.getresponse().status, 403)
                conn.close()

                # Outside file rejected
                conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=3)
                conn.request("GET", f"/image?token={ms.token}&path={outside}")
                self.assertEqual(conn.getresponse().status, 404)
                conn.close()
            finally:
                ms.shutdown()

            renamed = rename_snapshot(str(img1), "Boss_Victory", snaps)
            self.assertTrue(renamed["filename"].endswith(".png"))
            self.assertTrue(Path(renamed["path"]).is_file())
            self.assertFalse(img1.exists())

            with self.assertRaises(ValueError):
                delete_snapshot(str(outside), snaps)

            del_res = delete_snapshots([renamed["path"], str(img2)], snaps)
            self.assertEqual(len(del_res["deleted"]), 2)
            self.assertEqual(list_snapshots(snaps), [])

    def test_back_button_default_and_game_none_override(self) -> None:
        s = sanitize_settings({
            "default_back_button": "l4",
            "game_back_buttons": {"100": "r5", "200": "none", "300": "INVALID"},
        })
        self.assertEqual(s["default_back_button"], "L4")
        self.assertEqual(s["game_back_buttons"], {"100": "R5", "200": "NONE"})

        plugin = plugin_main.Plugin()
        with tempfile.TemporaryDirectory() as td:
            with patch.object(plugin_main.decky, "DECKY_PLUGIN_SETTINGS_DIR", td):
                plugin._ensure_init()
                asyncio.run(plugin.save_settings({"default_back_button": "L4"}))

                # Game without override inherits L4
                st1 = asyncio.run(plugin.set_active_game(101, "Game A"))
                self.assertEqual(st1["active_back_button"], "L4")

                # Explicit game override switches to R4
                st2 = asyncio.run(plugin.set_game_back_button(101, "R4"))
                self.assertEqual(st2["active_back_button"], "R4")

                # Explicit NONE disables default only for this game
                st3 = asyncio.run(plugin.set_game_back_button(101, "NONE"))
                self.assertEqual(st3["active_back_button"], "")

                # Another game still inherits L4
                st4 = asyncio.run(plugin.set_active_game(202, "Game B"))
                self.assertEqual(st4["active_back_button"], "L4")

                # Clearing override restores default L4 on game 101
                asyncio.run(plugin.set_active_game(101, "Game A"))
                st5 = asyncio.run(plugin.set_game_back_button(101, None))
                self.assertEqual(st5["active_back_button"], "L4")

                asyncio.run(plugin._unload())

    def test_export_manager_accepts_extra_image_root(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            vids = root / "videos"
            snaps = root / "snaps"
            vids.mkdir()
            snaps.mkdir()
            snap = snaps / "clip_snap_2026-12-13_22-00-00.png"
            snap.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
            mgr = em.Exports()
            try:
                with patch.object(ts, "address", return_value=("wlan0", "127.0.0.1", "127.0.0.1/8", "u")):
                    st = mgr.start([str(snap)], [vids], None, None, extra_image_root=snaps)
                    self.assertEqual(st["mode"], "wifi")
                    self.assertEqual(st["count"], 1)
            finally:
                mgr.stop()

    def test_markers_store_and_live_bookmark_flush(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            store = MarkerStore(root)
            self.assertEqual(store.get("clip.mp4"), [])
            added = store.add("clip.mp4", 12.34, "Boss")
            self.assertEqual(len(added), 1)
            # Deduplicates within 0.4s
            added2 = store.add("clip.mp4", 12.5, "Dup")
            self.assertEqual(len(added2), 1)
            added3 = store.add("clip.mp4", 3.2, "Intro")
            self.assertEqual([m["t"] for m in added3], [3.2, 12.34])
            store.rename("clip.mp4", "boss_run.mp4")
            self.assertEqual(store.counts(), {"boss_run.mp4": 2})
            rem = store.remove("boss_run.mp4", 3.5)
            self.assertEqual([m["t"] for m in rem], [12.34])
            store.delete("boss_run.mp4")
            self.assertEqual(store.counts(), {})

        # Plugin live bookmark + replay window remapping
        plugin = plugin_main.Plugin()
        with tempfile.TemporaryDirectory() as td:
            with patch.object(plugin_main.decky, "DECKY_PLUGIN_SETTINGS_DIR", td):
                plugin._ensure_init()
                assert plugin._recorder is not None
                with patch.object(plugin._recorder, "status", return_value={"recording": True, "elapsed_sec": 75.0}):
                    bm = asyncio.run(plugin.add_live_bookmark("Epic"))
                    self.assertEqual(bm["t"], 75.0)
                    self.assertEqual(bm["count"], 1)
                plugin._flush_live_bookmarks({"filename": "replay_30s.mp4"}, replay_sec=30, now_elapsed=85.0)
                assert plugin._markers is not None
                saved = plugin._markers.get("replay_30s.mp4")
                self.assertEqual(len(saved), 1)
                self.assertEqual(saved[0]["t"], 20.0)
                asyncio.run(plugin._unload())

    def test_target_size_presets_and_animated_preview_setting(self) -> None:
        s = sanitize_settings({"compression_preset": "share_discord_25mb", "animated_preview": False})
        self.assertEqual(s["compression_preset"], "share_discord_25mb")
        self.assertFalse(s["animated_preview"])
        self.assertTrue(DEFAULT_SETTINGS["animated_preview"])

        # Short clip fits comfortably at high bitrate without downscale
        short_args = build_compression_args("share_discord_25mb", 4, duration_sec=20.0, src_height=1080)
        self.assertNotIn("-vf", short_args)
        self.assertIn("libx264", short_args)

        # Long 3-minute 1080p clip under 10 MB drops bitrate & scales down to 480p
        long_args = build_compression_args("share_discord_10mb", 2, duration_sec=180.0, src_height=1080)
        self.assertIn("-vf", long_args)
        self.assertEqual(long_args[long_args.index("-vf") + 1], "scale=-2:480")

    def test_filmstrip_generation_prune_and_media_endpoints(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            videos = root / "videos"
            thumbs = root / "thumbs"
            videos.mkdir()
            thumbs.mkdir()
            clip = videos / "demo.mp4"
            clip.write_bytes(b"mp4-stub-bytes")
            fake_ffmpeg = root / "ffmpeg"
            fake_ffmpeg.write_text("stub", encoding="utf-8")

            def fake_storage_run(cmd, **kwargs):
                out = Path(cmd[-1])
                out.write_bytes(b"\xff\xd8\xff\xd9")
                class _Res:
                    returncode = 0
                return _Res()

            with patch("py_modules.storage.subprocess.run", side_effect=fake_storage_run):
                frames = generate_filmstrip(
                    clip,
                    thumbs,
                    count=4,
                    ffmpeg_bin=str(fake_ffmpeg),
                    ffprobe_bin=str(root / "no-ffprobe"),
                )
            self.assertEqual(len(frames), 4)
            strip_dir = filmstrip_cache_dir(clip, thumbs)
            self.assertIsNotNone(strip_dir)
            assert strip_dir is not None
            self.assertTrue(strip_dir.is_dir())

            # Orphan strip dir gets cleaned up while active strip_dir stays
            dead_strip = thumbs / "strip_deadbeef0000"
            dead_strip.mkdir()
            (dead_strip / "f0.jpg").write_bytes(b"old")
            prune_orphan_thumbnails([videos], thumbs, min_age_sec=0)
            self.assertTrue(strip_dir.is_dir())
            self.assertFalse(dead_strip.exists())

            def fake_frame_run(cmd, **kwargs):
                class _Res:
                    returncode = 0
                    stdout = b"\xff\xd8\xff\xe0FRAME"
                return _Res()

            ms = MediaServer(
                lambda: [videos],
                thumbs_dir_provider=lambda: thumbs,
                ffmpeg_bin=str(fake_ffmpeg),
            )
            try:
                info = ms.filmstrip_info(str(clip), count=4)
                self.assertEqual(len(info["frames"]), 4)
                from urllib.parse import urlsplit
                p_strip = urlsplit(info["frames"][1])
                conn = http.client.HTTPConnection(p_strip.hostname, p_strip.port, timeout=3)
                conn.request("GET", f"{p_strip.path}?{p_strip.query}")
                r1 = conn.getresponse()
                b1 = r1.read()
                conn.close()
                self.assertEqual(r1.status, 200)
                self.assertEqual(b1, b"\xff\xd8\xff\xd9")

                p_frame = urlsplit(info["frame_base_url"] + "3.50")
                with patch("py_modules.media_server.subprocess.run", side_effect=fake_frame_run):
                    conn = http.client.HTTPConnection(p_frame.hostname, p_frame.port, timeout=3)
                    conn.request("GET", f"{p_frame.path}?{p_frame.query}")
                    r2 = conn.getresponse()
                    b2 = r2.read()
                    conn.close()
                self.assertEqual(r2.status, 200)
                self.assertEqual(b2, b"\xff\xd8\xff\xe0FRAME")
            finally:
                ms.shutdown()


if __name__ == "__main__":
    unittest.main()
