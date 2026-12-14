"""DeckRec Pro Decky Loader backend entrypoint."""
from __future__ import annotations

import asyncio
import inspect
import os
from pathlib import Path
import sys
import threading
import time
from typing import Any

PLUGIN_DIR = Path(__file__).resolve().parent
if str(PLUGIN_DIR) not in sys.path:
    sys.path.insert(0, str(PLUGIN_DIR))

try:
    import decky  # type: ignore
except ImportError:  # pragma: no cover - local test fallback
    class _FallbackLogger:
        def info(self, msg: str) -> None: print(f"[INFO] {msg}", flush=True)
        def warning(self, msg: str) -> None: print(f"[WARN] {msg}", flush=True)
        def error(self, msg: str) -> None: print(f"[ERROR] {msg}", flush=True)

    class _FallbackDecky:
        DECKY_PLUGIN_DIR = str(PLUGIN_DIR)
        DECKY_PLUGIN_SETTINGS_DIR = str(PLUGIN_DIR / "settings-local")
        logger = _FallbackLogger()

    decky = _FallbackDecky()

from py_modules.compressor import CompressionManager
from py_modules.editor import (
    export_gif as editor_export_gif,
    extract_snapshot as editor_extract_snapshot,
    merge_recordings as editor_merge_recordings,
    trim_recording as editor_trim_recording,
)
from py_modules.export_manager import Exports, change_mount, targets
from py_modules.hotkey import GlobalHotkeyListener
from py_modules.media_server import MediaServer
from py_modules.recorder import RecorderManager, _detect_compositor_fallback_rotation
from py_modules.rust_bridge import find_rust_core_bin
from py_modules.settings import SettingsStore, VALID_BACK_BUTTONS
from py_modules.storage import (
    DEFAULT_SNAPSHOTS_DIR,
    CustomThumbnailStore,
    MarkerStore,
    allowed_storage_roots,
    delete_recording as storage_delete_recording,
    delete_recordings as storage_delete_recordings,
    delete_snapshot as storage_delete_snapshot,
    delete_snapshots as storage_delete_snapshots,
    discover_storage_targets,
    generate_filmstrip as storage_generate_filmstrip,
    get_thumbnail_data_url as storage_get_thumbnail_data_url,
    is_safe_snapshot_path,
    is_safe_video_path,
    list_recordings as storage_list_recordings,
    list_recoverable_recordings as storage_list_recoverable,
    list_snapshots as storage_list_snapshots,
    prune_orphan_thumbnails,
    rename_recording as storage_rename_recording,
    rename_snapshot as storage_rename_snapshot,
)


