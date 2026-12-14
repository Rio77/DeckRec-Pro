"""End-to-end and unit tests for DeckRec Pro backend."""
from __future__ import annotations

import asyncio
import base64
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import main as plugin_main  # noqa: E402
from py_modules.compressor import CompressionManager  # noqa: E402
from py_modules.hotkey import (  # noqa: E402
    BackButtonStateMachine,
    EV_KEY,
    HotkeyStateMachine,
    KEY_F9,
    KEY_LEFTALT,
    KEY_LEFTCTRL,
    KEY_LEFTMETA,
    KEY_LEFTSHIFT,
    KEY_RIGHTCTRL,
    KEY_RIGHTSHIFT,
    parse_deck_hid_report,
)
from py_modules.media_server import MediaServer  # noqa: E402
from py_modules.recorder import RecorderManager, _detect_compositor_fallback_rotation  # noqa: E402
from py_modules.settings import DEFAULT_SETTINGS, SettingsStore, sanitize_settings  # noqa: E402
from py_modules.storage import (  # noqa: E402
    allowed_storage_roots,
    delete_recording,
    delete_recordings,
    discover_storage_targets,
    get_thumbnail_data_url,
    is_safe_video_path,
    list_recordings,
    probe_video,
    rename_recording,
)

ENGINE_BIN = PROJECT_ROOT / "bin" / "deckrec-engine"


