from __future__ import annotations

import contextlib
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from agentsam_sdk.cli import main


class RepositoryPassthroughTests(unittest.TestCase):
    def test_intelligence_reads_any_repository(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "init", "-q", tmp], check=True)
            (Path(tmp) / "app.py").write_text("x = 1\n")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = main(["repository", "intelligence", "--repo-root", tmp, "--json"])
            self.assertEqual(code, 0)
            self.assertIsInstance(json.loads(out.getvalue()), dict)

    def test_recon_is_reachable(self):
        with contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaises(SystemExit) as caught:
            main(["repository", "recon", "--help"])
        self.assertEqual(caught.exception.code, 0)
        self.assertIn("pack", out.getvalue())


if __name__ == "__main__":
    unittest.main()
