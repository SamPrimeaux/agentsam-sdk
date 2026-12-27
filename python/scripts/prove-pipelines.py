#!/usr/bin/env python3
"""Run the Python SDK's local pipelines for real against an installed agentsam-sdk.

Usage: <venv>/bin/python -I prove-pipelines.py [--keep]
Everything happens inside a temporary directory. No account, database or network is touched
(the PTY daemon listens on 127.0.0.1 only). --keep leaves the artifacts for you to open.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request
from pathlib import Path

import agentsam_sdk
from agentsam_sdk import AgentSamClient, SamClientError

WORK = Path(tempfile.mkdtemp(prefix="agentsam-proof-")).resolve()
REPO = WORK / "repo"
RESULTS: list[tuple[str, str, str]] = []


class Skip(Exception):
    pass


def check(name):
    def wrap(fn):
        started = time.time()
        try:
            state, detail = "PASS", fn()
        except Skip as why:
            state, detail = "SKIP", str(why)
        except Exception as exc:  # report every pipeline, never stop at the first failure
            state, detail = "FAIL", f"{type(exc).__name__}: {exc}"
            if os.environ.get("AGENTSAM_PROOF_TRACE"):
                traceback.print_exc()
        RESULTS.append((state, name, detail))
        print(f"{state}  {name:<22} {detail}  ({time.time() - started:.1f}s)", flush=True)
        return fn
    return wrap


def need(condition, message):
    if not condition:
        raise AssertionError(message)


def module(*args):
    done = subprocess.run([sys.executable, "-I", "-m", *args], capture_output=True, text=True, timeout=120)
    need(done.returncode == 0, (done.stderr or done.stdout).strip()[-300:])
    return done.stdout


def git(*args):
    subprocess.run(["git", "-C", str(REPO), "-c", "user.name=proof", "-c", "user.email=proof@example.invalid",
                    "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)


(REPO / "src").mkdir(parents=True)
(REPO / "src" / "app.py").write_text("def add(a, b):\n    return a + b\n" * 40)
(REPO / "src" / "copy.py").write_bytes((REPO / "src" / "app.py").read_bytes())
(REPO / "README.md").write_text("# proof repo\n")
if shutil.which("git"):
    git("init", "-q")
    git("add", "-A")
    git("commit", "-qm", "proof fixture")

print(f"agentsam-sdk {agentsam_sdk.__version__} from {Path(agentsam_sdk.__file__).parent}\nsandbox {WORK}\n")


@check("repository.inventory")
def _():
    data = json.loads(module("agentsam_sdk.cli", "repository", "inventory", "--repo-root", str(REPO), "--format", "json"))
    need(data["ok"], data.get("error"))
    return f"totals={data['data']['totals']}"


@check("repository.scan-bloat")
def _():
    data = json.loads(module("agentsam_sdk.cli", "repository", "scan-bloat", "--root", str(REPO),
                             "--ext", ".py", "--json-envelope"))
    need(data.get("file_count") == 2, data)
    return f"{data['file_count']} files, {data['total_est_tokens']} est. tokens"


@check("repository.inspect")
def _():
    out = module("agentsam_sdk.cli", "repository", "inspect", "--repo-root", str(REPO), "--json", "--dupes")
    need("copy.py" in out and "duplicates" in out, "duplicate pair not reported")
    return "found the planted duplicate"


@check("repository.intelligence")
def _():
    target = WORK / "snapshot.json"
    module("agentsam_sdk.repository.intelligence", "--repo-root", str(REPO), "--json", "--out", str(target))
    need(target.stat().st_size > 0, "empty snapshot")
    return f"snapshot {target.stat().st_size} bytes"


@check("repository.recon")
def _():
    target = WORK / "packet.json"
    module("agentsam_sdk.repository.recon", "pack", "--repo-root", str(REPO),
           "--question", "where is add defined?", "--slice", "src/app.py:1-10", "--out", str(target))
    need(target.stat().st_size > 0, "empty packet")
    return f"task packet {target.stat().st_size} bytes"


@check("workspace read/write")
def _():
    client = AgentSamClient(cwd=REPO, authorize_operation=lambda request: True)
    client.invoke("workspace.write", {"path": "note.txt", "content": "hello"}, write=True)
    digest = client.invoke("workspace.stat", {"path": "note.txt"})["data"]["sha256"]
    client.invoke("workspace.patch", {"path": "note.txt", "expected_sha256": digest,
                                      "old_text": "hello", "new_text": "patched"}, write=True)
    need((REPO / "note.txt").read_text() == "patched", "patch did not land")
    need("patched" in json.dumps(client.invoke("workspace.read", {"path": "note.txt"})), "read mismatch")
    digest = client.invoke("workspace.stat", {"path": "note.txt"})["data"]["sha256"]
    client.invoke("workspace.remove", {"path": "note.txt", "expected_sha256": digest}, write=True)
    need(not (REPO / "note.txt").exists(), "remove did not land")
    return "write, stat, patch, read, remove"


@check("approval gate")
def _():
    try:
        result = AgentSamClient(cwd=REPO).invoke("workspace.write", {"path": "no.txt", "content": "x"}, write=True)
        need(not result.get("ok"), "write ran without a host approval")
    except SamClientError:
        pass
    need(not (REPO / "no.txt").exists(), "file was written without approval")
    return "write refused without a host approval callback"


@check("terminal.exec")
def _():
    client = AgentSamClient(cwd=REPO, authorize_operation=lambda request: True)
    result = client.invoke("terminal.exec", {"command": "git", "args": ["rev-list", "--count", "HEAD"], "cwd": str(REPO),
                                             "relative_cwd": ".", "timeout_ms": 20000,
                                             "max_output_bytes": 4096}, write=True)
    need(result["ok"], result)
    return "ran a pathless executable under time and output limits"


@check("git native")
def _():
    if not shutil.which("git"):
        raise Skip("git is not installed")
    from agentsam_sdk.runtime import git_native
    out = json.dumps(git_native.invoke("git.execute", {"cwd": str(REPO), "args": ["log", "--oneline"]}), default=str)
    need("proof fixture" in out, out[:300])
    return "git log through the runtime"


@check("hooks")
def _():
    from agentsam_sdk.hooks import HookDefinition, HookRuntime
    runtime = HookRuntime()
    runtime.register("pre_tool_use", HookDefinition(id="proof", priority=1, handler=lambda envelope: {
        "permission_decision": "allow", "modified_args": {**envelope.input["tool_args"], "hooked": True}}))
    result = asyncio.run(runtime.dispatch("pre_tool_use", {"tool_name": "read", "tool_args": {}}, {"session_id": "p"}))
    need(result["input"]["tool_args"] == {"hooked": True}, result)
    return "hook rewrote the tool arguments"


@check("PTY daemon")
def _():
    if os.name != "posix":
        raise Skip("PTY sessions are Unix-only")
    from agentsam_sdk.runtime.pty_daemon import TokenStore, serve
    tokens = TokenStore.load_or_create(WORK / "agentsamd.token")
    server = serve("127.0.0.1:0", tokens=tokens)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def call(method, path, body=None):
        request = urllib.request.Request(base + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                         headers={"X-Agentsamd-Token": tokens.current(), "Content-Type": "application/json"})
        with opener.open(request, timeout=10) as response:
            return json.loads(response.read())

    try:
        sid = call("POST", "/v1/pty/sessions", {"cwd": str(REPO), "cols": 100, "rows": 30})["session"]["id"]
        call("POST", f"/v1/pty/sessions/{sid}/input", {"data": "echo pty-$((40+2))", "enter": True})
        output, deadline = "", time.time() + 15
        while "pty-42" not in output and time.time() < deadline:
            output = call("GET", f"/v1/pty/sessions/{sid}/output?offset=0")["data"]
            time.sleep(0.1)
        call("DELETE", f"/v1/pty/sessions/{sid}")
        need("pty-42" in output, output[-300:])
    finally:
        server.shutdown()
        server.server_close()
    return "real shell session over HTTP: open, type, read, close"


@check("OpenCV video")
def _():
    import cv2
    import numpy
    from agentsam_sdk.media.opencv import inspect_video
    video = WORK / "clip.avi"
    writer = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"MJPG"), 10, (320, 240))
    need(writer.isOpened(), "cannot open a video writer")
    for index in range(30):
        writer.write(numpy.full((240, 320, 3), 0 if index < 15 else 255, numpy.uint8))
    writer.release()
    report = inspect_video(video, sample_count=6)
    text = json.dumps(report, default=str)
    need("320" in text and "visual_change_score" in text, text[:300])
    return f"30-frame clip, {video.stat().st_size} bytes, 320x240, sampled with change scores"


@check("MCP server")
def _():
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client
    manifest = WORK / "agentsam.mcp.json"
    manifest.write_text(json.dumps({
        "schema_version": "agentsam.mcp.v1", "name": "proof", "version": "1.0.0", "runtime": {"kind": "python"},
        "transport": {"kind": "stdio"}, "auth": {"type": "local"}, "scopes": [{"scope": "workspace:read"}],
        "tools": [{"name": "math.calculate"},
                  {"name": "workspace.read", "required_scopes": ["workspace:read"]}]}))
    params = StdioServerParameters(command=sys.executable, args=[
        "-I", "-m", "agentsam_sdk.mcp", "--manifest", str(manifest), "--cwd", str(REPO), "--allow-workspace-read"])

    async def run():
        async with stdio_client(params) as (reader, writer):
            async with ClientSession(reader, writer) as session:
                await session.initialize()
                names = sorted(tool.name for tool in (await session.list_tools()).tools)
                answer = await session.call_tool("math.calculate", {"left": 6, "operation": "multiply", "right": 7})
                read = await session.call_tool("workspace.read", {"path": "README.md"})
                need(not answer.is_error and "42" in str(answer.structured_content), answer)
                need(not read.is_error and "proof repo" in str(read.structured_content), read)
                return names

    return f"stdio handshake, tools {asyncio.run(asyncio.wait_for(run(), 60))} both called"


@check("CAD FreeCAD")
def _():
    from agentsam_sdk.cad import discover_freecad
    host = discover_freecad()
    if host is None:
        raise Skip("FreeCAD is not installed (not a pip package)")
    part = WORK / "plate.step"
    result = host.run({"schema_version": 1, "output": str(part), "format": "step", "operations": [
        {"op": "box", "name": "plate", "length": 20, "width": 30, "height": 10},
        {"op": "cylinder", "name": "hole", "radius": 4, "height": 10, "translate": [10, 15, 0]},
        {"op": "cut", "name": "drilled", "base": "plate", "tool": "hole"}]}, timeout=180)
    need(result.get("ok"), result.get("error"))
    expected = 20 * 30 * 10 - math.pi * 4**2 * 10
    volume = result["metrics"].get("volume", result["metrics"].get("volume_mm3"))
    need(volume is not None and abs(volume - expected) < 0.01, f"volume {volume} != {expected:.3f}")
    return f"drilled plate STEP, volume {volume:.3f} mm3 matches {expected:.3f}"


@check("CAD OCCT")
def _():
    from agentsam_sdk.cad import discover_occt, probe_occt
    binary = discover_occt()
    if not binary:
        raise Skip("native engine not installed; pip does not ship it (set AGENTSAM_OCCT_BIN)")
    proof = probe_occt(binary, timeout=60)
    need(proof.get("ready"), proof)
    return f"OCCT {proof.get('version', '')} exported and re-read a STEP solid"


for name, why in (("D1 audits and writes", "needs Wrangler and a real database"),
                  ("containers", "needs Docker or Apple Container"),
                  ("iMessage", "would use your real Messages app"),
                  ("hosted clients", "knowledge, CAD jobs, procedures and agent runs need an authorized host")):
    RESULTS.append(("SKIP", name, why))
    print(f"SKIP  {name:<22} {why}")

counts = {state: sum(row[0] == state for row in RESULTS) for state in ("PASS", "FAIL", "SKIP")}
print(f"\n{counts['PASS']} passed, {counts['FAIL']} failed, {counts['SKIP']} skipped")
if "--keep" in sys.argv:
    print(f"artifacts kept in {WORK}")
else:
    shutil.rmtree(WORK, ignore_errors=True)
sys.exit(1 if counts["FAIL"] else 0)