class SettingsAndStorageTests(unittest.TestCase):
    def test_settings_defaults_sanitization_and_persistence(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            store = SettingsStore(td)
            self.assertEqual(store.get()["profile"], DEFAULT_SETTINGS["profile"])
            self.assertEqual(store.get()["fps"], 60)

            updated = store.update({
                "res_mode": "1080p_crop",
                "fps": 30,
                "profile": "high_quality_mp4",
                "include_overlays": True,
                "output_dir": "/tmp/custom-rec",
            })
            self.assertEqual(updated["res_mode"], "1080p_crop")
            self.assertEqual(updated["fps"], 30)
            self.assertEqual(updated["profile"], "high_quality_mp4")

            # Reload from disk
            store2 = SettingsStore(td)
            self.assertEqual(store2.get()["res_mode"], "1080p_crop")

            # Invalid enum and relative traversal path fall back safely
            sanitized = sanitize_settings({
                "res_mode": "4k_bogus",
                "fps": 144,
                "profile": "invalid",
                "output_dir": "../../etc",
            })
            self.assertEqual(sanitized["res_mode"], DEFAULT_SETTINGS["res_mode"])
            self.assertEqual(sanitized["fps"], DEFAULT_SETTINGS["fps"])
            self.assertEqual(sanitized["profile"], DEFAULT_SETTINGS["profile"])
            self.assertEqual(sanitized["output_dir"], DEFAULT_SETTINGS["output_dir"])
            self.assertTrue(sanitized["auto_rotation"])
            self.assertEqual(sanitized["manual_rotation"], "0")

            # Auto-orientation toggle + manual orientation dropdown + legacy migration
            s_manual = sanitize_settings({"auto_rotation": False, "manual_rotation": "90"})
            self.assertFalse(s_manual["auto_rotation"])
            self.assertEqual(s_manual["manual_rotation"], "90")
            self.assertEqual(s_manual["rotation"], "90")

            s_legacy = sanitize_settings({"rotation": "270"})
            self.assertFalse(s_legacy["auto_rotation"])
            self.assertEqual(s_legacy["manual_rotation"], "270")
            s_legacy_auto = sanitize_settings({"rotation": "auto"}, s_legacy)
            self.assertTrue(s_legacy_auto["auto_rotation"])
            self.assertEqual(s_legacy_auto["manual_rotation"], "270")

            # Per-game back button mapping sanitization
            s_gbb = sanitize_settings({
                "game_back_buttons": {
                    "1245620": "r4",
                    "0": "L4",
                    "not_an_id": "L5",
                    "999": "INVALID_BTN",
                }
            })
            self.assertEqual(s_gbb["game_back_buttons"], {"1245620": "R4"})

    def test_storage_discovery_safety_and_deletion(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            out_dir = base / "recordings"
            out_dir.mkdir()
            media = base / "media"
            sd_card = media / "SD_EVO"
            (sd_card / "lost+found").mkdir(parents=True)

            targets = discover_storage_targets(current_output_dir=str(out_dir), media_root=media)
            paths = {t["path"] for t in targets}
            self.assertIn(str(out_dir), paths)
            self.assertIn(str(sd_card / "DeckRec"), paths)

            roots = allowed_storage_roots(current_output_dir=str(out_dir), media_root=media)
            vid = out_dir / "clip.mp4"
            vid.write_bytes(b"fake")
            txt = out_dir / "notes.txt"
            txt.write_text("hi", encoding="utf-8")
            outside = base / "secret.mp4"
            outside.write_bytes(b"no")
            sym = out_dir / "link.mp4"
            sym.symlink_to(outside)

            self.assertEqual(is_safe_video_path(str(vid), roots), vid.resolve())
            self.assertIsNone(is_safe_video_path(str(txt), roots))
            self.assertIsNone(is_safe_video_path(str(outside), roots))
            self.assertIsNone(is_safe_video_path(str(sym), roots))

            self.assertTrue(delete_recording(str(vid), roots))
            self.assertFalse(vid.exists())
            with self.assertRaises(ValueError):
                delete_recording(str(outside), roots)

    def test_rename_batch_delete_and_thumbnails(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            out_dir = base / "videos"
            out_dir.mkdir()
            thumbs_dir = base / "thumbs"
            roots = [out_dir.resolve()]

            v1 = out_dir / "clip_one.mp4"
            v2 = out_dir / "clip_two.mp4"
            outside = base / "outside.mp4"
            outside.write_bytes(b"bad")

            # Generate real 1s 1280x720 MP4 clip with ffmpeg to verify 640px thumbnail + rename
            subprocess.run(
                [
                    "/usr/bin/ffmpeg", "-y", "-v", "error",
                    "-f", "lavfi", "-i", "color=c=red:s=1280x720:d=1",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(v1),
                ],
                check=True,
            )
            v2.write_bytes(v1.read_bytes())

            data_url = get_thumbnail_data_url(str(v1), roots, thumbs_dir)
            self.assertTrue(data_url.startswith("data:image/jpeg;base64,"))
            jpeg_bytes = base64.b64decode(data_url.split(",", 1)[1])
            self.assertTrue(jpeg_bytes.startswith(b"\xff\xd8"))
            thumb_files = list(thumbs_dir.glob("*.jpg"))
            self.assertEqual(len(thumb_files), 1)
            thumb_meta = probe_video(thumb_files[0])
            self.assertEqual((thumb_meta["width"], thumb_meta["height"]), (640, 360))

            renamed = rename_recording(str(v1), "Boss Fight Win", roots)
            self.assertEqual(renamed["filename"], "Boss Fight Win.mp4")
            self.assertFalse(v1.exists())
            renamed_path = out_dir / "Boss Fight Win.mp4"
            self.assertTrue(renamed_path.is_file())

            with self.assertRaises(FileExistsError):
                rename_recording(str(v2), "Boss Fight Win", roots)
            for bad_name in ("", "   ", "../evil", "a/b", ".hidden", "bad:name"):
                with self.assertRaises(ValueError):
                    rename_recording(str(v2), bad_name, roots)

            batch = delete_recordings([str(renamed_path), str(v2), str(outside)], roots)
            self.assertEqual(set(batch["deleted"]), {str(renamed_path), str(v2)})
            self.assertEqual(len(batch["failed"]), 1)
            self.assertEqual(batch["failed"][0]["path"], str(outside))
            self.assertFalse(renamed_path.exists())
            self.assertFalse(v2.exists())


class HotkeyAndMediaServerTests(unittest.TestCase):
    def test_hotkey_state_machine(self) -> None:
        sm = HotkeyStateMachine(debounce_sec=0.75)

        # Ctrl + Shift + F9 triggers once (supports Left or Right modifiers)
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_LEFTCTRL, 1, now=10.0))
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_RIGHTSHIFT, 1, now=10.0))
        self.assertTrue(sm.feed_event(1, EV_KEY, KEY_F9, 1, now=10.1))

        # Key repeat (value=2) does not re-trigger
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_F9, 2, now=10.2))
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_F9, 0, now=10.25))

        # Debounce blocks rapid second press
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_F9, 1, now=10.5))

        # After debounce expires, triggers again
        self.assertTrue(sm.feed_event(1, EV_KEY, KEY_F9, 1, now=11.0))

        # Extra Alt or Meta modifier blocks trigger
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_LEFTALT, 1, now=11.9))
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_F9, 1, now=12.0))
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_LEFTALT, 0, now=12.1))

        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_LEFTMETA, 1, now=12.9))
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_F9, 1, now=13.0))
        self.assertFalse(sm.feed_event(1, EV_KEY, KEY_LEFTMETA, 0, now=13.1))

        # Modifiers across multiple fds + disconnect cleanup
        self.assertFalse(sm.feed_event(2, EV_KEY, KEY_RIGHTCTRL, 1, now=14.0))
        sm.remove_fd(1)
        self.assertFalse(sm.feed_event(2, EV_KEY, KEY_F9, 1, now=14.1))  # no Shift left
        self.assertFalse(sm.feed_event(2, EV_KEY, KEY_LEFTSHIFT, 1, now=14.2))
        self.assertTrue(sm.feed_event(2, EV_KEY, KEY_F9, 1, now=14.3))

    def test_back_button_hid_parser_and_state_machine(self) -> None:
        def make_report(*, l4: bool = False, l5: bool = False, r4: bool = False, r5: bool = False) -> bytes:
            buf = bytearray(64)
            buf[0] = 0x01
            buf[1] = 0x00
            buf[2] = 0x09
            if l4:
                buf[13] |= (1 << 1)
            if r4:
                buf[13] |= (1 << 2)
            if l5:
                buf[9] |= (1 << 7)
            if r5:
                buf[10] |= (1 << 0)
            return bytes(buf)

        self.assertIsNone(parse_deck_hid_report(b"\x02\x00\x09" + b"\x00" * 61))
        self.assertEqual(
            parse_deck_hid_report(make_report(l4=True, r5=True)),
            {"L4": True, "R4": False, "L5": False, "R5": True},
        )

        bm = BackButtonStateMachine(debounce_sec=0.75)
        idle = make_report()
        # With target L5, only L5 triggers (L4/R4/R5 ignored)
        self.assertFalse(bm.feed_report(idle, "L5", now=1.0))
        self.assertFalse(bm.feed_report(make_report(l4=True, r4=True, r5=True), "L5", now=1.1))
        self.assertTrue(bm.feed_report(make_report(l5=True), "L5", now=1.2))
        # Holding L5 does not re-trigger
        self.assertFalse(bm.feed_report(make_report(l5=True), "L5", now=1.3))
        # Release and re-press inside debounce window does not trigger
        self.assertFalse(bm.feed_report(idle, "L5", now=1.4))
        self.assertFalse(bm.feed_report(make_report(l5=True), "L5", now=1.6))
        # After debounce expires, triggers again
        self.assertFalse(bm.feed_report(idle, "L5", now=2.1))
        self.assertTrue(bm.feed_report(make_report(l5=True), "L5", now=2.2))
        # When unbound (None), nothing triggers
        self.assertFalse(bm.feed_report(idle, None, now=3.0))
        self.assertFalse(bm.feed_report(make_report(l4=True, l5=True, r4=True, r5=True), None, now=3.1))

    def test_media_server_range_security_and_compat(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            out_dir = base / "DeckRec"
            out_dir.mkdir()
            vid = out_dir / "sample.mp4"
            outside = base / "secret.mp4"
            outside.write_bytes(b"secret")

            subprocess.run(
                [
                    "/usr/bin/ffmpeg", "-y", "-v", "error",
                    "-f", "lavfi", "-i", "color=c=blue:s=320x180:d=1",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(vid),
                ],
                check=True,
            )
            raw_bytes = vid.read_bytes()

            srv = MediaServer(lambda: [out_dir.resolve()])
            try:
                srv.start()
                urls = srv.video_urls(str(vid))

                # Full GET -> 200 OK
                with urlopen(urls["direct_url"], timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Accept-Ranges"), "bytes")
                    self.assertEqual(resp.read(), raw_bytes)

                # Byte-Range GET -> 206 Partial Content
                req = Request(urls["direct_url"], headers={"Range": "bytes=0-1023"})
                with urlopen(req, timeout=5) as resp:
                    self.assertEqual(resp.status, 206)
                    self.assertEqual(resp.headers.get("Content-Range"), f"bytes 0-1023/{len(raw_bytes)}")
                    self.assertEqual(resp.read(), raw_bytes[:1024])

                # Bad token -> 403
                bad_tok = urls["direct_url"].replace(srv.token, "deadbeef")
                with self.assertRaises(HTTPError) as ctx403:
                    urlopen(bad_tok, timeout=5)
                self.assertEqual(ctx403.exception.code, 403)
                ctx403.exception.close()

                # Outside root -> 404
                out_url = srv.video_urls(str(outside))["direct_url"]
                with self.assertRaises(HTTPError) as ctx404:
                    urlopen(out_url, timeout=5)
                self.assertEqual(ctx404.exception.code, 404)
                ctx404.exception.close()

                # Compat fragmented MP4 stream -> 200 + ftyp box
                with urlopen(urls["compat_url"], timeout=10) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Content-Type"), "video/mp4")
                    compat_data = resp.read()
                    self.assertIn(b"ftyp", compat_data[:64])
                    self.assertGreater(len(compat_data), 1024)
            finally:
                srv.shutdown()


class EndToEndEngineAndCompressionTests(unittest.TestCase):
    def test_recorder_selftest_mp4_and_mkv_plus_offline_compression(self) -> None:
        if not ENGINE_BIN.is_file():
            self.skipTest("deckrec-engine binary not built")

        with tempfile.TemporaryDirectory() as td:
            out_dir = Path(td) / "DeckRec"
            out_dir.mkdir()
            rec = RecorderManager(ENGINE_BIN)

            # 1) Record MP4 (1080p_fit) via real GPU selftest and stop manually before deadline
            st = rec.start({
                "output_dir": str(out_dir),
                "res_mode": "1080p_fit",
                "fps": 60,
                "profile": "balanced_mp4",
                "include_overlays": True,
                "audio_system": True,
            }, selftest_sec=6.0)
            self.assertTrue(st["recording"])
            time.sleep(1.3)
            live = rec.status()
            self.assertTrue(live["recording"])
            self.assertGreater(live["frames"], 10)
            stopped = rec.stop()
            self.assertTrue(stopped["stopped"])
            mp4_info = stopped["recording"]
            self.assertIsNotNone(mp4_info)
            mp4_path = Path(mp4_info["path"])
            self.assertTrue(mp4_path.is_file())
            self.assertEqual(mp4_path.suffix, ".mp4")

            meta_mp4 = probe_video(mp4_path)
            self.assertEqual(meta_mp4["video_codec"], "h264")
            self.assertEqual(meta_mp4["audio_codec"], "aac")
            self.assertEqual((meta_mp4["width"], meta_mp4["height"]), (1920, 1080))
            self.assertGreater(meta_mp4["duration_sec"], 0.8)

            # Ensure no temp recording files remained
            leftovers = [p.name for p in out_dir.iterdir() if ".tmp." in p.name]
            self.assertEqual(leftovers, [])

            # 2) Record Master Ultra MKV (native 1280x800 + FLAC)
            rec.start({
                "output_dir": str(out_dir),
                "res_mode": "native",
                "fps": 60,
                "profile": "master_ultra",
                "include_overlays": True,
                "audio_system": True,
            }, selftest_sec=1.5)
            time.sleep(1.8)
            mkv_res = rec.stop()["recording"]
            self.assertIsNotNone(mkv_res)
            mkv_path = Path(mkv_res["path"])
            self.assertEqual(mkv_path.suffix, ".mkv")
            meta_mkv = probe_video(mkv_path)
            self.assertEqual(meta_mkv["video_codec"], "h264")
            self.assertEqual(meta_mkv["audio_codec"], "flac")
            self.assertEqual((meta_mkv["width"], meta_mkv["height"]), (1280, 800))

            # 3) Offline smart compression (libx265 10-bit CRF 18) preserving original first, then replace
            comp = CompressionManager()
            roots = [out_dir.resolve()]
            comp.start(str(mkv_path), "hevc_visual_lossless", False, roots)
            deadline = time.monotonic() + 45.0
            while comp.status()["active"] and time.monotonic() < deadline:
                time.sleep(0.2)
            cs = comp.status()
            self.assertFalse(cs["active"])
            self.assertEqual(cs["error"], "")
            self.assertEqual(cs["percent"], 100.0)
            comp_file = Path(cs["completed_result"]["output_path"])
            self.assertTrue(comp_file.is_file())
            self.assertTrue(mkv_path.is_file())

            meta_comp = probe_video(comp_file)
            self.assertEqual(meta_comp["video_codec"], "hevc")
            self.assertEqual(meta_comp["audio_codec"], "aac")
            self.assertEqual((meta_comp["width"], meta_comp["height"]), (1280, 800))

            # Verify listing finds all 3 files sorted newest first
            listed = list_recordings([out_dir])
            self.assertEqual(len(listed), 3)

            # Compress with replace_original=True on mp4_path (replaces cleanly)
            comp.start(str(mp4_path), "hevc_compact", True, roots)
            deadline = time.monotonic() + 45.0
            while comp.status()["active"] and time.monotonic() < deadline:
                time.sleep(0.2)
            cs2 = comp.status()
            self.assertEqual(cs2["error"], "")
            self.assertEqual(probe_video(mp4_path)["video_codec"], "hevc")

    def test_selftest_orientation_and_plane_rotation_quadrants(self) -> None:
        if not ENGINE_BIN.is_file():
            self.skipTest("deckrec-engine binary not built")

        def assert_upright_quadrants(video_path: Path) -> None:
            proc = subprocess.run(
                [
                    "/usr/bin/ffmpeg", "-v", "error",
                    "-i", str(video_path),
                    "-frames:v", "1",
                    "-f", "rawvideo",
                    "-pix_fmt", "rgb24",
                    "pipe:1",
                ],
                capture_output=True,
                check=True,
            )
            w, h = 1280, 800
            buf = proc.stdout
            self.assertEqual(len(buf), w * h * 3)

            def px(x: int, y: int) -> tuple[int, int, int]:
                off = (y * w + x) * 3
                return buf[off], buf[off + 1], buf[off + 2]

            # Sample quadrant centers (well clear of the selftest overlay bar)
            r, g, b = px(320, 200)  # TL -> RED
            self.assertGreater(r, 180)
            self.assertLess(g, 80)
            self.assertLess(b, 80)

            r, g, b = px(960, 200)  # TR -> GREEN
            self.assertGreater(g, 180)
            self.assertLess(r, 80)
            self.assertLess(b, 80)

            r, g, b = px(320, 600)  # BL -> BLUE
            self.assertGreater(b, 180)
            self.assertLess(r, 80)
            self.assertLess(g, 80)

            r, g, b = px(960, 600)  # BR -> YELLOW
            self.assertGreater(r, 180)
            self.assertGreater(g, 170)
            self.assertLess(b, 80)

        with tempfile.TemporaryDirectory() as td:
            out_dir = Path(td) / "DeckRec"
            out_dir.mkdir()
            rec = RecorderManager(ENGINE_BIN)

            # 1) Pre-rotated portrait buffer (ROTATE_0) on RIGHT_UP panel
            rec.start({
                "output_dir": str(out_dir),
                "res_mode": "native",
                "fps": 60,
                "profile": "balanced_mp4",
                "auto_rotation": True,
            }, selftest_sec=1.2)
            time.sleep(1.5)
            r0 = rec.stop()["recording"]
            self.assertIsNotNone(r0)
            assert_upright_quadrants(Path(r0["path"]))

            # 2) Hardware-rotated landscape plane (DRM_MODE_ROTATE_270) on RIGHT_UP panel
            rec.start({
                "output_dir": str(out_dir),
                "res_mode": "native",
                "fps": 60,
                "profile": "balanced_mp4",
                "auto_rotation": True,
            }, selftest_sec=1.2, selftest_plane_rot=270)
            time.sleep(1.5)
            r270 = rec.stop()["recording"]
            self.assertIsNotNone(r270)
            assert_upright_quadrants(Path(r270["path"]))

    def test_compositor_fallback_detection_helpers(self) -> None:
        kscreen_json = '{"outputs":[{"name":"HDMI-A-1","enabled":true,"rotation":2}]}'
        with mock.patch("py_modules.recorder._find_proc_cmdlines", return_value=[("kwin_wayland", ["kwin_wayland"])]), \
             mock.patch("py_modules.recorder._desktop_session_env", return_value={"WAYLAND_DISPLAY": "wayland-0"}), \
             mock.patch("py_modules.recorder.shutil.which", return_value="/usr/bin/kscreen-doctor"), \
             mock.patch("py_modules.recorder.subprocess.run", return_value=mock.Mock(returncode=0, stdout=kscreen_json)):
            self.assertEqual(_detect_compositor_fallback_rotation("HDMI-A-1", True), 270)

        with mock.patch("py_modules.recorder._find_proc_cmdlines", return_value=[("gamescope", ["gamescope", "--force-orientation", "left"])]):
            self.assertEqual(_detect_compositor_fallback_rotation("eDP-1", False), 90)


class PluginRpcTests(unittest.TestCase):
    def test_plugin_async_methods(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            cfg_dir = base / "settings"
            out_dir = base / "videos"
            out_dir.mkdir()
            sample = out_dir / "sample.mp4"
            subprocess.run(
                [
                    "/usr/bin/ffmpeg", "-y", "-v", "error",
                    "-f", "lavfi", "-i", "color=c=green:s=320x180:d=1",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(sample),
                ],
                check=True,
            )
            extra = out_dir / "second.mp4"
            extra.write_bytes(sample.read_bytes())

            p = plugin_main.Plugin()
            with mock.patch.object(plugin_main.decky, "DECKY_PLUGIN_SETTINGS_DIR", str(cfg_dir)), \
                 mock.patch.object(plugin_main.decky, "DECKY_PLUGIN_DIR", str(PROJECT_ROOT)), \
                 mock.patch("py_modules.storage.DEFAULT_OUTPUT_DIR", str(out_dir)), \
                 mock.patch("py_modules.storage.MEDIA_ROOT", str(base / "no-media")):
                async def scenario() -> None:
                    await p._main()
                    try:
                        s = await p.save_settings({"output_dir": str(out_dir), "fps": 30, "auto_rotation": False, "manual_rotation": "90"})
                        self.assertEqual(s["fps"], 30)
                        self.assertFalse(s["auto_rotation"])
                        self.assertEqual(s["manual_rotation"], "90")

                        st = await p.get_state()
                        self.assertEqual(st["settings"]["output_dir"], str(out_dir))
                        self.assertEqual(st["hotkey"]["combo"], "Ctrl + Shift + F9")
                        self.assertEqual(st["hotkey"]["active_back_button"], "")
                        self.assertIn("display_info", st)
                        self.assertIn("active_app_id", st)

                        # Per-game L4/L5/R4/R5 binding strictly scoped to active game
                        with self.assertRaises(ValueError):
                            await p.set_game_back_button(0, "R4")
                        await p.set_active_game(1091500)
                        bind_res = await p.set_game_back_button(1091500, "R4")
                        self.assertEqual(bind_res["active_back_button"], "R4")
                        self.assertEqual((await p.get_state())["hotkey"]["active_back_button"], "R4")

                        # Switching to another game deactivates the binding
                        sw_other = await p.set_active_game(730)
                        self.assertEqual(sw_other["active_back_button"], "")

                        # Switching back restores R4, and clearing removes it
                        sw_back = await p.set_active_game(1091500)
                        self.assertEqual(sw_back["active_back_button"], "R4")
                        clr = await p.set_game_back_button(1091500, None)
                        self.assertEqual(clr["active_back_button"], "")

                        recs = await p.list_recordings()
                        self.assertEqual(len(recs), 2)

                        thumb = await p.get_thumbnail(str(sample))
                        self.assertTrue(thumb.startswith("data:image/jpeg;base64,"))

                        urls = await p.get_video_urls(str(sample))
                        self.assertIn("http://127.0.0.1:", urls["direct_url"])
                        self.assertIn("compat=1", urls["compat_url"])

                        renamed = await p.rename_recording(str(sample), "renamed_clip")
                        self.assertEqual(renamed["filename"], "renamed_clip.mp4")

                        del_res = await p.delete_recording(renamed["path"])
                        self.assertTrue(del_res["ok"])

                        batch_res = await p.delete_recordings([str(extra)])
                        self.assertEqual(batch_res["deleted"], [str(extra)])
                        self.assertEqual(await p.list_recordings(), [])
                    finally:
                        await p._unload()

                asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()
