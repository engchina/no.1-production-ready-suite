"""判定の一致（期待する判定と、回答が述べた判定。#7147）。"""

from __future__ import annotations

import importlib
from collections.abc import Mapping, Sequence
from io import BytesIO
from typing import Any

import pytest

from app.rag.evaluation import (
    EvaluationRunner,
    VerdictReader,
    _case_result,
    summarize_case_results,
)
from app.rag.evaluation_results_excel import evaluation_results_xlsx
from app.schemas.evaluation import (
    EvaluationCase,
    EvaluationMetrics,
    EvaluationResultExportRequest,
    EvaluationThresholds,
)
from app.schemas.search import SearchDiagnostics, SearchRequest, SearchResponse

openpyxl: Any = importlib.import_module("openpyxl")


def _response(answer: str, **answer_diagnostics: Any) -> SearchResponse:
    return SearchResponse(
        answer=answer,
        citations=[],
        trace_id="trace-1",
        guardrail_warnings=[],
        elapsed_ms=1.0,
        diagnostics=SearchDiagnostics(answer=answer_diagnostics or None),
    )


class _Pipeline:
    """質問ごとの固定の回答を返す。"""

    def __init__(self, answers: Mapping[str, SearchResponse]) -> None:
        self.answers = answers

    async def run(
        self, request: SearchRequest, trace_id: str | None = None, progress_callback: Any = None
    ) -> SearchResponse:
        return self.answers[request.query]


