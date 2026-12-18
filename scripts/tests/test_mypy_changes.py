"""型の差分検査で見逃さない失敗を確認する。"""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.mypy_changes import check, project


class TypeChanges(unittest.TestCase):
    def test_groups(self) -> None:
        self.assertEqual(project(Path("scripts/tests/check.py"), set()), Path("scripts"))
        service = Path("services/a")
        self.assertEqual(project(service / "app/main.py", {service / "pyproject.toml"}), service)

    def test_comparison(self) -> None:
        file = Path("sample.py")
        with tempfile.TemporaryDirectory() as tmp, patch("subprocess.run") as run:
            folder = Path(tmp)

            def result(line: int) -> subprocess.CompletedProcess[bytes]:
                error = {
                    "severity": "error",
                    "line": line,
                    "file": "sample.py",
                    "code": "assignment",
                    "message": "mismatch",
                }
                return subprocess.CompletedProcess([], 1, json.dumps(error).encode())

            run.return_value = result(1)
            (folder / file).write_text("x: int = 'x'")
            before = check(folder, {file})
            run.return_value = result(2)
            (folder / file).write_text("\nx: int = 'x'")
            self.assertEqual(before, check(folder, {file}))
            (folder / file).write_text("\ny: int = 'x'")
            self.assertTrue(check(folder, {file}) - before)
            run.return_value = subprocess.CompletedProcess([], 1, b"")
            with self.assertRaises(RuntimeError):
                check(folder, {file})
            run.return_value = subprocess.CompletedProcess([], 2, result(2).stdout)
            with self.assertRaises(RuntimeError):
                check(folder, {file})
