"""Install verified development tools locally. No router dependencies."""

import hashlib
import io
import os
import platform
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WINDOWS = os.name == "nt"
BIN = ROOT / ".tools" / ("windows" if WINDOWS else "linux")
GITLEAKS = BIN / ("gitleaks.exe" if WINDOWS else "gitleaks")
ACTIONLINT = BIN / "actionlint"


def install(binary, project, tag, filename, checksum, member=None):
    url = f"https://github.com/{project}/releases/download/{tag}/{filename}"
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != checksum:
        raise ValueError(f"Checksum mismatch for {filename}")
    if WINDOWS:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            content = archive.read(binary.name)
    else:
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            content = archive.extractfile(member or binary.name).read()
    BIN.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=BIN, delete=False) as out:
        out.write(content)
    os.chmod(out.name, 0o755)
    os.replace(out.name, binary)


def main():
    if platform.machine().lower() not in {"x86_64", "amd64"} or platform.system() not in {
        "Windows",
        "Linux",
    }:
        raise SystemExit("Development bootstrap requires Windows or Linux x86_64")
    if WINDOWS:
        install(
            GITLEAKS,
            "gitleaks/gitleaks",
            "v8.30.1",
            "gitleaks_8.30.1_windows_x64.zip",
            "d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e",
        )
    else:
        install(
            GITLEAKS,
            "gitleaks/gitleaks",
            "v8.30.1",
            "gitleaks_8.30.1_linux_x64.tar.gz",
            "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
        )
        install(
            ACTIONLINT,
            "rhysd/actionlint",
            "v1.7.12",
            "actionlint_1.7.12_linux_amd64.tar.gz",
            "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
        )
        install(
            BIN / "ruff",
            "astral-sh/ruff",
            "0.17.7",
            "ruff-x86_64-unknown-linux-gnu.tar.gz",
            "1dedddb9cf7cf14b1e15192a5b8fc916a0fcab9517ada3a1a861f9cbcdd3a3cf",
            "ruff-x86_64-unknown-linux-gnu/ruff",
        )
    subprocess.run([GITLEAKS, "version"], check=True)


if __name__ == "__main__":
    main()
