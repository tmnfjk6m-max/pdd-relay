#!/usr/bin/env python3
"""pdd_relay HTTP 中繼：把本機 pdd CLI 暴露為帶 token 的只讀接口。

端點：
  GET  /health
  GET  /search?kw=關鍵詞&top=10
  POST /compare  {"links": ["https://mobile.yangkeduo.com/goods.html?goods_id=..."]}
認證：標頭 X-Token，或 ?token=...
"""
import argparse
import json
import secrets
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DIR = Path(__file__).resolve().parent
TOKEN_FILE = DIR / ".token"
LOCK = threading.Lock()
LAST_CALL = [0.0]
MIN_INTERVAL = 1.2  # 秒，避免高頻撞風控


def load_token() -> str:
    if TOKEN_FILE.exists():
        t = TOKEN_FILE.read_text().strip()
        if t:
            return t
    t = secrets.token_hex(16)
    TOKEN_FILE.write_text(t)
    TOKEN_FILE.chmod(0o600)
    return t


TOKEN = load_token()


def call_pdd(args, timeout=150):
    with LOCK:
        wait = MIN_INTERVAL - (time.time() - LAST_CALL[0])
        if wait > 0:
            time.sleep(wait)
        p = subprocess.run(
            [str(DIR / "pdd")] + args + ["--json"],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        LAST_CALL[0] = time.time()
    out = ((p.stdout or "") + "\n" + (p.stderr or "")).strip()
    s, e = out.find("{"), out.rfind("}")
    if s < 0 or e < 0:
        return {"error": "BAD_OUTPUT", "stderr": (p.stderr or "")[-300:], "stdout": out[-300:]}
    try:
        return json.loads(out[s : e + 1])
    except json.JSONDecodeError as ex:
        return {"error": "BAD_JSON", "detail": str(ex), "stdout": out[-300:]}


class Handler(BaseHTTPRequestHandler):
    server_version = "pdd-relay/0.1"

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _auth(self, q):
        tok = self.headers.get("X-Token") or (q.get("token", [""])[0] if q else "")
        return tok == TOKEN

    def log_message(self, fmt, *args):
        sys.stdout.write("%s %s\n" % (time.strftime("%H:%M:%S"), fmt % args))
        sys.stdout.flush()

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/health":
            self._send(200, {"ok": True, "ts": int(time.time())})
            return
        if not self._auth(q):
            self._send(401, {"error": "UNAUTHORIZED"})
            return
        if u.path == "/search":
            kw = (q.get("kw", [""])[0] or "").strip()
            if not kw:
                self._send(400, {"error": "MISSING_KW"})
                return
            top = min(int(q.get("top", ["10"])[0] or 10), 30)
            t0 = time.time()
            res = call_pdd(["search", kw, "--top", str(top)])
            self.log_message("search kw=%s top=%s %.1fs", kw, top, time.time() - t0)
            self._send(200, res)
            return
        if u.path == "/compare":
            links = q.get("links", [""])[0]
            links = [x.strip() for x in links.split(",") if x.strip()]
            if not links:
                self._send(400, {"error": "MISSING_LINKS"})
                return
            self._send(200, call_pdd(["compare"] + links, timeout=300))
            return
        if u.path == "/sku":
            url = (q.get("url", [""])[0] or "").strip()
            if not url:
                self._send(400, {"error": "MISSING_URL"})
                return
            args = ["sku", url]
            pick = (q.get("pick", [""])[0] or "").strip()
            if pick:
                args += ["--pick", pick]
            if (q.get("all", [""])[0] or "") in ("1", "true", "yes"):
                args.append("--all")
            self._send(200, call_pdd(args, timeout=240))
            return
        self._send(404, {"error": "NOT_FOUND"})

    def do_POST(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if not self._auth(q):
            self._send(401, {"error": "UNAUTHORIZED"})
            return
        if u.path != "/compare":
            self._send(404, {"error": "NOT_FOUND"})
            return
        try:
            n = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            self._send(400, {"error": "BAD_JSON_BODY"})
            return
        links = [str(x) for x in payload.get("links", []) if str(x).strip()]
        if not links:
            self._send(400, {"error": "MISSING_LINKS"})
            return
        self._send(200, call_pdd(["compare"] + links, timeout=300))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    print(f"pdd-relay listening http://{a.host}:{a.port} token={TOKEN}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
