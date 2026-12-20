"""実モデルを呼ばずに週次集計と費用制限を確かめる。"""

import json
import os
import unittest
from contextlib import redirect_stdout
from datetime import UTC, datetime, timedelta
from io import StringIO
from pathlib import Path
from subprocess import CompletedProcess
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, patch

from scripts.live_integration.assess import assess

WEEK = datetime(2026, 1, 5, tzinfo=UTC)
SUCCESS = """database 成功
agent 成功
rag.embedding pass
rag.rerank pass
rag.vision_ocr pass
rag.wiki pass
rag.graph_search pass
rag.citations pass
rag 成功
nl2sql 成功
"""


@patch("subprocess.run")
class TestWeekly(unittest.TestCase):
    def test_disabled_and_started_week_do_not_trigger_calls(self, run: MagicMock) -> None:
        with TemporaryDirectory() as folder, patch.dict(os.environ, {}, clear=True):
            root = Path(folder)
            self.assertEqual(assess(root, WEEK), 2)
            os.environ["SUITE_LIVE_SYNTHETIC"] = "1"
            (root / "2026-W02.json").touch()
            self.assertEqual(assess(root, WEEK + timedelta(days=1)), 2)
        run.assert_not_called()

    @patch.dict(os.environ, {"SUITE_LIVE_SYNTHETIC": "1"})
    def test_regression_ignores_incomplete_weeks_and_raw_output(self, run: MagicMock) -> None:
        run.side_effect = [
            CompletedProcess([], 0, SUCCESS + "synthetic-private\n"),
            CompletedProcess([], 1, "database 失敗\n"),
            CompletedProcess([], 1, SUCCESS.replace("rag.citations pass", "rag.citations fail")),
        ]
        with TemporaryDirectory() as folder, redirect_stdout(StringIO()) as output:
            root = Path(folder)
            self.assertEqual(assess(root, WEEK), 0)
            self.assertEqual(assess(root, WEEK), 2)
            self.assertEqual(assess(root, WEEK + timedelta(weeks=1)), 1)
            self.assertEqual(assess(root, WEEK + timedelta(weeks=2)), 1)
            records = [json.loads(p.read_text()) for p in sorted(root.glob("*.json"))]
            self.assertNotIn("synthetic-private", str(records))
            self.assertNotIn("synthetic-private", output.getvalue())
        self.assertEqual(run.call_count, 3)
        self.assertEqual(records[0]["pass_percent"], 100)
        self.assertIsNone(records[1]["pass_percent"])
        self.assertEqual(records[2]["comparison_week"], "2026-W02")
        self.assertEqual(records[2]["delta_points"], -12.5)
        self.assertEqual(records[2]["regressed"], ["rag.citations"])

    @patch.dict(os.environ, {"SUITE_LIVE_SYNTHETIC": "1"})
    def test_zero_status_cannot_hide_missing_case(self, run: MagicMock) -> None:
        run.return_value = CompletedProcess([], 0, SUCCESS.replace("rag.wiki pass", ""))
        with TemporaryDirectory() as folder, redirect_stdout(StringIO()):
            self.assertEqual(assess(Path(folder), WEEK), 1)
