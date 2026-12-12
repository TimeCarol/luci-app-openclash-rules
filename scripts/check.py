"""Check repository boundaries and Linux development tooling."""

import json
import subprocess
import sys
from pathlib import PurePosixPath

from tools import ACTIONLINT, BIN, GITLEAKS, ROOT


def allowed(path):
    p = PurePosixPath(path.lower())
    if p.suffix in {".ipk", ".apk", ".pem", ".key", ".log", ".bak"}:
        return False
    if any(x.startswith(".env") or x in {"private", ".tools"} for x in p.parts):
        return False
    if p.parts[0] == "root":
        if path == "root/etc/init.d/openclash-rules":
            return True
        return any(
            p.is_relative_to(prefix)
            for prefix in (
                "root/etc/config/openclash_rules",
                "root/usr/share/openclash-rules",
                "root/usr/libexec/rpcd/openclash-rules",
                "root/usr/share/rpcd/acl.d/luci-app-openclash-rules.json",
                "root/usr/share/luci/menu.d/luci-app-openclash-rules.json",
            )
        )
    return True


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def check_separators(name, content):
    if b"\0" in content:
        return
    for number, line in enumerate(content.decode("utf-8").splitlines(), 1):
        if any(mark in line for mark in "\u00b7\u2022\u2027\u2219\u22c5"):
            raise SystemExit(f"{name}:{number}: avoid decorative dot separators")


def lint():
    files = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode()
    for name in files.strip("\0").split("\0"):
        path = ROOT / name
        if not allowed(name) or path.is_symlink():
            raise SystemExit(f"Unexpected tracked path: {name}")
        check_separators(name, path.read_bytes())
        if path.suffix == ".json":
            json.loads(path.read_text(encoding="utf-8"))
        if path.suffix == ".sh" or name.startswith((".githooks/", "root/etc/init.d/")):
            run("sh", "-n", path)
    run(BIN / "ruff", "check", ".")
    run(BIN / "ruff", "format", "--check", ".")
    run(ACTIONLINT, "-color")


def scan():
    run(
        GITLEAKS,
        "git",
        "--redact=100",
        "--no-banner",
        "--config",
        ".gitleaks.toml",
        "--log-opts=--all HEAD",
        ".",
    )


def test():
    run(sys.executable, "-m", "unittest", "discover", "-s", "tests", "-v")


if __name__ == "__main__":
    commands = {"lint": lint, "test": test, "scan": scan}
    if len(sys.argv) != 2 or sys.argv[1] not in commands:
        raise SystemExit("Usage: python scripts/check.py lint|test|scan")
    commands[sys.argv[1]]()
