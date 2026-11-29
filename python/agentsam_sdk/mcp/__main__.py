"""Run a declared, local Python MCP server through the AgentSam CLI."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

from ..client import AgentSamClient
from .server import create_stdio_server, load_manifest, register_read_operation

READ_OPERATIONS = {"workspace.read", "workspace.stat", "workspace.list"}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="agentsam py mcp",
        description="Run a declared local Python MCP server over stdio.",
    )
    parser.add_argument("--manifest", default="agentsam.mcp.json", help="Python/stdio/local agentsam.mcp.json")
    parser.add_argument("--cwd", default=None, help="workspace root (defaults to the manifest directory)")
    parser.add_argument(
        "--allow-workspace-read",
        action="store_true",
        help="explicitly authorize the declared read-only workspace tools for this server process",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    manifest_path = Path(args.manifest).expanduser().resolve()
    if not manifest_path.is_file():
        parser.error(f"MCP manifest not found: {manifest_path}")
    try:
        manifest = load_manifest(manifest_path)
        declared = {str(tool.get("name", "")) for tool in manifest.get("tools", [])}
        workspace_operations = declared.intersection(READ_OPERATIONS)
        unsupported_workspace = {
            name for name in declared if name.startswith("workspace.") and name not in READ_OPERATIONS
        }
        if unsupported_workspace:
            raise ValueError("mcp_python_workspace_operation_not_read_only:" + ",".join(sorted(unsupported_workspace)))
        if workspace_operations and not args.allow_workspace_read:
            raise PermissionError("mcp_workspace_read_requires_explicit_flag: use --allow-workspace-read")

        workspace_root = Path(args.cwd).expanduser().resolve() if args.cwd else manifest_path.parent
        client = AgentSamClient(cwd=workspace_root)

        def register(server, declared_manifest):
            for operation_id in sorted(workspace_operations):
                register_read_operation(
                    server,
                    declared_manifest,
                    client,
                    operation_id,
                    authorize=lambda _operation, _params: args.allow_workspace_read is True,
                )

        create_stdio_server(manifest, register=register).run(transport="stdio")
        return 0
    except (OSError, RuntimeError, ValueError, PermissionError) as exc:
        print(f"AgentSam Python MCP: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
