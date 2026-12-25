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
row the Worker writes after create succeeds. Filesystem, supervised processes, inspect/hash, engine probing, container
operations (Apple Container + Docker) and (macOS) iMessage are implemented; capability flags reflect probed
machine/OS-permission reality, never hardcoded false.

Run it with::

    python3 -m agentsam_sdk.runtime.pty_daemon --listen 127.0.0.1:18765
"""
from __future__ import annotations

import argparse
import hashlib
import platform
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
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler
from urllib.error import HTTPError, URLError

TOKEN_HEADER = "X-Agentsamd-Token"
RUNTIME_SCHEMA = "agentsam.runtime.v1"
MAX_BODY_BYTES = 40 * 1024 * 1024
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
    def __init__(self, session_id: str, cwd: str, shell: str, cols: int, rows: int, argv: list[str] | None = None):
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
                argv or [shell],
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


# ------------------------------------------------- filesystem / process etc

from . import filesystem_native as native_fs

FS_OPERATIONS = {"filesystem."+op for op in (*native_fs.OPS, "capabilities")}

def filesystem_invoke(operation, request):
    return native_fs.invoke(operation.split(".",1)[1], request)

def _fs_path(request, key="path"):
    return native_fs.resolve(request,key)

def _stat_dict(path):
    return native_fs.entry(path)

def hash_invoke(request: dict) -> dict:
    if request.get("path"):
        result = filesystem_invoke("filesystem.hash", request)
        return {**result, "algorithm":"sha256", "hash":result["sha256"]}
    text = str(request.get("text") or request.get("content") or "")
    return {"algorithm": "sha256", "hash": hashlib.sha256(text.encode()).hexdigest()}

def inspect_invoke(request: dict) -> dict:
    if request.get("path"):
        return _stat_dict(_fs_path(request))
    return {"platform": sys.platform, "system": platform.system(),
            "release": platform.release(), "machine": platform.machine(),
            "python": platform.python_version(), "pid": os.getpid(),
            "home": str(Path.home()), "cwd": os.getcwd(),
            "cpu_count": os.cpu_count()}

def process_list(limit: int = 500, query: str = "") -> dict:
    out = subprocess.run(["ps","-axo","pid=,ppid=,user=,pcpu=,pmem=,etime=,command="],capture_output=True,text=True,timeout=10,check=True)
    rows=[]
    for line in out.stdout.splitlines():
        fields=line.split(None,6)
        if len(fields)!=7 or not fields[0].isdigit() or query.lower() not in fields[6].lower(): continue
        try:
            rows.append(dict(pid=int(fields[0]),ppid=int(fields[1]),user=fields[2],cpu_percent=float(fields[3]),mem_percent=float(fields[4]),elapsed=fields[5],command=fields[6]))
        except ValueError: continue
    return dict(processes=rows[:limit],count=min(len(rows),limit),total=len(rows),truncated=len(rows)>limit)

class SupervisedProcess:
    def __init__(self, proc_id: str, command: list[str], cwd: str | None):
        self.id, self.command, self.created_at = proc_id, command, _now_rfc3339()
        self.proc = subprocess.Popen(command, cwd=cwd, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True,
            start_new_session=(os.name == "posix"))
        self._out: deque[str] = deque(maxlen=2000)
        self._reader = threading.Thread(target=self._pump, daemon=True)
        self._reader.start()
    def _pump(self):
        try:
            with self.proc.stdout as stream:
                for line in stream: self._out.append(line.rstrip("\n")[:4096])
        except (OSError, ValueError): pass
    def describe(self) -> dict:
        code = self.proc.poll()
        return {"id": self.id, "pid": self.proc.pid, "command": self.command,
                "state": "running" if code is None else "exited", "exit_code": code,
                "created_at": self.created_at, "output_tail": list(self._out)[-100:]}
    def stop(self) -> dict:
        if self.proc.poll() is None:
            try: os.killpg(self.proc.pid, signal.SIGTERM)
            except (OSError, AttributeError): self.proc.terminate()
            try: self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                try: os.killpg(self.proc.pid, signal.SIGKILL)
                except (OSError, AttributeError): self.proc.kill()
                self.proc.wait(timeout=3)
        self._reader.join(timeout=1)
        return self.describe()

def _probe_cli(argv: list[str], timeout: float = 3.0) -> dict:
    exe = shutil.which(argv[0])
    if not exe:
        return {"installed": False, "running": False, "reason": "binary_not_found"}
    try:
        r = subprocess.run([exe, *argv[1:]], capture_output=True, text=True, timeout=timeout)
        first = (r.stdout or r.stderr).strip().splitlines()
        return {"installed": True, "running": r.returncode == 0, "path": exe,
                "detail": first[0][:200] if first else "", "exit_code": r.returncode}
    except (OSError, subprocess.TimeoutExpired) as err:
        return {"installed": True, "running": False, "path": exe, "reason": str(err)[:200]}

def engine_probe() -> dict:
    """Probe whatever engines this machine actually has; report reality."""
    engines = {
        "docker": _probe_cli(["docker", "info", "--format", "{{.ServerVersion}}"]),
        "apple_container": _probe_cli(["container", "system", "status"]),
        "podman": _probe_cli(["podman", "info", "--format", "{{.Version.Version}}"]),
        "native_daemon": {"installed": bool(shutil.which("agentsamd")),
                        "running": None, "path": shutil.which("agentsamd") or "", "reason":"Installed binary does not prove a listening runtime"},
        "python_native": {"installed": True, "running": True, "detail": platform.python_version()},
        "linux_namespaces": {"installed": sys.platform.startswith("linux"),
            "running": os.path.isdir("/proc/self/ns") if sys.platform.startswith("linux") else False,
            "cgroups": os.path.isdir("/sys/fs/cgroup")},
    }
    return {"engines": engines,
            "available": [k for k, v in engines.items() if v.get("installed")]}

from .container_native import ContainerService, ContainerError, OPERATIONS as CONTAINER_OPERATIONS
from .imessage_native import IMessageService, IMessageError

def imessage_state():
    available = sys.platform == "darwin" and bool(shutil.which("osascript"))
    return {"available":available,"platform":sys.platform, "reason":"" if available else "Messages.app automation is unavailable on this host"}

# -------------------------------------------------------------------- server

def normalize_target(value: str) -> str:
    """Placement lane only (local/remote/sandbox), matching Go/Rust.

    Transport (ssh, cloudflare_tunnel), host substrate (docker,
    apple_container) and implementation language are separate axes.
    "localized" is the runtime-protocol ownership spelling of "local".
    """
    lane = str(value or "").strip().lower().replace("-", "_")
    if lane in ("", "unspecified"):
        return "unspecified"
    if lane in ("local", "localized"):
        return "local"
    if lane in ("remote", "sandbox"):
        return lane
    raise ValueError(
        f'invalid target {value!r}: choose local (alias localized), remote or sandbox'
    )


class _NoProbeRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def verify_control_plane(state_dir: Path) -> dict:
    """Read-only exact-connection credential verification, no heartbeat."""
    connection = os.environ.get("AGENTSAMD_CONNECTION_ID", "").strip()
    try:
        if connection and not re.fullmatch(r"conn_[A-Za-z0-9_-]{1,80}", connection):
            raise ValueError("invalid connection")
        config = state_dir / "connections" / (connection + ".json") if connection else state_dir / "machine.json"
        cfg = json.loads(config.read_text(encoding="utf-8"))
        expected, credential, server = cfg["connectionId"], cfg["credential"], cfg["server"]
        origin = urlsplit(server)
        if not expected or not credential or (connection and connection != expected) or origin.username or origin.password or origin.query or origin.fragment or origin.path not in ("", "/") or not origin.hostname or (origin.scheme != "https" and not (origin.scheme == "http" and origin.hostname in ("localhost","127.0.0.1","::1"))):
            raise ValueError("invalid config")
    except (OSError, ValueError, KeyError, TypeError):
        return {"ok":False,"state":"unpaired","reason":"machine_not_paired"}
    started = time.monotonic_ns()
    stage = {"ok":False,"state":"unverified","reason":"upstream_invalid_response"}
    try:
        request = Request(server.rstrip("/")+"/api/machines/report", data=b'{"verify":true}', headers={"Content-Type":"application/json","Authorization":"Bearer "+credential}, method="POST")
        opener = build_opener(ProxyHandler({}), _NoProbeRedirect())
        try:
            with opener.open(request, timeout=6) as response:
                stage["http_status"] = response.status
                raw = response.read(65537)
                if response.status == 200 and len(raw) <= 65536:
                    body = json.loads(raw)
                    if isinstance(body, dict) and body.get("ok") is True and body.get("verified") is True:
                        if body.get("connectionId") == expected:
                            stage.update(ok=True, state="valid")
                            stage.pop("reason", None)
                        else:
                            stage["reason"] = "identity_mismatch"
        except HTTPError as error:
            stage["http_status"] = error.code
            if error.code in (401,403,409):
                stage.update(state="superseded" if error.code==409 else "rejected", reason={401:"device_credential_invalid",403:"permission_denied",409:"connection_revoked"}[error.code])
            error.close()
    except (TimeoutError, URLError, OSError) as error:
        stage.update(state="unreachable",reason="transport_timeout" if isinstance(error, TimeoutError) or isinstance(getattr(error,"reason",None), TimeoutError) else "transport_unreachable")
    except (ValueError, TypeError):
        pass
    stage["duration_ms"] = (time.monotonic_ns()-started)//1_000_000
    return stage


class DaemonState:
    def __init__(self, tokens: TokenStore, target: str = "local"):
        self.tokens = tokens
        self.target = normalize_target(target)
        self.started_at = _now_rfc3339()
        self.sessions: dict[str, PtySession] = {}
        self.supervised: dict[str, SupervisedProcess] = {}
        self.imessage = IMessageService(tokens.path.with_name("imessage.json"))
        self.containers = ContainerService(pty_create=self._create_command_session)
        self._engine_cache: dict | None = None
        self._engine_cache_at = 0.0
        self.lock = threading.Lock()

    def _create_command_session(self, cwd, cols, rows, argv):
        if os.name != "posix":
            raise OSError("terminal sessions are not available")
        resolved, err = resolve_pty_cwd(str(cwd or ""))
        if err:
            raise OSError(err)
        session_id = "pty_" + secrets.token_hex(16)
        session = PtySession(session_id, resolved or "", argv[-1], _clamp(cols, 1, 500, 80),
                             _clamp(rows, 1, 300, 24), argv=list(argv))
        with self.lock:
            self.sessions[session_id] = session
        return session.describe()

    def capabilities(self) -> dict:
        from . import git_native
        from . import runtime_operations as ops
        pty_ok = os.name == "posix"
        if self._engine_cache is None or time.monotonic() - self._engine_cache_at > 30:
            self._engine_cache = engine_probe()
            self._engine_cache_at = time.monotonic()
        engines = self._engine_cache["engines"]
        imsg = imessage_state()
        operations = [ops.RUNTIME_HEALTH, ops.RUNTIME_VERIFY, "runtime.inspect", "hash.sha256",
                      "engine.probe", "process.spawn", "process.status", "process.stop"]
        if pty_ok:
            operations += [
                ops.TERMINAL_SESSIONS_LIST, ops.TERMINAL_SESSIONS_GET,
                ops.TERMINAL_SESSIONS_CREATE, ops.TERMINAL_SESSIONS_INPUT,
                ops.TERMINAL_SESSIONS_OUTPUT, ops.TERMINAL_SESSIONS_SIGNAL,
                ops.TERMINAL_SESSIONS_CLOSE,
            ]
        operations += sorted(FS_OPERATIONS)
        operations += [ops.PROCESS_LIST, ops.PROCESS_KILL]
        if imsg["available"]:
            operations += ["imessage.status", "imessage.send", "imessage.inbound", "imessage.ack", "imessage.config"]
        git_ops = git_native.operations()
        operations += git_ops
        container_caps = self.containers.capabilities()
        operations += list(CONTAINER_OPERATIONS)
        return {
            "operations": operations,
            "exec": True,
            "process": True,
            "pty": pty_ok,
            "pty.sessions": pty_ok,
            "pty.io": pty_ok,
            "process.control": True,
            "filesystem": True,
            "git": bool(git_ops),
            "docker": bool(engines["docker"]["running"]),
            **container_caps,
            "engines": self._engine_cache,
            "imessage": bool(imsg["available"]),
            "imessage_state": imsg,
            "hash": True,
            "inspect": True,
        }

    def invoke(self, operation: str, request: dict) -> dict:
        from . import git_native
        if operation == "runtime.verify":
            nonce = secrets.token_hex(8)
            receipt = run_exec({"command":sys.executable,"args":["-c","import sys; print(sys.argv[1])",nonce],"timeout_ms":8000})
            execution = {"ok":receipt["ok"] and receipt["stdout"].strip()==nonce,"duration_ms":receipt["duration_ms"], "exit_code":receipt["exit_code"] if receipt["exit_code"] >= 0 else None, "output_bytes":len(receipt["stdout"].encode()), "challenge_bytes":len(nonce.encode()), "observed_at_unix_ms":time.time_ns()//1_000_000}
            execution["state"] = "verified" if execution["ok"] else "failed"
            if not execution["ok"]: execution["reason"]="exec_timeout" if receipt.get("timed_out") else ("exec_failed" if not receipt["ok"] else "exec_output_mismatch")
            connectivity = {"ok":False,"state":"skipped","reason":"connectivity_not_requested"} if request.get("skip_connectivity") is True else verify_control_plane(self.tokens.path.parent)
            connectivity["observed_at_unix_ms"] = time.time_ns()//1_000_000
            report = {"schema":RUNTIME_SCHEMA,"result_schema":"agentsam.runtime.verify.v1","unavailable":{},"pid":os.getpid(),"ppid":os.getppid(),"liveness":{"ok":True,"state":"responded","observed_at_unix_ms":time.time_ns()//1_000_000},"authentication":{"ok":True,"state":"accepted","observed_at_unix_ms":time.time_ns()//1_000_000},"execution":execution,"connectivity":connectivity,"ready_local":execution["ok"]}
            for name in ("liveness", "authentication", "execution", "connectivity"):
                stage = report[name]
                stage["unavailable"] = {}
                for field in ("duration_ms", "exit_code", "output_bytes", "challenge_bytes", "http_status"):
                    if stage.setdefault(field, None) is None:
                        stage["unavailable"][field] = stage.get("reason", "not_applicable")
            return report
        if operation in FS_OPERATIONS:
            return filesystem_invoke(operation, request)
        if operation == "process.list":
            return process_list(_clamp(request.get("limit"), 1, 5000, 500))
        if operation == "process.kill":
            pid = int(request.get("pid") or 0)
            if pid <= 1 or pid == os.getpid(): raise ValueError("pid_protected")
            sig_name = str(request.get("signal") or "term").lower().removeprefix("sig")
            sig = _SIGNALS.get(sig_name)
            if sig is None: raise ValueError("signal_unsupported")
            os.kill(pid, sig)
            return {"pid": pid, "signal": sig_name, "sent": True}
        if operation == "process.spawn":
            command = request.get("command")
            argv = [str(a) for a in command] if isinstance(command, list) else [str(command or "")]
            argv += [str(a) for a in (request.get("args") or [])]
            if not argv[0]: raise ValueError("command required")
            proc_id = "proc_" + secrets.token_hex(8)
            supervised = SupervisedProcess(proc_id, argv, str(request.get("cwd") or "") or None)
            with self.lock: self.supervised[proc_id] = supervised
            return supervised.describe()
        if operation in ("process.status", "process.stop"):
            proc_id = str(request.get("id") or "")
            with self.lock: supervised = self.supervised.get(proc_id)
            if supervised is None: raise ValueError("process_not_found")
            return supervised.stop() if operation == "process.stop" else supervised.describe()
        if operation == "runtime.inspect" or operation == "inspect":
            return inspect_invoke(request)
        if operation in ("hash.sha256", "hash"):
            return hash_invoke(request)
        if operation == "engine.probe":
            self._engine_cache = engine_probe()
            self._engine_cache_at = time.monotonic()
            return self._engine_cache
        if operation in CONTAINER_OPERATIONS:
            return self.containers.invoke(operation, request)
        if operation.startswith("imessage."):
            return self.imessage.invoke(operation.split(".",1)[1], request)
        return git_native.invoke(operation, request)

    def capability_names(self) -> list[str]:
        names = ["exec", "filesystem", "process", "process.control", "inspect", "hash", "engines", "container"]
        if imessage_state()["available"]:
            names.append("imessage")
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

    def do_PUT(self) -> None:
        self._route("PUT")

    def do_PATCH(self) -> None:
        self._route("PATCH")

    def do_DELETE(self) -> None:
        self._route("DELETE")

    def _route(self, method: str) -> None:
        split = urlsplit(self.path)
        path = split.path
        query = {k: v[0] for k, v in parse_qs(split.query).items()}
        state = self.state
        if method == "GET" and path == "/health":
            self._send(200, {
                "ok": True, "schema": RUNTIME_SCHEMA, "result_schema": "agentsam.runtime.health.v1", "implementation": "agentsamd",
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
        if path.startswith("/v1/imessage/"):
            op=path.rsplit("/",1)[-1]
            methods={"status":("GET",),"send":("POST",),"inbound":("GET",),"ack":("POST",),"config":("GET","PUT")}
            if method not in methods.get(op,()):
                self._error(404,"not_found")
                return
            data=query if method=="GET" else self._body()
            if data is None:
                self._error(400,"input_invalid")
                return
            try:
                self._send(200,state.imessage.invoke(op,data))
            except IMessageError as exc:
                self._send(exc.status,{"ok":False,"error":exc.code,"message":str(exc)})
            except (ValueError,TypeError,KeyError):
                self._error(400,"input_invalid")
            return
        if path.startswith("/v1/fs/"):
            op = path.rsplit("/",1)[-1]
            expected = {"write":"PUT","create":"POST","patch":"PATCH","rename":"POST","remove":"DELETE","mkdir":"POST"}.get(op,"GET")
            if method != expected:
                self._error(405,"method_not_allowed")
                return
            data = query if method == "GET" else self._body()
            if data is None:
                self._error(400,"input_invalid")
                return
            try:
                result = native_fs.invoke(op,data)
                self._send(201 if op in ("create","mkdir") else 200,result)
            except native_fs.FilesystemError as exc:
                self._send(exc.status, {"ok":False,"error":{"code":exc.code,"message":str(exc)}})
            except OSError as exc:
                status = 403 if isinstance(exc,PermissionError) else 404 if isinstance(exc,FileNotFoundError) else 409 if isinstance(exc,FileExistsError) or exc.errno in (39,66) else 400
                self._send(status, {"ok":False,"error":{"code":"filesystem_error","message":str(exc)}})
            return
        if path == "/v1/proc":
            try:
                if method == "GET":
                    self._send(200, dict(ok=True,**process_list(_clamp(query.get("limit"),1,2000,200),query.get("q",""))))
                elif method == "POST":
                    self._send(200, dict(ok=True,**state.invoke("process.kill",self._body() or {})))
                else: self._error(405,"method_not_allowed")
            except PermissionError: self._error(403,"process_signal_not_permitted")
            except ProcessLookupError: self._error(404,"process_not_found")
            except (ValueError,TypeError): self._error(400,"input_invalid")
            return
        if method == "POST" and path == "/v1/runtime/invoke":
            from . import git_native
            request = self._body()
            if not request or not isinstance(request.get("operation"), str):
                self._send(400, {"ok": False, "error": {"code": "invalid_request", "message": "operation required"}})
                return
            operation = request["operation"]
            try:
                result = self.state.invoke(operation, request.get("input", {}) or {})
                self._send(200, {"ok": True, "operation": operation, "result": result})
            except git_native.GitError as exc:
                self._send(exc.status, {"ok": False, "error": {"code": exc.code, "message": str(exc)}})
            except (native_fs.FilesystemError, IMessageError, ContainerError) as exc:
                self._send(exc.status, {"ok":False,"error":{"code":exc.code,"message":str(exc)}})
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
