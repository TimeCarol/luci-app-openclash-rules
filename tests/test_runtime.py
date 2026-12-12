"""Exercise the installed-package boundary without a system package manager."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "root/usr/share/openclash-rules"
RUNNER = """
require 'router'
begin
  puts OpenClashRules::Router.new.installed_version('./control', './apk')
rescue OpenClashRules::Invalid
  puts 'refused'
end
"""


@unittest.skipIf(os.name == "nt", "POSIX command fixture")
class Runtime(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        apk = self.root / "apk"
        apk.write_text(
            "#!/bin/sh\n"
            'test "$*" = "query --no-network --installed --fields name,version --format json luci-app-openclash" || exit 1\n'
            "cat result\n"
            "test ! -e fail\n"
        )
        apk.chmod(0o755)

    def version(self, result):
        (self.root / "result").write_text(result)
        return subprocess.check_output(
            [os.environ.get("RUBY", "ruby"), "-I", APP, "-e", RUNNER],
            text=True,
            cwd=self.root,
            timeout=10,
        ).strip()

    def test_opkg_control(self):
        control = self.root / "control"
        control.write_text("Package: luci-app-openclash\nVersion: 0.48.002\n")
        self.assertEqual(self.version("[]"), "0.48.002")
        control.write_text("Package: other\nVersion: 0.48.002\n")
        self.assertEqual(self.version("[]"), "refused")

    def test_installed_apk_only(self):
        package = dict(name="luci-app-openclash", version="0.48.002")
        valid = json.dumps([package])
        self.assertEqual(self.version(valid), package["version"])
        for bad in [
            "invalid",
            "[]",
            json.dumps([package, package]),
            json.dumps([dict(package, name="other")]),
            json.dumps([dict(package, version="0.48.003")]),
        ]:
            self.assertEqual(self.version(bad), "refused")
        (self.root / "fail").touch()
        self.assertEqual(self.version(valid), "refused")
