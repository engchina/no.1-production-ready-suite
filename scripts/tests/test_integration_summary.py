"""合成レポートから実行数とジョブの判定を確かめる。"""

from __future__ import annotations

import io
import json
import os
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts.integration_results import main


class SummaryTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.source = Path(directory.name) / "report"
        self.output = Path(directory.name) / "counts.json"

    def collect(self, kind: str, source: str, expected: int = 0) -> str:
        if kind != "browser":
            self.source.write_text(source, encoding="utf-8")
            source = str(self.source)
        with redirect_stdout(io.StringIO()) as log:
            self.assertEqual(main([kind, source, str(self.output)]), expected)
        self.assertNotIn("INJECT", log.getvalue())
        if not self.output.exists():
            return ""
        raw = self.output.read_text(encoding="utf-8")
        self.assertNotIn("INJECT", raw)
        self.assertNotIn("\n", raw)
        return raw

    def summary(self, jobs: dict[str, object], *names: str, expected: int = 0) -> str:
        with (
            patch.dict(os.environ, TEST_RESULTS=json.dumps(jobs)),
            redirect_stdout(io.StringIO()) as log,
        ):
            self.assertEqual(main(["ci-summary", *names]), expected)
        self.assertNotIn("INJECT", log.getvalue())
        return log.getvalue()

    def test_junit(self) -> None:
        raw = self.collect(
            "junit",
            """<testsuites><testsuite>
        <testcase name="INJECT"/><testcase><skipped/></testcase>
        <testcase><skipped type="pytest.xfail"/></testcase></testsuite>
        <testsuite><testcase><failure/></testcase><testcase><error/></testcase>
        </testsuite></testsuites>""",
            1,
        )
        report = self.summary(
            {"http": {"result": "failure", "outputs": {"counts": raw}}},
            "http",
            expected=1,
        )
        self.assertIn("ジョブ失敗", report)
        self.assertIn("| 5 | 4 | 1 | 1 | 1 | 1 | 1 | 0 |", report)

    def test_missing_zero_and_skipped(self) -> None:
        self.assertEqual(main(["junit", str(self.source), str(self.output)]), 1)
        for cases in ("", "<testcase><skipped/></testcase>"):
            raw = self.collect("junit", f"<testsuite>{cases}</testsuite>", 1)
            self.summary(
                {"http": {"result": "success", "outputs": {"counts": raw}}},
                "http",
                expected=1,
            )

    def test_invalid_documents(self) -> None:
        for xml in (
            "<!DOCTYPE testsuite><testsuite><testcase/></testsuite>",
            "<testsuite>",
            "<root/>",
        ):
            self.assertEqual(self.collect("junit", xml, 1), "")
        self.assertEqual(self.collect("playwright", '{"stats":{}}', 1), "")

    def test_smoke_and_browser(self) -> None:
        raw = self.collect(
            "playwright",
            '{"stats":{"expected":2,"unexpected":0,"flaky":1,"skipped":4},"suites":["INJECT"]}',
        )
        browser = self.collect("browser", "success")
        report = self.summary(
            {
                "agent-e2e": {"result": "success", "outputs": {"counts": raw}},
                "rag-browser-oracle": {
                    "result": "success",
                    "outputs": {"counts": browser},
                },
                "other": {"result": "skipped"},
                "INJECT": {},
            },
            "agent-e2e",
            "rag-browser-oracle",
            "other",
        )
        self.assertIn("| 件（模擬 API） | 7 | 3 | 2 | 0 | 0 | 0 | 4 | 1 |", report)
        self.assertIn("| ジョブ | 1 | 1 | 1 |", report)
        self.assertIn("| other | 未実行 |", report)
        for outcome in ("failure", "cancelled", "skipped"):
            self.collect("browser", outcome, 1)
        self.collect(
            "playwright",
            '{"stats":{"expected":0,"unexpected":1,"flaky":0,"skipped":0}}',
            1,
        )

    def test_both_shards_required(self) -> None:
        raw = self.collect("junit", "<testsuite><testcase/></testsuite>")
        outputs = {"counts": raw}
        jobs: dict[str, object] = {"rag-oracle": {"result": "success", "outputs": outputs}}
        self.assertIn("欠損", self.summary(jobs, "rag-oracle", expected=1))
        outputs["counts2"] = raw
        self.assertIn("2/2", self.summary(jobs, "rag-oracle"))

    def test_untrusted_output(self) -> None:
        raw = json.loads(self.collect("browser", "success"))
        for value in ("INJECT", True, -1, 0.5):
            raw["passed"] = value
            job = {"result": "success", "outputs": {"counts": json.dumps(raw)}}
            self.assertIn("不正", self.summary({"http": job}, "http", expected=1))
        self.summary({}, "http", expected=1)
