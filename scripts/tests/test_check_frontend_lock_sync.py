"""scripts/check-frontend-lock-sync.py が、lock の写しと package.json
のずれを見つけることを確かめる（#6231）。
"""

from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from typing import Any

spec = importlib.util.spec_from_file_location(
    "check_frontend_lock_sync",
    Path(__file__).resolve().parent.parent / "check-frontend-lock-sync.py",
)
assert spec is not None and spec.loader is not None
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def write(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


class MismatchesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.manifest = {
            "name": "@shared/ui",
            "version": "0.1.0",
            "dependencies": {"lib-a": "^1.2.0"},
        }
        write(self.root / "shared/packages/ui/package.json", self.manifest)

    def lock(self, shared_entry: dict[str, Any]) -> None:
        write(
            self.root / "app/frontend/package-lock.json",
            {
                "packages": {
                    "": {"dependencies": {"@shared/ui": "file:../../shared/packages/ui"}},
                    "../../shared/packages/ui": shared_entry,
                    "node_modules/@shared/ui": {
                        "resolved": "../../shared/packages/ui",
                        "link": True,
                    },
                    "node_modules/lib-a": {"version": "1.2.3"},
                }
            },
        )

    def test_same_copy_has_no_mismatch(self) -> None:
        self.lock({"name": "@shared/ui", "version": "0.1.0", "dependencies": {"lib-a": "^1.2.0"}})
        self.assertEqual(module.mismatches(self.root), [])

    def test_stale_range_is_reported(self) -> None:
        self.lock({"name": "@shared/ui", "version": "0.1.0", "dependencies": {"lib-a": "^1.1.0"}})
        self.assertEqual(
            module.mismatches(self.root),
            ["app/frontend/package-lock.json: ../../shared/packages/ui の dependencies"],
        )

    def test_field_only_in_manifest_is_reported(self) -> None:
        write(
            self.root / "shared/packages/ui/package.json",
            {**self.manifest, "devDependencies": {"tool": "^2.0.0"}},
        )
        self.lock({"name": "@shared/ui", "version": "0.1.0", "dependencies": {"lib-a": "^1.2.0"}})
        self.assertEqual(
            module.mismatches(self.root),
            ["app/frontend/package-lock.json: ../../shared/packages/ui の devDependencies"],
        )

    def test_missing_package_is_reported(self) -> None:
        self.lock({"name": "@shared/gone", "version": "0.1.0"})
        (self.root / "shared/packages/ui/package.json").unlink()
        self.assertEqual(
            module.mismatches(self.root),
            ["app/frontend/package-lock.json: ../../shared/packages/ui の package.json が無い"],
        )


if __name__ == "__main__":
    unittest.main()
