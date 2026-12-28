#!/usr/bin/env python3
"""Shared, deliberately small Wrangler/D1/R2 helpers for the resource rebuild."""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))
from agentsam_sdk.data.d1_adapter import run_wrangler  # noqa: E402
# agentsam-sdk (Local Studio) worker: D1 + WEBSITE_ASSETS → agentsam-os-blueprint-content.
WRANGLER_CONFIG = ROOT / "apps/local-studio/backend/wrangler.jsonc"
R2_WRANGLER_CONFIG = WRANGLER_CONFIG
BACKUP_R2_BUCKET = "agentsam-os-blueprint-content"
# The project's own Wrangler config names the database.
DATABASE_NAME = re.search(r'"database_name"\s*:\s*"([^"]+)"', WRANGLER_CONFIG.read_text()).group(1)
ARTIFACT_DIR = Path.home() / ".cache/agentsam/resource-rebuild"


def platform_account_id() -> str:
    """The signed-in Cloudflare account; never a committed id."""
    configured = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    if configured:
        return configured
    accounts = _json_payload(wrangler(["whoami", "--json"]).stdout).get("accounts") or []
    if len(accounts) != 1:
        raise RuntimeError("Set CLOUDFLARE_ACCOUNT_ID: this login does not have exactly one account")
    return str(accounts[0]["id"])


def wrangler(args: list[str], *, timeout: int = 900, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = run_wrangler(args, cwd=ROOT, timeout=timeout)
    if check and result.returncode:
        detail = (result.stderr or result.stdout).strip()
        raise RuntimeError(f"Wrangler failed ({result.returncode}): {' '.join(args[:4])}\n{detail[-2400:]}")
    return result


def _json_payload(stdout: str) -> Any:
    raw = stdout.strip()
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        starts = [p for p in (raw.find("{"), raw.find("[")) if p >= 0]
        if not starts:
            raise RuntimeError("Wrangler did not return JSON output")
        return json.loads(raw[min(starts):])


def _rows(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, dict) and isinstance(item.get("results"), list):
                return item["results"]
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        if isinstance(payload.get("results"), list):
            return payload["results"]
        result = payload.get("result")
        if isinstance(result, list):
            for item in result:
                if isinstance(item, dict) and isinstance(item.get("results"), list):
                    return item["results"]
    raise RuntimeError("Unrecognized Wrangler D1 JSON response shape")


def d1_query(sql: str) -> list[dict[str, Any]]:
    command = [
        "d1", "execute", DATABASE_NAME, "--remote", "--json",
        "--command", sql, "--config", str(WRANGLER_CONFIG),
    ]
    return _rows(_json_payload(wrangler(command).stdout))


def d1_file(sql_path: Path) -> None:
    command = [
        "d1", "execute", DATABASE_NAME, "--remote", "--file", str(sql_path),
        "--yes", "--config", str(WRANGLER_CONFIG),
    ]
    wrangler(command, timeout=1800)


def d1_export(output: Path, tables: list[str]) -> None:
    command = [
        "d1", "export", DATABASE_NAME, "--remote", "--output", str(output),
        "--skip-confirmation", "--config", str(WRANGLER_CONFIG),
    ]
    for table in tables:
        command.extend(["--table", table])
    wrangler(command, timeout=1800)


def r2_put(bucket: str, key: str, source: Path, content_type: str = "application/octet-stream") -> None:
    command = [
        "r2", "object", "put", f"{bucket}/{key}", "--remote", "--file", str(source),
        "--content-type", content_type, "--config", str(R2_WRANGLER_CONFIG),
    ]
    wrangler(command, timeout=1800)


def r2_get(bucket: str, key: str, destination: Path, *, check: bool = True) -> subprocess.CompletedProcess[str]:
    destination.parent.mkdir(parents=True, exist_ok=True)
    command = [
        "r2", "object", "get", f"{bucket}/{key}", "--remote", "--file", str(destination),
        "--config", str(R2_WRANGLER_CONFIG),
    ]
    return wrangler(command, timeout=1800, check=check)


def sql_quote(value: Any) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def json_sql(value: Any) -> str:
    return sql_quote(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def ensure_artifact_dir() -> Path:
    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    return ARTIFACT_DIR
