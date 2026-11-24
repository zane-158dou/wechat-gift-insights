"""Dependency-free loopback web app for local use and hackathon demos.

This intentionally binds only to localhost. A public multi-user deployment
requires an application server, authentication and an appropriate secret store.
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import threading
import time
from urllib.parse import parse_qs, urlsplit
import webbrowser

from . import __version__
from .samples import sample
from .service import Settings, analyze_input, export_input, inspect_input, preview_input, recommend_input, review_input


MAX_REQUEST_BYTES = 96 * 1024 * 1024
STATIC = Path(__file__).resolve().parent / "static"
STATIC_FILES = {"/": ("index.html", "text/html"), "/index.html": ("index.html", "text/html"),
                "/app.css": ("app.css", "text/css"), "/app.js": ("app.js", "text/javascript")}


class AppServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, settings=None):
        if address[0] not in {"127.0.0.1", "localhost"}:
            raise ValueError("本地演示服务只允许绑定 127.0.0.1 或 localhost。")
        self.settings = settings or Settings()
        self.analysis_slots = threading.BoundedSemaphore(2)
        super().__init__(address, Handler)


class Handler(BaseHTTPRequestHandler):
    server_version = "GiftInsights/" + __version__
    sys_version = ""

    def log_message(self, *_args):
        # Request bodies, raw chat, filenames and model secrets are never logged.
        pass

    def _send(self, status, body, content_type="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False, allow_nan=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; "
                         "img-src 'self' data:; connect-src 'self'; object-src 'none'; "
                         "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return
        if status >= 400 and self.command == "POST" and not getattr(self, "_body_read", False):
            # A rejected POST can still have incoming data. Let a loopback client
            # receive the response before Windows resets a socket with unread bytes.
            try:
                self.connection.shutdown(socket.SHUT_WR)
                deadline = time.monotonic() + 0.2
                remaining = 64 * 1024
                while remaining:
                    timeout = deadline - time.monotonic()
                    if timeout <= 0:
                        break
                    self.connection.settimeout(timeout)
                    chunk = self.rfile.read1(min(remaining, 8192))
                    if not chunk:
                        break
                    remaining -= len(chunk)
            except OSError:
                pass

    def _same_origin(self):
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            hosts.update({"127.0.0.1", "localhost"})
        host = self.headers.get("Host", "")
        if host not in hosts:
            self._send(403, {"error": "请使用本机地址打开程序。"})
            return False
        origin = self.headers.get("Origin")
        if origin and origin != "http://" + host:
            self._send(403, {"error": "请求必须来自当前应用页面。"})
            return False
        return True

    def do_GET(self):
        if not self._same_origin():
            return
        parts = urlsplit(self.path)
        if parts.path in STATIC_FILES:
            name, mime = STATIC_FILES[parts.path]
            try:
                self._send(200, (STATIC / name).read_bytes(), mime)
            except OSError:
                self._send(404, {"error": "页面资源未找到，请确认程序安装完整。"})
        elif parts.path == "/api/config":
            self._send(200, self.server.settings.public())
        elif parts.path == "/api/health":
            self._send(200, {"status": "ok", "version": __version__})
        elif parts.path == "/api/sample":
            try:
                fmt = parse_qs(parts.query, max_num_fields=10).get("format", ["txt"])[0]
                self._send(200, sample(fmt))
            except ValueError as exc:
                self._send(400, {"error": str(exc)})
        elif parts.path == "/favicon.ico":
            self._send(204, b"", "image/x-icon")
        else:
            self._send(404, {"error": "页面不存在。"})

    def do_POST(self):
        if not self._same_origin():
            return
        if self.headers.get("X-WGI-Request") != "1":
            self._send(403, {"error": "请从当前程序页面提交请求。"})
            return
        if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json":
            self._send(415, {"error": "请求须使用 JSON。"})
            return
        if self.headers.get("Transfer-Encoding"):
            self._send(400, {"error": "不支持分块上传。"})
            return
        try:
            length = int(self.headers.get("Content-Length", "-1"))
        except ValueError:
            length = -1
        if not 0 < length <= MAX_REQUEST_BYTES:
            self._send(413, {"error": "请求为空或超过 96 MiB，请按日期拆分聊天。"})
            return
        path = urlsplit(self.path).path
        actions = {"/api/inspect": inspect_input, "/api/preview": preview_input,
                   "/api/export": export_input, "/api/review": review_input,
                   "/api/recommend": lambda p: recommend_input(p, self.server.settings),
                   "/api/analyze": lambda p: analyze_input(p, self.server.settings)}
        if path not in actions:
            self._send(404, {"error": "接口不存在。"})
            return
        acquired = False
        try:
            # Acquire before reading/decoding a large body. Otherwise a burst
            # of 60k-message imports can exhaust memory while waiting for an
            # analysis slot that used to be checked only after JSON parsing.
            acquired = self.server.analysis_slots.acquire(blocking=False)
            if not acquired:
                self._send(429, {"error": "已有请求正在处理，请稍后重试。"})
                return
            self.connection.settimeout(20)
            raw = self.rfile.read(length)
            self._body_read = True
            if len(raw) != length:
                raise ValueError("请求不完整，请重新提交。")
            document = json.loads(raw.decode("utf-8"), parse_constant=lambda _: (_ for _ in ()).throw(ValueError("JSON 不允许非有限数字。")))
            if not isinstance(document, dict):
                raise ValueError("请求须为 JSON 对象。")
            result = actions[path](document)
            self._send(200, result)
        except (ValueError, UnicodeError) as exc:
            self._send(400, {"error": str(exc) if not isinstance(exc, UnicodeError) else "请求编码无效。"})
        except (KeyError, TypeError, IndexError, AttributeError, RecursionError):
            self._send(400, {"error": "输入数据结构无效，请重新导入或生成报告。"})
        except TimeoutError:
            self._send(408, {"error": "读取请求超时，请重新提交。"})
        except Exception:
            # Never return stack traces, request bodies or upstream credentials.
            self._send(500, {"error": "处理未完成。请检查配置，或改用本地规则模式重试。"})
        finally:
            if acquired:
                self.server.analysis_slots.release()

    def do_OPTIONS(self):
        self._send(405, {"error": "不接受跨站调用。"})


def serve(*, host="127.0.0.1", port=8765, open_browser=False, settings=None):
    with AppServer((host, port), settings or Settings.from_environment()) as server:
        address = f"http://127.0.0.1:{server.server_port}"
        print(f"拾礼已启动：{address}\n按 Ctrl+C 关闭。聊天不会写入服务端存储。", flush=True)
        if open_browser:
            webbrowser.open(address)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\n已关闭拾礼。", flush=True)
