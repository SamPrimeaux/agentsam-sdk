"""Portable AgentSam client with explicit local and host-owned capabilities.

Native Python operations work without Node. The optional JavaScript bridge
remains bounded by its operation contract; privileged procedures and durable
CAD jobs require explicitly injected trusted host invokers.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import inspect
import math
import os
from pathlib import Path
import shutil
import subprocess
import time
from urllib import request as urllib_request, error as urllib_error
from typing import Any, Mapping

from .runtime.native import NativeRuntime, NATIVE_OPERATION_SPECS, NativeOperationError
from .procedures import ProcedureClient, ProcedureClientError
from .assets import AssetProcedures
from .cad.jobs import AsyncCadJobClient, CadJobClient

class SamClientError(RuntimeError):
    def __init__(self, code: str, message: str | None = None):
        self.code = code
        self.message = message or code
        super().__init__(self.message)

@dataclass(frozen=True)
class Choose:
    options: tuple[str, ...]
    instructions: str = ""
    def __init__(self, options: list[str] | tuple[str,...], instructions: str = ""):
        object.__setattr__(self, "options", tuple(options))
        object.__setattr__(self, "instructions", instructions)
    def question(self) -> dict:
        return {"type":"choose","options":list(self.options),"instructions":self.instructions,"evaluator_hint":"deterministic"}

@dataclass(frozen=True)
class Check:
    instructions: str = ""
    def question(self) -> dict:
        return {"type":"check","instructions":self.instructions,"evaluator_hint":"deterministic"}

@dataclass(frozen=True)
class Score:
    levels: tuple[str, ...]
    instructions: str = ""
    def __init__(self, levels: list[str] | tuple[str,...], instructions: str = ""):
        object.__setattr__(self, "levels", tuple(levels))
        object.__setattr__(self, "instructions", instructions)
    def question(self) -> dict:
        return {"type":"score","levels":list(self.levels),"instructions":self.instructions,"evaluator_hint":"heuristic"}

_BRIDGE_REL = Path("src/sam/bridge/stdio.mjs")
_NPM_PACKAGE = Path("node_modules/@inneranimalmedia/agentsam-sdk")


def _discover_bridge(cwd: str | Path | None) -> Path | None:
    """Find the Node bridge without configuration.

    Order: this tree's own npm/monorepo layout, then the working directory and
    its parents (a checkout, or an installed ``@inneranimalmedia/agentsam-sdk``).
    """
    roots = [Path(__file__).resolve().parents[2]]
    if cwd is not None:
        start = Path(cwd).expanduser().resolve()
        roots.extend([start, *start.parents])
    for root in roots:
        for candidate in (root / _BRIDGE_REL, root / _NPM_PACKAGE / _BRIDGE_REL):
            if candidate.is_file():
                return candidate
    return None


def _bridge_path(explicit: str | None, cwd: str | Path | None = None) -> Path:
    candidate = explicit or os.environ.get("AGENTSAM_SDK_JS_BRIDGE")
    path = Path(candidate).expanduser().resolve() if candidate else _discover_bridge(cwd)
    if path is None or not path.is_file():
        raise SamClientError("sam_bridge_not_installed")
    return path

def _binary(explicit: str | None) -> str:
    node = explicit or os.environ.get("AGENTSAM_NODE") or shutil.which("node")
    if not node:
        raise SamClientError("sam_node_not_available")
    return node

def _normalize_questions(questions: Mapping[str, Any] | list) -> dict | list:
    if isinstance(questions, Mapping):
        return {key:(val.question() if isinstance(val,(Choose,Check,Score)) else val)
            for key,val in questions.items()}
    return questions

def _decode(raw: bytes) -> Any:
    try:
        reply = json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise SamClientError("sam_bridge_invalid_response") from exc
    if not isinstance(reply,dict) or not reply.get("ok"):
        raise SamClientError(str((reply.get("error") or {}).get("code","sam_bridge_failed")))
    return reply["result"]

class _ControlPlane:
    """Existing ACP HTTP endpoints, not a second agent-run database."""
    def __init__(self, url: str, token: str):
        if not url.startswith("https://") and not url.startswith("http://127.0.0.1:"):
            raise SamClientError("sam_acp_https_required")
        self.url=url.rstrip("/")
        self.token=token
    def request(self, route: str, payload: dict | None = None) -> dict:
        body=json.dumps(payload).encode() if payload is not None else None
        headers={"Accept":"application/json"}
        if body is not None: headers["Content-Type"]="application/json"
        if self.token: headers["Authorization"]="Bearer "+self.token
        req=urllib_request.Request(self.url+route,data=body,headers=headers,
            method="POST" if body is not None else "GET")
        try:
            with urllib_request.urlopen(req,timeout=20) as response:
                value=json.loads(response.read())
        except urllib_error.HTTPError as exc:
            raise SamClientError("sam_acp_http_"+str(exc.code)) from exc
        except (urllib_error.URLError, TimeoutError) as exc:
            raise SamClientError("sam_acp_unavailable") from exc
        return value
    def start(self, goal: str, **kwargs):
        placement = kwargs.get("runtime_requirements", kwargs.get("runtimeRequirements"))
        if placement is not None and not isinstance(placement, dict):
            raise SamClientError("sam_runtime_requirements_invalid")
        payload = {"objective":goal,
            "source_client":"agentsam-sdk-python", "surface":kwargs.get("surface","sdk"),
            "metadata":{"requested_operations":kwargs.get("operations",[]),
                "requested_deliverables":kwargs.get("deliverables"),
                "context":kwargs.get("context",{})}}
        if placement is not None:
            payload["runtime_requirements"] = placement
        return self.request("/v1/runs", payload)
    def get(self, id: str):
        from urllib.parse import quote
        return self.request("/v1/runs/"+quote(id,safe=""))
    def events(self, id: str, after: int = -1, limit: int = 200):
        from urllib.parse import quote
        return self.request("/v1/runs/"+quote(id,safe="")+"/events?after="+str(int(after))+"&limit="+str(int(limit)))
    def tree(self, id: str):
        from urllib.parse import quote
        return self.request("/v1/runs/"+quote(id,safe="")+"/tree")
    def spawn(self, id: str, input: dict):
        from urllib.parse import quote
        return self.request("/v1/runs/"+quote(id,safe="")+"/spawn", input)
    def cancel(self, id: str):
        from urllib.parse import quote
        return self.request("/v1/runs/"+quote(id,safe="")+"/cancel", {})
    def timeout(self, id: str, input: dict):
        from urllib.parse import quote
        return self.request("/v1/runs/"+quote(id,safe="")+"/timeout", input)
    def receipt(self, id: str):
        from urllib.parse import quote
        return self.request("/v1/runs/"+quote(id,safe="")+"/receipt")
    def request_approval(self, input: dict):
        return self.request("/v1/approvals", input)
    def approvals(self, options: dict | None = None):
        from urllib.parse import urlencode
        options = options or {}
        query = {key: options[key] for key in ("run_id", "status", "limit") if options.get(key) is not None}
        return self.request("/v1/approvals" + ("?" + urlencode(query) if query else ""))
    def get_approval(self, id: str):
        from urllib.parse import quote
        return self.request("/v1/approvals/"+quote(id,safe=""))
    def decide_approval(self, id: str, input: dict):
        from urllib.parse import quote
        return self.request("/v1/approvals/"+quote(id,safe="")+"/decision", input)

class _NodeBridgeControlPlane:
    """Authenticated ACP adapter through the canonical Node host bridge."""
    def __init__(self, client, *, token: str | None = None):
        self.client = client
        self.token = token
    def _call(self, operation: str, **kwargs):
        payload = {"operation": operation, **kwargs}
        if self.token:
            payload["token"] = self.token
        return self.client._request("acp", **payload)
    def start(self, goal: str, **kwargs):
        placement = kwargs.get("runtime_requirements", kwargs.get("runtimeRequirements"))
        if placement is not None and not isinstance(placement, dict):
            raise SamClientError("sam_runtime_requirements_invalid")
        payload = {"objective": goal,
            "source_client": "agentsam-sdk-python", "surface": kwargs.get("surface", "sdk"),
            "metadata": {"requested_operations": kwargs.get("operations", []),
                "requested_deliverables": kwargs.get("deliverables"),
                "context": kwargs.get("context", {})}}
        if placement is not None:
            payload["runtime_requirements"] = placement
        return self._call("start", input=payload)
    def get(self, id: str): return self._call("get", id=id)
    def events(self, id: str, after: int = -1, limit: int = 200):
        return self._call("events", id=id, options={"after": int(after), "limit": int(limit)})
    def tree(self, id: str): return self._call("tree", id=id)
    def spawn(self, id: str, input: dict): return self._call("spawn", id=id, input=input)
    def cancel(self, id: str): return self._call("cancel", id=id)
    def timeout(self, id: str, input: dict): return self._call("timeout", id=id, input=input)
    def receipt(self, id: str): return self._call("receipt", id=id)
    def request_approval(self, input: dict): return self._call("requestApproval", input=input)
    def approvals(self, options: dict | None = None): return self._call("approvals", options=options or {})
    def get_approval(self, id: str): return self._call("getApproval", id=id)
    def decide_approval(self, id: str, input: dict): return self._call("decideApproval", id=id, input=input)

class RunHandle:
    def __init__(self, cp: _ControlPlane, row: dict):
        self.id=row.get("id") or row.get("run_id")
        if not self.id:raise SamClientError("sam_acp_run_missing_id")
        self.status=row.get("status","unknown")
        self._control=cp
    def get(self):return self._control.get(self.id)
    def events(self, *, after: int = -1, limit: int = 200):
        return self._control.events(self.id,after,limit)
    def wait(self, *, attempts: int = 1501, interval: float = 5.0):
        for index in range(attempts):
            state=self.get()
            if state.get("status") in ("completed","failed","cancelled","timed_out","partial"):
                receipt = None
                if callable(getattr(self._control, "receipt", None)):
                    try:
                        receipt = self._control.receipt(self.id)
                    except SamClientError:
                        receipt = None
                deliverables = []
                if isinstance(receipt, dict):
                    deliverables = receipt.get("deliverables") or receipt.get("artifacts") or []
                return {"id":self.id,"status":state["status"],"run":state,
                        "receipt":receipt,"deliverables":deliverables}
            if index+1<attempts:time.sleep(interval)
        raise SamClientError("sam_run_wait_timeout")

class AsyncRunHandle:
    def __init__(self, sync: RunHandle):
        self.id=sync.id
        self.status=sync.status
        self._sync=sync
    async def get(self):return await asyncio.to_thread(self._sync.get)
    async def events(self, **kwargs):return await asyncio.to_thread(self._sync.events,**kwargs)
    async def wait(self, **kwargs):return await asyncio.to_thread(self._sync.wait,**kwargs)

class AgentSamClient:
    """Python client for local native work and authenticated AgentSam host execution."""
    def __init__(
        self, *, cwd: str | Path = ".", node: str | None = None,
        bridge: str | None = None, bridge_timeout_seconds: float | None = None,
        control_plane_url: str | None = None,
        control_plane_token: str | None = None,
        workspace_root: str | Path | None = None,
        receipt_dir: str | Path | None = None,
        authorize_operation=None, d1_adapter=None,
        procedure_invoker=None, cad_job_invoker=None,
        env: Mapping[str, str] | None = None,
    ):
        self.cwd = str(Path(cwd).expanduser().resolve())
        self.env = {**os.environ, **dict(env or {})}
        # Node is resolved lazily. Native operations remain usable in a clean
        # pip-only install; only bridge-only operations require Node.
        self._node_explicit = node
        self._bridge_explicit = bridge
        # Only bridge-backed operations use this deadline. Python-native work
        # does not depend on Node or the presence of this bridge.
        setting = (env or os.environ).get("AGENTSAM_BRIDGE_TIMEOUT_SECONDS", "7260")
        try:
            timeout = float(bridge_timeout_seconds if bridge_timeout_seconds is not None else setting)
        except (TypeError, ValueError) as exc:
            raise SamClientError("sam_bridge_timeout_invalid") from exc
        if not math.isfinite(timeout) or not 1 <= timeout <= 7260:
            raise SamClientError("sam_bridge_timeout_invalid")
        self.bridge_timeout_seconds = timeout
        self.native_runtime = NativeRuntime(
            workspace_root=workspace_root or self.cwd,
            receipt_dir=receipt_dir,
            authorize_operation=authorize_operation,
            d1_adapter=d1_adapter,
            env=env,
        )
        self.procedure_invoker = procedure_invoker
        self.procedures = ProcedureClient(procedure_invoker)
        self.assets = AssetProcedures(self.procedures)
        # CAD jobs are existing host SAM operations, not a local queue. The
        # client is always present; without a trusted host invoker it fails closed.
        self.cad_jobs = CadJobClient(cad_job_invoker)
        self.control_plane = (
            _ControlPlane(control_plane_url, control_plane_token or "")
            if control_plane_url
            else _NodeBridgeControlPlane(self, token=control_plane_token)
        )

    def _resolved_node(self) -> str:
        try:
            node = _binary(self._node_explicit)
            if not Path(node).is_file() and shutil.which(node) is None:
                raise SamClientError("sam_node_not_available")
            return node
        except SamClientError as exc:
            raise SamClientError(
                "sam_node_required",
                "Node.js is required for this operation because no native Python handler is installed.",
            ) from exc

    def _resolved_bridge(self) -> str:
        try:
            return str(_bridge_path(self._bridge_explicit, self.cwd))
        except SamClientError as exc:
            raise SamClientError(
                "sam_bridge_not_installed",
                "The JavaScript SAM bridge is not installed for this operation.",
            ) from exc

    def _request(self, method: str, *, timeout_seconds: float | None = None, **kwargs) -> Any:
        node = self._resolved_node()
        bridge = self._resolved_bridge()
        try:
            result = subprocess.run(
                [node, bridge], input=json.dumps({"method":method,**kwargs}),
                text=True, capture_output=True, cwd=self.cwd, env=self.env,
                timeout=timeout_seconds or self.bridge_timeout_seconds, check=False,
            )
        except FileNotFoundError as exc:
            raise SamClientError("sam_node_required", "Node.js is required for this operation.") from exc
        except subprocess.TimeoutExpired as exc:
            raise SamClientError("sam_bridge_timeout", "The JavaScript SAM bridge timed out.") from exc
        if not result.stdout.strip():
            detail = (result.stderr or "").strip()[:300]
            raise SamClientError("sam_bridge_invalid_response", detail or "The JavaScript SAM bridge returned no JSON.")
        return _decode(result.stdout.encode())

    @staticmethod
    def _native_descriptor(operation_id: str) -> dict:
        spec = NATIVE_OPERATION_SPECS[operation_id]
        return {
            "id": operation_id, "name": operation_id, "version": 1,
            "description": spec["description"], "domain": spec["module"],
            "kind": "capability", "status": "stable",
            "side_effects": spec["side_effects"], "deterministic": spec["deterministic"],
            "input_schema": spec["input_schema"], "runtime": "python",
            "native": True,
        }

    def _native_status(self, operation_id: str) -> dict:
        spec = NATIVE_OPERATION_SPECS[operation_id]
        is_d1 = operation_id in ("agentsam_d1_write", "agentsam_d1_delete")
        bound = not is_d1 or callable(getattr(self.native_runtime.d1_adapter, "execute_write", None))
        write = bool(spec["side_effects"])
        return {
            "schema": "sam.capability.readiness.v1", "id": operation_id,
            "declared": True, "registered": True, "bound": bound,
            "authorized": None, "available": bound, "verified": False, "ready": bound and not write,
            "readiness": "unavailable" if not bound else ("needs_approval" if write else "available"),
            "reason": "sam_d1_write_adapter_not_configured" if not bound else ("request_authorization_required" if write else None),
            "native": True,
        }

    def discover(self, **query):
        try:
            # Fetch the bridge's full bounded candidate set, then apply the
            # Python caller's limit after native+bridge merging.
            bridged = self._request("discover", query={**query, "limit": 1000})
            rows = list(bridged.get("operations", [])) if isinstance(bridged, dict) else []
        except SamClientError as exc:
            if exc.code not in ("sam_node_required", "sam_bridge_not_installed"):
                raise
            rows = []
        existing = {row.get("id") for row in rows if isinstance(row, dict)}
        native_rows = [
            self._native_descriptor(operation_id)
            for operation_id in NATIVE_OPERATION_SPECS
            if operation_id not in existing
        ]
        search = query.get("query")
        if isinstance(search, str) and search.strip():
            needle = search.casefold()
            native_rows = [row for row in native_rows if needle in (row["id"] + " " + row["description"]).casefold()]
        # Native operations must not disappear when optional JS packs grow.
        module = query.get("module")
        if isinstance(module, str) and module:
            native_rows = [row for row in native_rows if row["domain"] == module]
        rows = native_rows + rows
        limit = query.get("limit", 20)
        limit = max(0, min(1000, limit if isinstance(limit, int) and not isinstance(limit, bool) else 20))
        return {"ok": True, "count": min(limit, len(rows)), "total": len(rows),
                "truncated": len(rows) > limit, "operations": rows[:limit]}

    def describe(self, operation_id: str):
        if operation_id in NATIVE_OPERATION_SPECS:
            return self._native_descriptor(operation_id)
        return self._request("describe",id=operation_id)

    def status(self, operation_id: str):
        if operation_id in NATIVE_OPERATION_SPECS:
            return self._native_status(operation_id)
        return self._request("status",id=operation_id)

    def invoke(self, operation_id: str, input: dict | None = None, *, write: bool = False):
        if operation_id == "primetech.procedure.run":
            if not callable(self.procedure_invoker):
                raise SamClientError("sam_procedure_host_not_configured")
            result = self.procedure_invoker(input or {})
            if inspect.isawaitable(result):
                close = getattr(result, "close", None)
                if callable(close):
                    close()
                raise SamClientError("sam_async_procedure_invoker_requires_async_client")
            return result
        if operation_id in NATIVE_OPERATION_SPECS:
            try:
                return self.native_runtime.invoke(operation_id, input or {}, write=write)
            except NativeOperationError as exc:
                raise SamClientError(exc.code, str(exc)) from exc
        return self._request("invoke",id=operation_id,input=input or {})
    def decide(self, *, state: dict, questions: Mapping[str, Any] | list, **kwargs):
        return self._request("decide",input={"state":state,"questions":_normalize_questions(questions),**kwargs})
    def run(self, **kwargs):
        goal=kwargs.get("goal","")
        if not isinstance(goal,str) or not goal.strip(): raise SamClientError("sam_run_goal_required")
        result=self.control_plane.start(goal, **{k:v for k,v in kwargs.items() if k!="goal"})
        row=result.get("run",result)
        if not isinstance(row,dict) or not (row.get("id") or row.get("run_id")):raise SamClientError("sam_acp_run_missing_id")
        return RunHandle(self.control_plane,row)
    def get_run(self, run_id: str): return self.control_plane.get(run_id)
    def events(self, run_id: str, **kwargs): return self.control_plane.events(run_id,**kwargs)
    def account_context(self): return self._request("account_context", timeout_seconds=30)
    def models(self, *, discover_remote: bool = True, include_local: bool = True):
        return self._request("models", options={"discoverRemote": discover_remote, "includeLocal": include_local},
            timeout_seconds=90)
    def tree(self, run_id: str): return self.control_plane.tree(run_id)
    def spawn(self, run_id: str, **kwargs): return self.control_plane.spawn(run_id, kwargs)
    def cancel(self, run_id: str): return self.control_plane.cancel(run_id)
    def timeout(self, run_id: str, **kwargs): return self.control_plane.timeout(run_id, kwargs)
    def receipt(self, run_id: str): return self.control_plane.receipt(run_id)
    def request_approval(self, **kwargs): return self.control_plane.request_approval(kwargs)
    def approvals(self, **kwargs): return self.control_plane.approvals(kwargs)
    def get_approval(self, approval_id: str): return self.control_plane.get_approval(approval_id)
    def decide_approval(self, approval_id: str, **kwargs): return self.control_plane.decide_approval(approval_id, kwargs)
    def __enter__(self):return self
    def __exit__(self, *_):return False

class AsyncAgentSamClient(AgentSamClient):
    """Async subprocess transport to the same authorized local SAM entrypoint."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.cad_jobs = AsyncCadJobClient(self.cad_jobs)
    async def _request_async(self, method: str, *, timeout_seconds: float | None = None, **kwargs):
        node = self._resolved_node()
        bridge = self._resolved_bridge()
        try:
            proc = await asyncio.create_subprocess_exec(
                node, bridge, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, cwd=self.cwd, env=self.env,
            )
        except FileNotFoundError as exc:
            raise SamClientError("sam_node_required", "Node.js is required for this operation.") from exc
        try:
            out, err = await asyncio.wait_for(
                proc.communicate(json.dumps({"method":method,**kwargs}).encode()),
                timeout_seconds or self.bridge_timeout_seconds,
            )
        except asyncio.TimeoutError as exc:
            proc.kill()
            await proc.wait()
            raise SamClientError("sam_bridge_timeout", "The JavaScript SAM bridge timed out.") from exc
        if not out.strip():
            detail = err.decode("utf-8", errors="replace").strip()[:300]
            raise SamClientError("sam_bridge_invalid_response", detail or "The JavaScript SAM bridge returned no JSON.")
        return _decode(out)

    async def discover(self, **query):
        try:
            bridged = await self._request_async("discover", query={**query, "limit": 1000})
            rows = list(bridged.get("operations", [])) if isinstance(bridged, dict) else []
        except SamClientError as exc:
            if exc.code not in ("sam_node_required", "sam_bridge_not_installed"):
                raise
            rows = []
        existing = {row.get("id") for row in rows if isinstance(row, dict)}
        native_rows = [self._native_descriptor(operation_id)
                       for operation_id in NATIVE_OPERATION_SPECS if operation_id not in existing]
        search = query.get("query")
        if isinstance(search, str) and search.strip():
            needle = search.casefold()
            native_rows = [row for row in native_rows
                           if needle in (row["id"] + " " + row["description"]).casefold()]
        module = query.get("module")
        if isinstance(module, str) and module:
            native_rows = [row for row in native_rows if row["domain"] == module]
        rows = native_rows + rows
        limit = query.get("limit", 20)
        limit = max(0, min(1000, limit if isinstance(limit, int) and not isinstance(limit, bool) else 20))
        return {"ok": True, "count": min(limit, len(rows)), "total": len(rows),
                "truncated": len(rows) > limit, "operations": rows[:limit]}

    async def describe(self, operation_id: str):
        if operation_id in NATIVE_OPERATION_SPECS:
            return self._native_descriptor(operation_id)
        return await self._request_async("describe",id=operation_id)

    async def status(self, operation_id: str):
        if operation_id in NATIVE_OPERATION_SPECS:
            return self._native_status(operation_id)
        return await self._request_async("status",id=operation_id)

    async def invoke(self, operation_id: str, input: dict | None = None, *, write: bool = False):
        if operation_id == "primetech.procedure.run":
            if not callable(self.procedure_invoker):
                raise SamClientError("sam_procedure_host_not_configured")
            if inspect.iscoroutinefunction(self.procedure_invoker):
                return await self.procedure_invoker(input or {})
            result = await asyncio.to_thread(self.procedure_invoker, input or {})
            if inspect.isawaitable(result):
                return await result
            return result
        if operation_id in NATIVE_OPERATION_SPECS:
            return await asyncio.to_thread(self.native_runtime.invoke, operation_id, input or {}, write=write)
        return await self._request_async("invoke",id=operation_id,input=input or {})
    async def decide(self, *, state: dict, questions: Mapping[str, Any] | list, **kwargs):
        return await self._request_async("decide",input={"state":state,"questions":_normalize_questions(questions),**kwargs})
    async def account_context(self):
        return await self._request_async("account_context", timeout_seconds=30)
    async def models(self, *, discover_remote: bool = True, include_local: bool = True):
        return await self._request_async("models", options={"discoverRemote": discover_remote, "includeLocal": include_local},
            timeout_seconds=90)
    async def run(self, **kwargs):
        handle=await asyncio.to_thread(super().run,**kwargs)
        return AsyncRunHandle(handle)
    async def events(self, run_id: str, **kwargs):
        return await asyncio.to_thread(super().events,run_id,**kwargs)
    async def __aenter__(self):return self
    async def __aexit__(self,*_):return False
