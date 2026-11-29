"""Protocol-level optional Python MCP SDK acceptance."""
import asyncio
import contextlib
import io
import importlib.util
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

@unittest.skipUnless(importlib.util.find_spec("mcp"), "requires agentsam-sdk[mcp]")
class PythonMcpAcceptance(unittest.TestCase):
    def test_workspace_read_uses_sdk_and_rechecks_host_grant(self):
        from mcp import ClientSession
        from mcp.client.stdio import StdioServerParameters, stdio_client
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "sample.txt").write_text("native fixture")
            (root / "grant").write_text("allow")
            (root / ".env").write_text("protected fixture")
            manifest = {
                "schema_version": "agentsam.mcp.v1", "name": "fixture", "version": "1.0.0",
                "runtime": {"kind": "python"}, "transport": {"kind": "stdio"}, "auth": {"type": "local"},
                "scopes": [{"scope": "workspace:read"}],
                "tools": [{"name": "workspace.read", "required_scopes": ["workspace:read"],
                           "annotations": {"readOnlyHint": True}}],
            }
            (root / "manifest.json").write_text(json.dumps(manifest))
            script = root / "server.py"
            script.write_text(
                "from pathlib import Path\n"
                "from agentsam_sdk import AgentSamClient\n"
                "from agentsam_sdk.mcp import create_stdio_server, load_manifest, register_read_operation\n"
                "root=Path(__file__).parent\n"
                "client=AgentSamClient(cwd=root)\n"
                "def register(server, manifest):\n"
                "    register_read_operation(server,manifest,client,'workspace.read',authorize=lambda op,p:(root/'grant').read_text()=='allow')\n"
                "create_stdio_server(load_manifest(root/'manifest.json'),register=register).run(transport='stdio')\n"
            )
            async def verify():
                async with stdio_client(StdioServerParameters(command=sys.executable,args=[str(script)])) as (reader,writer):
                    async with ClientSession(reader,writer) as client:
                        await client.initialize()
                        self.assertEqual([t.name for t in (await client.list_tools()).tools],["workspace.read"])
                        ok=await client.call_tool("workspace.read",{"path":"sample.txt"})
                        self.assertFalse(ok.is_error)
                        self.assertIn("native fixture",str(ok.structured_content))
                        protected=await client.call_tool("workspace.read",{"path":".env"})
                        self.assertTrue(protected.is_error or not protected.structured_content.get("ok"))
                        (root/"grant").write_text("deny")
                        denied=await client.call_tool("workspace.read",{"path":"sample.txt"})
                        self.assertTrue(denied.is_error)
            asyncio.run(verify())


class PythonMcpCliTests(unittest.TestCase):
    def _manifest(self, directory, tools):
        manifest = {
            "schema_version": "agentsam.mcp.v1", "name": "fixture", "version": "1.0.0",
            "runtime": {"kind": "python"}, "transport": {"kind": "stdio"}, "auth": {"type": "local"},
            "scopes": [{"scope": "workspace:read"}], "tools": tools,
        }
        path = Path(directory) / "agentsam.mcp.json"
        path.write_text(json.dumps(manifest))
        return path

    def test_workspace_read_requires_explicit_opt_in(self):
        from agentsam_sdk.mcp.__main__ import main
        with TemporaryDirectory() as directory:
            manifest = self._manifest(directory, [{"name": "workspace.read", "required_scopes": ["workspace:read"]}])
            errors = io.StringIO()
            with contextlib.redirect_stderr(errors):
                self.assertEqual(main(["--manifest", str(manifest)]), 2)
            self.assertIn("--allow-workspace-read", errors.getvalue())

    def test_non_read_workspace_operations_are_rejected(self):
        from agentsam_sdk.mcp.__main__ import main
        with TemporaryDirectory() as directory:
            manifest = self._manifest(directory, [{"name": "workspace.write", "required_scopes": ["workspace:write"]}])
            errors = io.StringIO()
            with contextlib.redirect_stderr(errors):
                self.assertEqual(main(["--manifest", str(manifest), "--allow-workspace-read"]), 2)
            self.assertIn("not_read_only", errors.getvalue())

    def test_explicit_read_opt_in_is_passed_to_the_trusted_registration(self):
        from agentsam_sdk.mcp import __main__ as entry
        from unittest import mock
        with TemporaryDirectory() as directory:
            manifest = self._manifest(directory, [{"name": "workspace.read", "required_scopes": ["workspace:read"]}])
            observed = {}

            class FakeServer:
                def run(self, transport):
                    observed["transport"] = transport

            def fake_create(value, register=None):
                if register:
                    register(object(), value)
                return FakeServer()

            def fake_register(_server, _manifest, _client, operation, *, authorize):
                observed["operation"] = operation
                observed["authorized"] = authorize(operation, {"path": "sample.txt"})

            with mock.patch.object(entry, "create_stdio_server", side_effect=fake_create),                  mock.patch.object(entry, "register_read_operation", side_effect=fake_register):
                self.assertEqual(entry.main(["--manifest", str(manifest), "--allow-workspace-read"]), 0)
            self.assertEqual(observed, {"transport": "stdio", "operation": "workspace.read", "authorized": True})
