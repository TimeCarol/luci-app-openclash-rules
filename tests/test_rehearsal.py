import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from rehearsal import bundle  # noqa: E402


class Rehearsal(unittest.TestCase):
    def test_missing_extra_and_wrong_versions(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            name = "luci-app-openclash-rules"
            (folder / f"{name}_1.0.0_rc1-r1_all.ipk").write_bytes(b"ipk")
            for bad in [None, "wrong.apk", f"{name}-0.9.0-r1.apk"]:
                if bad:
                    (folder / bad).write_bytes(b"apk")
                with self.assertRaises(ValueError):
                    bundle(folder, "a" * 40, "1.0.0_rc1-r1")
                self.assertFalse((folder / "SHA256SUMS").exists())

    def test_complete_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "luci-app-openclash-rules_1.0.0_rc1-r1_all.ipk").write_bytes(b"ipk")
            (folder / "luci-app-openclash-rules-1.0.0_rc1-r1.apk").write_bytes(b"apk")
            bundle(folder, "a" * 40, "1.0.0_rc1-r1")
            meta = json.loads((folder / "manifest.json").read_text())
            self.assertEqual(meta["commit"], "a" * 40)
            self.assertEqual(len(meta["packages"]), 2)
            self.assertIn("RELEASE.md", (folder / "SHA256SUMS").read_text())
