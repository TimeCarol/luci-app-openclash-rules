import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "root/usr/share/openclash-rules"
HARNESS = """
require 'sync'
input = JSON.parse($stdin.read)
class Offline
  attr_reader :refreshed
  def initialize(data)
    @data = data
    @refreshed = []
  end
  def download(item)
    @data.fetch(item['id'])
  end
  def refresh(name)
    @refreshed << name
    @data['refresh'] != false
  end
end
adapter = Offline.new(input)
engine = OpenClashRules::Sync.new('.',adapter)
bindings = %w[github twitter].map { |id| {'id'=>id,'target'=>'DIRECT'} }
report = engine.run(bindings, input.fetch('active', []))
puts JSON.generate([report,adapter.refreshed])
"""


class Sync(unittest.TestCase):
    def test_provider_round_trip_and_exception_priority(self):
        script = """
require 'deployment'
manager = OpenClashRules::Deployment
draft = {'version'=>1, 'groups'=>['News'], 'sources'=>[{'id'=>'twitter','target'=>'News'}],
         'rules'=>[{'type'=>'DOMAIN','domain'=>'login.example','target'=>'DIRECT','enabled'=>true}]}
policy = manager.compile(draft)
serialized = manager.render(policy)
raise unless manager.previous(serialized) == policy
puts JSON.generate(YAML.safe_load(serialized.lines.drop(2).join))
"""
        result = subprocess.run(
            [os.environ.get("RUBY", "ruby"), "-I", APP, "-e", script],
            encoding="utf-8",
            capture_output=True,
            check=True,
            timeout=15,
        )
        body = json.loads(result.stdout)
        self.assertEqual(
            body["+rules"], ["DOMAIN,login.example,DIRECT", "RULE-SET,ocr-twitter,News"]
        )
        self.assertEqual(
            body["rule-providers"]["ocr-twitter"]["path"], "./rule_provider/ocr-twitter.yaml"
        )

    def test_schedule_is_isolated(self):
        sysdir = APP.parents[2] / "etc"
        self.assertTrue((sysdir / "init.d/openclash-rules").is_file())
        self.assertFalse((sysdir / "crontabs").exists())

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.entries = "".join(f"+.host{i}.example\n" for i in range(40))

    def sync(self, **params):
        r = subprocess.run(
            [os.environ.get("RUBY", "ruby"), "-I", APP, "-e", HARNESS],
            cwd=self.root,
            input=json.dumps(params),
            encoding="utf-8",
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    def test_cache_survives_restart_and_network_failure(self):
        report, events = self.sync(github=self.entries, twitter=self.entries)
        self.assertEqual(events, [])
        self.assertEqual(report["github"]["state"], "pending")
        path = self.root / "ocr-github.yaml"
        old = path.read_bytes()
        report, events = self.sync(
            active=["github", "twitter"], twitter=self.entries + "+.more.example\n"
        )
        self.assertEqual(events, ["ocr-twitter"])
        self.assertEqual(report["github"]["state"], "error")
        self.assertTrue(report["github"]["last_success"])
        self.assertEqual(old, path.read_bytes())
        report, events = self.sync(active=["github"], github=self.entries)
        self.assertEqual(events, [])
        self.assertEqual(report["github"]["state"], "unchanged")

    def test_rejected_update_and_invalid_payload_preserve_old(self):
        self.sync(github=self.entries)
        path = self.root / "ocr-github.yaml"
        old = path.read_bytes()
        for data in ["+.tiny.example", "not a domain", self.entries + "+.new.example\n"]:
            report, _ = self.sync(active=["github"], github=data, refresh=False)
            self.assertEqual(report["github"]["state"], "error")
            self.assertEqual(old, path.read_bytes())

    def test_foreign_cache_is_not_replaced(self):
        path = self.root / "ocr-github.yaml"
        path.write_text("personal")
        report, _ = self.sync(github=self.entries)
        self.assertEqual(report["github"]["state"], "error")
        self.assertEqual(path.read_text(), "personal")
