"""工程の記録に、呼び出し側の累積の計測値（DB の SQL の回数など）の差分を足すこと（#1490）を検証する。"""

import unittest
from collections.abc import Callable
from typing import Any, Never

from rag_engine.generation.execution_record import StepMetrics, _execution_step, _structured_steps, bind_step_metrics


class StepMetricsTests(unittest.TestCase):
    def _run(self, provider: StepMetrics, body: Callable[[], None]) -> list[dict[str, Any]]:
        steps: list[dict[str, Any]] = []
        token = _structured_steps.set(steps)
        try:
            with bind_step_metrics(provider):
                body()
        finally:
            _structured_steps.reset(token)
        return steps

    def test_step_records_delta_of_cumulative_metrics(self) -> None:
        counters = {"db_execute_count": 3, "db_seconds": 0.5}

        def body() -> None:
            with _execution_step("回答生成フロー"):
                counters["db_execute_count"] += 1
                with _execution_step("文書検索"):
                    counters["db_execute_count"] += 2
                    counters["db_seconds"] += 0.25

        steps = self._run(lambda: dict(counters), body)
        by_name = {step["name"]: step for step in steps}
        self.assertEqual(by_name["文書検索"]["db_execute_count"], 2)
        self.assertEqual(by_name["文書検索"]["db_seconds"], 0.25)
        # 外側の工程は内側の分を含む。
        self.assertEqual(by_name["回答生成フロー"]["db_execute_count"], 3)
        # 入れ子の深さ（画面の処理の経過の字下げ。#2096）。
        self.assertEqual(by_name["回答生成フロー"]["depth"], 0)
        self.assertEqual(by_name["文書検索"]["depth"], 1)

    def test_nested_metrics_keep_only_kinds_that_grew_in_the_step(self) -> None:
        # SQL の種類ごとの回数・秒（#5184）。工程で増えた種類だけを、回数と秒の両方で残す。
        counters: dict[str, Any] = {
            "db_execute_count": 1,
            "db_by_label": {"native_ready": {"count": 1, "seconds": 0.5}},
        }

        def body() -> None:
            with _execution_step("文書検索"):
                counters["db_execute_count"] += 3
                counters["db_by_label"] = {
                    "native_ready": {"count": 1, "seconds": 0.5},
                    "keyword": {"count": 2, "seconds": 0.75},
                    "vector_exact": {"count": 1, "seconds": 0.0},
                }
            with _execution_step("回答生成"):
                pass

        def provider() -> dict[str, object]:
            return {"db_execute_count": counters["db_execute_count"], "db_by_label": counters["db_by_label"], "ignored": "text"}

        steps = self._run(provider, body)
        by_name = {step["name"]: step for step in steps}
        self.assertEqual(by_name["文書検索"]["db_execute_count"], 3)
        self.assertEqual(
            by_name["文書検索"]["db_by_label"],
            {"keyword": {"count": 2, "seconds": 0.75}, "vector_exact": {"count": 1, "seconds": 0.0}},
        )
        self.assertNotIn("ignored", by_name["文書検索"])
        # SQL の無い工程は、合計の 0 だけを残し種類ごとの値を足さない。
        self.assertEqual(by_name["回答生成"]["db_execute_count"], 0)
        self.assertNotIn("db_by_label", by_name["回答生成"])

    def test_without_provider_step_has_no_metrics(self) -> None:
        steps: list[dict[str, Any]] = []
        token = _structured_steps.set(steps)
        try:
            with _execution_step("文書検索"):
                pass
        finally:
            _structured_steps.reset(token)
        self.assertEqual(set(steps[0]), {"name", "depth", "status", "elapsed_seconds", "llm_calls"})

    def test_failing_provider_does_not_stop_the_step(self) -> None:
        def broken() -> Never:
            raise RuntimeError("metrics down")

        ran = []

        def body() -> None:
            with _execution_step("文書検索"):
                ran.append(True)

        steps = self._run(broken, body)
        self.assertEqual(ran, [True])
        self.assertEqual(steps[0]["status"], "complete")
        self.assertNotIn("db_execute_count", steps[0])


if __name__ == "__main__":
    unittest.main()
