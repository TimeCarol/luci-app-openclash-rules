import os
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PREVIEW = ROOT / "root/usr/share/openclash-rules/preview.rb"
SAMPLE = (ROOT / "examples/local-policy.yaml").read_text(encoding="utf-8")


def invoke(*args, source=SAMPLE):
    return subprocess.run(
        [os.environ.get("RUBY", "ruby"), PREVIEW, *args],
        input=source,
        encoding="utf-8",
        capture_output=True,
        timeout=10,
    )


class Preview(unittest.TestCase):
    def success(self, *args, source=SAMPLE):
        result = invoke(*args, source=source)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(result.stderr)
        return result.stdout.splitlines()

    def test_ordered_candidates_and_exact_exception(self):
        self.assertEqual(
            self.success("match", "LOGIN.Game.Example."),
            [
                "FIRST\t1\tDOMAIN,login.game.example,DIRECT",
                "LATER\t2\tDOMAIN-SUFFIX,game.example,游戏 香港",
            ],
        )
        for host in ["game.example", "a.b.game.example", "api.login.game.example"]:
            self.assertEqual(
                self.success("match", host), ["FIRST\t2\tDOMAIN-SUFFIX,game.example,游戏 香港"]
            )
        self.assertEqual(
            self.success("match", "blocked.example"), ["FIRST\t3\tDOMAIN,blocked.example,REJECT"]
        )

    def test_overlapping_rules_follow_input_order(self):
        source = SAMPLE.replace("DOMAIN\n", "DOMAIN-SUFFIX\n", 1).replace(
            "login.game.example", "example"
        )
        self.assertEqual(
            self.success("match", "game.example", source=source),
            [
                "FIRST\t1\tDOMAIN-SUFFIX,example,DIRECT",
                "LATER\t2\tDOMAIN-SUFFIX,game.example,游戏 香港",
            ],
        )

    def test_unmatched_returns_to_subscription(self):
        for domain in ["notgame.example", "game.example.invalid", "sub.blocked.example"]:
            self.assertEqual(self.success("match", domain), ["FALLTHROUGH"])

    def test_render_is_repeatable_and_does_not_add_a_catch_all(self):
        lines = self.success("render")
        self.assertEqual(lines, self.success("render"))
        self.assertEqual(
            [line.removeprefix("- ") for line in lines if line.startswith("- ")],
            [
                "DOMAIN,login.game.example,DIRECT",
                "DOMAIN-SUFFIX,game.example,游戏 香港",
                "DOMAIN,blocked.example,REJECT",
            ],
        )
        self.assertIn("rules:", lines)

    def test_invalid_documents_fail_without_partial_output(self):
        for source in [
            "",
            "[]",
            "version: [",
            SAMPLE.replace("version: 1", "version: 2"),
            SAMPLE + "\n---\n{}\n",
            SAMPLE + "\ngroups: []\n",
            SAMPLE.replace("target: DIRECT", "target: DIRECT\n    target: REJECT"),
            SAMPLE.replace("DIRECT", "Missing"),
            SAMPLE.replace("DOMAIN\n", "IP-CIDR\n"),
            SAMPLE.replace("游戏 香港", "a,b"),
            SAMPLE.replace("DIRECT", "!ruby/object:Object {}"),
            SAMPLE.replace("groups:", "groups: &g"),
            SAMPLE.replace("DIRECT", "*external"),
            SAMPLE.replace("login.game.example", "a..example"),
            SAMPLE.replace("login.game.example", "https://example.invalid/"),
            SAMPLE + "\nunknown: private-marker\n",
            "#" * 262145,
        ]:
            with self.subTest(size=len(source)):
                result = invoke("render", source=source)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertTrue(result.stderr)
                self.assertNotIn("private-marker", result.stderr)

    def test_invalid_query_and_usage(self):
        for args in [
            (),
            ("match",),
            ("match", "*.example"),
            ("match", "192.0.2.1"),
            ("render", "extra"),
            ("match", "bad host"),
        ]:
            with self.subTest(args=args):
                result = invoke(*args)
                self.assertEqual(result.returncode, 2)
                self.assertFalse(result.stdout)
