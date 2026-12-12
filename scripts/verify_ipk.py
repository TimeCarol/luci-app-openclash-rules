"""Inspect the built archive and exercise opkg in an isolated offline root."""

import io
import subprocess
import sys
import tarfile
import tempfile
from email.parser import Parser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "luci-app-openclash-rules"


def check_control(text):
    fields = Parser().parsestr(text)
    if fields["Package"] != NAME or fields["Architecture"] != "all":
        raise ValueError("Expected architecture-independent LuCI package")
    deps = {x.strip().split()[0] for x in fields.get("Depends", "").split(",") if x.strip()}
    if (
        not {
            "luci-app-openclash",
            "ruby",
            "ruby-yaml",
            "ruby-json",
            "ruby-digest",
            "ruby-ipaddr",
            "curl",
        }
        <= deps
    ):
        raise ValueError(f"Missing runtime dependency: {deps}")
    return deps


def check_file(name, mode, expected):
    if name not in expected or mode & 0o6022:
        raise ValueError(f"Unexpected path or unsafe mode: {name}")
    if name.startswith(("usr/libexec/", "etc/init.d/")) and not mode & 0o111:
        raise ValueError(f"Not executable: {name}")


def inspect(ipk):
    expected = {
        prefix + p.relative_to(ROOT / tree).as_posix()
        for tree, prefix in [("root", ""), ("htdocs", "www/")]
        for p in (ROOT / tree).rglob("*")
        if p.is_file()
    }
    with tarfile.open(ipk) as outer:

        def inner(name):
            member = next(m for m in outer if m.name.removeprefix("./") == name)
            return tarfile.open(fileobj=io.BytesIO(outer.extractfile(member).read()))

        with inner("control.tar.gz") as control:
            meta = next(m for m in control if m.name.removeprefix("./") == "control")
            deps = check_control(control.extractfile(meta).read().decode())
        with inner("data.tar.gz") as data:
            remaining = expected.copy()
            for item in data:
                if item.isdir():
                    continue
                if not item.isfile():
                    raise ValueError("Refusing special entry")
                name = item.name.removeprefix("./")
                check_file(name, item.mode, remaining)
                remaining.remove(name)
            if remaining:
                raise ValueError(f"Missing payload: {remaining}")
    return expected, deps


def smoke(opkg, ipk, root):
    expected, deps = inspect(ipk)
    db = root / "usr/lib/opkg"
    db.mkdir(parents=True)
    (root / "tmp").mkdir()
    # Exercise file ownership only. Do not install or start real dependencies.
    (db / "status").write_text(
        "".join(
            f"Package: {dep}\nVersion: 1\nArchitecture: all\nStatus: install ok installed\n\n"
            for dep in sorted(deps)
        )
    )
    cfg = root / "opkg.conf"
    cfg.write_text("dest root /\narch all 100\n")
    cmd = [opkg, "-f", cfg, "-o", root]
    subprocess.run([*cmd, "install", ipk], check=True)
    if not all((root / name).is_file() for name in expected):
        raise ValueError("Incomplete installation")
    subprocess.run([*cmd, "remove", NAME], check=True)
    if any((root / name).exists() for name in expected):
        raise ValueError("Files left after removal")
    print(f"Verified {len(expected)} package files and offline install/remove")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        smoke(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), Path(tmp))
