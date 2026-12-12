import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from verify_ipk import check_control, check_file, check_installation  # noqa: E402


class Package(unittest.TestCase):
    def test_missing_installed_file(self):
        with self.assertRaises(ValueError):
            check_installation(Path("missing-root"), {"etc/config/openclash_rules"})

    def test_reject_unexpected_payload(self):
        for name, mode in [
            ("etc/config/openclash", 0o644),
            ("scripts/tools.py", 0o755),
            ("usr/share/openclash-rules/../../bad", 0o644),
            ("usr/share/openclash-rules/preview.rb", 0o666),
        ]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                check_file(name, mode, {"usr/share/openclash-rules/preview.rb"})

    def test_missing_runtime_dependency(self):
        control = "Package: luci-app-openclash-rules\nArchitecture: all\nDepends: ruby, curl\n"
        with self.assertRaises(ValueError):
            check_control(control)
