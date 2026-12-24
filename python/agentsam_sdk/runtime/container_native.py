"""Container operations parity with Go containerapi.

Same canonical container.* operations, provider names, status states,
validation, and error codes as
apps/agentsam-go-worker/runtime/internal/containerapi. Backends are the
substrates present on this machine: Apple Container (its CLI, JSON reads)
and Docker-compatible engines (docker CLI). Nothing starts a substrate
service automatically; prepare runs only on explicit scope="provider".
"""
from __future__ import annotations

import json
import math
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import time

OPERATIONS = (
    "container.list", "container.inspect", "container.create",
    "container.start", "container.stop", "container.delete",
    "container.connect", "container.logs",
)
PROVIDER_APPLE = "apple_container"
PROVIDER_DOCKER = "docker"
LABEL_MANAGED = "agentsam.managed"

_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
_IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,254}$")
_ENV_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$")
_LABEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,127}$")
_SHELL_RE = re.compile(r"^[A-Za-z0-9/][A-Za-z0-9._/-]{0,127}$")
_IP_RE = re.compile(r"^[0-9a-fA-F:.]{2,45}$")


class ContainerError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _fail(status, code, message):
    return ContainerError(status, code, message)


def valid_id(value: str) -> None:
    if not _ID_RE.match(value or ""):
        raise _fail(400, "container_id_invalid", f'invalid container id "{value}"')


def _valid_path(label: str, value: str) -> None:
    if not os.path.isabs(value) or any(c in value for c in ",\n\r\x00"):
        raise _fail(400, "container_invalid_input",
                    f"{label} must be an absolute path without commas or control characters")


def validate_spec(spec: dict) -> None:
    if not _IMAGE_RE.match(str(spec.get("image") or "")):
        raise _fail(400, "container_invalid_input",
                    f'invalid image reference "{spec.get("image")}"')
    if spec.get("name"):
        valid_id(str(spec["name"]))
    cpus, memory = float(spec.get("cpus") or 0), int(spec.get("memoryBytes") or 0)
    if cpus < 0 or cpus > 256 or memory < 0:
        raise _fail(400, "container_invalid_input", "cpus and memoryBytes must be positive")
    if spec.get("workingDir"):
        _valid_path("workingDir", str(spec["workingDir"]))
    for key, value in (spec.get("env") or {}).items():
        if not _ENV_RE.match(key) or any(c in str(value) for c in "\n\r\x00"):
            raise _fail(400, "container_invalid_input", f'invalid environment entry "{key}"')
    for key, value in (spec.get("labels") or {}).items():
        if not _LABEL_RE.match(key) or key == LABEL_MANAGED or any(c in str(value) for c in "\n\r\x00"):
            raise _fail(400, "container_invalid_input", f'invalid label "{key}"')
    for mount in spec.get("mounts") or []:
        _valid_path("mount source", str(mount.get("source") or ""))
        _valid_path("mount target", str(mount.get("target") or ""))
    for port in spec.get("ports") or []:
        for label in ("hostPort", "containerPort"):
            value = str(port.get(label) or "")
            if not value.isdigit() or not 1 <= int(value) <= 65535:
                raise _fail(400, "container_invalid_input", f"{label} must be a port number")
        if port.get("hostIp") and not _IP_RE.match(str(port["hostIp"])):
            raise _fail(400, "container_invalid_input", "invalid hostIp")
        if port.get("protocol") not in (None, "", "tcp", "udp"):
            raise _fail(400, "container_invalid_input", "protocol must be tcp or udp")
    for part in spec.get("command") or []:
        if "\x00" in str(part):
            raise _fail(400, "container_invalid_input", "command contains a NUL byte")


def _cli_env() -> dict:
    env = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"}
    for key in ("HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TERM",
                "DOCKER_HOST", "DOCKER_CONTEXT"):
        if os.environ.get(key):
            env[key] = os.environ[key]
    return env


def _run(binary: str, args: list[str], timeout: float = 60.0) -> str:
    try:
        result = subprocess.run([binary, *args], capture_output=True, text=True,
                                timeout=timeout, env=_cli_env())
    except (OSError, subprocess.TimeoutExpired) as err:
        raise RuntimeError(str(err)) from err
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout).strip() or f"exit {result.returncode}")
    return result.stdout


