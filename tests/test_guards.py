import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from check import allowed, check_separators  # noqa: E402
from tools import GITLEAKS, ROOT  # noqa: E402


class Paths(unittest.TestCase):
    def test_dot_separators(self):
        check_separators("preview.html", b"0.48.002\napi.example.org")
        for mark in "\u00b7\u2022\u2027\u2219\u22c5":
            with self.assertRaisesRegex(SystemExit, "preview.html:2:"):
                check_separators("preview.html", f"page\nnext {mark} service".encode())

    def test_package_boundaries(self):
        for path in [
            "root/etc/config/openclash",
            "root/etc/crontabs/root",
            "root/etc/openclash/config/provider.yaml",
            ".env.local",
            "release.ipk",
        ]:
            self.assertFalse(allowed(path), path)
        self.assertTrue(allowed("root/usr/share/openclash-rules/catalog.json"))


class Hooks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.git("init", "-q", "-b", "fixture")
        self.git("config", "core.hooksPath", ".githooks")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "user.name", "Fixture")
        self.git("config", "commit.gpgsign", "false")
        shutil.copytree(ROOT / ".githooks", self.repo / ".githooks")
        for hook in (self.repo / ".githooks").iterdir():
            hook.chmod(0o755)
        shutil.copy(ROOT / ".gitleaks.toml", self.repo)
        self.scanner = self.repo / GITLEAKS.relative_to(ROOT)
        self.scanner.parent.mkdir(parents=True)
        shutil.copy(GITLEAKS, self.scanner)

    def git(self, *args, check=True):
        return subprocess.run(
            ["git", *args], cwd=self.repo, env=self.env, capture_output=True, text=True, check=check
        )

    def commit(self, content):
        (self.repo / "fixture.yaml").write_text(content + "\n", encoding="utf-8")
        self.git("add", "fixture.yaml")
        return self.git("commit", "-m", "test fixture", check=False)

    def test_ordinary_file_and_protected_destination(self):
        result = self.commit("mode: rule")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.git("init", "--bare", "-q", "local.git")
        self.git("push", "./local.git", "HEAD:refs/heads/feature")
        blocked = self.git("push", "./local.git", "HEAD:refs/heads/master", check=False)
        self.assertIn("pull request", blocked.stderr)
        self.assertNotEqual(blocked.returncode, 0)

    def test_missing_scanner_blocks_commit(self):
        self.scanner.unlink()
        result = self.commit("mode: rule")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("scripts/tools.py", result.stderr)

    def test_credentials_never_reach_commit_or_output(self):
        for prefix in [
            "secret: ",
            "password: ",
            "https://example.invalid/sub?token=",
            "vmess:" + "//",
            "https://example.invalid/subscribe/",
        ]:
            with self.subTest(prefix=prefix):
                fake = os.urandom(16).hex()
                result = self.commit(prefix + fake)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn(fake, result.stdout + result.stderr)
                self.assertIn("leaks found", result.stderr.lower())
