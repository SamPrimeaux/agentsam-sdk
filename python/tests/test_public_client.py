import asyncio
import os
import json
import tempfile
from pathlib import Path
import unittest
from agentsam_sdk import AgentSamClient, AsyncAgentSamClient, Choose, SamClientError

ROOT=Path(__file__).resolve().parents[2]

class PublicClientContractTests(unittest.TestCase):
    def setUp(self):
        # Bridge-backed discovery still uses the real SDK checkout, but native
        # operation receipts are test state, not release source.
        receipt_dir = tempfile.TemporaryDirectory(prefix="agentsam-public-client-")
        self.addCleanup(receipt_dir.cleanup)
        self.receipt_dir = Path(receipt_dir.name)
        self.sam=AgentSamClient(cwd=ROOT, receipt_dir=self.receipt_dir)
    def test_sync_artifact_and_status(self):
        self.assertTrue(self.sam.status('artifact.render')['bound'])
        result=self.sam.invoke('artifact.render', {'title':'Python delivered','summary':'Real HTML and Markdown'})
        self.assertTrue(result['ok'])
        self.assertIn('<!doctype html>',result['data']['files']['report.html'])
        self.assertIn('# Python delivered',result['data']['files']['report.md'])
    def test_extended_js_bridge_and_native_discovery(self):
        operations = self.sam.discover(limit=100)
        ids = {row["id"] for row in operations["operations"]}
        self.assertIn("workspace.read", ids)
        self.assertIn("arch.capabilities.status", ids)
        self.assertIn("robotics.motion.validate", ids)
        self.assertNotIn("cad.blender.inspect", ids)
        self.assertNotIn("planning.astar", ids)
        self.assertEqual(operations["total"], len(ids))
        result = self.sam.invoke("arch.capabilities.status", {})
        self.assertTrue(result["ok"])
        self.assertEqual(result["schema"], "agentsam.result.v1")

    def test_decide_from_facts(self):
        result=self.sam.decide(state={'facts':{'choose.intent':'inspect'}},
            questions={'intent':Choose(['inspect','publish'])})
        self.assertEqual(result['answers']['intent']['value'],'inspect')
    def test_dangerous_operations_fail_closed(self):
        discovered=self.sam.discover()
        self.assertTrue(any(x['id']=='terminal.exec' for x in discovered['operations']))
        self.assertEqual(self.sam.status('terminal.exec')['readiness'],'needs_approval')
        for op in ('terminal.exec','agentsam_d1_write'):
            result = self.sam.invoke(op, {})
            self.assertFalse(result['ok'])
            self.assertIn(result['error']['code'], ('sam_write_flag_required', 'sam_d1_write_adapter_not_configured'))
            receipt_id = result['receipt']['id'].removeprefix('samr_')
            receipt_path = self.receipt_dir / f"receipt-{op}-{receipt_id}.json"
            self.assertTrue(receipt_path.is_file(), 'denied operations must still emit a receipt')
            receipt = json.loads(receipt_path.read_text(encoding='utf-8'))
            self.assertFalse(receipt['ok'])
            self.assertEqual(receipt['execution']['approval']['decision'], 'denied')
        with self.assertRaises(SamClientError):
            self.sam.invoke('cms.page.publish', {})
        with self.assertRaises(SamClientError):
            self.sam.invoke('repository.inspect', {'root':'/tmp'})
        offline = AgentSamClient(cwd=ROOT, receipt_dir=self.receipt_dir, control_plane_url='http://127.0.0.1:1', control_plane_token='fixture')
        with self.assertRaises(SamClientError):
            offline.run(goal='Invent unfinished operations')
    def test_async_operations(self):
        async def flow():
            async with AsyncAgentSamClient(cwd=ROOT, receipt_dir=self.receipt_dir) as sam:
                value=await sam.invoke('artifact.render',{'title':'Async','summary':'Portable'})
                self.assertTrue(value['ok'])
                status=await sam.status('artifact.render')
                self.assertEqual(status['readiness'],'available')
                offline = AsyncAgentSamClient(cwd=ROOT, receipt_dir=self.receipt_dir, control_plane_url='http://127.0.0.1:1',
                    control_plane_token='fixture')
                with self.assertRaises(SamClientError):
                    await offline.run(goal='unsupported')
        asyncio.run(flow())

if __name__=='__main__':
    unittest.main()