def _trusted_file(path: str) -> bool:
    try:
        info, directory = os.stat(path), os.stat(os.path.dirname(path))
    except OSError:
        return False
    return (stat.S_ISREG(info.st_mode) and info.st_mode & 0o111
            and not info.st_mode & 0o022 and not directory.st_mode & 0o002)


def _status(provider, state, ready=False, **extra):
    return {"provider": provider, "ready": ready, "state": state,
            "canPrepare": False, **{k: v for k, v in extra.items() if v not in ("", None)}}


class AppleBackend:
    provider = PROVIDER_APPLE
    install_paths = ("/opt/homebrew/bin/container", "/usr/local/bin/container", "/usr/bin/container")

    def __init__(self, binary: str = "", host_info=None):
        self.binary, self.host_info = binary, host_info

    def bin(self) -> str:
        if self.binary:
            return self.binary
        for candidate in self.install_paths:
            if _trusted_file(candidate):
                return candidate
        found = shutil.which("container")
        if found:
            resolved = os.path.realpath(found)
            if os.path.isabs(resolved) and _trusted_file(resolved):
                return resolved
        return ""

    def _host(self):
        if self.host_info:
            return self.host_info()
        version = ""
        if sys.platform == "darwin":
            try:
                version = subprocess.run(["/usr/bin/sw_vers", "-productVersion"],
                                         capture_output=True, text=True, timeout=5).stdout.strip()
            except (OSError, subprocess.TimeoutExpired):
                pass
        arch = {"aarch64": "arm64", "x86_64": "amd64"}.get(platform.machine(), platform.machine())
        return ("darwin" if sys.platform == "darwin" else sys.platform), arch, version

    def status(self) -> dict:
        goos, arch, mac = self._host()
        if goos != "darwin" or arch != "arm64":
            return _status(self.provider, "unsupported_host",
                           detail="Apple Container runs on Macs with Apple silicon.")
        major = mac.split(".")[0]
        if not major.isdigit() or int(major) < 26:
            return _status(self.provider, "unsupported_host",
                           detail=f"Apple Container needs macOS 26 or later (this Mac reports {mac.strip()}).")
        if not self.bin():
            return _status(self.provider, "not_installed",
                           detail="Apple's container tool was not found.",
                           remediation="Install Apple's container tool from https://github.com/apple/container/releases, then check again.")
        version = ""
        try:
            out = _run(self.bin(), ["--version"], timeout=5)
            if "version " in out:
                version = out.split("version ", 1)[1].split()[0]
        except RuntimeError:
            pass
        try:
            _run(self.bin(), ["ls", "--format", "json"], timeout=5)
        except RuntimeError as err:
            return _status(self.provider, "service_stopped", detail=str(err), version=version,
                           canPrepare=True,
                           remediation="Start the container service from Machines & Runtimes. The first start downloads a Linux kernel.")
        return _status(self.provider, "ready", ready=True, version=version)

    def prepare(self) -> None:
        current = self.status()
        if current["state"] == "ready":
            return
        if not current["canPrepare"]:
            raise RuntimeError(current.get("detail", ""))
        _run(self.bin(), ["system", "start", "--enable-kernel-install", "--timeout", "120"],
             timeout=600)

    @staticmethod
    def _container(record: dict) -> dict:
        config, status = record.get("configuration") or {}, record.get("status") or {}
        labels = config.get("labels") or {}
        out = {"id": config.get("id") or record.get("id") or "", "provider": PROVIDER_APPLE,
               "image": (config.get("image") or {}).get("reference", ""),
               "state": status.get("state", ""), "managed": labels.get(LABEL_MANAGED) == "true"}
        resources = config.get("resources") or {}
        if resources.get("cpus"):
            out["cpus"] = resources["cpus"]
        if resources.get("memoryInBytes"):
            out["memoryBytes"] = resources["memoryInBytes"]
        plat = config.get("platform") or {}
        if plat.get("os"):
            out["platform"] = f"{plat['os']}/{plat.get('architecture', '')}"
        networks = status.get("networks") or []
        if networks:
            out["ipAddress"] = str(networks[0].get("ipv4Address", "")).split("/")[0]
        if config.get("readOnly"):
            out["readOnly"] = True
        if config.get("creationDate"):
            out["createdAt"] = config["creationDate"]
        if status.get("startedDate"):
            out["startedAt"] = status["startedDate"]
        if labels:
            out["labels"] = labels
        mounts = [{"source": m.get("source", ""), "target": m.get("destination") or m.get("target", ""),
                   **({"readOnly": True} if m.get("readonly") or m.get("readOnly") else {})}
                  for m in config.get("mounts") or []]
        if mounts:
            out["mounts"] = mounts
        ports = [{"hostPort": str(p.get("hostPort", "")), "containerPort": str(p.get("containerPort", "")),
                  **({"hostIp": str(p["hostAddress"])} if p.get("hostAddress") else {}),
                  **({"protocol": str(p["proto"])} if p.get("proto") else {})}
                 for p in config.get("publishedPorts") or []]
        if ports:
            out["ports"] = ports
        return out

    def list(self) -> list[dict]:
        try:
            records = json.loads(_run(self.bin(), ["ls", "-a", "--format", "json"]))
        except (ValueError, RuntimeError) as err:
            raise RuntimeError(f"container ls: {err}") from err
        return sorted((self._container(r) for r in records), key=lambda c: c["id"])

    def inspect(self, cid: str) -> dict:
        valid_id(cid)
        out = _run(self.bin(), ["inspect", cid])
        try:
            records = json.loads(out)
            record = records[0] if isinstance(records, list) else records
        except (ValueError, IndexError) as err:
            raise RuntimeError(f"container inspect: unreadable JSON: {err}") from err
        return self._container(record)

    def create(self, spec: dict) -> str:
        validate_spec(spec)
        args = ["create"]
        if spec.get("name"):
            args += ["--name", str(spec["name"])]
        args += ["-l", f"{LABEL_MANAGED}=true"]
        if float(spec.get("cpus") or 0) > 0:
            args += ["-c", str(math.ceil(float(spec["cpus"])))]
        if int(spec.get("memoryBytes") or 0) > 0:
            args += ["-m", f"{math.ceil(int(spec['memoryBytes']) / (1 << 20))}M"]
        if spec.get("workingDir"):
            args += ["-w", str(spec["workingDir"])]
        if spec.get("readOnly"):
            args.append("--read-only")
        if spec.get("autoRemove"):
            args.append("--rm")
        for key in sorted(spec.get("env") or {}):
            args += ["-e", f"{key}={spec['env'][key]}"]
        for key in sorted(spec.get("labels") or {}):
            args += ["-l", f"{key}={spec['labels'][key]}"]
        for mount in spec.get("mounts") or []:
            value = f"type=bind,source={mount['source']},target={mount['target']}"
            if mount.get("readOnly"):
                value += ",readonly"
            args += ["--mount", value]
        for port in spec.get("ports") or []:
            value = f"{port['hostPort']}:{port['containerPort']}"
            if port.get("hostIp"):
                value = f"{port['hostIp']}:{value}"
            if port.get("protocol"):
                value += f"/{port['protocol']}"
            args += ["-p", value]
        args.append(str(spec["image"]))
        args += [str(part) for part in spec.get("command") or []]
        out = _run(self.bin(), args, timeout=600).strip()
        cid = out.splitlines()[-1].strip() if out else str(spec.get("name") or "")
        if not cid:
            raise RuntimeError("container create returned no id")
        return cid

    def start(self, cid): valid_id(cid); _run(self.bin(), ["start", cid])
    def stop(self, cid): valid_id(cid); _run(self.bin(), ["stop", cid])

    def delete(self, cid, force):
        valid_id(cid)
        _run(self.bin(), ["delete", *(["--force"] if force else []), cid])

    def logs(self, cid, tail):
        valid_id(cid)
        return _run(self.bin(), ["logs", "-n", str(tail if tail > 0 else 250), cid])

    def shell_command(self, cid, shell):
        return [self.bin(), "exec", "-it", cid, shell]