class _Reader:
    """回答の文字に含まれる判定を返す偽の読み取り。渡された入力を残す。"""

    def __init__(self, failure: Exception | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.failure = failure

    async def __call__(
        self,
        *,
        evaluation_input: Any,
        verdicts: Sequence[str],
        timeout_seconds: float,
        judge_model_id: str,
    ) -> Mapping[str, object]:
        self.calls.append({"input": evaluation_input, "verdicts": list(verdicts)})
        if self.failure is not None:
            raise self.failure
        answer = evaluation_input["actual_responses"][-1]["answer_text"]
        stated = next((value for value in verdicts if answer.startswith(value)), None)
        return {"status": "completed", "verdict": stated, "evidence": answer if stated else ""}


def _case(case_id: str, **extra: Any) -> EvaluationCase:
    return EvaluationCase.model_validate({"id": case_id, "query": f"質問 {case_id}", **extra})


async def _run(
    cases: list[EvaluationCase],
    answers: list[SearchResponse],
    reader: VerdictReader,
    **options: Any,
) -> EvaluationMetrics:
    pipeline = _Pipeline(dict(zip([case.query for case in cases], answers, strict=True)))
    runner = EvaluationRunner(pipeline=pipeline, verdict_reader=reader)
    return await runner.run(cases=cases, **options)


async def test_reversed_conclusion_changes_the_verdict_match_but_not_the_pass() -> None:
    """結論だけを逆にすると一致が 1 から 0 に変わる。合否・閾値には入らない。"""
    cases = [
        _case("a", expected_verdict="可", standard_answer="可。届出が済んでいるため。"),
        _case("b", expected_verdict="否"),
    ]
    thresholds = EvaluationThresholds()
    right = await _run(
        cases,
        [_response("可。届出が済んでいるため。"), _response("否。期限を過ぎたため。")],
        _Reader(),
        thresholds=thresholds,
    )
    wrong = await _run(
        cases,
        [_response("否。届出が済んでいるため。"), _response("否。期限を過ぎたため。")],
        _Reader(),
        thresholds=thresholds,
    )

    assert [item.verdict_accuracy for item in right.case_results] == [1.0, 1.0]
    assert [item.verdict_accuracy for item in wrong.case_results] == [0.0, 1.0]
    assert right.verdict_summary is not None and right.verdict_summary.macro_f1 == 1.0
    assert wrong.verdict_accuracy == 0.5
    assert wrong.verdict_summary is not None
    assert wrong.verdict_summary.macro_f1 == pytest.approx((0 + 2 / 3) / 2)
    assert (right.passed, right.failure_reason_counts) == (wrong.passed, {})
    assert "verdict_accuracy" not in wrong.applied_thresholds


async def test_reader_never_receives_the_expected_verdict_or_standard_answer() -> None:
    """渡すのは質問・回答と、その評価の判定の全部（値の順）だけ。期待する判定の無い問は呼ばない。

    決定 D-7147 を確かめる。
    """
    reader = _Reader()
    await _run(
        [
            _case("a", expected_verdict="否", standard_answer="標準回答の秘密の文"),
            _case("b", expected_verdict="可"),
            _case("c", standard_answer="標準回答"),
        ],
        [_response("否"), _response("可"), _response("可")],
        reader,
    )
    assert len(reader.calls) == 2
    for call in reader.calls:
        assert set(call["input"]) == {"question", "actual_responses"}
        assert "秘密" not in str(call)
    assert reader.calls[0]["verdicts"] == reader.calls[1]["verdicts"] == ["可", "否"]


async def test_unstated_is_a_mismatch_and_a_failed_reading_is_not_measured() -> None:
    case = _case("a", expected_verdict="可")
    unstated = await _run([case], [_response("資料から確定できません。")], _Reader())
    assert unstated.verdict_accuracy == 0.0
    assert unstated.verdict_summary is not None and unstated.verdict_summary.unstated_count == 1

    for failure, status in ((RuntimeError("合成の失敗"), "error"), (TimeoutError(), "timeout")):
        failed = await _run([case], [_response("可")], _Reader(failure))
        reading = failed.case_results[0].verdict_reading
        assert reading is not None and reading.status == status
        assert "合成の失敗" not in (reading.message or "")
        assert failed.verdict_accuracy is None and failed.verdict_summary is None


async def test_fallback_answer_is_unstated_without_calling_the_model() -> None:
    """参考情報へ退避した回答の原文の抜粋を、回答の結論と読まない。"""
    reader = _Reader()
    result = await _run(
        [_case("a", expected_verdict="可")],
        [_response("可と書かれた資料の抜粋", generation_failure={"type": "synthetic"})],
        reader,
    )
    assert reader.calls == []
    assert result.verdict_accuracy == 0.0


async def test_values_that_differ_only_in_case_are_one_verdict() -> None:
    reader = _Reader()
    result = await _run(
        [_case("a", expected_verdict="Yes"), _case("b", expected_verdict="yes")],
        [_response("Yes"), _response("Yes")],
        reader,
    )
    assert reader.calls[0]["verdicts"] == ["Yes"]
    assert result.verdict_accuracy == 1.0


@pytest.mark.parametrize(
    ("query", "standard", "answer"),
    [
        ("合同是否有效？", "合同无效。", "合同无效。"),
        ("A 条款 2024 是否适用？", "不适用", "不适用"),
    ],
)
def test_chinese_overlap_compares_characters(query: str, standard: str, answer: str) -> None:
    """中国語は漢字 1 字ずつ。1 字を変えると、残りの字は一致のまま数える。"""
    case = EvaluationCase(id="a", query=query, standard_answer=standard)
    same = _case_result(case, _response(answer), None)
    assert same.bleu_4 == same.rouge_l == pytest.approx(1.0)
    changed = _case_result(case, _response("甲" + answer.rstrip("。")[1:]), None)
    length = len(answer.rstrip("。"))
    assert changed.rouge_l == pytest.approx((length - 1) / length)


def test_kana_in_the_question_keeps_the_japanese_tokens(monkeypatch: pytest.MonkeyPatch) -> None:
    """標準回答が漢字だけでも、質問にかながあれば日本語の分割のまま。"""
    seen: list[str] = []

    def tokens(text: str) -> list[str]:
        seen.append(text)
        return [text]

    monkeypatch.setattr("app.rag.evaluation.surface_tokens", tokens)
    case = EvaluationCase(id="a", query="締め日はいつですか？", standard_answer="毎月末日")
    _case_result(case, _response("毎月末日"), None)
    assert seen == ["毎月末日", "毎月末日"]


async def test_results_workbook_shows_verdicts() -> None:
    cases = [
        _case("a", expected_verdict="可"),
        _case("b", expected_verdict="否"),
        _case("c", expected_verdict="否"),
    ]
    metrics = await _run(
        cases, [_response("可"), _response("可"), _response("確定できません")], _Reader()
    )
    book = openpyxl.load_workbook(
        BytesIO(evaluation_results_xlsx(metrics, EvaluationResultExportRequest(cases=cases)))
    )
    sheet = book["結果"]
    headers = [cell.value for cell in sheet[1]]
    first = headers.index("期待する判定")
    assert headers[first:] == ["期待する判定", "回答が述べた判定"]
    assert [tuple(cell.value for cell in row[first:]) for row in sheet.iter_rows(min_row=2)] == [
        ("可", "可"),
        ("否", "可"),
        ("否", "述べていない"),
    ]
    overview = {row[0].value: row[1].value for row in book["概要"].iter_rows()}
    assert overview["判定の正解率（参考）"] == pytest.approx(1 / 3)
    assert overview["判定の F1 の平均（参考）"] == pytest.approx(1 / 3)
    rows = [tuple(cell.value for cell in row) for row in book["判定の一致"].iter_rows()]
    assert rows == [
        ("判定の値", "期待した件数", "回答した件数", "適合率", "再現率", "F1"),
        ("可", 1, 2, 0.5, 1, pytest.approx(2 / 3)),
        ("否", 2, 0, "未評価", 0, 0),
    ]


def test_stored_results_without_the_new_fields_still_load() -> None:
    """保存済みの結果は、判定の項目が無くても、消した「分類」の項目（#7492）があっても読める。"""
    group = {"case_count": 1, "metrics": {"mrr": 0.5}, "verdict_macro_f1": None}
    case = {"case_id": "a", "trace_id": "t", "elapsed_ms": 1, "group": "甲"}
    saved = EvaluationMetrics.model_validate(
        {"case_count": 1, "mrr": 0.5, "group_breakdown": {"甲": group}, "case_results": [case]}
    )
    assert saved.verdict_summary is None
    assert "甲" not in saved.model_dump_json()
    assert summarize_case_results([]).verdict_summary is None
    book = openpyxl.load_workbook(
        BytesIO(evaluation_results_xlsx(saved, EvaluationResultExportRequest()))
    )
    assert "判定の一致" not in book.sheetnames
