"""Temporary read-only HTTP endpoint. No client-supplied filesystem paths."""
import base64
import hmac
import html
import ipaddress
import os
import re
import secrets
import socket
import subprocess
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, parse_qs


def address():
    rows = subprocess.check_output(["ip", "-4", "-o", "addr", "show", "scope", "global"], text=True, timeout=3)
    candidates = []
    for row in rows.splitlines():
        parts = row.split()
        if len(parts) < 4:
            continue
        iface = parts[1]
        cidr = parts[3]
        if iface.startswith("wl"):
            priority = 0
        elif iface.startswith(("en", "eth")):
            priority = 1
        else:
            continue
        try:
            ip_obj = ipaddress.ip_interface(cidr).ip
        except ValueError:
            continue
        if not ip_obj.is_private:
            continue
        candidates.append((priority, iface, str(ip_obj), cidr))
    candidates.sort(key=lambda item: item[0])
    if candidates:
        _, iface, ip_str, cidr = candidates[0]
        try:
            network_id = subprocess.check_output(
                ["nmcli", "-g", "GENERAL.CON-UUID", "device", "show", iface],
                text=True, timeout=2, stderr=subprocess.DEVNULL).strip()
        except (OSError, subprocess.SubprocessError):
            network_id = ""
        return iface, ip_str, cidr, network_id
    raise ValueError("NO_WIFI")


class Share:
    def __init__(self, files, thumb):
        self.network = address()
        self.files = files
        self.stats = [p.stat() for p in files]
        self.metadata = {}
        self.thumb = thumb
        self.token = secrets.token_urlsafe(24)
        self.pin = f"{secrets.randbelow(1000000):06d}"
        self.lock = threading.Lock()
        self.active = {}
        self.completed = set()
        self.ranges = {}
        self.finished = False
        self.clients = {}
        self.failures = []
        self.last = time.monotonic()
        self.closed = threading.Event()
        self.server = ThreadingHTTPServer((self.network[1], 0), Handler)
        if self.network[1] != "127.0.0.1" and hasattr(socket, "SO_BINDTODEVICE") and os.geteuid() == 0:
            try:
                self.server.socket.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, self.network[0].encode()+b"\0")
            except OSError:
                self.server.server_close()
                raise
        self.server.share = self
        self.url = "http://%s:%s" % self.server.server_address
        threading.Thread(target=self.server.serve_forever, args=(.15,), daemon=True).start()
        threading.Thread(target=self.watch, daemon=True).start()

    def watch(self):
        while not self.closed.wait(2):
            try:
                if address() == self.network and (self.active or time.monotonic()-self.last < 600):
                    continue
            except Exception:
                pass
            self.close()

    def sent(self, client, index, start, end):
        # Merge successful half-open ranges per receiver, including overlapping retries.
        with self.lock:
            if index is None:
                self.completed.update(range(len(self.files)))
            elif index not in self.completed:
                key = (client, index)
                spans = self.ranges.setdefault(key, [])
                spans.append((start, end))
                merged = []
                for lo, hi in sorted(spans):
                    if merged and lo <= merged[-1][1]:
                        merged[-1] = (merged[-1][0], max(hi, merged[-1][1]))
                    else:
                        merged.append((lo, hi))
                self.ranges[key] = merged
                if merged == [(0, self.stats[index].st_size)]:
                    self.completed.add(index)

    def close(self, automatic=False):
        with self.lock:
            if self.closed.is_set():
                return
            if automatic:
                if self.active or len(self.completed) != len(self.files):
                    return
                self.finished = True
            self.closed.set()
            for conn in list(self.active):
                try:
                    conn.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.server.shutdown()
        self.server.server_close()

    def status(self):
        with self.lock:
            if self.closed.is_set():
                return dict(mode="sent" if self.finished else "idle")
            now = time.monotonic()
            clients = sum(now-t < 60 for t in self.clients.values())
            jobs = list(self.active.values())
            iface_name = str(self.network[0] or "")
            iface_kind = "ethernet" if iface_name.startswith(("en", "eth")) else "wifi"
            return dict(mode="wifi", url=self.url, pin=self.pin, qr=self.url+"/#"+self.token,
                        interface_kind=iface_kind,
                        completed=len(self.completed), clients=clients, transfers=len(jobs), count=len(self.files),
                        total=sum(j[1] for j in jobs), done=sum(j[0] for j in jobs),
                        speed=sum(j[0]/max(.1, now-j[2]) for j in jobs))

    def open(self, i):
        p = self.files[i]
        fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        f = os.fdopen(fd, "rb")
        st = os.fstat(fd)
        old = self.stats[i]
        if not os.path.samestat(st, old) or st.st_size != old.st_size or st.st_mtime_ns != old.st_mtime_ns:
            f.close()
            raise FileNotFoundError()
        return f


