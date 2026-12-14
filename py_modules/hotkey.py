"""Global non-blocking Linux evdev & Steam Deck hidraw hotkey listener for DeckRec Pro."""
from __future__ import annotations

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows test host fallback
    fcntl = None  # type: ignore[assignment]
import glob
import json
import os
from pathlib import Path
import select
import struct
import subprocess
import threading
import time
from typing import Callable

from .rust_bridge import find_rust_core_bin
from .settings import VALID_BACK_BUTTONS

HOTKEY_COMBO = "Ctrl + Shift + F9"

EV_KEY = 0x01

KEY_LEFTCTRL = 29
KEY_RIGHTCTRL = 97
KEY_LEFTSHIFT = 42
KEY_RIGHTSHIFT = 54
KEY_LEFTALT = 56
KEY_RIGHTALT = 100
KEY_LEFTMETA = 125
KEY_RIGHTMETA = 126
KEY_F9 = 67

_CTRL_KEYS = frozenset({KEY_LEFTCTRL, KEY_RIGHTCTRL})
_SHIFT_KEYS = frozenset({KEY_LEFTSHIFT, KEY_RIGHTSHIFT})
_ALT_KEYS = frozenset({KEY_LEFTALT, KEY_RIGHTALT})
_META_KEYS = frozenset({KEY_LEFTMETA, KEY_RIGHTMETA})
_MOD_KEYS = _CTRL_KEYS | _SHIFT_KEYS | _ALT_KEYS | _META_KEYS

# struct input_event on 64-bit Linux: timeval (16B) + type (2B) + code (2B) + value (4B)
EVENT_STRUCT = struct.Struct("llHHi")

_DECK_HID_ID = "0003:000028DE:00001205"


def _eviocgbit(ev: int, length: int) -> int:
    return (2 << 30) | (length << 16) | (0x45 << 8) | (0x20 + ev)


