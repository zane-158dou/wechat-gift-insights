"""The Python package, hosted site and changelog must report the same version."""

import json
from pathlib import Path
import re
import unittest

from wechat_gift_insights import __version__


ROOT = Path(__file__).resolve().parent.parent


class VersionConsistencyTests(unittest.TestCase):
    def test_all_version_numbers_match(self):
        # Regex rather than tomllib: the project still supports Python 3.10.
        pyproject = re.search(r'(?m)^version\s*=\s*"([^"]+)"',
                              (ROOT / "pyproject.toml").read_text(encoding="utf-8"))[1]
        hosted = json.loads((ROOT / "hosted" / "package.json").read_text(encoding="utf-8"))["version"]
        server = re.search(r"APP_VERSION\s*=\s*'([^']+)'",
                           (ROOT / "hosted" / "server.mjs").read_text(encoding="utf-8"))[1]
        lock = json.loads((ROOT / "hosted" / "package-lock.json").read_text(encoding="utf-8"))
        footer = re.search(r'class="release-version">v([^<]+)</small>',
                           (ROOT / "hosted" / "public" / "index.html").read_text(encoding="utf-8"))[1]
        versions = {"pyproject.toml": pyproject, "__init__.py": __version__,
                    "hosted/package.json": hosted, "hosted/server.mjs": server,
                    "package-lock.json": lock["version"], "package-lock.json root": lock["packages"][""]["version"],
                    "public/index.html footer": footer}
        self.assertEqual(len(set(versions.values())), 1, f"版本号不一致：{versions}")

    def test_current_version_is_in_changelog(self):
        changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        self.assertIn(f"## [{__version__}]", changelog, "请在 CHANGELOG.md 中记录当前版本。")


if __name__ == "__main__":
    unittest.main()