class Sink:
    def __init__(self, handler):
        self.handler = handler

    def write(self, data):
        self.handler.wfile.write(data)
        return len(data)

    def flush(self):
        pass


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(20)
        self.s = self.server.share

    def reply(self, code, data=b"", mime="text/html; charset=utf-8", headers=None):
        self.send_response(code)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.send_header("Content-Type", mime)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def allowed(self):
        return (not self.s.closed.is_set() and self.headers.get("Host") == self.s.url[7:]
                and ipaddress.ip_address(self.client_address[0]) in ipaddress.ip_interface(self.s.network[2]).network)

    def do_POST(self):
        s = self.s
        if not self.allowed() or self.path != "/login" or self.headers.get("Origin", s.url) != s.url:
            return self.reply(403)
        length = self.headers.get("Content-Length", "")
        if not re.fullmatch("[0-9]{1,3}", length):
            return self.reply(400)
        key = parse_qs(self.rfile.read(int(length)).decode("ascii", "ignore")).get("key", [""])[0].encode()
        now = time.monotonic()
        with s.lock:
            s.failures = [t for t in s.failures if now-t < 60]
            if not hmac.compare_digest(key, s.token.encode()):
                if len(s.failures) >= 5:
                    return self.reply(429, b"Wait 60 seconds / Espera 60 segundos")
                if not hmac.compare_digest(key, s.pin.encode()):
                    s.failures.append(now)
                    return self.reply(403, b"Invalid PIN / PIN incorrecto")
        self.reply(303, headers={"Location": "/", "Set-Cookie": f"deckrec{s.server.server_port}={s.token}; HttpOnly; SameSite=Strict; Path=/"})

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        s = self.s
        if not self.allowed():
            return self.reply(403)
        key = f"deckrec{s.server.server_port}={s.token}"
        es = self.headers.get("Accept-Language","").lower().startswith("es")
        if self.headers.get("Sec-Fetch-Site") == "cross-site" and self.path != "/":
            return self.reply(403)
        if key not in self.headers.get("Cookie", "").split("; "):
            if self.path != "/":
                return self.reply(403)
            return self.reply(200, (STYLE + """<form method=post action=/login><input name=key inputmode=numeric placeholder=PIN required> <button>""" + ("Entrar" if es else "Enter") + """</button></form><script>if(location.hash.length>1){document.querySelector('input').value=location.hash.slice(1);history.replaceState(null,'','/');document.forms[0].submit()}</script>""").encode())
        with s.lock:
            s.last = s.clients[self.client_address[0]] = time.monotonic()
        if self.path == "/":
            label = "Descargar" if es else "Download"
            page = STYLE + f'<a href="/all">{label} ZIP · {len(s.files)} videos</a>'
            for i, p in enumerate(s.files):
                suf = p.suffix.lower()
                if suf in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
                    if i not in s.metadata:
                        from .storage import _read_image_dimensions
                        with s.open(i):
                            w, h = _read_image_dimensions(p)
                        s.metadata[i] = {"width": w, "height": h}
                    meta = s.metadata[i]
                    tag = suf[1:].upper()
                    info = f"{int(meta['width'])}×{int(meta['height'])} · {tag} · " if meta.get("width") else f"{tag} · "
                else:
                    if i not in s.metadata:
                        from .storage import probe_video
                        with s.open(i):
                            s.metadata[i] = probe_video(p)
                    meta = s.metadata[i]
                    info = f"{int(meta.get('height') or 0)}p · {float(meta.get('fps') or 0):g} FPS · " if meta.get("height") else ""
                page += f'<article><img loading="lazy" src="/thumb/{i}"><h3>{html.escape(p.name)}</h3>{info}{s.stats[i].st_size/1048576:.1f} MB · <a href="/file/{i}">{label}</a></article>'
            if not s.closed.is_set():
                return self.reply(200, page.encode())
            return self.reply(403)
        match = re.fullmatch(r"/(file|thumb)/([0-9]{1,5})", self.path)
        if self.path != "/all" and (not match or int(match[2]) >= len(s.files)):
            return self.reply(404)
        try:
            if match:
                i = int(match[2])
                with s.open(i) as f:
                    if match[1] == "thumb":
                        suf = s.files[i].suffix.lower()
                        if suf in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
                            mime = {
                                ".png": "image/png",
                                ".jpg": "image/jpeg",
                                ".jpeg": "image/jpeg",
                                ".webp": "image/webp",
                                ".gif": "image/gif",
                            }[suf]
                            raw_img = f.read()
                            if s.closed.is_set():
                                return self.reply(403)
                            return self.reply(200, raw_img, mime)
                        data = s.thumb(str(s.files[i]))
                        if s.closed.is_set():
                            return self.reply(403)
                        return self.reply(200, base64.b64decode(data.partition(",")[2]), "image/jpeg") if data else self.reply(404)
                    return self.single(i, f)
            self.begin(sum(st.st_size for st in s.stats))
            self.reply(200, mime="application/zip", headers={"Content-Disposition":"attachment; filename=DeckRec.zip"})
            if self.command != "HEAD":
                with zipfile.ZipFile(Sink(self), "w") as archive:
                    for i, p in enumerate(s.files):
                        with s.open(i) as src, archive.open(f"{i+1:03d}-{p.name}", "w", force_zip64=True) as dst:
                            self.copy(src, dst, s.stats[i].st_size)
                # Only count a ZIP once its central directory has been sent.
                self.wfile.flush()
                s.sent(self.client_address[0], None, 0, 0)
        except (OSError, ValueError):
            if self.connection not in s.active:
                self.reply(410)
        finally:
            with s.lock:
                if s.active.pop(self.connection, None):
                    s.last = time.monotonic()
            s.close(automatic=True)

    def begin(self, size):
        with self.s.lock:
            if self.s.closed.is_set() or len(self.s.completed) == len(self.s.files):
                raise ConnectionError()
            self.s.active[self.connection] = [0, size, time.monotonic()]

    def copy(self, src, dst, left):
        while left:
            if self.s.closed.is_set():
                raise ConnectionError()
            chunk = src.read(min(left, 262144))
            if not chunk:
                raise IOError()
            dst.write(chunk)
            left -= len(chunk)
            self.s.active[self.connection][0] += len(chunk)

    def single(self, i, f):
        size = self.s.stats[i].st_size
        a, b = 0, size-1
        headers = {"Accept-Ranges":"bytes", "Content-Disposition":"attachment; filename*=UTF-8''"+quote(self.s.files[i].name)}
        r = self.headers.get("Range")
        if r:
            m = re.fullmatch(r"bytes=(\d{0,20})-(\d{0,20})", r)
            if m and m[1]:
                a = int(m[1])
                b = min(b, int(m[2] or b))
            elif m and m[2]:
                a = max(0, size-int(m[2]))
            else:
                a = size
            if a > b:
                return self.reply(416, headers={"Content-Range":f"bytes */{size}"})
            headers["Content-Range"] = f"bytes {a}-{b}/{size}"
        headers["Content-Length"] = str(b-a+1)
        self.begin(b-a+1)
        self.reply(206 if r else 200, mime="application/octet-stream", headers=headers)
        if self.command != "HEAD":
            f.seek(a)
            self.copy(f, self.wfile, b-a+1)
            self.wfile.flush()
            self.s.sent(self.client_address[0], i, a, b+1)


STYLE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>DeckRec Pro</title>
<style>body{background:#101822;color:white;font:16px system-ui;max-width:540px;margin:auto;padding:24px}article{background:#1c2a38;padding:16px;margin:18px 0;border-radius:14px;overflow-wrap:anywhere}img{width:100%;border-radius:8px}a,button{display:inline-block;background:#70d6ff;color:#102030;text-decoration:none;font-weight:bold;padding:10px 16px;border:0;border-radius:8px}input{padding:10px;width:45%;font-size:18px}</style><h1>DeckRec Pro</h1>"""