def _device_supports_f9(fd: int) -> bool:
    """Return True if an evdev fd exposes EV_KEY and KEY_F9."""
    if fcntl is None:
        return False
    try:
        ev_buf = bytearray(8)
        fcntl.ioctl(fd, _eviocgbit(0, len(ev_buf)), ev_buf)
        if not (ev_buf[0] & (1 << EV_KEY)):
            return False
        key_buf = bytearray(96)
        fcntl.ioctl(fd, _eviocgbit(EV_KEY, len(key_buf)), key_buf)
        return bool(key_buf[KEY_F9 // 8] & (1 << (KEY_F9 % 8)))
    except OSError:
        return False


def parse_deck_hid_report(data: bytes) -> dict[str, bool] | None:
    """Decode L4/L5/R4/R5 grip bits from a Steam Deck ID_CONTROLLER_DECK_STATE (0x09) report."""
    if len(data) < 14 or data[0] != 0x01 or data[1] != 0x00 or data[2] != 0x09:
        return None
    return {
        "L4": bool(data[13] & (1 << 1)),
        "R4": bool(data[13] & (1 << 2)),
        "L5": bool(data[9] & (1 << 7)),
        "R5": bool(data[10] & (1 << 0)),
    }


def _find_steam_deck_hidraw_path() -> str | None:
    """Find the Steam Deck Neptune controller vendor hidraw node (/dev/hidrawN)."""
    sys_root = Path("/sys/class/hidraw")
    if not sys_root.is_dir():
        return None
    fallback: str | None = None
    try:
        entries = sorted(sys_root.iterdir(), key=lambda p: p.name)
    except OSError:
        return None
    for entry in entries:
        uevent_p = entry / "device" / "uevent"
        try:
            uev = uevent_p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if _DECK_HID_ID not in uev:
            continue
        dev_path = f"/dev/{entry.name}"
        if "/input2" in uev or "g0103" in uev:
            return dev_path
        if fallback is None:
            fallback = dev_path
    return fallback


class HotkeyStateMachine:
    """Tracks modifier key state across input devices and detects Ctrl+Shift+F9."""

    def __init__(self, debounce_sec: float = 0.75) -> None:
        self.debounce_sec = debounce_sec
        self._held: dict[int, set[int]] = {}
        self._last_trigger: float = -1e9

    def remove_fd(self, fd: int) -> None:
        self._held.pop(fd, None)

    def feed_event(
        self,
        fd: int,
        ev_type: int,
        code: int,
        value: int,
        now: float | None = None,
    ) -> bool:
        if ev_type != EV_KEY:
            return False

        if code in _MOD_KEYS:
            held = self._held.setdefault(fd, set())
            if value in (1, 2):
                held.add(code)
            elif value == 0:
                held.discard(code)
            return False

        if code == KEY_F9 and value == 1:
            all_held = {c for keys in self._held.values() for c in keys}
            has_ctrl = bool(all_held & _CTRL_KEYS)
            has_shift = bool(all_held & _SHIFT_KEYS)
            has_alt = bool(all_held & _ALT_KEYS)
            has_meta = bool(all_held & _META_KEYS)
            if has_ctrl and has_shift and not has_alt and not has_meta:
                ts = time.monotonic() if now is None else now
                if ts - self._last_trigger >= self.debounce_sec:
                    self._last_trigger = ts
                    return True
        return False


class BackButtonStateMachine:
    """Detects rising edge on a single assigned Steam Deck rear grip button (L4/L5/R4/R5)."""

    def __init__(self, debounce_sec: float = 0.75) -> None:
        self.debounce_sec = debounce_sec
        self._prev: dict[str, bool] = {}
        self._last_trigger: float = -1e9

    def reset(self) -> None:
        self._prev.clear()

    def feed_report(
        self,
        data: bytes,
        target_button: str | None,
        now: float | None = None,
    ) -> bool:
        if target_button not in VALID_BACK_BUTTONS:
            self._prev.clear()
            return False
        state = parse_deck_hid_report(data)
        if state is None:
            return False
        was_pressed = self._prev.get(target_button, False)
        is_pressed = state.get(target_button, False)
        self._prev = state
        if is_pressed and not was_pressed:
            ts = time.monotonic() if now is None else now
            if ts - self._last_trigger >= self.debounce_sec:
                self._last_trigger = ts
                return True
        return False


class GlobalHotkeyListener:
    """Monitors keyboards for Ctrl+Shift+F9 and (when bound) Deck hidraw for a single back grip."""

    def __init__(self, on_trigger: Callable[[], None], debounce_sec: float = 0.75) -> None:
        self._on_trigger = on_trigger
        self._debounce_sec = debounce_sec
        self._sm = HotkeyStateMachine(debounce_sec=debounce_sec)
        self._back_sm = BackButtonStateMachine(debounce_sec=debounce_sec)
        self._lock = threading.RLock()
        self._fds: dict[str, int] = {}
        self._hidraw_fd: int = -1
        self._active_back_button: str | None = None
        self._last_global_trigger: float = -1e9
        self._dirty = True
        self._stop_event = threading.Event()
        self._wake_r, self._wake_w = os.pipe()
        self._thread: threading.Thread | None = None
        self._rust_proc: subprocess.Popen[str] | None = None
        self._rust_devices: int = 0
        self._using_rust: bool = False

    def set_active_back_button(self, button: str | None) -> None:
        norm = str(button).strip().upper() if button else ""
        target: str | None = norm if norm in VALID_BACK_BUTTONS else None
        with self._lock:
            changed = (target != self._active_back_button)
            self._active_back_button = target
            self._back_sm.reset()
            if target is None and self._hidraw_fd >= 0:
                self._close_hidraw_locked()
            if changed:
                self._dirty = True
            rust_proc = self._rust_proc
        if changed and rust_proc is not None and rust_proc.poll() is None and rust_proc.stdin:
            try:
                rust_proc.stdin.write(f"BTN {target or 'NONE'}\n")
                rust_proc.stdin.flush()
            except OSError:
                pass
        if changed:
            try:
                os.write(self._wake_w, b"\x02")
            except OSError:
                pass

    def start(self) -> None:
        if os.name == "nt":
            return
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            core_bin = find_rust_core_bin() if os.name != "nt" else None
            if core_bin is not None:
                self._using_rust = True
                self._thread = threading.Thread(
                    target=self._run_rust_daemon,
                    args=(core_bin,),
                    name="deckrec-hotkey-rust",
                    daemon=True,
                )
                self._thread.start()
                return
            self._using_rust = False
            self._rescan_devices()
            self._thread = threading.Thread(target=self._run, name="deckrec-hotkey", daemon=True)
            self._thread.start()

    def _run_rust_daemon(self, core_bin: Path) -> None:
        with self._lock:
            init_btn = self._active_back_button or "NONE"
        cmd = [
            str(core_bin),
            "hotkey-daemon",
            "--back-button", init_btn,
            "--debounce-ms", str(int(self._debounce_sec * 1000)),
        ]
        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                bufsize=1,
            )
        except OSError:
            # Transparent fallback to Python loop
            with self._lock:
                self._using_rust = False
                self._rescan_devices()
            self._run()
            return

        with self._lock:
            self._rust_proc = proc

        try:
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                if self._stop_event.is_set():
                    break
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                mtype = msg.get("type")
                if mtype == "ready":
                    with self._lock:
                        self._rust_devices = int(msg.get("devices") or 0)
                elif mtype == "trigger":
                    self._maybe_fire_trigger()
        finally:
            if proc.poll() is None:
                try:
                    if proc.stdin:
                        proc.stdin.write("QUIT\n")
                        proc.stdin.flush()
                        proc.stdin.close()
                except OSError:
                    pass
                try:
                    proc.wait(timeout=1.5)
                except subprocess.TimeoutExpired:
                    try:
                        proc.terminate()
                        proc.wait(timeout=1.0)
                    except (OSError, subprocess.TimeoutExpired):
                        try:
                            proc.kill()
                        except OSError:
                            pass
            with self._lock:
                self._rust_proc = None
                self._using_rust = False

        # If daemon exited unexpectedly while not stopping, fall back to Python listener
        if not self._stop_event.is_set():
            with self._lock:
                self._rescan_devices()
            self._run()

    def stop(self) -> None:
        self._stop_event.set()
        with self._lock:
            rproc = self._rust_proc
        if rproc is not None and rproc.poll() is None:
            try:
                if rproc.stdin:
                    rproc.stdin.write("QUIT\n")
                    rproc.stdin.flush()
            except OSError:
                pass
            try:
                rproc.terminate()
            except OSError:
                pass
        try:
            os.write(self._wake_w, b"\x01")
        except OSError:
            pass
        t = self._thread
        if t is not None and t.is_alive():
            t.join(timeout=2.0)
        self._thread = None
        self._close_all_devices()
        for pfd in (self._wake_r, self._wake_w):
            try:
                os.close(pfd)
            except OSError:
                pass

    def status(self) -> dict[str, object]:
        with self._lock:
            active = self._thread is not None and self._thread.is_alive()
            n_devs = self._rust_devices if self._using_rust else len(self._fds)
            back_btn = self._active_back_button or ""
            backend = "rust" if self._using_rust else "python"
        return {
            "active": active,
            "combo": HOTKEY_COMBO,
            "devices": n_devs,
            "active_back_button": back_btn,
            "backend": backend,
        }

    def _close_fd(self, path: str, fd: int) -> None:
        self._sm.remove_fd(fd)
        try:
            os.close(fd)
        except OSError:
            pass
        self._fds.pop(path, None)
        self._dirty = True

    def _close_hidraw_locked(self) -> None:
        if self._hidraw_fd >= 0:
            try:
                os.close(self._hidraw_fd)
            except OSError:
                pass
            self._hidraw_fd = -1
            self._dirty = True
        self._back_sm.reset()

    def _close_all_devices(self) -> None:
        with self._lock:
            for path, fd in list(self._fds.items()):
                self._close_fd(path, fd)
            self._close_hidraw_locked()

    def _sync_hidraw_locked(self) -> None:
        if self._active_back_button is None:
            if self._hidraw_fd >= 0:
                self._close_hidraw_locked()
            return
        if self._hidraw_fd >= 0:
            return
        hpath = _find_steam_deck_hidraw_path()
        if not hpath:
            return
        try:
            self._hidraw_fd = os.open(hpath, os.O_RDONLY | os.O_NONBLOCK)
            self._back_sm.reset()
            self._dirty = True
        except OSError:
            self._hidraw_fd = -1

    def _rescan_devices(self) -> None:
        present = set(glob.glob("/dev/input/event*"))
        with self._lock:
            for path in list(self._fds.keys()):
                if path not in present:
                    self._close_fd(path, self._fds[path])

            for path in sorted(present):
                if path in self._fds:
                    continue
                try:
                    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
                except OSError:
                    continue
                if _device_supports_f9(fd):
                    self._fds[path] = fd
                    self._dirty = True
                else:
                    try:
                        os.close(fd)
                    except OSError:
                        pass

            self._sync_hidraw_locked()

    def _maybe_fire_trigger(self) -> None:
        now = time.monotonic()
        with self._lock:
            if now - self._last_global_trigger < self._debounce_sec:
                return
            self._last_global_trigger = now
        threading.Thread(
            target=self._dispatch_trigger,
            name="deckrec-hotkey-act",
            daemon=True,
        ).start()

    def _dispatch_trigger(self) -> None:
        try:
            self._on_trigger()
        except Exception:
            pass

    def _run(self) -> None:
        last_scan = time.monotonic()
        ev_size = EVENT_STRUCT.size
        fd_to_path: dict[int, str] = {}
        watch_fds: list[int] = [self._wake_r]
        hfd = -1
        target_btn: str | None = None

        while not self._stop_event.is_set():
            now = time.monotonic()
            if now - last_scan >= 2.5:
                self._rescan_devices()
                last_scan = now

            if self._dirty:
                with self._lock:
                    self._sync_hidraw_locked()
                    fd_to_path = {fd: path for path, fd in self._fds.items()}
                    hfd = self._hidraw_fd
                    target_btn = self._active_back_button
                    watch_fds = [self._wake_r] + list(fd_to_path.keys())
                    if hfd >= 0:
                        watch_fds.append(hfd)
                    self._dirty = False

            try:
                readable, _, _ = select.select(watch_fds, [], [], 2.5)
            except (OSError, ValueError):
                self._dirty = True
                self._rescan_devices()
                continue

            for rfd in readable:
                if rfd == self._wake_r:
                    try:
                        os.read(self._wake_r, 64)
                    except OSError:
                        pass
                    continue

                if rfd == hfd and hfd >= 0:
                    while True:
                        try:
                            report = os.read(rfd, 64)
                        except BlockingIOError:
                            break
                        except OSError:
                            with self._lock:
                                if self._hidraw_fd == rfd:
                                    self._close_hidraw_locked()
                            break
                        if not report:
                            with self._lock:
                                if self._hidraw_fd == rfd:
                                    self._close_hidraw_locked()
                            break
                        if self._back_sm.feed_report(report, target_btn):
                            self._maybe_fire_trigger()
                    continue

                path = fd_to_path.get(rfd)
                if path is None:
                    continue
                try:
                    chunk = os.read(rfd, ev_size * 32)
                except BlockingIOError:
                    continue
                except OSError:
                    with self._lock:
                        if self._fds.get(path) == rfd:
                            self._close_fd(path, rfd)
                    continue

                if not chunk:
                    with self._lock:
                        if self._fds.get(path) == rfd:
                            self._close_fd(path, rfd)
                    continue

                n_events = len(chunk) // ev_size
                for idx in range(n_events):
                    _, _, ev_type, code, value = EVENT_STRUCT.unpack_from(chunk, idx * ev_size)
                    if self._sm.feed_event(rfd, ev_type, code, value):
                        self._maybe_fire_trigger()
