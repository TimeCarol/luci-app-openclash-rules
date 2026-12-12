"""Test the deployment boundary with synthetic files and a local service adapter."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "root/usr/share/openclash-rules"
RUNNER = """
require 'deployment'
class Lab
  def initialize
    @calls = 0
  end
  def context
    JSON.parse(File.read("input.json"))
  end
  def restart(expected)
    @calls += 1
    File.open("calls","a") { |f| f.puts(expected.to_json) }
    @calls > 1 || !File.exist?("reject")
  end
end
class TestDeployment < OpenClashRules::Deployment
  def stage(*args)
    raise Errno::ENOSPC if File.exist?("full")
    super
  end
end
d = TestDeployment.new(Lab.new, File.expand_path('openclash-rules'))
begin
  puts JSON.generate(ARGV.empty? ? d.plan : d.apply(ARGV.first))
rescue OpenClashRules::Invalid, SystemCallError => e
  puts JSON.generate(error: e.message)
end
"""


class Deployment(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.module = self.dir / "openclash-rules"
        self.module.write_text("# openclash-rules:v1\n", encoding="utf-8")
        self.original = self.module.read_bytes()
        self.draft = {
            "version": 1,
            "groups": ["游戏 香港"],
            "rules": [
                {
                    "type": "DOMAIN",
                    "domain": "login.game.example",
                    "target": "DIRECT",
                    "enabled": True,
                },
                {
                    "type": "DOMAIN-SUFFIX",
                    "domain": "game.example",
                    "target": "游戏 香港",
                    "enabled": True,
                },
                {"type": "DOMAIN", "domain": "off.example", "target": "REJECT", "enabled": False},
            ],
        }
        self.ctx = {
            "version": "0.48.002",
            "raw": "proxies: [{name: Node}]",
            "runtime": "rules: [MATCH]",
            "draft": self.draft,
            "source": "example.yaml",
        }

    def invoke(self, *args):
        (self.dir / "input.json").write_text(json.dumps(self.ctx))
        result = subprocess.run(
            [os.environ.get("RUBY", "ruby"), "-I", APP, "-e", RUNNER, *args],
            cwd=self.dir,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=15,
            check=True,
        )
        return json.loads(result.stdout)

    def test_confirm_then_repeat(self):
        preview = self.invoke()
        self.assertEqual(self.module.read_bytes(), self.original)
        self.assertNotIn("off.example", str(preview))
        self.assertTrue(self.invoke(preview["fingerprint"])["changed"])
        content = self.module.read_text(encoding="utf-8")
        self.assertIn("[YAML]", content)
        self.assertEqual(content.count("DOMAIN-SUFFIX,game.example,游戏 香港"), 1)
        self.assertFalse(self.invoke()["changed"])
        self.assertEqual(len((self.dir / "calls").read_text(encoding="utf-8").splitlines()), 1)

    def test_drift_and_conflicts(self):
        key = self.invoke()["fingerprint"]
        self.ctx["source"] = "different.yaml"
        self.assertIn("error", self.invoke(key))
        self.ctx["version"] = "0.35.0"
        self.assertIn("error", self.invoke())
        self.ctx["version"] = "0.48.002"
        self.ctx["raw"] = "proxy-groups: [{name: 游戏 香港}]"
        self.assertIn("error", self.invoke())
        self.assertEqual(self.module.read_bytes(), self.original)

    def test_foreign_file_and_symlink(self):
        self.module.write_text("custom")
        self.assertIn("error", self.invoke())
        if os.name != "nt":
            self.module.unlink()
            self.module.symlink_to("input.json")
            self.assertIn("error", self.invoke())

    def test_space_and_rollback(self):
        key = self.invoke()["fingerprint"]
        (self.dir / "full").touch()
        self.assertIn("error", self.invoke(key))
        self.assertFalse((self.dir / "calls").exists())
        (self.dir / "full").unlink()
        (self.dir / "reject").touch()
        self.assertIn("error", self.invoke(key))
        self.assertEqual(self.module.read_bytes(), self.original)
        self.assertEqual(len((self.dir / "calls").read_text(encoding="utf-8").splitlines()), 2)

    def test_portable_region_checks_each_subscription(self):
        self.draft["regions"] = ["HK"]
        self.ctx["raw"] = "proxies: [{name: 香港 01}]"
        plan = self.invoke()
        self.assertEqual(plan["after"]["regions"], ["HK"])
        self.assertNotIn("香港 01", str(plan))
        self.ctx["raw"] = "proxies: [{name: Tokyo JP}]"
        self.assertIn("error", self.invoke())
        self.assertEqual(self.module.read_bytes(), self.original)
        self.draft["regions"] = ["JP"]
        self.invoke(self.invoke()["fingerprint"])
        self.assertIn("filter", self.module.read_text(encoding="utf-8"))
        self.assertFalse(self.invoke()["changed"])
        self.draft["regions"] = [".*"]
        self.assertIn("error", self.invoke())

    def test_invalid_input_never_restarts(self):
        self.draft["rules"][0]["target"] = "missing"
        self.assertIn("error", self.invoke())
        self.assertFalse((self.dir / "calls").exists())
