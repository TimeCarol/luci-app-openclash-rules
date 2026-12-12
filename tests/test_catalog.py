import json
import os
import subprocess
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "root/usr/share/openclash-rules"


def merge(sources, **fields):
    result = subprocess.run(
        [os.environ.get("RUBY", "ruby"), APP / "catalog.rb", "merge"],
        input=json.dumps({"sources": sources, **fields}),
        capture_output=True,
        encoding="utf-8",
        timeout=15,
    )
    if result.returncode:
        raise ValueError(result.stderr)
    return json.loads(result.stdout)


class Catalog(unittest.TestCase):
    def test_merge_order_provenance_and_diff(self):
        sources = [
            {"id": "a", "format": "domain", "data": "+.Game.example\ncdn.example\n"},
            {
                "id": "b",
                "format": "classical",
                "data": "payload:\n- DOMAIN,cdn.example\n- DOMAIN-SUFFIX,game.example\n",
            },
        ]
        first = "DOMAIN,login.game.example"
        suffix = "DOMAIN-SUFFIX,game.example"
        old = [suffix, "DOMAIN,removed.example"]
        result = merge(sources, local=[first], previous=old)
        self.assertEqual(result["rules"], [first, suffix, "DOMAIN,cdn.example"])
        self.assertEqual(result["origins"][suffix], ["a", "b"])
        self.assertEqual(result["origins"][first], ["local"])
        self.assertEqual(result["added"], [first, "DOMAIN,cdn.example"])
        self.assertEqual(result["removed"], [old[1]])
        self.assertEqual(result, merge(sources, local=[first], previous=old))

    def test_network_formats(self):
        result = merge(
            [
                {"id": "net", "format": "ip", "data": "192.0.2.0/24\n2001:db8::/32"},
                {
                    "id": "rtc",
                    "format": "voice",
                    "data": json.dumps({"prefixes": [{"ipv4Prefix": "192.0.2.0/24"}]}),
                },
            ]
        )
        self.assertEqual(
            result["rules"],
            ["IP-CIDR,192.0.2.0/24,no-resolve", "IP-CIDR6,2001:db8::/32,no-resolve"],
        )
        self.assertEqual(result["origins"][result["rules"][0]], ["net", "rtc"])

    def test_community_annotations(self):
        result = merge(
            [
                {
                    "id": "game",
                    "format": "community",
                    "data": "games.example @cn\nad.example @ads\n# comment\n",
                }
            ]
        )
        self.assertEqual(result["rules"], ["DOMAIN-SUFFIX,games.example"])

    def test_reject_unsafe_data(self):
        for kind, text in [
            ("classical", "payload: ['DOMAIN,test.example,DIRECT']"),
            ("classical", "payload: ['MATCH,DIRECT']"),
            ("classical", "payload: &x [*x]"),
            ("classical", "payload: []\npayload: ['DOMAIN,test.example']"),
            ("ip", "192.0.2.0/33"),
            ("ip", "::/0"),
            ("ip", "203.0.113.7/24"),
            ("domain", "<html>denied</html>"),
            ("voice", '{"prefixes":[]}'),
        ]:
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, "invalid source"):
                merge([{"id": "bad", "format": kind, "data": text}])

    def test_builtin_sources_have_attribution(self):
        data = json.loads((APP / "catalog.json").read_text(encoding="utf-8"))
        self.assertEqual(len(set(s["id"] for s in data)), 23)
        for source in data:
            self.assertTrue(source["license"] and source["format"])
            self.assertTrue(source["url"].startswith("https://"))
