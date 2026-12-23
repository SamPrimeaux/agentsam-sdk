"""Python agentsamd: listener, pairing-token auth, exec, PTY sessions.

Stdlib only. This is the same machine-daemon mechanism the Go and Rust
implementations serve (protocol ``agentsam.runtime.v1``): same token file
(``~/.agentsam/agentsamd.token``, ``AGENTSAM_HOME`` overrides the directory,
32-byte hex, mode 0600), same ``X-Agentsamd-Token`` header, same
``/health``, ``/v1/capabilities``, ``/v1/runtime``, ``/v1/exec`` and
``/v1/pty/sessions`` shapes. The canonical session surface and the
end-to-end proof live in
``protocol/runtime/pty-sessions.conformance.v1.json`` and
``test/conformance/pty-spine.test.mjs``.

Authority boundary: this daemon enforces the machine boundary (pairing
token + OS permissions of the user it runs as) for operations the control
plane already authorized. It owns no account/plugin authority and no
durable session records; the account record is the ``terminal_sessions``
row the Worker writes after create succeeds. Capabilities not implemented
here (filesystem, docker, imessage, supervised process list) are
reported false, never advertised.

Run it with::

    python3 -m agentsam_sdk.runtime.pty_daemon --listen 127.0.0.1:18765
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

TOKEN_HEADER = "X-Agentsamd-Token"
RUNTIME_SCHEMA = "agentsam.runtime.v1"
MAX_BODY_BYTES = 1024 * 1024
EXEC_OUTPUT_CAP = 256 * 1024
PTY_BUFFER_CAP = 512 * 1024
DEFAULT_EXEC_TIMEOUT_MS = 30_000
MAX_EXEC_TIMEOUT_MS = 600_000
_TOKEN_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_SIGNALS = {"int": signal.SIGINT, "term": signal.SIGTERM, "hup": signal.SIGHUP, "kill": signal.SIGKILL}


def _now_rfc3339() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


# --------------------------------------------------------------------- token

class TokenStore:
    """Pairing-token store with Go/Rust parity: same file, same format,
    reload-on-verify so pairing/revocation needs no restart."""

    def __init__(self, path: Path):
        self.path = path
        self._token = self._load_or_create()

    @staticmethod
    def default_path() -> Path:
        home = os.environ.get("AGENTSAM_HOME", "").strip()
        if home:
            return Path(home) / "agentsamd.token"
        return Path.home() / ".agentsam" / "agentsamd.token"

    @classmethod
    def load_or_create(cls, path: Path | None = None) -> "TokenStore":
        return cls(path or cls.default_path())

    def _read(self) -> str:
        try:
            token = self.path.read_text(encoding="utf-8").strip()
        except OSError:
            return ""
        return token if _TOKEN_RE.match(token) else ""

    def _load_or_create(self) -> str:
        existing = self._read()
        if existing:
            return existing
        token = secrets.token_hex(32)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.path.parent, 0o700)
        except OSError:
            pass
        tmp = self.path.with_suffix(".token.tmp")
        tmp.write_text(token + "\n", encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, self.path)
        return token

    def current(self) -> str:
        fresh = self._read()
        if fresh:
            self._token = fresh
        return self._token

    def verify(self, presented: str | None) -> bool:
        if not presented:
            return False
        return hmac.compare_digest(presented.strip(), self.current())


# ---------------------------------------------------------------------- exec

def run_exec(request: dict) -> dict:
    command = str(request.get("command") or "")
    args = [str(a) for a in (request.get("args") or [])]
    cwd = str(request.get("cwd") or "").strip() or None
    env = dict(os.environ)
    for key, value in (request.get("env") or {}).items():
        env[str(key)] = str(value)
    timeout_ms = int(request.get("timeout_ms") or 0) or DEFAULT_EXEC_TIMEOUT_MS
    timeout_ms = min(timeout_ms, MAX_EXEC_TIMEOUT_MS)
    start = time.monotonic()
    try:
        proc = subprocess.Popen(
            [command, *args],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd,
            env=env,
            start_new_session=(os.name == "posix"),
        )
    except OSError as err:
        return {
            "ok": False, "exit_code": -1, "stdout": "", "stderr": str(err),
            "output": str(err), "duration_ms": int((time.monotonic() - start) * 1000),
            "timed_out": False,
        }
    timed_out = False
    try:
        stdout_b, stderr_b = proc.communicate(timeout=timeout_ms / 1000)
        exit_code = proc.returncode
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (OSError, AttributeError):
            proc.kill()
        stdout_b, stderr_b = proc.communicate()
        exit_code = -1
    stdout = stdout_b[:EXEC_OUTPUT_CAP].decode("utf-8", "replace")
    stderr = stderr_b[:EXEC_OUTPUT_CAP].decode("utf-8", "replace")
    return {
        "ok": exit_code == 0 and not timed_out,
        "exit_code": exit_code,
        "stdout": stdout,
        "stderr": stderr,
        "output": stdout or stderr,
        "duration_ms": int((time.monotonic() - start) * 1000),
        "timed_out": timed_out,
    }


# ----------------------------------------------------------------------- PTY

def resolve_pty_cwd(requested: str) -> tuple[str | None, str | None]:
    """Go resolvePTYCwd parity. Returns (absolute_cwd, error_code)."""
    candidate = (requested or "").strip()
    if not candidate:
        home = str(Path.home())
        if os.path.isdir(home):
            candidate = home
    if not candidate:
        candidate = os.getcwd()
    absolute = os.path.abspath(candidate)
    if os.path.isdir(absolute):
        return absolute, None
    if os.path.exists(absolute):
        return None, "terminal_cwd_not_directory"
    return None, "terminal_cwd_unavailable"


def resolve_shell() -> str | None:
    """Go shell resolution parity: $SHELL, else zsh, else bash on PATH."""
    wanted = os.environ.get("SHELL", "").strip() or "/bin/zsh"
    if os.path.exists(wanted):
        return wanted
    return shutil.which(wanted) or shutil.which("bash")


class PtySession:
    def __init__(self, session_id: str, cwd: str, shell: str, cols: int, rows: int):
        import fcntl
        import pty as pty_module
        import struct
        import termios

        self.id = session_id
        self.cwd = cwd
        self.shell = shell
        self.cols = cols
        self.rows = rows
        self.created_at = _now_rfc3339()
        self.exit_code: int | None = None
        self.exited_at: str | None = None
        self._buffer: deque[bytes] = deque()
        self._buffered = 0
        self._total = 0
        self._lock = threading.Lock()

        master_fd, slave_fd = pty_module.openpty()
        fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

        def _controlling_tty() -> None:
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        env["AGENTSAM_PTY_SESSION_ID"] = session_id
        try:
            self.proc = subprocess.Popen(
                [shell],
                stdin=slave_fd,
                stdout=slave_fd,
                stderr=slave_fd,
                cwd=cwd,
                env=env,
                preexec_fn=_controlling_tty,
                close_fds=True,
            )
        finally:
            os.close(slave_fd)
        self._master_fd = master_fd
        self._reader = threading.Thread(target=self._read_loop, daemon=True)
        self._reader.start()

    def _read_loop(self) -> None:
        while True:
            try:
                chunk = os.read(self._master_fd, 8192)
            except OSError:
                return
            if not chunk:
                return
            with self._lock:
                self._buffer.append(chunk)
                self._buffered += len(chunk)
                self._total += len(chunk)
                while self._buffered > PTY_BUFFER_CAP and len(self._buffer) > 1:
                    self._buffered -= len(self._buffer.popleft())

    def _refresh_exit(self) -> None:
        if self.exit_code is None:
            code = self.proc.poll()
            if code is not None:
                self.exit_code = code
                self.exited_at = _now_rfc3339()

    def is_running(self) -> bool:
        self._refresh_exit()
        return self.exit_code is None

    def describe(self) -> dict:
        self._refresh_exit()
        value = {
            "id": self.id,
            "state": "exited" if self.exit_code is not None else "running",
            "cwd": self.cwd,
            "shell": self.shell,
            "created_at": self.created_at,
            "started_at": self.created_at,
            "pid": self.proc.pid,
            "attached": False,
            "cols": self.cols,
            "rows": self.rows,
        }
        if self.exit_code is not None:
            value["exit_code"] = self.exit_code
            value["exited_at"] = self.exited_at
        return value

    def output_from(self, offset: int, limit: int) -> dict:
        self._refresh_exit()
        with self._lock:
            total = self._total
            buffered_start = total - self._buffered
            start = min(max(offset, buffered_start), total)
            joined = b"".join(self._buffer)
            data = joined[start - buffered_start: start - buffered_start + limit]
        value = {
            "ok": True,
            "session_id": self.id,
            "state": "exited" if self.exit_code is not None else "running",
            "data": data.decode("utf-8", "replace"),
            "offset": start,
            "next_offset": start + len(data),
            "total": total,
            "truncated": offset < buffered_start,
        }
        if self.exit_code is not None:
            value["exit_code"] = self.exit_code
        return value

    def write_input(self, data: bytes) -> None:
        os.write(self._master_fd, data)

    def resize(self, cols: int, rows: int) -> None:
        import fcntl
        import struct
        import termios

        fcntl.ioctl(self._master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        self.cols = cols
        self.rows = rows

    def send_signal(self, name: str) -> str | None:
        """Returns an error code, or None on success."""
        if not self.is_running():
            return "pty_session_not_running"
        normalized = name.strip().lower()
        if normalized.startswith("sig"):
            normalized = normalized[3:]
        sig = _SIGNALS.get(normalized)
        if sig is None:
            return "signal_unsupported"
        try:
            os.kill(self.proc.pid, sig)
        except OSError:
            return "signal_unsupported"
        return None

    def kill(self) -> None:
        if self.is_running():
            try:
                os.kill(self.proc.pid, signal.SIGHUP)
            except OSError:
                pass
            try:
                self.proc.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=2)
        self._refresh_exit()
        try:
            os.close(self._master_fd)
        except OSError:
            pass


# -------------------------------------------------------------------- server

class DaemonState:
    def __init__(self, tokens: TokenStore, target: str = "local"):
        self.tokens = tokens
        self.target = target
        self.started_at = _now_rfc3339()
        self.sessions: dict[str, PtySession] = {}
        self.lock = threading.Lock()

    def capabilities(self) -> dict:
        from . import git_native
        from . import runtime_operations as ops
        pty_ok = os.name == "posix"
        operations = [ops.RUNTIME_HEALTH]
        if pty_ok:
            operations += [
                ops.TERMINAL_SESSIONS_LIST, ops.TERMINAL_SESSIONS_GET,
                ops.TERMINAL_SESSIONS_CREATE, ops.TERMINAL_SESSIONS_INPUT,
                ops.TERMINAL_SESSIONS_OUTPUT, ops.TERMINAL_SESSIONS_SIGNAL,
                ops.TERMINAL_SESSIONS_CLOSE,
            ]
        git_ops = git_native.operations()
        operations += git_ops
        return {
            "operations": operations,
            "exec": True,
            "process": False,
            "pty": pty_ok,
            "pty.sessions": pty_ok,
            "pty.io": pty_ok,
            "process.control": False,
            "filesystem": False,
            "git": bool(git_ops),
            "docker": False,
            "imessage": False,
            "hash": False,
            "inspect": False,
        }

    def capability_names(self) -> list[str]:
        names = ["exec"]
        if os.name == "posix":
            names += ["pty", "pty.sessions", "pty.io"]
        return names


def _clamp(value: object, low: int, high: int, fallback: int) -> int:
    try:
        number = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return fallback
    return number if low <= number <= high else fallback


class _Handler(BaseHTTPRequestHandler):
    state: DaemonState
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args: object) -> None:  # keep daemon output clean
        pass

    # -- plumbing
    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def _error(self, status: int, code: str) -> None:
        self._send(status, {"ok": False, "error": code, "message": code})

    def _body(self) -> dict | None:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY_BYTES:
            return None
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            return None
        return parsed if isinstance(parsed, dict) else None

    def _authorized(self) -> bool:
        return self.state.tokens.verify(self.headers.get(TOKEN_HEADER))

    # -- routing
    def do_GET(self) -> None:
        self._route("GET")

    def do_POST(self) -> None:
        self._route("POST")

    def do_DELETE(self) -> None:
        self._route("DELETE")

    def _route(self, method: str) -> None:
        split = urlsplit(self.path)
        path = split.path
        query = {k: v[0] for k, v in parse_qs(split.query).items()}
        state = self.state
        if method == "GET" and path == "/health":
            self._send(200, {
                "ok": True, "schema": RUNTIME_SCHEMA, "implementation": "agentsamd",
                "role": "machine", "language": "python", "service": "agentsamd",
                "runtime": "python", "target": state.target, "pid": os.getpid(),
                "capabilities": state.capability_names(),
            })
            return
        if method == "GET" and path == "/v1/capabilities":
            self._send(200, {"schema": RUNTIME_SCHEMA, "capabilities": state.capabilities()})
            return
        if method == "GET" and path == "/v1/runtime":
            body = {
                "schema": RUNTIME_SCHEMA,
                "runtime": {"implementation": "agentsamd", "language": "python", "target": state.target},
                "system": {"os": sys.platform, "arch": os.uname().machine if hasattr(os, "uname") else ""},
                "capabilities": state.capabilities(),
                "status": "online",
            }
            if self._authorized():
                body["process"] = {"pid": os.getpid(), "started_at": state.started_at}
            self._send(200, body)
            return
        if not path.startswith("/v1/"):
            self._error(404, "not_found")
            return
        if not self._authorized():
            self._error(401, "auth_required")
            return
        if method == "GET" and path in ("/v1/git/status", "/v1/git/diff"):
            from . import git_native
            try:
                action = path.rsplit("/",1)[-1]
                self._send(200, {"ok": True, action: git_native.invoke("git."+action, query)})
            except git_native.GitError as exc:
                self._send(exc.status, {"ok": False, "error": {"code": exc.code, "message": str(exc)}})
            return
        if method == "POST" and path == "/v1/runtime/invoke":
            from . import git_native
            request = self._body()
            if not request or not isinstance(request.get("operation"), str):
                self._send(400, {"ok": False, "error": {"code": "invalid_request", "message": "operation required"}})
                return
            operation = request["operation"]
            try:
                result = git_native.invoke(operation, request.get("input", {}))
                self._send(200, {"ok": True, "operation": operation, "result": result})
            except git_native.GitError as exc:
                self._send(exc.status, {"ok": False, "error": {"code": exc.code, "message": str(exc)}})
            except (ValueError, TypeError, KeyError, IndexError, OSError) as exc:
                self._send(400, {"ok": False, "error": {"code": "invalid_input", "message": str(exc)[:500]}})
            return
        if method == "POST" and path == "/v1/exec":
            request = self._body()
            if request is None or not str(request.get("command") or "").strip():
                self._error(400, "input_invalid")
                return
            self._send(200, run_exec(request))
            return
        if path == "/v1/pty/sessions":
            if method == "POST":
                self._create_session()
            elif method == "GET":
                with state.lock:
                    sessions = [s.describe() for s in state.sessions.values()]
                self._send(200, {"ok": True, "sessions": sessions})
            else:
                self._error(405, "method_not_allowed")
            return
        if path.startswith("/v1/pty/sessions/"):
            self._session_action(method, path[len("/v1/pty/sessions/"):], query)
            return
        self._error(404, "not_found")

    def _create_session(self) -> None:
        if os.name != "posix":
            self._error(501, "capability_unavailable")
            return
        # Canonical create input is {cwd, cols, rows} only; unknown fields
        # (including command/shell) are ignored exactly as Go ignores them.
        request = self._body()
        if request is None:
            self._error(400, "input_invalid")
            return
        cwd, err = resolve_pty_cwd(str(request.get("cwd") or ""))
        if err:
            self._error(400, err)
            return
        shell = resolve_shell()
        if not shell:
            self._error(400, "terminal_shell_unavailable")
            return
        cols = _clamp(request.get("cols"), 1, 500, 80)
        rows = _clamp(request.get("rows"), 1, 300, 24)
        session_id = "pty_" + secrets.token_hex(16)
        try:
            session = PtySession(session_id, cwd or "", shell, cols, rows)
        except OSError as exc:
            self._send(500, {"ok": False, "error": "pty_spawn_failed", "message": str(exc)})
            return
        with self.state.lock:
            self.state.sessions[session_id] = session
        self._send(201, {"ok": True, "session": session.describe()})

    def _session_action(self, method: str, rest: str, query: dict) -> None:
        session_id, _, action = rest.partition("/")
        state = self.state
        if not action and method == "DELETE":
            # Canonical close: removed, not kept as exited. A later GET is
            # 404 pty_session_not_found, how the Worker tells user_closed
            # apart from daemon_restarted.
            with state.lock:
                session = state.sessions.pop(session_id, None)
            if session is None:
                self._error(404, "pty_session_not_found")
                return
            session.kill()
            self._send(200, {"ok": True, "closed": True, "session_id": session_id})
            return
        with state.lock:
            session = state.sessions.get(session_id)
        if session is None:
            self._error(404, "pty_session_not_found")
            return
        if method == "GET" and not action:
            self._send(200, {"ok": True, "session": session.describe()})
        elif method == "GET" and action == "output":
            raw_offset = query.get("offset")
            try:
                offset = int(raw_offset) if raw_offset not in (None, "") else 0
                if offset < 0:
                    raise ValueError
            except ValueError:
                self._error(400, "offset_invalid")
                return
            limit = _clamp(query.get("limit"), 1, 10**9, 16_000)
            self._send(200, session.output_from(offset, min(limit, 64_000)))
        elif method == "POST" and action == "input":
            request = self._body()
            if request is None or not isinstance(request.get("data"), str) or len(request["data"]) > 64 * 1024:
                self._error(400, "input_invalid")
                return
            if not session.is_running():
                self._send(409, {"ok": False, "error": "pty_session_not_running", "state": "exited"})
                return
            data = request["data"] + ("\n" if request.get("enter") is True else "")
            try:
                session.write_input(data.encode("utf-8"))
            except OSError as exc:
                self._send(500, {"ok": False, "error": "input_failed", "message": str(exc)})
                return
            self._send(200, {"ok": True, "session_id": session_id, "written": len(data.encode("utf-8"))})
        elif method == "POST" and action == "resize":
            request = self._body()
            if request is None:
                self._error(400, "input_invalid")
                return
            cols = _clamp(request.get("cols"), 1, 500, 80)
            rows = _clamp(request.get("rows"), 1, 300, 24)
            try:
                session.resize(cols, rows)
            except OSError as exc:
                self._send(500, {"ok": False, "error": "resize_failed", "message": str(exc)})
                return
            self._send(200, {"ok": True, "session_id": session_id, "cols": cols, "rows": rows})
        elif method == "POST" and action == "signal":
            request = self._body()
            if request is None or not str(request.get("signal") or "").strip():
                self._error(400, "input_invalid")
                return
            err = session.send_signal(str(request["signal"]))
            if err == "pty_session_not_running":
                self._send(409, {"ok": False, "error": err, "state": "exited"})
            elif err:
                self._error(400, err)
            else:
                self._send(200, {"ok": True, "session_id": session_id, "signal": str(request["signal"]).lower()})
        else:
            self._error(404, "pty_session_action_unknown")


def serve(listen: str, target: str = "local", tokens: TokenStore | None = None) -> ThreadingHTTPServer:
    host, _, port = listen.rpartition(":")
    state = DaemonState(tokens or TokenStore.load_or_create(), target=target)
    handler = type("BoundHandler", (_Handler,), {"state": state})
    server = ThreadingHTTPServer((host or "127.0.0.1", int(port)), handler)
    server.daemon_threads = True
    return server


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="agentsamd-python", description="AgentSam machine daemon (Python implementation)")
    parser.add_argument("--listen", default=os.environ.get("AGENTSAMD_LISTEN", "127.0.0.1:18765"))
    parser.add_argument("--target", default=os.environ.get("AGENTSAMD_TARGET", "local"))
    args = parser.parse_args(argv)
    tokens = TokenStore.load_or_create()
    print(f"agentsamd (python): pairing token ready at {tokens.path} (first-run clients must present it once)", file=sys.stderr)
    if not args.listen.startswith(("127.0.0.1", "[::1]", "localhost")):
        print(f"agentsamd (python): WARNING binding non-loopback {args.listen}; the pairing token is the only auth boundary", file=sys.stderr)
    server = serve(args.listen, target=args.target, tokens=tokens)
    print(f"agentsamd (python) listening on http://{args.listen} ({RUNTIME_SCHEMA})", file=sys.stderr)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