class ACPContractTests(unittest.TestCase):
    def test_python_run_reuses_existing_authority(self):
        from http.server import HTTPServer, BaseHTTPRequestHandler
        from threading import Thread
        import json
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_POST(self):
                request=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                assert self.path == '/v1/runs'
                assert request['objective'] == 'Check readiness'
                assert self.headers.get('Authorization')=='Bearer fixture-authorized'
                data={'id':'run-persisted','status':'queued'}
                self.send_response(200);self.end_headers();self.wfile.write(json.dumps(data).encode())
            def do_GET(self):
                assert self.path.startswith('/v1/runs/run-persisted')
                data=({'id':'run-persisted','status':'completed'} if '/events' not in self.path else
                    [{'seq':1,'eventType':'validated'}])
                self.send_response(200);self.end_headers();self.wfile.write(json.dumps(data).encode())
        server=HTTPServer(('127.0.0.1',0),Handler)
        thread=Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            sam=AgentSamClient(cwd=ROOT,control_plane_url=f'http://127.0.0.1:{server.server_port}',
                control_plane_token='fixture-authorized')
            run=sam.run(goal='Check readiness',operations=['repository.inspect'])
            self.assertEqual(run.id,'run-persisted')
            self.assertEqual(run.wait(attempts=1)['status'],'completed')
            self.assertEqual(run.events()[0]['eventType'],'validated')
            async def flow():
                asam=AsyncAgentSamClient(cwd=ROOT,control_plane_url=f'http://127.0.0.1:{server.server_port}',
                    control_plane_token='fixture-authorized')
                handle=await asam.run(goal='Check readiness')
                self.assertEqual((await handle.wait(attempts=1))['status'],'completed')
            asyncio.run(flow())
        finally:
            server.shutdown();server.server_close();thread.join()


class DefaultHostControlPlaneTests(unittest.TestCase):
    def test_python_client_uses_authenticated_node_host_bridge_by_default(self):
        sam = AgentSamClient(cwd=ROOT)
        calls = []

        def bridge(method, **kwargs):
            calls.append((method, kwargs))
            operation = kwargs.get("operation")
            if operation == "start":
                return {"run": {"id": "run-bridge", "status": "queued"}}
            if operation == "get":
                return {"id": "run-bridge", "status": "completed"}
            if operation == "receipt":
                return {"deliverables": [{"id": "artifact-bridge"}]}
            raise AssertionError(operation)

        sam._request = bridge
        placement = {"runtime_id": "runtime_explicit", "provider": "custom", "capabilities": ["exec"]}
        handle = sam.run(goal="Use the authenticated AgentSam host", operations=["workspace.read"],
                         runtime_requirements=placement)
        self.assertEqual(handle.id, "run-bridge")
        result = handle.wait(attempts=1, interval=0)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["deliverables"], [{"id": "artifact-bridge"}])
        self.assertEqual([entry[1]["operation"] for entry in calls], ["start", "get", "receipt"])
        self.assertEqual(calls[0][1]["input"]["source_client"], "agentsam-sdk-python")
        self.assertEqual(calls[0][1]["input"]["runtime_requirements"], placement)
        with self.assertRaises(SamClientError):
            sam.run(goal="Invalid runtime", runtime_requirements=[])
        self.assertEqual(len(calls), 3)

    def test_public_control_plane_methods_use_the_same_host_bridge(self):
        sam = AgentSamClient(cwd=ROOT)
        calls = []
        sam._request = lambda method, **kwargs: calls.append((method, kwargs)) or {"ok": True}
        sam.get_run("run-1")
        sam.tree("run-1")
        sam.cancel("run-1")
        sam.request_approval(capability="workspace.read")
        self.assertEqual([item[1]["operation"] for item in calls], ["get", "tree", "cancel", "requestApproval"])


class SharedAccountAndModelInventoryTests(unittest.TestCase):
    def test_account_context_and_model_inventory_use_the_same_node_host_bridge(self):
        sam = AgentSamClient(cwd=ROOT)
        calls = []

        def bridge(method, **kwargs):
            calls.append((method, kwargs))
            return {"method": method, **kwargs}

        sam._request = bridge
        context = sam.account_context()
        models = sam.models(discover_remote=False, include_local=False)
        self.assertEqual(context["method"], "account_context")
        self.assertEqual(models["method"], "models")
        self.assertEqual(models["options"], {"discoverRemote": False, "includeLocal": False})
        self.assertEqual([item[0] for item in calls], ["account_context", "models"])
        self.assertEqual(calls[0][1]["timeout_seconds"], 30)
        self.assertEqual(calls[1][1]["timeout_seconds"], 90)

    def test_async_client_exposes_the_same_account_and_model_inventory(self):
        async def scenario():
            sam = AsyncAgentSamClient(cwd=ROOT)
            calls = []

            async def bridge(method, **kwargs):
                calls.append((method, kwargs))
                return {"method": method, **kwargs}

            sam._request_async = bridge
            context = await sam.account_context()
            models = await sam.models(discover_remote=False, include_local=False)
            self.assertEqual(context["method"], "account_context")
            self.assertEqual(models["options"], {"discoverRemote": False, "includeLocal": False})
            self.assertEqual([item[0] for item in calls], ["account_context", "models"])
        asyncio.run(scenario())
