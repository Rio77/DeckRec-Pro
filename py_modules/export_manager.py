"""One background copy or temporary LAN session per plugin."""
import hashlib
import json
import subprocess
import os
import re
import secrets
import shutil
import threading
import time
from pathlib import Path

from .rust_bridge import find_rust_core_bin, rust_copy_verify
from .storage import is_safe_snapshot_path, is_safe_video_path, ensure_user_dir, chown_user_file
from .transfer_server import Share

BLOCK = 1024 * 1024


def _is_sd(name):
    # The internal eMMC can also have an mmcblk name. Only accept actual SD cards.
    if not re.fullmatch(r"/dev/mmcblk[0-9]+", name):
        return False
    try:
        return (Path("/sys/class/block") / Path(name).name / "device/type").read_text().strip() == "SD"
    except OSError:
        return False


def _volumes():
    # lsblk identifies the underlying NTFS volume even when mounted through fuseblk.
    try:
        data = subprocess.check_output(
            ["lsblk", "-J", "-p", "-o", "NAME,TRAN,RM,FSTYPE,LABEL,MOUNTPOINTS,UUID,TYPE,RO"],
            text=True, timeout=3, stderr=subprocess.DEVNULL)
        def walk(nodes, manageable=False):
            for node in nodes:
                can_manage = (manageable or node.get("tran") == "usb" or
                              node.get("rm") in (True, "1") or _is_sd(node["name"]))
                node["manageable"] = can_manage
                if can_manage and node.get("fstype") in ("ntfs","ntfs3","vfat","exfat","ext4","btrfs"):
                    yield node
                yield from walk(node.get("children") or [], can_manage)
        return list(walk(json.loads(data)["blockdevices"]))
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return []


def _identity(volume):
    if (not volume.get("manageable") or volume.get("fstype") not in ("ntfs", "ntfs3", "exfat", "vfat", "ext4", "btrfs")
            or volume.get("type") not in ("part", "disk")):
        return None
    if volume.get("uuid"):
        return volume["name"] + ":" + volume["uuid"]
    # Device nodes are recreated on unplug. Bind the fallback to this instance.
    try:
        st = Path(volume["name"]).stat()
        return f"{volume['name']}:{st.st_rdev}:{st.st_ino}"
    except OSError:
        return None


def change_mount(identity, mount):
    # Re-discover the device; never execute a device path supplied by the UI.
    vol = next((v for v in _volumes() if identity and _identity(v) == identity), None)
    if not vol or not Path(vol["name"]).is_block_device():
        raise ValueError("REMOVED")
    points = [p for p in vol.get("mountpoints") or [] if p]
    if mount and vol.get("ro") in (True, "1"):
        raise ValueError("READ_ONLY")
    if mount and points:
        raise ValueError("CHANGED")
    if not mount:
        if len(points) != 1 or not points[0].startswith(("/run/media/", "/media/", "/mnt/")):
            raise ValueError("CHANGED")
    tool = "/usr/bin/udisksctl"
    command = [tool, "mount" if mount else "unmount", "--block-device", vol["name"], "--no-user-interaction"]
    if mount:
        command.extend(["--options", "rw"])
    try:
        if not mount:
            # Flush the selected filesystem first. A normal unmount still rejects open files.
            subprocess.run(["/usr/bin/sync", "-f", points[0]], check=True, capture_output=True, timeout=60)
        result = subprocess.run(command, capture_output=True, text=True, timeout=60)
    except FileNotFoundError as exc:
        raise ValueError("NO_UDISKS") from exc
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError("DISK_CHECK") from exc
    if result.returncode:
        raise ValueError("MOUNT_FAILED" if mount else "UNMOUNT_FAILED")
    # UDisks may return before lsblk reflects the new mountpoint.
    for delay in (0, .2, .5, 1):
        time.sleep(delay)
        disks = targets()
        current = next((d for d in disks if d.get("identity") == identity), None)
        if current and bool(current.get("unmounted")) != mount:
            return disks
    raise ValueError("DISK_CHECK")


def targets():
    result = []
    volumes = _volumes()
    by_mount = {m:v for v in volumes for m in v.get("mountpoints") or [] if m}
    seen = set()
    for line in Path("/proc/self/mounts").read_text().splitlines():
        dev, mount, fs, opts = line.split()[:4]
        root = Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), mount))
        if root in seen or root == Path("/"):
            continue
        if str(root) not in by_mount and not any(base in root.parents for base in map(Path, ("/run/media", "/media", "/mnt"))):
            continue
        if not dev.startswith("/dev/") and fs not in ("ntfs", "ntfs3", "fuseblk", "fuse.ntfs-3g", "ntfs-3g"):
            continue
        try:
            dest = root / "DeckRec"
            if dest.is_symlink() or root.resolve() != root or (dest.exists() and not dest.is_dir()):
                continue
            writable = "rw" in opts.split(",") and os.access(dest if dest.exists() else root, os.W_OK)
            seen.add(root)
            volume = by_mount.get(str(root), {})
            label = volume.get("label") or root.name
            fmt = volume.get("fstype") or fs
            result.append(dict(identity=_identity(volume), path=str(dest), label=label, fs=fmt, writable=writable,
                               free=shutil.disk_usage(root).free))
        except OSError:
            continue
    for vol in volumes:
        if not any(vol.get("mountpoints") or []):
            result.append(dict(identity=_identity(vol), path=vol["name"], label=vol.get("label") or vol["name"],
                               fs=vol["fstype"], free=0, writable=False, unmounted=True))
    return sorted(result, key=lambda d: d["path"])


