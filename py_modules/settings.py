"""Settings management for DeckRec Pro."""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

USER_HOME = os.path.expanduser("~deck")
if not os.path.isdir(USER_HOME):
    USER_HOME = os.path.expanduser("~")

DEFAULT_OUTPUT_DIR = os.path.join(USER_HOME, "Videos", "DeckRec")

VALID_RES_MODES = ("native", "1080p_fit", "1080p_crop", "1080p_stretch", "1200p")
VALID_PROFILES = ("balanced_mp4", "high_quality_mp4", "master_ultra")
VALID_FPS = (30, 40, 45, 60, 90)
VALID_ROTATIONS = ("auto", "0", "90", "180", "270")
VALID_MANUAL_ROTATIONS = ("0", "90", "180", "270")
VALID_COMP_PRESETS = (
    "hevc_visual_lossless",
    "hevc_compact",
    "h264_compat",
    "share_discord_10mb",
    "share_discord_25mb",
    "share_telegram_50mb",
)
VALID_BACK_BUTTONS = ("L4", "L5", "R4", "R5")
VALID_START_DELAYS = (0.0, 1.6, 3.0)
VALID_MAX_DURATIONS = (0, 15, 30, 60)
VALID_COMP_THREADS = (0, 2, 4)
VALID_REPLAY_SECS = (0, 30, 60, 120)

DEFAULT_SETTINGS: dict[str, Any] = {
    "res_mode": "native",
    "fps": 60,
    "profile": "balanced_mp4",
    "include_overlays": True,
    "include_cursor": False,
    "audio_system": True,
    "audio_mic": False,
    "mic_gain": 0.9,
    "separate_audio_tracks": False,
    "auto_rotation": True,
    "manual_rotation": "0",
    "rotation": "auto",
    "output_dir": DEFAULT_OUTPUT_DIR,
    "include_game_name": True,
    "start_delay_sec": 1.6,
    "max_duration_min": 0,
    "replay_sec": 0,
    "compression_preset": "hevc_visual_lossless",
    "compression_threads": 4,
    "replace_original_on_compress": False,
    "default_back_button": "",
    "game_back_buttons": {},
    "animated_preview": True,
    "sidebar_shortcut": False,
}


