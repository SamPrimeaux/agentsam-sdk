"""D1 adapter -- the only place this package shells out to wrangler.

Every other data/*.py module must go through D1Adapter, never call
subprocess/urllib against D1 directly (contract rule: "D1 access only via
an adapter"). Resolves database name / wrangler config from env or explicit
args -- never a hardcoded database id or account id (HARD LAW).

Credentials: the Wrangler OAuth session (`wrangler login`) is used first. A
CLOUDFLARE_API_TOKEN in the environment is used only when that session cannot
authenticate (CI, headless hosts), so a stale token never shadows a good login.

Env vars (all optional):

  AGENTSAM_D1_DB_NAME       D1 database name (else pass --db)
  AGENTSAM_WRANGLER_CONFIG  wrangler config path; else wrangler.jsonc, .json or
                            .toml in the repo root
  AGENTSAM_REPO_ROOT        repo root wrangler runs from, default cwd
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Optional


WRANGLER_CONFIG_NAMES = ("wrangler.jsonc", "wrangler.json", "wrangler.toml")
_AUTH_FAILURE = re.compile(
    r"authentication error|code:? 10000|invalid api token|not authenticated|not logged in|"
    r"wrangler login|necessary to set a CLOUDFLARE_API_TOKEN",
    re.IGNORECASE,
)


def wrangler_command(root: Path) -> list[str]:
    """Prefer an installed Wrangler (repo, then PATH) over resolving through npx."""
    local = root / "node_modules" / ".bin" / "wrangler"
    if local.is_file():
        return [str(local)]
    found = shutil.which("wrangler")
    return [found] if found else ["npx", "wrangler"]


def run_wrangler(args: list[str], *, cwd: Path, timeout: int) -> subprocess.CompletedProcess:
    """Run Wrangler on its OAuth session, falling back to an environment token.

    The retry happens only after an authentication failure, when nothing ran.
    """

    def run(env: dict[str, str]) -> subprocess.CompletedProcess:
        return subprocess.run(
            [*wrangler_command(cwd), *args],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=timeout,
            env=env,
        )

    env = os.environ.copy()
    if not env.get("CLOUDFLARE_API_TOKEN"):
        return run(env)
    proc = run({k: v for k, v in env.items() if k != "CLOUDFLARE_API_TOKEN"})
    if proc.returncode == 0 or not _AUTH_FAILURE.search(f"{proc.stdout}\n{proc.stderr}"):
        return proc
    return run(env)


class D1AdapterError(RuntimeError):
    def __init__(self, message: str):
        self.code = message.split(":", 1)[0].strip().replace(" ", "_")
        super().__init__(message)


@dataclass
class D1Adapter:
    db_name: str
    wrangler_config: Optional[str] = None
    repo_root: Optional[Path] = None
    remote: bool = True
    timeout_s: int = 120
    database_id: Optional[str] = None

    @classmethod
    def from_env(
        cls,
        db_name: Optional[str] = None,
        wrangler_config: Optional[str] = None,
        repo_root: Optional[str] = None,
        database_id: Optional[str] = None,
    ) -> "D1Adapter":
        name = db_name or os.environ.get("AGENTSAM_D1_DB_NAME")
        if not name:
            raise D1AdapterError(
                "No D1 database name given -- pass --db or set "
                "AGENTSAM_D1_DB_NAME. Refusing to guess/hardcode one."
            )
        root = Path(repo_root or os.environ.get("AGENTSAM_REPO_ROOT") or Path.cwd())
        cfg = wrangler_config or os.environ.get("AGENTSAM_WRANGLER_CONFIG") or next(
            (name for name in WRANGLER_CONFIG_NAMES if (root / name).is_file()), None
        )
        return cls(db_name=name, wrangler_config=cfg, repo_root=root, database_id=database_id)

    def _run_wrangler(self, args: list[str]) -> subprocess.CompletedProcess:
        return run_wrangler(args, cwd=Path(self.repo_root or Path.cwd()), timeout=self.timeout_s)

    def _config_args(self) -> list[str]:
        return ["-c", self.wrangler_config] if self.wrangler_config else []

    def query(self, sql: str) -> list[dict]:
        args = ["d1", "execute", self.db_name]
        if self.remote:
            args.append("--remote")
        args += [*self._config_args(), "--json", "--command", sql]
        proc = self._run_wrangler(args)
        raw = (proc.stdout or "").strip()
        if not raw:
            raise D1AdapterError((proc.stderr or "empty wrangler output")[:400])
        try:
            data = json.loads(raw)
        except json.JSONDecodeError as e:
            raise D1AdapterError(f"non-JSON wrangler output: {e}") from e
        if isinstance(data, dict) and data.get("error"):
            raise D1AdapterError(str(data["error"])[:400])
        if isinstance(data, list) and data:
            return data[0].get("results") or []
        return []

    def database_size(self) -> Optional[str]:
        args = ["d1", "info", self.db_name, *self._config_args()]
        proc = self._run_wrangler(args)
        m = re.search(r"database_size\s*\│\s*([^\│]+)", proc.stdout or "")
        return m.group(1).strip() if m else None

    def list_tables(self, like: Optional[str] = None) -> list[str]:
        sql = (
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
        )
        if like:
            safe = like.replace("'", "")
            sql += f" AND name LIKE '{safe}'"
        sql += " ORDER BY name"
        rows = self.query(sql)
        return [r["name"] for r in rows]

    def table_columns(self, table: str) -> list[tuple[str, str]]:
        safe = table.replace("'", "")
        rows = self.query(f"SELECT name, type FROM pragma_table_info('{safe}')")
        return [(r["name"], r.get("type") or "TEXT") for r in rows]

    def table_indexes(self, table: str) -> list[dict]:
        safe = table.replace('"', "")
        return self.query(f'PRAGMA index_list("{safe}")')

    def foreign_keys(self, table: str) -> list[dict]:
        safe = table.replace('"', "")
        return self.query(f'PRAGMA foreign_key_list("{safe}")')



    def execute_write(self, sql: str, *, database_id: str) -> dict:
        """Execute one explicitly approved DML statement through Wrangler.

        The database name/configuration and database UUID are supplied by the
        trusted installation. Caller input cannot select a different target.
        Wrangler's existing --command interface does not bind parameters, so
        parameterized statements are rejected by the native operation layer.
        """
        if not self.database_id:
            raise D1AdapterError(
                "d1_database_identity_not_configured: supply the configured database_id explicitly"
            )
        if not database_id or database_id != self.database_id:
            raise D1AdapterError("d1_database_identity_mismatch")
        if not isinstance(sql, str) or not sql.strip() or len(sql.encode("utf-8")) > 64 * 1024:
            raise D1AdapterError("d1_write_sql_invalid")
        import re
        if not re.match(r"^\s*(INSERT|UPDATE|DELETE|REPLACE)\b", sql, re.IGNORECASE):
            raise D1AdapterError("d1_write_statement_not_allowed")
        quote = None
        index = 0
        while index < len(sql):
            char = sql[index]
            if quote:
                if char == quote:
                    if index + 1 < len(sql) and sql[index + 1] == quote:
                        index += 2
                        continue
                    quote = None
            elif char in ("'", '"', "`"):
                quote = char
            elif char == ";" and sql[index + 1:].strip():
                raise D1AdapterError("d1_write_multiple_statements_not_allowed")
            elif sql[index:index + 2] in ("--", "/*"):
                raise D1AdapterError("d1_write_sql_comments_not_allowed")
            index += 1
        args = ["d1", "execute", self.db_name]
        if self.remote:
            args.append("--remote")
        args += [*self._config_args(), "--json", "--command", sql.strip().rstrip(";").strip()]
        proc = self._run_wrangler(args)
        raw = (proc.stdout or "").strip()
        if proc.returncode != 0:
            # Do not include SQL or credential-bearing CLI diagnostics in errors.
            raise D1AdapterError("d1_write_failed")
        if not raw:
            raise D1AdapterError("d1_write_empty_response")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise D1AdapterError("d1_write_invalid_response") from exc
        if isinstance(payload, dict) and payload.get("error"):
            raise D1AdapterError("d1_write_failed")
        if isinstance(payload, list) and any(item.get("error") for item in payload if isinstance(item, dict)):
            raise D1AdapterError("d1_write_failed")
        return {
            "schema": "agentsam.d1.write.v1",
            "ok": True,
            "database_id": database_id,
            "database_name": self.db_name,
            "result": payload,
        }

    def row_count(self, table: str) -> int:
        safe = table.replace('"', "")
        rows = self.query(f'SELECT COUNT(*) AS rc FROM "{safe}"')
        return int(rows[0].get("rc") or 0) if rows else 0
