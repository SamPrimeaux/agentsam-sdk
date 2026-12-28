"""Read-only Python installation diagnostics; no false native-engine readiness claims."""
from __future__ import annotations

import importlib.util
import platform
import sys
from pathlib import Path

from .terminal_art import version_string


def inspect_installation(*, verify_cad: bool = False) -> dict:
    """Report core readiness separately from optional host integrations."""
    from .cad.occt import discover_occt, probe_occt
    occt = discover_occt()
    checks = [
        {"name": "Python SDK", "state": "ready", "detail": f"{version_string()} · Python {sys.version_info.major}.{sys.version_info.minor}"},
        {"name": "Default terminal UI", "state": "ready" if importlib.util.find_spec("rich") else "optional",
         "detail": "Rich installed" if importlib.util.find_spec("rich") else "Rich not installed; run 'pip install --upgrade agentsam-sdk' for the terminal UI"},
        *(
            {"name": label, "state": "ready" if importlib.util.find_spec(module) else "unavailable",
             "detail": f"{module} installed" if importlib.util.find_spec(module)
             else f"{module} missing; run 'pip install --upgrade --force-reinstall agentsam-sdk'"}
            for label, module in (("MCP server", "mcp"), ("OpenCV media", "cv2"))
        ),
        {"name": "Local Python operations", "state": "ready", "detail": "Workspace, repository and bounded process execution"},
        {"name": "Node bridge", "state": "optional", "detail": "Only needed for bridge-only operations"},
        {"name": "Procedure host", "state": "optional", "detail": "Required for client.assets.inventory()"},
    ]
    if verify_cad:
        evidence = probe_occt(occt)
        checks.append({
            "name": "Native OCCT", "state": "verified" if evidence.get("ready") else "unavailable",
            "detail": evidence.get("binary") or evidence.get("detail") or evidence.get("error") or "No verified native engine",
            "evidence": evidence,
        })
    else:
        checks.append({
            "name": "Native OCCT", "state": "discovered" if occt else "optional",
            "detail": occt or "Not installed; run 'agentsam-py doctor --verify-cad' for an actual kernel proof",
        })
    # Core readiness: Python SDK + local operations. Rich/TUI is optional.
    by_name = {row["name"]: row["state"] for row in checks}
    ready = by_name["Python SDK"] == "ready" and by_name["Local Python operations"] == "ready"
    if verify_cad:
        ready = ready and bool(checks[-1].get("evidence", {}).get("ready"))
    return {
        "schema": "agentsam.installation.diagnostic.v1", "ok": ready,
        "platform": platform.platform(), "executable": sys.executable,
        "cwd": str(Path.cwd()), "checks": checks,
        "note": "Discovered is not verified. Native CAD readiness requires a real geometry operation.",
    }