def sanitize_settings(raw: dict[str, Any] | None, current: dict[str, Any] | None = None) -> dict[str, Any]:
    """Validate and normalize plugin settings against allowed enums and types."""
    raw_dict = raw if isinstance(raw, dict) else {}
    cur_dict = current if isinstance(current, dict) else {}
    merged = dict(DEFAULT_SETTINGS)
    if cur_dict:
        merged.update(cur_dict)
    if raw_dict:
        merged.update(raw_dict)

    res_mode = str(merged.get("res_mode", DEFAULT_SETTINGS["res_mode"]))
    if res_mode not in VALID_RES_MODES:
        res_mode = DEFAULT_SETTINGS["res_mode"]

    try:
        fps = int(merged.get("fps", DEFAULT_SETTINGS["fps"]))
    except (TypeError, ValueError):
        fps = DEFAULT_SETTINGS["fps"]
    if fps not in VALID_FPS:
        fps = DEFAULT_SETTINGS["fps"]

    profile = str(merged.get("profile", DEFAULT_SETTINGS["profile"]))
    if profile not in VALID_PROFILES:
        profile = DEFAULT_SETTINGS["profile"]

    prev_manual = str(cur_dict.get("manual_rotation") or DEFAULT_SETTINGS["manual_rotation"])
    if prev_manual not in VALID_MANUAL_ROTATIONS:
        prev_manual = DEFAULT_SETTINGS["manual_rotation"]

    has_new_keys = ("auto_rotation" in raw_dict) or ("manual_rotation" in raw_dict)
    has_legacy_rot = "rotation" in raw_dict and not has_new_keys

    if has_legacy_rot:
        legacy_rot = str(raw_dict.get("rotation", "auto"))
        if legacy_rot not in VALID_ROTATIONS:
            legacy_rot = "auto"
        auto_rotation = (legacy_rot == "auto")
        manual_rotation = legacy_rot if legacy_rot in VALID_MANUAL_ROTATIONS else prev_manual
    elif ("auto_rotation" in merged) or ("manual_rotation" in merged):
        auto_rotation = bool(merged.get("auto_rotation", True))
        manual_rotation = str(merged.get("manual_rotation", prev_manual))
        if manual_rotation not in VALID_MANUAL_ROTATIONS:
            manual_rotation = prev_manual
    else:
        legacy_rot = str(merged.get("rotation", "auto"))
        auto_rotation = (legacy_rot == "auto")
        manual_rotation = legacy_rot if legacy_rot in VALID_MANUAL_ROTATIONS else prev_manual

    rotation = "auto" if auto_rotation else manual_rotation

    comp_preset = str(merged.get("compression_preset", DEFAULT_SETTINGS["compression_preset"]))
    if comp_preset not in VALID_COMP_PRESETS:
        comp_preset = DEFAULT_SETTINGS["compression_preset"]

    try:
        comp_threads = int(merged.get("compression_threads", DEFAULT_SETTINGS["compression_threads"]))
    except (TypeError, ValueError):
        comp_threads = DEFAULT_SETTINGS["compression_threads"]
    if comp_threads not in VALID_COMP_THREADS:
        comp_threads = DEFAULT_SETTINGS["compression_threads"]

    try:
        start_delay = round(float(merged.get("start_delay_sec", DEFAULT_SETTINGS["start_delay_sec"])), 1)
    except (TypeError, ValueError):
        start_delay = DEFAULT_SETTINGS["start_delay_sec"]
    if start_delay not in VALID_START_DELAYS:
        start_delay = DEFAULT_SETTINGS["start_delay_sec"]

    try:
        max_dur = int(merged.get("max_duration_min", DEFAULT_SETTINGS["max_duration_min"]))
    except (TypeError, ValueError):
        max_dur = DEFAULT_SETTINGS["max_duration_min"]
    if max_dur not in VALID_MAX_DURATIONS:
        max_dur = DEFAULT_SETTINGS["max_duration_min"]

    try:
        replay_sec = int(merged.get("replay_sec", DEFAULT_SETTINGS["replay_sec"]))
    except (TypeError, ValueError):
        replay_sec = DEFAULT_SETTINGS["replay_sec"]
    if replay_sec not in VALID_REPLAY_SECS:
        replay_sec = DEFAULT_SETTINGS["replay_sec"]

    try:
        mic_gain = round(float(merged.get("mic_gain", DEFAULT_SETTINGS["mic_gain"])), 2)
    except (TypeError, ValueError):
        mic_gain = DEFAULT_SETTINGS["mic_gain"]
    mic_gain = max(0.2, min(2.0, mic_gain))

    output_dir = str(merged.get("output_dir") or DEFAULT_OUTPUT_DIR).strip() or DEFAULT_OUTPUT_DIR
    # Reject relative or traversal output dirs
    p_out = Path(output_dir)
    if not p_out.is_absolute() or ".." in p_out.parts:
        output_dir = DEFAULT_OUTPUT_DIR

    default_btn = str(merged.get("default_back_button") or "").strip().upper()
    if default_btn not in VALID_BACK_BUTTONS:
        default_btn = ""

    raw_gbb = merged.get("game_back_buttons")
    game_back_buttons: dict[str, str] = {}
    if isinstance(raw_gbb, dict):
        for k, v in raw_gbb.items():
            ks = str(k).strip()
            vs = str(v).strip().upper()
            if ks.isdigit() and int(ks) > 0 and (vs in VALID_BACK_BUTTONS or vs == "NONE"):
                game_back_buttons[ks] = vs

    return {
        "res_mode": res_mode,
        "fps": fps,
        "profile": profile,
        "include_overlays": bool(merged.get("include_overlays", True)),
        "include_cursor": bool(merged.get("include_cursor", False)),
        "audio_system": bool(merged.get("audio_system", True)),
        "audio_mic": bool(merged.get("audio_mic", False)),
        "mic_gain": mic_gain,
        "separate_audio_tracks": bool(merged.get("separate_audio_tracks", False)),
        "auto_rotation": auto_rotation,
        "manual_rotation": manual_rotation,
        "rotation": rotation,
        "output_dir": str(Path(output_dir)),
        "include_game_name": bool(merged.get("include_game_name", True)),
        "start_delay_sec": start_delay,
        "max_duration_min": max_dur,
        "replay_sec": replay_sec,
        "compression_preset": comp_preset,
        "compression_threads": comp_threads,
        "replace_original_on_compress": bool(merged.get("replace_original_on_compress", False)),
        "default_back_button": default_btn,
        "game_back_buttons": game_back_buttons,
        "animated_preview": bool(merged.get("animated_preview", True)),
        "sidebar_shortcut": bool(merged.get("sidebar_shortcut", False)),
    }


class SettingsStore:
    """Thread-safe JSON settings store."""

    def __init__(self, settings_dir: str | Path) -> None:
        self.settings_dir = Path(settings_dir)
        self.file_path = self.settings_dir / "settings.json"
        self._lock = threading.Lock()
        self._data = self._load()

    def _load(self) -> dict[str, Any]:
        if not self.file_path.is_file():
            return dict(DEFAULT_SETTINGS)
        try:
            raw = json.loads(self.file_path.read_text(encoding="utf-8"))
            return sanitize_settings(raw if isinstance(raw, dict) else {})
        except (OSError, ValueError):
            return dict(DEFAULT_SETTINGS)

    def get(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._data)

    def update(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            updated = sanitize_settings(patch, self._data)
            self.settings_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.file_path.with_name(f"{self.file_path.name}.tmp.{os.getpid()}")
            tmp.write_text(json.dumps(updated, indent=2) + "\n", encoding="utf-8")
            os.replace(tmp, self.file_path)
            self._data = updated
            return dict(updated)