class DockerBackend:
    provider = PROVIDER_DOCKER

    def __init__(self, binary: str = ""):
        self.binary = binary

    def bin(self) -> str:
        return self.binary or shutil.which("docker") or ""

    def status(self) -> dict:
        if not self.bin():
            return _status(self.provider, "not_installed",
                           detail="No Docker-compatible engine socket was found.",
                           remediation="Install and start Docker Desktop, Colima or another Docker-compatible engine.")
        try:
            version = _run(self.bin(), ["version", "--format", "{{.Server.Version}}"],
                           timeout=5).strip()
        except RuntimeError:
            version = ""
        if not version:
            return _status(self.provider, "unreachable",
                           detail="The Docker engine did not answer.",
                           remediation="Start your Docker engine, then check again.")
        return _status(self.provider, "ready", ready=True, version=version)

    def prepare(self) -> None:
        raise RuntimeError("the Docker engine is started from its own application")

    def list(self) -> list[dict]:
        out = _run(self.bin(), ["ps", "-a", "--format", "{{json .}}"])
        containers = []
        for line in out.splitlines():
            if not line.strip():
                continue
            item = json.loads(line)
            containers.append({"id": str(item.get("Names", "")).lstrip("/") or item.get("ID", ""),
                               "provider": self.provider, "image": item.get("Image", ""),
                               "state": str(item.get("State", "")).lower(),
                               "managed": LABEL_MANAGED in str(item.get("Labels", ""))})
        return sorted(containers, key=lambda c: c["id"])

    def inspect(self, cid: str) -> dict:
        valid_id(cid)
        records = json.loads(_run(self.bin(), ["inspect", cid]))
        item = records[0]
        config, host, state = item.get("Config") or {}, item.get("HostConfig") or {}, item.get("State") or {}
        labels = config.get("Labels") or {}
        networks = (item.get("NetworkSettings") or {}).get("Networks") or {}
        ip = next((n.get("IPAddress") for n in networks.values() if n.get("IPAddress")), "")
        out = {"id": str(item.get("Name", "")).lstrip("/") or item.get("Id", ""),
               "provider": self.provider, "image": config.get("Image", ""),
               "state": "running" if state.get("Running") else str(state.get("Status", "")),
               "managed": labels.get(LABEL_MANAGED) == "true"}
        if host.get("NanoCpus"):
            out["cpus"] = host["NanoCpus"] / 1e9
        if host.get("Memory"):
            out["memoryBytes"] = host["Memory"]
        if ip:
            out["ipAddress"] = ip
        if host.get("ReadonlyRootfs"):
            out["readOnly"] = True
        if item.get("Created"):
            out["createdAt"] = item["Created"]
        if state.get("StartedAt"):
            out["startedAt"] = state["StartedAt"]
        if labels:
            out["labels"] = labels
        mounts = [{"source": m.get("Source", ""), "target": m.get("Destination", ""),
                   **({} if m.get("RW", True) else {"readOnly": True})}
                  for m in item.get("Mounts") or []]
        if mounts:
            out["mounts"] = mounts
        return out

    def create(self, spec: dict) -> str:
        validate_spec(spec)
        args = ["create"]
        if spec.get("name"):
            args += ["--name", str(spec["name"])]
        args += ["--label", f"{LABEL_MANAGED}=true"]
        if spec.get("workingDir"):
            args += ["-w", str(spec["workingDir"])]
        if int(spec.get("memoryBytes") or 0) > 0:
            args += ["--memory", str(int(spec["memoryBytes"]))]
        if float(spec.get("cpus") or 0) > 0:
            args += ["--cpus", str(float(spec["cpus"]))]
        if spec.get("readOnly"):
            args.append("--read-only")
        if spec.get("autoRemove"):
            args.append("--rm")
        for key in sorted(spec.get("env") or {}):
            args += ["-e", f"{key}={spec['env'][key]}"]
        for key in sorted(spec.get("labels") or {}):
            args += ["--label", f"{key}={spec['labels'][key]}"]
        for mount in spec.get("mounts") or []:
            bind = f"{mount['source']}:{mount['target']}" + (":ro" if mount.get("readOnly") else "")
            args += ["-v", bind]
        for port in spec.get("ports") or []:
            value = f"{port['hostPort']}:{port['containerPort']}"
            if port.get("hostIp"):
                value = f"{port['hostIp']}:{value}"
            if port.get("protocol"):
                value += f"/{port['protocol']}"
            args += ["-p", value]
        args.append(str(spec["image"]))
        args += [str(part) for part in spec.get("command") or []]
        cid = _run(self.bin(), args, timeout=600).strip().splitlines()[-1].strip()
        return str(spec.get("name") or cid)

    def start(self, cid): valid_id(cid); _run(self.bin(), ["start", cid])
    def stop(self, cid): valid_id(cid); _run(self.bin(), ["stop", cid])

    def delete(self, cid, force):
        valid_id(cid)
        _run(self.bin(), ["rm", *(["--force"] if force else []), cid])

    def logs(self, cid, tail):
        valid_id(cid)
        return _run(self.bin(), ["logs", "--tail", str(tail if tail > 0 else 250), cid])

    def shell_command(self, cid, shell):
        return [self.bin() or "docker", "exec", "-it", cid, shell]


