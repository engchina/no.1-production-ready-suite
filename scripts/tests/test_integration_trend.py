"""合成した GitHub Actions の結果からジョブの推移を確認する。"""

import json
import unittest
from unittest.mock import patch

from scripts.integration_trend import Job, fetch, report


def job(status: str, attempt: int = 1, end: int = 20) -> Job:
    return Job(
        name="Suite / MCP HTTP",
        run_attempt=attempt,
        conclusion=status,
        started_at="2026-01-01T00:00:00Z",
        completed_at=f"2026-01-01T00:00:{end:02d}Z",
    )


class TrendTest(unittest.TestCase):
    def test_retries_and_coverage(self) -> None:
        shard = job("success")
        shard["name"] = "RAG / Oracle / Oracle integration (0)"
        text = report(
            {
                1: [job("success", 2, 30), job("timed_out")],
                2: [job("success")],
                3: [job("cancelled")],
                4: [job("success", 2), job("failure", 3)],
                5: [job("skipped")],
                6: [shard],
            }
        )
        self.assertIn("| Suite / MCP HTTP | 2 | 1 | 1 | 1 | 2 | 25 | 30 |", text)
        self.assertIn(
            "| RAG / Oracle / Oracle integration (0) | 1 | 0 | 0 | 0 | 5 | 20 | 20 |", text
        )
        self.assertIn("| RAG / Oracle / Oracle integration (1) | 0 | 0 | 0 | 0 | 6 | — | — |", text)

    def test_fetch_all_attempts(self) -> None:
        first, last = job("failure"), job("success", 2)
        responses = [
            json.dumps({"workflow_runs": [{"id": 42}]}),
            json.dumps([{"jobs": [first]}, {"jobs": [last]}]),
        ]
        with patch("subprocess.check_output", side_effect=responses) as call:
            self.assertEqual(fetch(1), {42: [first, last]})
        self.assertIn("filter=all", call.call_args.args[0][2])
        self.assertIn("--paginate", call.call_args.args[0])

    def test_missing_history(self) -> None:
        with (
            patch("subprocess.check_output", return_value='{"workflow_runs": []}'),
            self.assertRaises(ValueError),
        ):
            fetch(1)

    def test_invalid_timestamp(self) -> None:
        bad = job("success")
        bad["completed_at"] = "2025-01-01T01:00:00Z"
        with self.assertRaises(ValueError):
            report({1: [bad]})
