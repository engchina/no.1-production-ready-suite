"""全件検査の対象、依存と失敗判定を固定する。"""

import os
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import mypy_full as full


class FullTest(unittest.TestCase):
    def test_targets(self) -> None:
        files = {
            Path("rag/backend/pyproject.toml"),
            Path("rag/backend/app/main.py"),
            full.ENGINE / "pyproject.toml",
            full.ENGINE / "tests/test_a.py",
            full.STUBS / "lib/a.pyi",
            Path("scripts/new.py"),
            Path("terraform/stack/paf/manage.py"),
        }
        self.assertEqual(
            full.targets(files),
            {
                full.ENGINE: ["tests/test_a.py"],
                full.STUBS: ["lib/a.pyi"],
                Path("."): ["scripts/new.py"],
                Path("terraform/stack/paf"): ["manage.py"],
            },
        )

    def test_required_checks(self) -> None:
        self.assertEqual(full.shard(full.ENGINE), "engine")
        self.assertEqual(full.shard(full.PARSERS / "unstructured"), "parser")
        self.assertEqual(full.shard(Path("new")), "other")
        with patch("scripts.mypy_full.subprocess.run") as run:
            run.return_value.returncode = 2
            self.assertEqual(full.check(full.ENGINE, ["sample.py"]), 2)
            command = run.call_args.args[0]
            self.assertIn("--locked", command)
            self.assertIn("--strict", command)
            self.assertIn("--no-incremental", command)
            self.assertNotIn("--ignore-missing-imports", command)
            self.assertEqual(command[-2:], ["--", "sample.py"])
            search = run.call_args.kwargs["env"]["MYPYPATH"]
            self.assertIn(str(full.ROOT / full.STUBS), search.split(os.pathsep))

    def test_failure_not_hidden_by_other_groups(self) -> None:
        with (
            patch("sys.argv", ["mypy_full"]),
            patch.object(full, "paths", return_value={Path("one/a.py"), Path("two/b.py")}),
            patch.object(full, "check", side_effect=[1, 0]) as check,
        ):
            self.assertEqual(full.main(), 1)
            self.assertEqual(check.call_count, 2)
