"""Check controller responses using a local, credential-free transport stub."""

import json
import os
import subprocess
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "root/usr/share/openclash-rules"
RUNNER = """
require 'observer'
stub = JSON.parse(STDIN.read)
client = OpenClashRules::Observer.new({})
client.define_singleton_method(:request) { |path| stub.fetch(path) }
puts JSON.generate(client.observe('auth.cdn.example', ['本地']))
"""


class Observation(unittest.TestCase):
    def read(self, code=200, body=None):
        data = {
            "/rules": [200, json.dumps({"rules": [{"payload": "private.example"}, {}]})],
            "/connections": [code, json.dumps(body)],
        }
        result = subprocess.run(
            [os.environ.get("RUBY", "ruby"), "-I", APP, "-e", RUNNER],
            input=json.dumps(data),
            text=True,
            capture_output=True,
            encoding="utf-8",
            check=True,
        )
        return json.loads(result.stdout)

    def test_scope_and_redaction(self):
        data = {
            "connections": [
                {"metadata": {"host": "auth.cdn.example"}, "chains": ["private", "本地"]},
                {"metadata": {"host": "other.cdn.example"}, "chains": ["DIRECT"]},
            ]
        }
        self.assertEqual(
            self.read(body=data), {"loaded": 2, "state": "observed", "targets": ["本地"]}
        )
        self.assertEqual(self.read(body={"connections": []})["state"], "empty")
        self.assertEqual(self.read(body={"connections": None})["state"], "empty")

    def test_failures_do_not_look_like_no_record(self):
        for code, state in [
            (401, "denied"),
            (403, "denied"),
            (404, "unsupported"),
            (0, "offline"),
            (408, "timeout"),
            (200, "unsupported"),
        ]:
            self.assertEqual(self.read(code, {})["state"], state)
