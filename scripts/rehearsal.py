"""Produce an offline rehearsal bundle from the two verified SDK builds."""

import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "luci-app-openclash-rules"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def bundle(folder, commit, version):
    packages = {
        f"{NAME}_{version}_all.ipk": ("24.10.5", "all"),
        f"{NAME}-{version}.apk": ("25.12.0", "noarch"),
    }
    if not re.fullmatch("[0-9a-f]{40}", commit) or {p.name for p in folder.iterdir()} != set(
        packages
    ):
        raise ValueError("Expected a clean directory with exactly the two matching packages")
    entries = []
    for name, (sdk, arch) in packages.items():
        path = folder / name
        if not path.is_file() or path.is_symlink() or not path.stat().st_size:
            raise ValueError(name)
        entries.append(
            dict(
                file=name,
                sdk=sdk,
                architecture=arch,
                bytes=path.stat().st_size,
                sha256=digest(path),
            )
        )
    manifest = dict(version=version, commit=commit, rehearsal=True, packages=entries)
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    notes = (ROOT / "docs/release.md").read_text(encoding="utf-8")
    (folder / "RELEASE.md").write_text(
        f"# {version} 演练包\n\n提交 {commit}\n\n" + notes, encoding="utf-8"
    )
    for file in [
        "docs/compatibility.md",
        "docs/deployment.md",
        "docs/migration.md",
        "docs/diagnostics.md",
        "SECURITY.md",
    ]:
        (folder / file).parent.mkdir(exist_ok=True)
        shutil.copyfile(ROOT / file, folder / file)
    sums = "".join(
        f"{digest(p)}  {p.relative_to(folder).as_posix()}\n"
        for p in sorted(folder.rglob("*"))
        if p.is_file()
    )
    (folder / "SHA256SUMS").write_text(sums, encoding="ascii", newline="\n")


if __name__ == "__main__":
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    fields = dict(re.findall(r"^(PKG_VERSION|PKG_RELEASE):=([0-9a-z._]+)$", makefile, re.M))
    version = fields["PKG_VERSION"] + "-r" + fields["PKG_RELEASE"]
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True, cwd=ROOT).strip()
    bundle(ROOT / "dist", commit, version)
