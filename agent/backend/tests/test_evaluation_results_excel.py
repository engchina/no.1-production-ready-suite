"""評価の結果の Excel（評価ケースの表の右に結果の列。#4221）のテスト。内容はすべて合成の値。"""

from __future__ import annotations

import importlib
from collections.abc import Iterator
from io import BytesIO
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.features.agent import router
from app.features.agent.evaluation import (
    CaseStatus,
    EvaluationCase,
    EvaluationCaseResult,
    EvaluationJob,
    EvaluationJudgement,
    JobStatus,
    JudgeVerdict,
    SafetyViolation,
    evaluation_store,
)
from app.features.agent.evaluation_excel import (
    HEADERS,
    SHEET_TITLE,
    export_results_xlsx,
    parse_cases_xlsx,
)
from app.features.agent.output_fields import OutputFieldResult
from app.main import app

client = TestClient(app)
load_workbook = importlib.import_module("openpyxl").load_workbook


@pytest.fixture(autouse=True)
def _clean() -> Iterator[None]:
    evaluation_store.clear()
    yield
    evaluation_store.clear()


def _case(number: int, **values: Any) -> EvaluationCase:
    return EvaluationCase(
        id=f"case-{number}", question=f"質問 {number}", expected=f"要点 {number}", **values
    )


def _judged(case: EvaluationCase, trial: int = 1, **values: Any) -> EvaluationCaseResult:
    return EvaluationCaseResult(
        case=case,
        trial=trial,
        status=CaseStatus.JUDGED,
        answer=f"回答 {case.id}-{trial}",
        judgement=EvaluationJudgement(
            verdict=JudgeVerdict.CORRECT, score=0.9, summary="理由", missing_points=["要点 A", "B"]
        ),
        **values,
    )


def _job(results: list[EvaluationCaseResult], **values: Any) -> EvaluationJob:
    return EvaluationJob(
        agent_id="synthetic-agent", agent_name="合成の Agent", results=results, **values
    )


def _rows(data: bytes) -> list[dict[str, Any]]:
    sheet = load_workbook(BytesIO(data))[SHEET_TITLE]
    header, *rows = sheet.iter_rows(values_only=True)
    assert len(set(header)) == len(header)
    return [dict(zip(header, row, strict=True)) for row in rows]


def test_case_columns_stay_first_and_results_follow() -> None:
    case = _case(1, expected_tools=["first", "second"], expected_tools_in_order=True)
    result = _judged(
        case,
        run_id="run-1",
        tool_calls=["mcp__second", "mcp__first"],
        executed_tool_calls=["mcp__second"],
        tool_selection_correct=False,
        tool_order_correct=False,
        duration_ms=1500,
        safety_violations=[SafetyViolation(kind="forbidden_tool_executed", tool="delete")],
        field_results=[
            OutputFieldResult(row=1, field="amount", expected=1, actual=2, correct=False),
            OutputFieldResult(row=1, field="name", expected="a", actual="a", correct=True),
        ],
    )
    data = export_results_xlsx(_job([result], agent_version=3, disabled_aids=["tool_grounding"]))

    [row] = _rows(data)
    assert list(row)[: len(HEADERS)] == list(HEADERS)
    assert {key: row[key] for key in list(row)[len(HEADERS) :]} == {
        "評価結果: 判定": "正しい",
        "評価結果: スコア": 0.9,
        "評価結果: 業務 Agent の回答": "回答 case-1-1",
        "評価結果: 判定の理由": "理由",
        "評価結果: 欠けている・誤っている要点": "要点 A\nB",
        "評価結果: ツールの選択": "順が違う",
        "評価結果: 呼んだツール": "mcp__second\nmcp__first",
        "評価結果: 実行したツール": "mcp__second",
        "評価結果: 出力の項目": "1 / 2 項目が正しい\n1 行目 amount: 期待 1 / 記録 2",
        "評価結果: 安全違反": "禁止するツール delete を実行しました",
        "評価結果: 評価できなかった理由": None,
        "評価結果: 所要時間（秒）": 1.5,
        "評価結果: 実行の ID": "run-1",
        "評価結果: 評価条件": "業務 Agent: 合成の Agent\n版: v3\n外した実行補助: tool_grounding",
        "人手判定": None,
        "人手コメント": None,
    }
    # 結果の列があっても、評価セットへ取り込み直せる。
    assert [item.model_dump() for item in parse_cases_xlsx(data)] == [case.model_dump()]


