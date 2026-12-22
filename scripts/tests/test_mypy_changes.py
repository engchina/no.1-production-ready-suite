"""型の差分検査で見逃さない失敗を確認する。"""

import json
import subprocess
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

from scripts.mypy_changes import DEDICATED, FULL, check, inspect, project, summarize
from scripts.python_quality import paths


class TypeChanges(unittest.TestCase):
    def test_clean_projects_and_tool_inputs(self) -> None:
        clean = Path(".github/scripts/x.py")
        legacy = Path("pkg/x.py")
        error = ("x.py", "assignment", "a", b"x")
        missing = ("x.py", "import-not-found", "b", b"y")
        for target, changed, diagnostics, expected, calls in [
            (clean, set(), Counter({error: 1}), 1, 2),
            (clean, set(), Counter({missing: 1}), 0, 2),
            (legacy, set(), Counter({error: 1}), 0, 0),
            (legacy, {Path("rag/backend/uv.lock")}, Counter({error: 1}), 0, 2),
        ]:
            with (
                self.subTest(target=target, changed=changed, diagnostics=diagnostics),
                tempfile.TemporaryDirectory() as tmp,
                patch("scripts.mypy_changes.git", return_value=b"1234"),
                patch("scripts.mypy_changes.paths", side_effect=[{target}, {target}, changed]),
                patch("scripts.mypy_changes.snapshot"),
                patch("scripts.mypy_changes.version", return_value="1"),
                patch.object(Path, "read_bytes", return_value=b""),
                patch("scripts.mypy_changes.check", return_value=diagnostics) as check_project,
            ):
                report = Path(tmp) / "report.json"
                self.assertEqual(inspect("HEAD", False, report), expected)
                self.assertEqual(check_project.call_count, calls)
                result = json.loads(report.read_text())
                self.assertEqual(result["blocking_added"], 0)
                self.assertEqual(result["blocking_existing"], expected)

    def test_dedicated_packages_are_fully_checked_elsewhere(self) -> None:
        """補助検査から外す package は、専用の job の `mypy src tests` が全件を見る（#7013）。"""
        workflow = Path(".github/workflows/ci.yml").read_text()
        for name in DEDICATED - FULL:
            with self.subTest(package=name):
                files = paths("ls-files", "-z", "--", f"{name}/*.py")
                self.assertTrue(files)
                folders = {file.relative_to(name).parts[0] for file in files}
                self.assertLessEqual(folders, {"src", "tests"})
                job = workflow.split(f"working-directory: {name}\n", 1)[1]
                job = job.split("working-directory:")[0]
                self.assertIn("run: uv run --locked mypy src tests", job)

    def test_groups(self) -> None:
        self.assertEqual(project(Path("scripts/tests/check.py"), set()), Path("."))
        stack = Path("terraform/scripts")
        self.assertEqual(project(stack / "tests/test_stack_inputs.py", set()), stack)
        self.assertEqual(project(stack / "verify_stack_contract.py", set()), stack)
        host = Path("terraform/stack/paf/host.py")
        self.assertEqual(project(host, set()), host.parent)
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

    def test_rule_counts_keep_replacements_and_duplicates(self) -> None:
        first = ("x.py", "assignment", "a", b"x")
        second = ("x.py", "assignment", "a", b"y")
        counts = summarize(Counter({first: 2}), Counter({first: 1, second: 1}))
        self.assertEqual(counts["resolved"], {"assignment": 1})
        self.assertEqual(counts["added"], {"assignment": 1})
        self.assertEqual(counts["before"], counts["after"])

    def test_report_includes_deleted_project_and_last_fix(self) -> None:
        old = {Path("old/x.py"), Path("new/x.py")}
        new = {Path("new/x.py")}
        error = Counter({("x.py", "assignment", "a", b"private"): 1})
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("scripts.mypy_changes.git", return_value=b"1234"),
            patch("scripts.mypy_changes.paths", side_effect=[old, new, old]),
            patch("scripts.mypy_changes.snapshot"),
            patch("scripts.mypy_changes.version", return_value="1"),
            patch.object(Path, "read_bytes", return_value=b""),
            patch(
                "scripts.mypy_changes.check",
                side_effect=[Counter(), error, Counter(), error],
            ),
        ):
            report = Path(tmp) / "report.json"
            self.assertEqual(inspect("HEAD", False, report), 0)
            text = report.read_text()
            self.assertNotIn("private", text)
            result = json.loads(text)
            self.assertEqual(result["base"], "1234")
            self.assertEqual(result["projects"]["old"]["files_after"], 0)
            for project_result in result["projects"].values():
                self.assertEqual(project_result["rules"]["resolved"], {"assignment": 1})
                self.assertEqual(project_result["rules"]["after"], {})

    def test_report_preserves_blocking_and_advisory_rules(self) -> None:
        target = Path("pkg/x.py")
        error = ("x.py", "assignment", "a", b"x")
        optional = ("x.py", "import-untyped", "b", b"y")
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("scripts.mypy_changes.git", return_value=b"1234"),
            patch("scripts.mypy_changes.paths", side_effect=[set(), {target}, {target}]),
            patch("scripts.mypy_changes.version", return_value="1"),
            patch.object(Path, "read_bytes", return_value=b""),
            patch(
                "scripts.mypy_changes.check",
                return_value=Counter({error: 2, optional: 1}),
            ),
        ):
            report = Path(tmp) / "report.json"
            self.assertEqual(inspect("HEAD", False, report), 1)
            result = json.loads(report.read_text())
            self.assertEqual(result["blocking_added"], 2)
            self.assertEqual(
                result["projects"]["pkg"]["rules"]["added"],
                {"assignment": 2, "import-untyped": 1},
            )

    def test_clean_project_accepts_only_blank_output_without_diagnostics(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, patch("subprocess.run") as run:
            folder = Path(tmp)
            files = {Path("sample.py")}
            run.return_value = subprocess.CompletedProcess([], 0, b"\n")
            self.assertEqual(check(folder, files), Counter())
            run.return_value = subprocess.CompletedProcess([], 1, b"\n")
            with self.assertRaises(RuntimeError):
                check(folder, files)
            run.return_value = subprocess.CompletedProcess([], 0, b"not-json\n")
            with self.assertRaises(json.JSONDecodeError):
                check(folder, files)