class ContainerService:
    """Routes container.* operations to substrates present on this machine."""

    def __init__(self, backends=None, pty_create=None):
        self.backends = backends if backends is not None else [AppleBackend(), DockerBackend()]
        self.pty_create = pty_create
        self._cache: dict[str, tuple[float, dict]] = {}

    def _status(self, backend) -> dict:
        cached = self._cache.get(backend.provider)
        if cached and time.monotonic() - cached[0] < 2:
            return cached[1]
        status = backend.status()
        self._cache[backend.provider] = (time.monotonic(), status)
        return status

    def statuses(self) -> list[dict]:
        return [self._status(b) for b in self.backends]

    def capabilities(self) -> dict:
        caps: dict = {"container": False}
        providers = {}
        for status in self.statuses():
            caps[f"container.{status['provider']}"] = status["ready"]
            providers[status["provider"]] = status
            if status["ready"]:
                caps["container"] = True
        caps["container.providers"] = providers
        return caps

    @staticmethod
    def _describe(status: dict) -> str:
        message = f"{status['provider']} is {status['state'].replace('_', ' ')}"
        if status.get("detail"):
            message += f": {status['detail']}"
        if status.get("remediation"):
            message += f" {status['remediation']}"
        return message

    def _pick(self, provider: str):
        ready, named = [], None
        for backend in self.backends:
            status = self._status(backend)
            if provider and provider == backend.provider:
                named = status
            if (not provider or provider == backend.provider) and status["ready"]:
                ready.append(backend)
        if provider and named is None:
            raise _fail(400, "container_provider_unknown", f"unknown container provider {provider}")
        if provider and not ready:
            raise _fail(503, "container_provider_unavailable", self._describe(named))
        if len(ready) == 1:
            return ready[0]
        if not ready:
            raise _fail(503, "container_provider_unavailable",
                        "no container substrate is ready. "
                        + " ".join(self._describe(s) for s in self.statuses()))
        names = ", ".join(b.provider for b in ready)
        raise _fail(400, "container_provider_required",
                    f"several substrates are ready ({names}); set provider")

    def _find(self, request: dict):
        cid = str(request.get("id") or request.get("name") or "")
        if not cid:
            raise _fail(400, "container_id_required", "id is required")
        valid_id(cid)
        matches, last = [], None
        for backend in self.backends:
            if (request.get("provider") and request["provider"] != backend.provider) \
                    or not self._status(backend)["ready"]:
                continue
            try:
                matches.append((backend, backend.inspect(cid)))
            except Exception as err:  # backend absence is not fatal to search
                last = err
        if len(matches) == 1:
            return matches[0]
        if not matches:
            message = f"container not found: {cid}" + (f" ({last})" if last else "")
            raise _fail(404, "container_not_found", message)
        raise _fail(409, "container_provider_ambiguous",
                    f"{cid} exists on more than one substrate; set provider")

    def _lifecycle(self, request, action):
        backend, _ = self._find(request)
        cid = str(request.get("id") or request.get("name"))
        try:
            action(backend, cid)
        except ContainerError:
            raise
        except Exception as err:
            raise _fail(502, "container_provider_error", str(err)) from err
        try:
            return {"container": backend.inspect(cid)}
        except Exception:
            return {"id": cid, "provider": backend.provider}

    def _prepare(self, provider: str) -> dict:
        if not provider:
            raise _fail(400, "container_provider_required",
                        "provider is required to start a substrate")
        for backend in self.backends:
            if backend.provider != provider:
                continue
            error = None
            try:
                backend.prepare()
            except Exception as err:
                error = err
            self._cache.pop(backend.provider, None)
            status = self._status(backend)
            if error is not None and not status["ready"]:
                raise _fail(502, "container_provider_prepare_failed", str(error))
            return {"provider": status}
        raise _fail(400, "container_provider_unknown", f"unknown container provider {provider}")

    def invoke(self, operation: str, request: dict) -> dict:
        request = request or {}
        if operation == "container.list":
            containers = []
            for backend in self.backends:
                if (request.get("provider") and request["provider"] != backend.provider) \
                        or not self._status(backend)["ready"]:
                    continue
                try:
                    containers += backend.list()
                except Exception as err:
                    raise _fail(502, "container_provider_error",
                                f"{backend.provider}: {err}") from err
            return {"containers": containers, "providers": self.statuses()}
        if operation == "container.inspect":
            return {"container": self._find(request)[1]}
        if operation == "container.create":
            if not str(request.get("image") or "").strip():
                raise _fail(400, "container_image_required", "image is required")
            backend = self._pick(str(request.get("provider") or ""))
            spec = {key: request.get(key) for key in
                    ("name", "image", "command", "env", "labels", "workingDir", "cpus",
                     "memoryBytes", "mounts", "ports", "readOnly", "autoRemove",
                     "start", "keepAlive")}
            validate_spec(spec)
            if not spec.get("command") and spec.get("keepAlive") is not False:
                spec["command"] = ["tail", "-f", "/dev/null"]
            try:
                cid = backend.create(spec)
            except ContainerError:
                raise
            except Exception as err:
                raise _fail(502, "container_create_failed", str(err)) from err
            if spec.get("start") is not False:
                try:
                    backend.start(cid)
                except Exception as err:
                    raise _fail(502, "container_start_failed",
                                f"created {cid} but start failed: {err}") from err
            try:
                return {"container": backend.inspect(cid)}
            except Exception:
                return {"container": {"id": cid, "provider": backend.provider, "managed": True}}
        if operation == "container.start":
            if request.get("scope") == "provider":
                return self._prepare(str(request.get("provider") or ""))
            return self._lifecycle(request, lambda b, cid: b.start(cid))
        if operation == "container.stop":
            return self._lifecycle(request, lambda b, cid: b.stop(cid))
        if operation == "container.delete":
            backend, _ = self._find(request)
            cid = str(request.get("id") or request.get("name"))
            try:
                backend.delete(cid, bool(request.get("force")))
            except Exception as err:
                raise _fail(502, "container_delete_failed", str(err)) from err
            return {"deleted": True, "id": cid, "provider": backend.provider}
        if operation == "container.logs":
            backend, container = self._find(request)
            cid = str(request.get("id") or request.get("name"))
            tail = int(request.get("tail") or 0)
            tail = 250 if tail <= 0 else min(tail, 1000)
            try:
                logs = backend.logs(cid, tail)
            except Exception as err:
                raise _fail(502, "container_logs_failed", str(err)) from err
            truncated = len(logs.encode()) > 64 << 10
            if truncated:
                logs = logs.encode()[-(64 << 10):].decode("utf-8", "replace")
            return {"logs": logs, "tail": tail, "truncated": truncated,
                    "container": {"id": container["id"], "provider": backend.provider,
                                  "state": container["state"]}}
        if operation == "container.connect":
            backend, container = self._find(request)
            cid = str(request.get("id") or request.get("name"))
            if container["state"] != "running":
                raise _fail(409, "container_not_running",
                            f"container {cid} is {container['state']}; start it first")
            if self.pty_create is None:
                raise _fail(503, "terminal_unavailable", "terminal sessions are not available")
            shell = str(request.get("shell") or "/bin/sh")
            if not _SHELL_RE.match(shell):
                raise _fail(400, "container_invalid_input", f'invalid shell "{shell}"')
            cwd = str(request.get("cwd") or os.path.expanduser("~"))
            try:
                session = self.pty_create(cwd, request.get("cols"), request.get("rows"),
                                          backend.shell_command(cid, shell))
            except Exception as err:
                raise _fail(502, "container_connect_failed", str(err)) from err
            return {"session": session, "container": container,
                    "attach": f"/v1/pty/sessions/{session['id']}"}
        raise _fail(404, "operation_unknown", f"unknown operation {operation}")
