"""Inspect the built archive and exercise opkg and apk in an isolated offline root."""

import io
import json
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


def payload():
    return {
        prefix + p.relative_to(ROOT / tree).as_posix()
        for tree, prefix in [("root", ""), ("htdocs", "www/")]
        for p in (ROOT / tree).rglob("*")
        if p.is_file()
    }


def inspect(ipk):
    expected = payload()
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


def opkg_commands(opkg, old, new, root):
    expected, deps = inspect(new)
    inspect(old)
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
    return [*cmd, "install"], [*cmd, "remove", NAME]


def apk_commands(apk, old, new, root):
    for package in [old, new]:
        info = json.loads(subprocess.check_output([apk, "adbdump", "--format", "json", package]))[
            "info"
        ]
        if info["name"] != NAME or info["arch"] != "noarch":
            raise ValueError("Incorrect APK metadata")
        deps = info["depends"]
        check_control(f"Package: {NAME}\nArchitecture: all\nDepends: {', '.join(deps)}\n")
    fixture = root.parent / "ocr-test-deps-1.0.apk"
    subprocess.run(
        [
            apk,
            "mkpkg",
            "--info",
            "name:ocr-test-deps",
            "--info",
            "version:1.0",
            "--info",
            "arch:noarch",
            "--info",
            "provides:" + " ".join(deps),
            "--output",
            fixture,
        ],
        check=True,
    )
    cmd = [apk, "--root", root, "--allow-untrusted", "--no-network", "--no-scripts"]
    subprocess.run([*cmd, "add", "--initdb", "--usermode", fixture], check=True)
    return [*cmd, "add"], [*cmd, "del", NAME]


def check_installation(root, expected):
    for name in expected:
        file = root / name
        if not file.is_file() or file.is_symlink():
            raise ValueError(f"Missing file: {name}")
        check_file(name, file.stat().st_mode, expected)


def smoke(manager, old, new, root):
    root.mkdir()
    expected = payload()
    setup = apk_commands if new.suffix == ".apk" else opkg_commands
    install, remove = setup(manager, old, new, root)
    unmanaged = root / "etc/config/openclash"
    unmanaged.parent.mkdir(parents=True, exist_ok=True)
    unmanaged.write_text("keep\n")
    config = root / "etc/config/openclash_rules"
    marker = "config policy 'draft'\n\toption data 'user'\n"
    subprocess.run([*install, old], check=True)
    check_installation(root, expected)
    config.write_text(marker)
    subprocess.run([*install, new], check=True)
    check_installation(root, expected)
    if config.read_text() != marker:
        raise ValueError("Upgrade overwrote user configuration")
    subprocess.run(remove, check=True)
    for name in expected - {"etc/config/openclash_rules"}:
        if (root / name).exists():
            raise ValueError(f"File left after removal: {name}")
    if unmanaged.read_text() != "keep\n":
        raise ValueError("Removal changed unmanaged config")
    subprocess.run([*install, new], check=True)
    check_installation(root, expected)
    print(f"Verified {new.name}, {len(expected)} files and install/upgrade/remove/reinstall")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        smoke(*(Path(arg).resolve() for arg in sys.argv[1:]), Path(tmp) / "root")