class Plugin:
    """Decky Loader Plugin interface."""

    def __init__(self) -> None:
        self._exports = Exports()
        self._file_lock = asyncio.Lock()
        self._settings: SettingsStore | None = None
        self._recorder: RecorderManager | None = None
        self._compressor: CompressionManager | None = None
        self._media_server: MediaServer | None = None
        self._hotkey: GlobalHotkeyListener | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._toggle_lock = threading.Lock()
        self._unloading = threading.Event()
        self._active_app_id: int = 0
        self._active_app_name: str = ""
        self._display_info_cache: dict[str, Any] = {}
        self._display_info_ts: float = 0.0
        self._last_thumb_prune_ts: float = 0.0
        self._markers: MarkerStore | None = None
        self._custom_thumbs: CustomThumbnailStore | None = None
        self._live_bookmarks: list[dict[str, Any]] = []
        self._bookmark_lock = threading.Lock()

    def _allowed_roots(self) -> list[Path]:
        assert self._settings is not None
        cfg = self._settings.get()
        return allowed_storage_roots(current_output_dir=cfg.get("output_dir"))

    def _thumbs_dir(self) -> Path:
        return Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / "thumbs"

    def _snapshots_dir(self) -> Path:
        return Path(DEFAULT_SNAPSHOTS_DIR)

    def _ensure_init(self) -> None:
        if self._settings is None:
            self._settings = SettingsStore(decky.DECKY_PLUGIN_SETTINGS_DIR)
        if self._recorder is None:
            engine = Path(decky.DECKY_PLUGIN_DIR) / "bin" / "deckrec-engine"
            self._recorder = RecorderManager(engine, on_auto_stop=self._on_auto_stop)
        if self._compressor is None:
            self._compressor = CompressionManager()
        if self._media_server is None:
            self._media_server = MediaServer(
                self._allowed_roots,
                snapshots_dir_provider=self._snapshots_dir,
                thumbs_dir_provider=self._thumbs_dir,
            )
            self._media_server.start()
        if self._markers is None:
            self._markers = MarkerStore(decky.DECKY_PLUGIN_SETTINGS_DIR)
        if self._custom_thumbs is None:
            self._custom_thumbs = CustomThumbnailStore(decky.DECKY_PLUGIN_SETTINGS_DIR)
        if self._hotkey is None:
            self._hotkey = GlobalHotkeyListener(self._on_hotkey_triggered)
            self._hotkey.start()
            self._sync_active_game_hotkey()

    def _flush_live_bookmarks(
        self,
        recording: dict[str, Any] | None,
        *,
        replay_sec: int = 0,
        now_elapsed: float = 0.0,
    ) -> None:
        if self._markers is None or not recording or not recording.get("filename"):
            if replay_sec <= 0:
                with self._bookmark_lock:
                    self._live_bookmarks.clear()
            return
        with self._bookmark_lock:
            if replay_sec > 0:
                items = [
                    {
                        "t": round(max(0.0, float(replay_sec) - max(0.0, now_elapsed - float(bm["t"]))), 2),
                        "label": bm.get("label") or "",
                    }
                    for bm in self._live_bookmarks
                    if (now_elapsed - float(bm["t"])) <= float(replay_sec) + 1.0
                ]
            else:
                items = list(self._live_bookmarks)
                self._live_bookmarks.clear()
        if items:
            self._markers.set_all(str(recording["filename"]), items)

    def _on_auto_stop(self, reason: str, recording: dict[str, Any] | None) -> None:
        self._flush_live_bookmarks(recording)
        self._emit_hotkey_event({
            "action": "auto_stopped",
            "reason": reason,
            "recording": recording,
            "saved_at": int(time.time() * 1000),
        })

    def _sync_active_game_hotkey(self) -> None:
        if self._settings is None or self._hotkey is None:
            return
        cfg = self._settings.get()
        gmap = cfg.get("game_back_buttons") or {}
        if self._active_app_id > 0:
            override = gmap.get(str(self._active_app_id))
            if override == "NONE":
                btn = None
            elif override:
                btn = override
            else:
                btn = cfg.get("default_back_button") or None
        else:
            btn = None
        self._hotkey.set_active_back_button(btn)

    async def _get_display_info_cached(self) -> dict[str, Any]:
        # Never spawn deckrec-engine --probe while actively recording or finalizing!
        if self._recorder is not None:
            st = self._recorder.status()
            if st.get("recording") or st.get("finalizing"):
                merged = dict(self._display_info_cache)
                if st.get("display"):
                    merged["display"] = st["display"]
                if st.get("width") and st.get("height"):
                    merged["width"] = st["width"]
                    merged["height"] = st["height"]
                if "detected_rotation" in st:
                    merged["detected_rotation"] = st["detected_rotation"]
                return merged

        now = time.monotonic()
        if now - self._display_info_ts < 3.0 and self._display_info_ts > 0.0:
            return dict(self._display_info_cache)
        info = await self.probe_display()
        self._display_info_ts = time.monotonic()
        if info:
            self._display_info_cache = dict(info)
        return dict(self._display_info_cache)

    def _emit_hotkey_event(self, payload: dict[str, Any]) -> None:
        emit_fn = getattr(decky, "emit", None)
        if emit_fn is None:
            return
        try:
            if inspect.iscoroutinefunction(emit_fn):
                loop = self._loop
                if loop is not None and not loop.is_closed():
                    asyncio.run_coroutine_threadsafe(emit_fn("deckrec_hotkey_event", payload), loop)
            else:
                emit_fn("deckrec_hotkey_event", payload)
        except Exception as exc:
            decky.logger.warning(f"Failed to emit hotkey event: {exc}")

    def _start_with_notice(self, cfg: dict[str, Any]) -> dict[str, Any]:
        # Called under _toggle_lock on a worker thread, never on Decky's event loop.
        assert self._recorder is not None
        status = self._recorder.status()
        if status.get("recording") or status.get("finalizing"):
            raise RuntimeError("Recorder is busy")
        delay_sec = max(0.0, float(cfg.get("start_delay_sec", 1.6)))
        if getattr(decky, "emit", None) and delay_sec > 0.0:
            notice_ms = max(400, int((delay_sec - 0.5) * 1000))
            self._emit_hotkey_event({"action": "starting", "hide_at": int(time.time() * 1000) + notice_ms})
            if self._unloading.wait(delay_sec):
                raise RuntimeError("Plugin unloading")
        with self._bookmark_lock:
            self._live_bookmarks.clear()
        return self._recorder.start(
            cfg,
            app_name=self._active_app_name or None,
            cached_probe=self._display_info_cache or None,
        )

    def _stop_with_notice(self) -> dict[str, Any]:
        assert self._recorder is not None
        result = self._recorder.stop()
        self._flush_live_bookmarks(result.get("recording"))
        self._emit_hotkey_event({
            "action": "stopped",
            "recording": result.get("recording"),
            "error": result.get("error") or "",
            "saved_at": int(time.time() * 1000),
        })
        return result

    def _on_hotkey_triggered(self) -> None:
        with self._toggle_lock:
            self._ensure_init()
            assert self._settings is not None and self._recorder is not None
            try:
                st = self._recorder.status()
                if st.get("finalizing"):
                    return
                if st.get("replay_active"):
                    saved = self._recorder.save_replay(app_name=self._active_app_name or None)
                    self._flush_live_bookmarks(
                        saved,
                        replay_sec=int(st.get("replay_sec") or 0),
                        now_elapsed=float(st.get("elapsed_sec") or 0.0),
                    )
                    self._emit_hotkey_event({
                        "action": "stopped",
                        "recording": saved,
                        "error": "",
                        "saved_at": int(time.time() * 1000),
                    })
                elif st.get("recording"):
                    self._stop_with_notice()
                else:
                    rec = self._start_with_notice(self._settings.get())
                    self._emit_hotkey_event({
                        "action": "started",
                        "recorder": rec,
                    })
            except Exception as exc:
                decky.logger.error(f"Hotkey recording toggle failed: {exc}")
                self._emit_hotkey_event({
                    "action": "error",
                    "error": str(exc),
                })

    def _maybe_prune_thumbs_bg(self, roots: list[Path]) -> None:
        now = time.monotonic()
        if now - self._last_thumb_prune_ts < 120.0:
            return
        self._last_thumb_prune_ts = now
        cache_dir = self._thumbs_dir()
        threading.Thread(
            target=prune_orphan_thumbnails,
            args=(roots, cache_dir),
            kwargs={"min_age_sec": 300},
            daemon=True,
        ).start()

    async def _main(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._ensure_init()
        decky.logger.info("DeckRec Pro initialized")

    async def _unload(self) -> None:
        self._unloading.set()
        await asyncio.to_thread(self._exports.stop)
        decky.logger.info("DeckRec Pro unloading")
        if self._hotkey is not None:
            self._hotkey.stop()
        if self._media_server is not None:
            self._media_server.shutdown()
        if self._recorder is not None:
            self._recorder.shutdown()
        if self._compressor is not None:
            self._compressor.shutdown()
        self._loop = None

    async def get_settings(self) -> dict[str, Any]:
        self._ensure_init()
        assert self._settings is not None
        return self._settings.get()

    async def save_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        self._ensure_init()
        assert self._settings is not None
        updated = self._settings.update(patch if isinstance(patch, dict) else {})
        self._sync_active_game_hotkey()
        return updated

    async def set_active_game(self, app_id: int, app_name: str = "") -> dict[str, Any]:
        self._ensure_init()
        try:
            self._active_app_id = max(0, int(app_id or 0))
        except (TypeError, ValueError):
            self._active_app_id = 0
        self._active_app_name = str(app_name or "").strip()[:120] if self._active_app_id > 0 else ""
        self._sync_active_game_hotkey()
        assert self._hotkey is not None
        return {
            "active_app_id": self._active_app_id,
            "active_app_name": self._active_app_name,
            "active_back_button": self._hotkey.status().get("active_back_button", ""),
        }

    async def set_game_back_button(self, app_id: int, button: str | None = None) -> dict[str, Any]:
        self._ensure_init()
        assert self._settings is not None and self._hotkey is not None
        try:
            aid = int(app_id or 0)
        except (TypeError, ValueError):
            aid = 0
        if aid <= 0:
            raise ValueError("A running game is required to bind a back button")
        norm = str(button).strip().upper() if button else ""
        if norm and norm not in VALID_BACK_BUTTONS and norm != "NONE":
            raise ValueError(f"Invalid back button: {button}")
        cfg = self._settings.get()
        gmap = dict(cfg.get("game_back_buttons") or {})
        if norm:
            gmap[str(aid)] = norm
        else:
            gmap.pop(str(aid), None)
        updated = self._settings.update({"game_back_buttons": gmap})
        self._sync_active_game_hotkey()
        return {
            "settings": updated,
            "active_back_button": self._hotkey.status().get("active_back_button", ""),
        }

    async def get_engine_capabilities(self) -> dict[str, Any]:
        self._ensure_init()
        assert self._recorder is not None
        caps = await asyncio.to_thread(self._recorder.capabilities)
        caps["rust_core"] = find_rust_core_bin(decky.DECKY_PLUGIN_DIR) is not None
        return caps

    async def get_state(self) -> dict[str, Any]:
        self._ensure_init()
        assert (
            self._settings is not None
            and self._recorder is not None
            and self._compressor is not None
            and self._hotkey is not None
        )
        display_info = await self._get_display_info_cached()
        caps = await asyncio.to_thread(self._recorder.capabilities)
        caps["rust_core"] = find_rust_core_bin(decky.DECKY_PLUGIN_DIR) is not None
        rec_status = self._recorder.status()
        with self._bookmark_lock:
            rec_status["live_bookmarks_count"] = len(self._live_bookmarks) if rec_status.get("recording") else 0
        return {
            "settings": self._settings.get(),
            "recorder": rec_status,
            "compression": self._compressor.status(),
            "hotkey": self._hotkey.status(),
            "active_app_id": self._active_app_id,
            "active_app_name": self._active_app_name,
            "display_info": display_info,
            "capabilities": caps,
        }

    async def probe_display(self) -> dict[str, Any]:
        self._ensure_init()
        assert self._recorder is not None
        probed = await asyncio.to_thread(self._recorder.probe_display)
        if probed and int(probed.get("panel_orientation") or 0) == 0:
            fb = await asyncio.to_thread(
                _detect_compositor_fallback_rotation,
                str(probed.get("display") or ""),
                bool(probed.get("is_external")),
            )
            if fb:
                probed = await asyncio.to_thread(self._recorder.probe_display, fb)
        return probed

    async def start_recording(self, override_settings: dict[str, Any] | None = None) -> dict[str, Any]:
        self._ensure_init()
        assert self._settings is not None and self._recorder is not None
        cfg = self._settings.update(override_settings) if override_settings else self._settings.get()

        def start() -> dict[str, Any]:
            with self._toggle_lock:
                return self._start_with_notice(cfg)

        return await asyncio.to_thread(start)

    async def stop_recording(self) -> dict[str, Any]:
        self._ensure_init()

        def stop() -> dict[str, Any]:
            with self._toggle_lock:
                return self._stop_with_notice()

        return await asyncio.to_thread(stop)

    async def save_replay(self) -> dict[str, Any]:
        self._ensure_init()
        assert self._recorder is not None
        st = self._recorder.status()
        saved = await asyncio.to_thread(self._recorder.save_replay, self._active_app_name or None)
        self._flush_live_bookmarks(
            saved,
            replay_sec=int(st.get("replay_sec") or 0),
            now_elapsed=float(st.get("elapsed_sec") or 0.0),
        )
        return saved

    async def add_live_bookmark(self, label: str = "") -> dict[str, Any]:
        self._ensure_init()
        assert self._recorder is not None
        st = self._recorder.status()
        if not st.get("recording"):
            raise RuntimeError("No active recording")
        t = round(max(0.0, float(st.get("elapsed_sec") or 0.0)), 2)
        clean_label = str(label or "").strip()[:60]
        with self._bookmark_lock:
            if not any(abs(float(m["t"]) - t) < 0.4 for m in self._live_bookmarks):
                self._live_bookmarks.append({"t": t, "label": clean_label})
            count = len(self._live_bookmarks)
        return {"t": t, "label": clean_label, "count": count}

    async def get_storage_targets(self) -> list[dict[str, Any]]:
        self._ensure_init()
        assert self._settings is not None
        cfg = self._settings.get()
        return discover_storage_targets(current_output_dir=cfg.get("output_dir"))

    async def list_recordings(self) -> list[dict[str, Any]]:
        self._ensure_init()
        assert self._markers is not None and self._custom_thumbs is not None
        roots = self._allowed_roots()
        items = await asyncio.to_thread(storage_list_recordings, roots)
        counts = self._markers.counts()
        thumb_versions = self._custom_thumbs.versions()
        for item in items:
            item["marker_count"] = counts.get(item["filename"], 0)
            tv = thumb_versions.get(item["filename"], 0)
            item["has_custom_thumb"] = tv > 0
            item["thumb_version"] = tv
        self._maybe_prune_thumbs_bg(roots)
        return items

    async def list_recoverable(self) -> list[dict[str, Any]]:
        self._ensure_init()
        assert self._recorder is not None
        roots = self._allowed_roots()
        active_tmp = self._recorder.active_temp_output
        return await asyncio.to_thread(storage_list_recoverable, roots, active_temp_path=active_tmp)

    async def recover_recording(self, path: str) -> dict[str, Any]:
        async with self._file_lock:
            self._ensure_init()
            assert self._recorder is not None
            roots = self._allowed_roots()
            return await asyncio.to_thread(self._recorder.recover_temp_recording, path, roots)

    async def discard_recoverable(self, path: str) -> dict[str, Any]:
        async with self._file_lock:
            self._ensure_init()
            assert self._recorder is not None
            roots = self._allowed_roots()
            return await asyncio.to_thread(self._recorder.discard_temp_recording, path, roots)

    async def get_thumbnail(self, path: str) -> str:
        self._ensure_init()
        assert self._custom_thumbs is not None
        roots = self._allowed_roots()
        custom_path = self._custom_thumbs.get_path(Path(path).name)
        return await asyncio.to_thread(
            storage_get_thumbnail_data_url,
            path,
            roots,
            self._thumbs_dir(),
            custom_thumb_path=custom_path,
        )

    async def get_video_urls(self, path: str) -> dict[str, str]:
        self._ensure_init()
        assert self._media_server is not None
        roots = self._allowed_roots()
        safe = is_safe_video_path(path, roots)
        if safe is None:
            raise ValueError("Invalid or disallowed recording path")
        return self._media_server.video_urls(str(safe))

    async def rename_recording(self, path: str, new_name: str) -> dict[str, Any]:
        async with self._file_lock:
            self._exports.guard([path])
            self._ensure_init()
            assert self._compressor is not None and self._markers is not None and self._custom_thumbs is not None
            if self._compressor.is_path_busy(path):
                raise ValueError("IN_USE")
            roots = self._allowed_roots()
            old_name = Path(path).name
            updated = await asyncio.to_thread(storage_rename_recording, path, new_name, roots)
            self._markers.rename(old_name, updated["filename"])
            self._custom_thumbs.rename(old_name, updated["filename"])
            updated["marker_count"] = len(self._markers.get(updated["filename"]))
            tv = self._custom_thumbs.versions().get(updated["filename"], 0)
            updated["has_custom_thumb"] = tv > 0
            updated["thumb_version"] = tv
            return updated

    async def get_markers(self, path: str) -> list[dict[str, Any]]:
        self._ensure_init()
        assert self._markers is not None
        safe = is_safe_video_path(path, self._allowed_roots())
        if safe is None:
            raise ValueError("Invalid or disallowed recording path")
        return self._markers.get(safe.name)

    async def add_marker(self, path: str, t: float, label: str = "") -> list[dict[str, Any]]:
        self._ensure_init()
        assert self._markers is not None
        safe = is_safe_video_path(path, self._allowed_roots())
        if safe is None:
            raise ValueError("Invalid or disallowed recording path")
        return self._markers.add(safe.name, float(t), label)

    async def remove_marker(self, path: str, t: float) -> list[dict[str, Any]]:
        self._ensure_init()
        assert self._markers is not None
        safe = is_safe_video_path(path, self._allowed_roots())
        if safe is None:
            raise ValueError("Invalid or disallowed recording path")
        return self._markers.remove(safe.name, float(t))

    async def get_filmstrip(self, path: str) -> dict[str, Any]:
        self._ensure_init()
        assert self._media_server is not None
        safe = is_safe_video_path(path, self._allowed_roots())
        if safe is None:
            raise ValueError("Invalid or disallowed recording path")
        await asyncio.to_thread(storage_generate_filmstrip, safe, self._thumbs_dir())
        return self._media_server.filmstrip_info(str(safe))

    async def trim_recording(
        self,
        path: str,
        start_sec: float,
        end_sec: float,
        replace_original: bool = False,
    ) -> dict[str, Any]:
        async with self._file_lock:
            self._exports.guard([path])
            self._ensure_init()
            assert self._compressor is not None
            if self._compressor.is_path_busy(path):
                raise ValueError("IN_USE")
            roots = self._allowed_roots()
            return await asyncio.to_thread(
                editor_trim_recording,
                path,
                start_sec,
                end_sec,
                roots,
                replace_original=bool(replace_original),
            )

    async def extract_snapshot(self, path: str, timestamp_sec: float) -> dict[str, Any]:
        self._ensure_init()
        roots = self._allowed_roots()
        return await asyncio.to_thread(
            editor_extract_snapshot,
            path,
            timestamp_sec,
            roots,
            snapshots_dir=self._snapshots_dir(),
        )

    async def export_gif(self, path: str, start_sec: float, end_sec: float) -> dict[str, Any]:
        self._ensure_init()
        roots = self._allowed_roots()
        return await asyncio.to_thread(
            editor_export_gif,
            path,
            start_sec,
            end_sec,
            roots,
            snapshots_dir=self._snapshots_dir(),
        )

    async def merge_recordings(self, paths: list[str]) -> dict[str, Any]:
        async with self._file_lock:
            p_list = paths if isinstance(paths, list) else []
            self._exports.guard(p_list)
            self._ensure_init()
            assert self._compressor is not None
            if any(self._compressor.is_path_busy(p) for p in p_list if isinstance(p, str)):
                raise ValueError("IN_USE")
            roots = self._allowed_roots()
            return await asyncio.to_thread(editor_merge_recordings, p_list, roots)

    async def set_video_thumbnail_from_image(self, video_path: str, image_path: str) -> dict[str, Any]:
        self._ensure_init()
        assert self._custom_thumbs is not None
        safe_v = is_safe_video_path(video_path, self._allowed_roots())
        if safe_v is None:
            raise ValueError("Invalid or disallowed recording path")
        safe_i = is_safe_snapshot_path(image_path, self._snapshots_dir())
        if safe_i is None:
            raise ValueError("Invalid or disallowed snapshot path")
        _, ver = await asyncio.to_thread(self._custom_thumbs.set_from_image, safe_v, safe_i)
        return {"ok": True, "path": str(safe_v), "has_custom_thumb": True, "thumb_version": ver}

    async def set_video_thumbnail_from_frame(self, video_path: str, timestamp_sec: float) -> dict[str, Any]:
        self._ensure_init()
        assert self._custom_thumbs is not None
        safe_v = is_safe_video_path(video_path, self._allowed_roots())
        if safe_v is None:
            raise ValueError("Invalid or disallowed recording path")
        _, ver = await asyncio.to_thread(
            self._custom_thumbs.set_from_video_frame,
            safe_v,
            float(timestamp_sec or 0.0),
        )
        return {"ok": True, "path": str(safe_v), "has_custom_thumb": True, "thumb_version": ver}

    async def clear_video_thumbnail(self, video_path: str) -> dict[str, Any]:
        self._ensure_init()
        assert self._custom_thumbs is not None
        safe_v = is_safe_video_path(video_path, self._allowed_roots())
        if safe_v is None:
            raise ValueError("Invalid or disallowed recording path")
        self._custom_thumbs.clear(safe_v.name)
        return {"ok": True, "path": str(safe_v), "has_custom_thumb": False, "thumb_version": 0}

    async def list_snapshots(self, video_stem: str = "") -> list[dict[str, Any]]:
        self._ensure_init()
        assert self._media_server is not None
        snap_dir = self._snapshots_dir()
        items = await asyncio.to_thread(storage_list_snapshots, snap_dir, video_stem=video_stem or None)
        for item in items:
            item["image_url"] = self._media_server.image_url(item["path"])
        return items

    async def rename_snapshot(self, path: str, new_name: str) -> dict[str, Any]:
        async with self._file_lock:
            self._exports.guard([path])
            self._ensure_init()
            assert self._media_server is not None
            item = await asyncio.to_thread(storage_rename_snapshot, path, new_name, self._snapshots_dir())
            item["image_url"] = self._media_server.image_url(item["path"])
            return item

    async def delete_snapshot(self, path: str) -> dict[str, Any]:
        async with self._file_lock:
            self._exports.guard([path])
            self._ensure_init()
            storage_delete_snapshot(path, self._snapshots_dir())
            return {"ok": True}

    async def delete_snapshots(self, paths: list[str]) -> dict[str, Any]:
        async with self._file_lock:
            p_list = paths if isinstance(paths, list) else []
            self._exports.guard(p_list)
            self._ensure_init()
            return await asyncio.to_thread(storage_delete_snapshots, p_list, self._snapshots_dir())

    async def start_compression(
        self,
        source_path: str,
        preset: str | None = None,
        replace_original: bool | None = None,
    ) -> dict[str, Any]:
        async with self._file_lock:
            self._exports.guard([source_path])
            self._ensure_init()
            assert self._settings is not None and self._compressor is not None
            cfg = self._settings.get()
            chosen_preset = preset or str(cfg.get("compression_preset") or "hevc_visual_lossless")
            replace = bool(cfg.get("replace_original_on_compress")) if replace_original is None else bool(replace_original)
            threads = int(cfg.get("compression_threads", 4))
            roots = self._allowed_roots()
            return self._compressor.start(source_path, chosen_preset, replace, roots, threads=threads)

    async def enqueue_compression(
        self,
        source_paths: list[str],
        preset: str | None = None,
        replace_original: bool | None = None,
    ) -> dict[str, Any]:
        async with self._file_lock:
            paths = source_paths if isinstance(source_paths, list) else []
            self._exports.guard(paths)
            self._ensure_init()
            assert self._settings is not None and self._compressor is not None
            cfg = self._settings.get()
            chosen_preset = preset or str(cfg.get("compression_preset") or "hevc_visual_lossless")
            replace = bool(cfg.get("replace_original_on_compress")) if replace_original is None else bool(replace_original)
            threads = int(cfg.get("compression_threads", 4))
            roots = self._allowed_roots()
            return self._compressor.enqueue(paths, chosen_preset, replace, roots, threads=threads)

    async def get_compression_status(self) -> dict[str, Any]:
        self._ensure_init()
        assert self._compressor is not None
        return self._compressor.status()

    async def cancel_compression(self) -> dict[str, Any]:
        self._ensure_init()
        assert self._compressor is not None
        return self._compressor.cancel()

    async def delete_recording(self, path: str) -> dict[str, Any]:
        async with self._file_lock:
            self._exports.guard([path])
            self._ensure_init()
            assert self._compressor is not None and self._markers is not None and self._custom_thumbs is not None
            if self._compressor.is_path_busy(path):
                raise ValueError("IN_USE")
            roots = self._allowed_roots()
            storage_delete_recording(path, roots)
            self._markers.delete(Path(path).name)
            self._custom_thumbs.delete(Path(path).name)
            return {"ok": True}

    async def delete_recordings(self, paths: list[str]) -> dict[str, Any]:
        async with self._file_lock:
            p_list = paths if isinstance(paths, list) else []
            self._exports.guard(p_list)
            self._ensure_init()
            assert self._compressor is not None and self._markers is not None and self._custom_thumbs is not None
            if any(self._compressor.is_path_busy(p) for p in p_list if isinstance(p, str)):
                raise ValueError("IN_USE")
            roots = self._allowed_roots()
            res = await asyncio.to_thread(storage_delete_recordings, p_list, roots)
            for deleted_path in res.get("deleted") or []:
                fname = Path(deleted_path).name
                self._markers.delete(fname)
                self._custom_thumbs.delete(fname)
            return res

    async def change_export_mount(self, identity: str, mount: bool):
        if not isinstance(mount, bool) or not isinstance(identity, str) or not identity:
            raise ValueError("INVALID")
        self._ensure_init()

        def change():
            with self._toggle_lock:
                assert self._recorder is not None and self._compressor is not None and self._settings is not None
                rec = self._recorder.status()
                if (self._exports.status()["mode"] in ("copy", "wifi") or
                        rec["recording"] or rec["finalizing"] or self._compressor.status()["active"]):
                    raise ValueError("DISK_BUSY")
                if not mount:
                    disk = next((d for d in targets() if d.get("identity") == identity), None)
                    if not disk or disk.get("unmounted"):
                        raise ValueError("CHANGED")
                    output = Path(self._settings.get()["output_dir"]).resolve()
                    if output.is_relative_to(Path(disk["path"]).parent):
                        raise ValueError("OUTPUT_DISK")
                return change_mount(identity, mount)

        async with self._file_lock:
            return await asyncio.to_thread(change)

    async def get_export_targets(self):
        return await asyncio.to_thread(targets)

    async def _begin_export(self, paths, target):
        async with self._file_lock:
            self._ensure_init()
            assert self._settings is not None and self._compressor is not None
            roots = []
            for disk in discover_storage_targets(current_output_dir=self._settings.get().get("output_dir")):
                folder = Path(disk["path"])
                if folder.is_absolute() and folder != Path("/") and folder.resolve() == folder:
                    roots.append(folder)
            if any(self._compressor.is_path_busy(p) for p in paths if isinstance(p, str)):
                raise ValueError("IN_USE")

            def thumb(path):
                assert self._custom_thumbs is not None
                custom_path = self._custom_thumbs.get_path(Path(path).name)
                return storage_get_thumbnail_data_url(
                    path,
                    roots,
                    self._thumbs_dir(),
                    custom_thumb_path=custom_path,
                )

            return await asyncio.to_thread(
                self._exports.start,
                paths,
                roots,
                target,
                thumb,
                extra_image_root=self._snapshots_dir(),
            )

    async def start_export(self, paths, target):
        if not target:
            raise ValueError("REMOVED")
        return await self._begin_export(paths, target)

    async def start_wifi_transfer(self, paths):
        return await self._begin_export(paths, None)

    async def get_export_status(self):
        return self._exports.status()

    async def get_wifi_status(self):
        return self._exports.status()

    async def cancel_export(self):
        async with self._file_lock:
            return await asyncio.to_thread(self._exports.stop)

    async def stop_wifi_transfer(self):
        return await self.cancel_export()