class Exports:
    def __init__(self):
        self.state = {"mode": "idle"}
        self.share = None
        self.worker = None
        self.paths = []
        self.cancel = threading.Event()

    def status(self):
        return self.share.status() if self.share else self.state.copy()

    def guard(self, paths):
        if self.status()["mode"] in ("wifi", "copy") and any(Path(p).resolve() in self.paths for p in paths):
            raise ValueError("IN_USE")

    def start(self, paths, roots, target, thumb, extra_image_root=None):
        if self.status()["mode"] in ("copy", "wifi"):
            raise ValueError("BUSY")
        img_root = Path(extra_image_root).resolve(strict=False) if extra_image_root else None
        files = []
        for raw_p in dict.fromkeys(paths):
            safe_v = is_safe_video_path(raw_p, roots)
            if safe_v is not None and safe_v.parent in roots:
                files.append(safe_v)
                continue
            if img_root is not None:
                safe_i = is_safe_snapshot_path(raw_p, img_root)
                if safe_i is not None and safe_i.parent == img_root:
                    files.append(safe_i)
                    continue
            files.append(None)
        if not files or any(not p or p.name.startswith(".") or ".tmp." in p.name or p.stat().st_nlink != 1 or not p.stat().st_size for p in files):
            raise ValueError("INVALID")
        self.paths = files
        self.share = None
        total = sum(p.stat().st_size for p in files)
        if target is None:
            self.share = Share(files, thumb)
            return self.status()
        disk = next((t for t in targets() if t["path"] == target), None)
        if not disk or disk.get("unmounted"):
            raise ValueError("REMOVED")
        if not disk.get("writable", True):
            raise ValueError("READ_ONLY")
        dest = Path(target)
        if any(p.parent == dest for p in files):
            raise ValueError("SAME")
        if disk["free"] < total:
            raise ValueError("SPACE")
        if disk["fs"] in ("vfat", "msdos", "fat") and any(p.stat().st_size >= 2**32 for p in files):
            raise ValueError("FAT32")
        ensure_user_dir(dest)
        self.cancel.clear()
        self.state = dict(mode="copy", total=total, done=0, count=len(files), speed=0, index=1)
        self.worker = threading.Thread(target=self.copy, args=(dest, dest.stat().st_dev), daemon=True)
        self.worker.start()
        return self.status()

    def copy(self, dest, device):
        state = self.state
        start = time.monotonic()
        def check():
            if self.cancel.is_set():
                raise InterruptedError()
            if dest.is_symlink() or dest.stat().st_dev != device:
                raise ValueError("REMOVED")
        try:
            core_bin = find_rust_core_bin()
            base_done = 0
            for i, src in enumerate(self.paths, 1):
                check()
                state.update(index=i, name=src.name, verifying=False)
                tmp = dest / (".deckrec-" + secrets.token_hex(12) + ".part")
                file_size = src.stat().st_size
                if core_bin is not None:
                    def _on_prog(cur_done: int, cur_speed: float, verifying: bool) -> None:
                        state["done"] = base_done + cur_done
                        state["verifying"] = verifying
                        if cur_speed > 0:
                            state["speed"] = cur_speed
                        else:
                            state["speed"] = state["done"] / max(.01, time.monotonic() - start)
                    rust_copy_verify(
                        core_bin,
                        src,
                        tmp,
                        cancel_event=self.cancel,
                        on_progress=_on_prog,
                        check_device=check,
                    )
                    base_done += file_size
                    state["done"] = base_done
                else:
                    digest = hashlib.sha256()
                    with tmp.open("xb") as out:
                        with src.open("rb") as inp:
                            while chunk := inp.read(BLOCK):
                                check()
                                out.write(chunk)
                                digest.update(chunk)
                                state["done"] += len(chunk)
                                state["speed"] = state["done"] / max(.01, time.monotonic()-start)
                        out.flush()
                        os.fsync(out.fileno())
                    state["verifying"] = True
                    actual = hashlib.sha256()
                    with tmp.open("rb") as inp:
                        while chunk := inp.read(BLOCK):
                            check()
                            actual.update(chunk)
                    if actual.digest() != digest.digest():
                        raise ValueError("HASH")
                    base_done = state["done"]
                check()
                chown_user_file(tmp)
                name = dest / src.name
                n = 1
                while True:
                    try:
                        with name.open("xb"):
                            pass
                        break
                    except FileExistsError:
                        name = dest / f"{src.stem} ({n}){src.suffix}"
                        n += 1
                try:
                    os.replace(tmp, name)
                except OSError:
                    name.unlink(missing_ok=True)
                    raise
            state.update(mode="done", verifying=False)
        except Exception as exc:
            try:
                if "tmp" in locals() and dest.stat().st_dev == device:
                    tmp.unlink(missing_ok=True)
            except OSError:
                pass
            state.update(mode="cancelled" if self.cancel.is_set() else "error", error=str(exc))

    def stop(self):
        self.cancel.set()
        if self.share:
            self.share.close()
        if self.worker and self.worker.is_alive():
            self.worker.join(2)
        return self.status()
