"""Python agentsamd PTY daemon: canonical session surface, real shell.

The cross-language proof (Go/Rust/Python through the Worker
terminal_sessions spine) is test/conformance/pty-spine.test.mjs; this
covers the Python implementation on its own.
"""
import json
import os
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from agentsam_sdk.runtime.pty_daemon import TokenStore, serve, verify_control_plane
from http.server import BaseHTTPRequestHandler, HTTPServer


def call(base, method, path, token=None, body=None):
    request = urllib.request.Request(base + path, method=method)
    if token:
        request.add_header("X-Agentsamd-Token", token)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, data=data, timeout=10) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read())


class ControlPlaneVerifyTest(unittest.TestCase):
    def test_exact_attestation(self):
        for status, body, state in [
            (200, {"ok":True,"verified":True,"connectionId":"conn_test"}, "valid"),
            (200, {"ok":True,"verified":True,"connectionId":"conn_other"}, "unverified"),
            (200, {"ok":True}, "unverified"),
            (401, {}, "rejected"),
            (302, {}, "unverified"),
        ]:
            with self.subTest(status=status, body=body), tempfile.TemporaryDirectory() as tmp:
                seen=[]
                class Handler(BaseHTTPRequestHandler):
                    def do_POST(self):
                        seen.append((self.path,self.headers.get("Authorization"),json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                        self.send_response(status)
                        self.end_headers()
                        self.wfile.write(json.dumps(body).encode())
                    def log_message(self,*args):
                        pass
                with HTTPServer(("127.0.0.1",0),Handler) as server:
                    thread=threading.Thread(target=server.handle_request)
                    thread.start()
                    path=Path(tmp)
                    (path/"machine.json").write_text(json.dumps({"server":f"http://127.0.0.1:{server.server_port}","connectionId":"conn_test","credential":"fixture-token"}))
                    actual=verify_control_plane(path)
                    thread.join(3)
                self.assertEqual(seen,[("/api/machines/report","Bearer fixture-token",{"verify":True})])
                self.assertEqual(actual["state"],state)
                self.assertEqual(actual["ok"],state=="valid")
                self.assertEqual(actual["http_status"],status)


@unittest.skipUnless(os.name == "posix", "PTY sessions are Unix-only")
class PtyDaemonTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.tokens = TokenStore.load_or_create(Path(self.home) / "agentsamd.token")
        self.server = serve("127.0.0.1:0", tokens=self.tokens)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.token = self.tokens.current()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_health_and_capabilities_are_truthful(self):
        status, health = call(self.base, "GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["language"], "python")
        status, body = call(self.base, "GET", "/v1/capabilities")
        caps = body["capabilities"]
        self.assertTrue(caps["pty.sessions"])
        self.assertTrue(caps["pty.io"])
        self.assertTrue(caps["filesystem"])
        self.assertTrue(caps["process"])
        self.assertIn("engines", caps)
        self.assertEqual(caps["git"], bool(__import__("shutil").which("git")))
        self.assertEqual(caps["docker"], caps["engines"]["engines"]["docker"]["running"])

    def test_auth_required(self):
        status, body = call(self.base, "POST", "/v1/pty/sessions", body={})
        self.assertEqual(status, 401)
        self.assertEqual(body["error"], "auth_required")

    def test_native_http_contract(self):
        file = str(Path(self.home)/"test.txt")
        route = "/v1/fs/"
        self.assertEqual(call(self.base,"GET",route+"capabilities")[0],401)
        status,cap=call(self.base,"GET",route+"capabilities",self.token)
        self.assertEqual(status,200)
        self.assertIn("patch", cap["operations"])
        status,created=call(self.base,"POST",route+"create",self.token,{"path":file,"content":"hello"})
        self.assertEqual(status,201)
        self.assertEqual(call(self.base,"PUT",route+"write",self.token,{"path":file,"content":"bad"})[0],409)
        self.assertEqual(call(self.base,"PATCH",route+"patch",self.token,{"path":file,"old_text":"hello","new_text":"world","expected_sha256":"stale"})[0],409)
        status,patched=call(self.base,"PATCH",route+"patch",self.token,{"path":file,"old_text":"hello","new_text":"world","expected_sha256":created["sha256"]})
        self.assertEqual(status,200)
        self.assertEqual(Path(file).read_text(),"world")
        self.assertNotEqual(patched["sha256"],created["sha256"])
        self.assertEqual(call(self.base,"POST","/v1/proc",self.token,{"pid":os.getpid()})[0],400)
        status,procs=call(self.base,"GET","/v1/proc?limit=1",self.token)
        self.assertEqual(status,200)
        self.assertEqual(procs["count"],1)
        status,verified=call(self.base,"POST","/v1/runtime/invoke",self.token,{"operation":"runtime.verify","input":{"skip_connectivity":True}})
        self.assertEqual(status,200)
        self.assertTrue(verified["result"]["ready_local"])
        report = verified["result"]
        self.assertFalse(report["connectivity"]["ok"])
        self.assertEqual(report["connectivity"]["state"], "skipped")
        self.assertEqual(report["execution"]["exit_code"], 0)
        self.assertEqual(report["execution"]["challenge_bytes"], 16)
        self.assertGreaterEqual(report["execution"]["duration_ms"], 0)
        self.assertGreater(report["execution"]["observed_at_unix_ms"], 0)
        self.assertEqual(call(self.base,"GET","/v1/imessage/config")[0],401)
        self.assertEqual(call(self.base,"PUT","/v1/imessage/config",self.token,{"allowed_handles":["fixture@example.com"]})[0],200)
        self.assertEqual(call(self.base,"GET","/v1/imessage/config",self.token)[1]["allowed_handles"],["fixture@example.com"])

    def test_session_lifecycle(self):
        status, body = call(
            self.base, "POST", "/v1/pty/sessions", self.token,
            {"cwd": self.home, "cols": 100, "rows": 30, "command": "/bin/false"},
        )
        self.assertEqual(status, 201, body)
        session = body["session"]
        self.assertRegex(session["id"], r"^pty_[0-9a-f]{32}$")
        self.assertEqual(session["state"], "running")
        self.assertEqual(session["cwd"], os.path.abspath(self.home))
        self.assertEqual((session["cols"], session["rows"]), (100, 30))
        self.assertNotIn("exit_code", session)
        sid = session["id"]

        status, body = call(self.base, "POST", f"/v1/pty/sessions/{sid}/resize", self.token, {"cols": 120, "rows": 40})
        self.assertEqual((status, body["cols"], body["rows"]), (200, 120, 40))

        status, _ = call(
            self.base, "POST", f"/v1/pty/sessions/{sid}/input", self.token,
            {"data": "printf py-pty-ok", "enter": True},
        )
        self.assertEqual(status, 200)
        output = ""
        deadline = time.time() + 10
        while time.time() < deadline and "py-pty-ok" not in output:
            _, body = call(self.base, "GET", f"/v1/pty/sessions/{sid}/output?offset=0", self.token)
            output = body["data"]
            time.sleep(0.05)
        self.assertIn("py-pty-ok", output)
        self.assertEqual(body["session_id"], sid)
        self.assertGreater(body["next_offset"], 0)

        status, body = call(self.base, "DELETE", f"/v1/pty/sessions/{sid}", self.token)
        self.assertEqual(status, 200)
        self.assertTrue(body["closed"])
        status, body = call(self.base, "GET", f"/v1/pty/sessions/{sid}", self.token)
        self.assertEqual(status, 404)
        self.assertEqual(body["error"], "pty_session_not_found")

    def test_bad_cwd_rejected(self):
        status, body = call(
            self.base, "POST", "/v1/pty/sessions", self.token,
            {"cwd": os.path.join(self.home, "nope")},
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"], "terminal_cwd_unavailable")

    def test_exec(self):
        status, body = call(
            self.base, "POST", "/v1/exec", self.token,
            {"command": "sh", "args": ["-c", "printf exec-ok"]},
        )
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["stdout"], "exec-ok")


if __name__ == "__main__":
    unittest.main()


class ParityTests(unittest.TestCase):
    def _state(self):
        import tempfile
        from pathlib import Path
        from agentsam_sdk.runtime.pty_daemon import DaemonState, TokenStore
        return DaemonState(TokenStore(Path(tempfile.mkdtemp()) / "t.token"))

    def test_filesystem_round_trip(self):
        import tempfile, os
        state = self._state()
        with tempfile.TemporaryDirectory() as tmp:
            target = os.path.join(tmp, "a.txt")
            state.invoke("filesystem.create", {"path": target, "content": "hello"})
            self.assertEqual(state.invoke("filesystem.read", {"path": target})["content"], "hello")
            digest = state.invoke("filesystem.hash", {"path":target})["sha256"]
            state.invoke("filesystem.patch", {"path": target, "old_text": "hello", "new_text": "world", "expected_sha256":digest})
            self.assertEqual(state.invoke("filesystem.read", {"path": target})["content"], "world")
            self.assertEqual(len(state.invoke("filesystem.hash", {"path": target})["sha256"]), 64)
            self.assertEqual(len(state.invoke("filesystem.list", {"path": tmp})["entries"]), 1)
            moved = os.path.join(tmp, "b.txt")
            state.invoke("filesystem.rename", {"path": target, "new_path": moved})
            state.invoke("filesystem.remove", {"path": moved})
            self.assertFalse(os.path.exists(moved))

    def test_process_supervision_and_list(self):
        import sys, time
        state = self._state()
        spawned = state.invoke("process.spawn", {"command": [sys.executable, "-c", "import time; time.sleep(30)"]})
        self.assertEqual(spawned["state"], "running")
        self.assertGreater(state.invoke("process.list", {})["count"], 0)
        stopped = state.invoke("process.stop", {"id": spawned["id"]})
        self.assertEqual(stopped["state"], "exited")

    def test_capabilities_reflect_probed_reality(self):
        caps = self._state().capabilities()
        for flag in ("filesystem", "process", "process.control", "hash", "inspect"):
            self.assertTrue(caps[flag], flag)
        self.assertIn("engines", caps)
        self.assertIn("python_native", caps["engines"]["available"])
        self.assertIn("imessage_state", caps)
        if caps["imessage_state"]["available"] is False:
            self.assertTrue(caps["imessage_state"].get("reason") or caps["imessage_state"].get("platform"))

    def test_hash_and_inspect(self):
        state = self._state()
        self.assertEqual(len(state.invoke("hash.sha256", {"text": "x"})["hash"]), 64)
        self.assertIn("platform", state.invoke("runtime.inspect", {}))
