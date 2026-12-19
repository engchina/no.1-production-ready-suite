"""外部サービスを起動せず、実行条件と生成 SQL の制約を確認する。"""

import os
import unittest
from subprocess import CompletedProcess
from unittest.mock import MagicMock, patch

from scripts.live_integration import run
from scripts.live_integration.nl2sql import check_sql


class LiveTests(unittest.TestCase):
    @patch.dict(os.environ, {}, clear=True)
    @patch("subprocess.run")
    def test_disabled_and_invalid(self, execute: MagicMock) -> None:
        self.assertEqual(run.main([]), 2)
        os.environ["SUITE_LIVE_SYNTHETIC"] = "1"
        self.assertEqual(run.main(["agent", "agent"]), 2)
        self.assertEqual(run.main(["unknown"]), 2)
        execute.assert_not_called()

    @patch.dict(os.environ, {"SUITE_LIVE_SYNTHETIC": "1"})
    @patch("subprocess.run")
    def test_failed_database_and_missing_service(self, execute: MagicMock) -> None:
        execute.return_value = CompletedProcess([], 1)
        self.assertEqual(run.main([]), 1)
        self.assertEqual(execute.call_count, 1)
        execute.side_effect = [CompletedProcess([], n) for n in (0, 0, 2, 0)]
        self.assertEqual(run.main([]), 1)
        self.assertEqual(execute.call_count, 5)

    def test_only_synthetic_aggregate(self) -> None:
        sql = "SELECT SUM(amount) AS total FROM A.T"
        check_sql(sql, "A", "T")
        for other in (
            sql + "; SELECT 1",
            sql + " JOIN B.T",
            sql + "T",
            "SELECT * FROM A.T",
        ):
            with self.assertRaises(ValueError):
                check_sql(other, "A", "T")
