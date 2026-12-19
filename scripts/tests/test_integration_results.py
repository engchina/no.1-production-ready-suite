"""Oracle の実行実績と skip の検査を合成の JUnit で確かめる。"""

from __future__ import annotations

import os
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
GATE = ROOT / ".github/scripts/pytest-skip-gate.py"
PASS = '<testcase name="ok"/>'
SKIP = '<testcase classname="tests.test_db" name="test_live"><skipped message="opt-in"/></testcase>'
ALLOW = "test_db::test_live=opt-in"


class IntegrationResultsTest(unittest.TestCase):
    def report(self, cases: str, expected: int, rule: str | None = ALLOW) -> str:
        with TemporaryDirectory() as directory:
            xml = Path(directory) / "results.xml"
            summary = Path(directory) / "summary.md"
            xml.write_text(f"<testsuite>{cases}</testsuite>", encoding="utf-8")
            result = subprocess.run(
                [
                    sys.executable,
                    str(GATE),
                    str(xml),
                    *(["--allow", rule] if rule is not None else ["--http"]),
                ],
                env={**os.environ, "GITHUB_STEP_SUMMARY": str(summary)},
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
            return summary.read_text(encoding="utf-8")

    def test_report_counts_each_outcome(self) -> None:
        cases = (
            PASS
            + SKIP
            + (
                '<testcase name="fail"><failure/></testcase>'
                '<testcase name="setup"><error/></testcase>'
                '<testcase name="known"><skipped type="pytest.xfail"/></testcase>'
                '<testcase name="unknown"><skipped/></testcase>'
            )
        )
        report = self.report(cases, 1)
        self.assertIn("| 6 | 4 | 1 | 2 | 1 | 1 | 1 |", report)
        self.assertIn("理由なし", report)
        self.assertIn("opt-in", report)

    def test_only_exact_id_and_reason_are_permitted(self) -> None:
        self.report(PASS + SKIP, 0)
        for case in (
            SKIP.replace("test_live", "test_live_more"),
            SKIP.replace("opt-in", "接続失敗"),
        ):
            self.report(PASS + case, 1)
        self.report(SKIP, 1)
        self.report(PASS + '<testcase name="failure"><failure/></testcase>', 1)

    def test_summary_cannot_inject_a_second_line(self) -> None:
        report = self.report(PASS + SKIP.replace("opt-in", "a&#10;| injected |"), 1)
        self.assertNotIn("\n| injected", report)

    def test_http_requires_execution_without_skips(self) -> None:
        self.assertIn("MCP HTTP", self.report(PASS, 0, None))
        self.report("", 1, None)
        self.report(PASS + SKIP, 1, None)
