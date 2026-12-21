#!/usr/bin/env python3
"""antikot: HTTPS server that serves the page and stores clips from the tablet.

Run:  python3 server.py            (https on port 8443, self-signed cert in ./certs)
Page: https://<laptop-ip>:8443     (accept the certificate warning once on the tablet)

Storage: data/clips/<id>.wav + <id>.json, data/log.jsonl
Stdlib only, so it runs on the stock macOS python3.
"""
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
CLIPS = ROOT / "data" / "clips"
LOG = ROOT / "data" / "log.jsonl"
CERTS = ROOT / "certs"
PORT = int(os.environ.get("PORT", "8443"))
MAX_BODY = 50 * 1024 * 1024
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
CONFIG = ROOT / "data" / "config.json"
LOCK = threading.Lock()
STATUS = {"status": None, "received": 0}


def read_config():
    try:
        return json.loads(CONFIG.read_text())
    except Exception:
        return {"version": 0, "settings": {}, "reload": 0}


def write_config(cfg):
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=1))
    tmp.replace(CONFIG)


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def local_host():
    try:
        return subprocess.run(["scutil", "--get", "LocalHostName"], capture_output=True, text=True).stdout.strip() + ".local"
    except Exception:
        return ""


def ensure_cert(ip, host):
    CERTS.mkdir(exist_ok=True)
    crt, key, ipf = CERTS / "cert.pem", CERTS / "key.pem", CERTS / "ip.txt"
    tag = f"{ip} {host}"
    if crt.exists() and key.exists() and ipf.exists() and ipf.read_text() == tag:
        return crt, key
    cfg = CERTS / "openssl.cnf"
    cfg.write_text(
        "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n"
        "[dn]\nCN=antikot.local\n"
        f"[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1,IP:{ip}" + (f",DNS:{host}" if host else "") + "\n"
        "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n"
    )
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "800",
         "-keyout", str(key), "-out", str(crt), "-config", str(cfg)],
        check=True, capture_output=True,
    )
    ipf.write_text(tag)
    return crt, key


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        e = sys.exc_info()[1]
        sys.stderr.write("%s %s connection error: %r\n" % (time.strftime("%H:%M:%S"), client_address[0], e))
        sys.stderr.flush()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".json": "application/json",
                      ".bin": "application/octet-stream", ".wav": "audio/wav", ".csv": "text/csv"}

    def log_message(self, fmt, *args):
        if self.path.startswith(("/model/", "/vendor/")) or self.path in ("/api/ping", "/api/config", "/api/status", "/api/log"):
            return
        sys.stderr.write("%s %s %s\n" % (time.strftime("%H:%M:%S"), self.client_address[0], fmt % args))
        sys.stderr.flush()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BODY:
            raise ValueError("bad length")
        return self.rfile.read(n)

    def do_GET(self):
        p = urlparse(self.path).path
        if p == "/api/events":
            items = []
            for f in sorted(CLIPS.glob("*.json")):
                try:
                    m = json.loads(f.read_text())
                    m.pop("frames", None)
                    m["hasAudio"] = (CLIPS / (f.stem + ".wav")).exists()
                    items.append(m)
                except Exception:
                    pass
            return self._json(items)
        m = re.match(r"^/api/clips/([A-Za-z0-9_-]+)\.(wav|json)$", p)
        if m:
            f = CLIPS / f"{m[1]}.{m[2]}"
            if not f.exists():
                return self._json({"error": "not found"}, 404)
            data = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav" if m[2] == "wav" else "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if p == "/api/config":
            with LOCK:
                return self._json(read_config())
        if p == "/api/status":
            st = STATUS["status"]
            age = round(time.time() - STATUS["received"]) if st else None
            return self._json({"status": st, "ageSec": age})
        if p == "/api/ping":
            return self._json({"ok": True, "time": time.time()})
        return super().do_GET()

    def do_PUT(self):
        p = urlparse(self.path).path
        m = re.match(r"^/api/clips/([A-Za-z0-9_-]+)\.(wav|json)$", p)
        if not m or not ID_RE.match(m[1]):
            return self._json({"error": "bad path"}, 400)
        try:
            data = self._body()
            if m[2] == "json":
                json.loads(data)
            elif data[:4] != b"RIFF":
                raise ValueError("not wav")
        except Exception as e:
            return self._json({"error": str(e)}, 400)
        CLIPS.mkdir(parents=True, exist_ok=True)
        tmp = CLIPS / f".{m[1]}.{m[2]}.tmp"
        tmp.write_bytes(data)
        tmp.replace(CLIPS / f"{m[1]}.{m[2]}")
        return self._json({"ok": True})

    def do_POST(self):
        p = urlparse(self.path).path
        if p in ("/api/config", "/api/reload", "/api/status"):
            try:
                body = json.loads(self._body() or b"{}") if int(self.headers.get("Content-Length") or 0) else {}
            except Exception as e:
                return self._json({"error": str(e)}, 400)
            if p == "/api/status":
                STATUS["status"], STATUS["received"] = body, time.time()
                return self._json({"ok": True})
            with LOCK:
                cfg = read_config()
                if p == "/api/config":
                    if not isinstance(body.get("settings"), dict):
                        return self._json({"error": "settings must be an object"}, 400)
                    cfg["settings"] = {**cfg.get("settings", {}), **body["settings"]}
                    cfg["version"] = int(time.time() * 1000)
                    cfg["from"] = str(body.get("from", ""))[:20]
                    sys.stderr.write("%s config v%s from %s: %s\n" % (time.strftime("%H:%M:%S"), cfg["version"], cfg["from"], json.dumps(body["settings"], ensure_ascii=False)[:300]))
                else:
                    cfg["reload"] = int(time.time() * 1000)
                    sys.stderr.write("%s reload requested\n" % time.strftime("%H:%M:%S"))
                write_config(cfg)
            return self._json(cfg)
        if p == "/api/log":
            try:
                entries = json.loads(self._body())
                if not isinstance(entries, list):
                    entries = [entries]
            except Exception as e:
                return self._json({"error": str(e)}, 400)
            LOG.parent.mkdir(parents=True, exist_ok=True)
            with LOG.open("a") as f:
                for e in entries:
                    f.write(json.dumps(e, ensure_ascii=False) + "\n")
            return self._json({"ok": True})
        m = re.match(r"^/api/label/([A-Za-z0-9_-]+)$", p)
        if m:
            f = CLIPS / f"{m[1]}.json"
            if not f.exists():
                return self._json({"error": "not found"}, 404)
            try:
                body = json.loads(self._body())
                meta = json.loads(f.read_text())
                meta["label"] = str(body.get("label", ""))[:40]
                meta["note"] = str(body.get("note", ""))[:500]
                meta["labeledAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
                f.write_text(json.dumps(meta, ensure_ascii=False, indent=1))
            except Exception as e:
                return self._json({"error": str(e)}, 400)
            return self._json({"ok": True})
        return self._json({"error": "unknown"}, 404)


def main():
    ip = lan_ip()
    host = local_host()
    CLIPS.mkdir(parents=True, exist_ok=True)
    httpd = Server(("0.0.0.0", PORT), Handler)
    if os.environ.get("NO_TLS") != "1":
        crt, key = ensure_cert(ip, host)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True, do_handshake_on_connect=False)
        scheme = "https"
    else:
        scheme = "http"
    if host:
        print(f"antikot (stable address for the tablet): {scheme}://{host}:{PORT}", flush=True)
    print(f"antikot by IP: {scheme}://{ip}:{PORT}   (on this machine: {scheme}://localhost:{PORT})", flush=True)
    print(f"Clips are written to {CLIPS}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
