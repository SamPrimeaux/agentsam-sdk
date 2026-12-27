import re
import unittest
from pathlib import Path

import agentsam_sdk

try:
    import tomllib
except ModuleNotFoundError:  # Python 3.10
    tomllib = None

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipIf(tomllib is None, "tomllib needs Python 3.11+")
class PackagingTests(unittest.TestCase):
    def setUp(self):
        self.meta = tomllib.loads((ROOT / "pyproject.toml").read_text())

    def test_version_is_single_sourced(self):
        self.assertIn("version", self.meta["project"]["dynamic"])
        self.assertNotIn("version", self.meta["project"])
        self.assertRegex(agentsam_sdk.__version__, r"^\d+\.\d+\.\d+")

    def test_required_pypi_metadata(self):
        project = self.meta["project"]
        for key in ("name", "description", "readme", "license", "authors", "classifiers"):
            self.assertIn(key, project)
        self.assertIn("urls", self.meta["project"])
        self.assertTrue((ROOT / "LICENSE").is_file())
        self.assertTrue((ROOT / "agentsam_sdk" / "py.typed").is_file())

    def test_readme_has_no_repo_relative_links(self):
        text = (ROOT / "README.md").read_text()
        self.assertIsNone(re.search(r"\]\(\.\./", text), "PyPI cannot resolve ../ links")

    def test_python_cli_does_not_claim_the_node_agentsam_executable(self):
        scripts = self.meta["project"].get("scripts", {})
        self.assertEqual(scripts.get("agentsam-py"), "agentsam_sdk.cli:main")
        self.assertNotIn("agentsam", scripts)

    def test_rich_tui_bundled_in_base_dependencies(self):
        # Sam ruling 2026-12-24: Rich/TUI ships bundled with the base pip
        # package, not behind an extra the user must discover.
        deps = self.meta["project"]["dependencies"]
        self.assertTrue(any(dep.startswith("rich>=") for dep in deps))
        # Daemon imports must not require Rich at import time.
        import agentsam_sdk.runtime.pty_daemon  # noqa: F401

    def test_plain_install_ships_every_pip_feature(self):
        deps = self.meta["project"]["dependencies"]
        for name in ("rich>=", "mcp>=", "opencv-python-headless>="):
            self.assertTrue(any(dep.startswith(name) for dep in deps), name)
        for extra in ("tui", "mcp", "opencv"):
            self.assertIn(extra, self.meta["project"]["optional-dependencies"])

    def test_freecad_never_writes_bytecode_into_the_package(self):
        from agentsam_sdk.cad.native import FreeCADHost
        host = FreeCADHost("python", "python", "linux", "test")
        self.assertEqual(host.environment({"HOME": "/tmp"})["PYTHONDONTWRITEBYTECODE"], "1")


if __name__ == "__main__":
    unittest.main()
