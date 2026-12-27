from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from agentsam_sdk.data import d1_adapter


def _result(code, stderr=""):
    return subprocess.CompletedProcess([], code, "[]" if code == 0 else "", stderr)


class OAuthFirstTests(unittest.TestCase):
    def _run(self, results, env):
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            d1_adapter.subprocess, "run", side_effect=results
        ) as run:
            proc = d1_adapter.run_wrangler(["whoami"], cwd=Path.cwd(), timeout=5)
        return proc, ["CLOUDFLARE_API_TOKEN" in c.kwargs["env"] for c in run.call_args_list]

    def test_oauth_session_wins_over_environment_token(self):
        proc, token_seen = self._run([_result(0)], {"CLOUDFLARE_API_TOKEN": "stale"})
        self.assertEqual((proc.returncode, token_seen), (0, [False]))

    def test_token_is_the_fallback_after_an_auth_failure(self):
        results = [_result(1, "Authentication error [code: 10000]"), _result(0)]
        proc, token_seen = self._run(results, {"CLOUDFLARE_API_TOKEN": "ci"})
        self.assertEqual((proc.returncode, token_seen), (0, [False, True]))

    def test_other_failures_are_not_retried(self):
        proc, token_seen = self._run([_result(1, "no such table: x")], {"CLOUDFLARE_API_TOKEN": "ci"})
        self.assertEqual((proc.returncode, token_seen), (1, [False]))

    def test_config_is_discovered_and_optional(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(d1_adapter.D1Adapter.from_env("db", repo_root=tmp)._config_args(), [])
            (Path(tmp) / "wrangler.jsonc").write_text("{}")
            adapter = d1_adapter.D1Adapter.from_env("db", repo_root=tmp)
            self.assertEqual(adapter._config_args(), ["-c", "wrangler.jsonc"])


if __name__ == "__main__":
    unittest.main()