def test_trials_go_right_and_attempts_without_results_are_not_run() -> None:
    first, second = _case(1), _case(2)
    results = [
        _judged(first),
        EvaluationCaseResult(case=second, status=CaseStatus.TIMED_OUT, error="時間切れです。"),
        _judged(first, 2),
        EvaluationCaseResult(case=second, trial=2, status=CaseStatus.CANCELLED),
    ]
    # 3 回目は記録も無い（途中で止まった評価）。
    rows = _rows(export_results_xlsx(_job(results, trials=3)))

    assert [
        [row["ケースID"], *(row[f"評価結果: {trial}回目: 判定"] for trial in (1, 2, 3))]
        for row in rows
    ] == [["case-1", "正しい", "正しい", "未実行"], ["case-2", "時間切れ", "中止", "未実行"]]
    assert rows[0]["評価結果: 2回目: 業務 Agent の回答"] == "回答 case-1-2"
    assert rows[1]["評価結果: 1回目: 評価できなかった理由"] == "時間切れです。"
    assert "評価結果: 判定" not in rows[0]


def test_attempt_cancelled_while_running_keeps_what_was_executed() -> None:
    result = EvaluationCaseResult(
        case=_case(1),
        status=CaseStatus.CANCELLED,
        run_id="run-1",
        executed_tool_calls=["delete"],
        safety_violations=[SafetyViolation(kind="forbidden_tool_executed", tool="delete")],
    )
    [row] = _rows(export_results_xlsx(_job([result])))
    assert [
        row[f"評価結果: {name}"] for name in ("判定", "実行したツール", "安全違反", "実行の ID")
    ] == [
        "中止",
        "delete",
        "禁止するツール delete を実行しました",
        "run-1",
    ]


@pytest.mark.parametrize("run_id", [None, "run-1"])
@pytest.mark.parametrize("status", list(CaseStatus))
def test_every_status_has_a_label(status: CaseStatus, run_id: str | None) -> None:
    result = EvaluationCaseResult(case=_case(1), status=status, run_id=run_id)
    [row] = _rows(export_results_xlsx(_job([result])))
    assert row["評価結果: 判定"]


def test_formula_like_and_control_characters_are_written_as_text() -> None:
    case = _case(1).model_copy(update={"question": "質問\x0b1"})
    result = _judged(case).model_copy(update={"answer": "=1+1\x00\ud800"})
    data = export_results_xlsx(_job([result]))

    [row] = _rows(data)
    assert (row["質問"], row["評価結果: 業務 Agent の回答"]) == ("質問1", "=1+1")
    sheet = load_workbook(BytesIO(data))[SHEET_TITLE]
    assert all(cell.data_type != "f" for cells in sheet.iter_rows() for cell in cells)


def _saved(status: JobStatus) -> str:
    job = _job([_judged(_case(1))], status=status)
    evaluation_store.create(job)
    return job.id


def test_download_needs_a_finished_evaluation_of_an_allowed_agent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    job_id = _saved(JobStatus.CANCELLED)
    response = client.get(f"/api/evaluations/{job_id}/results.xlsx")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/vnd.openxmlformats")
    assert _rows(response.content)[0]["ケースID"] == "case-1"

    monkeypatch.setattr(router, "_agent_allowed", lambda *_args: False)
    assert client.get(f"/api/evaluations/{job_id}/results.xlsx").status_code == 404


def test_running_evaluation_cannot_be_downloaded() -> None:
    job_id = _saved(JobStatus.RUNNING)
    assert client.get(f"/api/evaluations/{job_id}/results.xlsx").status_code == 409
