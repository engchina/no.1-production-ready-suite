"""評価の案内すべき画面の入力と、ナレッジベースとプロファイルの比較のテスト（#2402）。

画面の名前・回答・根拠は合成の内容（業務の内容は書かない）。
"""

from collections.abc import Mapping, Sequence
from typing import Any

import pytest

from app.main import app
from app.rag.evaluation import EvaluationRunner, score_case_answers
from app.rag.pipeline import SearchStageProgressCallback
from app.schemas.evaluation import (
    EvaluationAnswerJudgement,
    EvaluationCase,
    EvaluationScreen,
)
from app.schemas.search import RetrievedChunk, SearchDiagnostics, SearchRequest, SearchResponse
from tests.support import AsgiTestClient

client = AsgiTestClient(app)

SCREEN_A = EvaluationScreen(name="画面A", aliases=["エー画面"])
SCREEN_B = EvaluationScreen(name="画面B")


def _chunk(text: str, chunk_id: str = "doc-1:0") -> RetrievedChunk:
    return RetrievedChunk(document_id="doc-1", chunk_id=chunk_id, text=text, score=1.0)


def _response(
    answer: str,
    *,
    citations: Sequence[RetrievedChunk] = (),
    answer_details: Mapping[str, Any] | None = None,
    trace_id: str = "trace-1",
) -> SearchResponse:
    return SearchResponse(
        answer=answer,
        citations=list(citations) or [_chunk("本文")],
        trace_id=trace_id,
        guardrail_warnings=[],
        elapsed_ms=1.0,
        diagnostics=SearchDiagnostics(answer=dict(answer_details or {"outcome": "answered"})),
    )


def _case(*screens: EvaluationScreen, **kwargs: Any) -> EvaluationCase:
    return EvaluationCase(
        id=kwargs.pop("id", "case-1"),
        query="設定を変えるには？",
        relevant_document_ids=["doc-1"],
        required_answer_points=[screen.name for screen in screens],
        **kwargs,
    )


# ---- ケースの採点と集計 --------------------------------------------------------------------


def test_case_scoring_records_outcome_and_scores_only_correctness() -> None:
    """自己申告の対応は記録だけにし、確認・保留の期待は標準回答の正確性で採点する。

    決定 D-7147（rag/docs/decisions/D-7147-evaluation-verdict-reading.md）を確かめる。
    """
    refused = score_case_answers(
        _case(SCREEN_A, standard_answer="画面A で設定を変えます。"),
        [(_response("確認できません", answer_details={"outcome": "insufficient_evidence"}), {})],
        EvaluationAnswerJudgement(status="completed", answer_correctness=0),
    )
    clarification = SearchResponse(
        answer="どちらの場合ですか？",
        citations=[],
        trace_id="trace-2",
        elapsed_ms=1,
        diagnostics=SearchDiagnostics(answer={"outcome": "needs_clarification"}),
    )
    asked = score_case_answers(
        _case(SCREEN_A, standard_answer="どちらの場合かを確認してから案内します。"),
        [(clarification, {})],
        EvaluationAnswerJudgement(status="completed", answer_correctness=1),
    )
    assert refused.answer_correctness == 0
    assert "answer_failed" in refused.failure_reasons
    assert refused.observed_outcome == "insufficient_evidence"
    assert asked.answer_correctness == 1
    assert "answer_failed" not in asked.failure_reasons
    assert asked.observed_outcome == "needs_clarification"
    assert "response_decision_accuracy" not in asked.model_dump()


class _ScreenPipeline:
    def __init__(self, answer: str) -> None:
        self.answer = answer

    async def run(
        self,
        request: SearchRequest,
        trace_id: str | None = None,
        progress_callback: SearchStageProgressCallback | None = None,
    ) -> SearchResponse:
        del request, progress_callback
        return _response(self.answer, trace_id=trace_id or "trace")


async def test_runner_keeps_case_when_screen_judge_fails() -> None:
    async def judge(**_: object) -> Mapping[str, Any]:
        raise RuntimeError("judge down")

    metrics = await EvaluationRunner(
        pipeline=_ScreenPipeline("設定を開いて変更します。"), answer_judge=judge
    ).run(cases=[_case(SCREEN_A, standard_answer="設定の画面で変更する。")], top_k=5)
    result = metrics.case_results[0]
    assert result.status == "success"
    assert result.answer_correctness is None
    assert result.answer_evaluation is not None and result.answer_evaluation.status == "error"
    assert result.failure_reasons == ["answer_evaluation_error"]
    assert metrics.passed is False


# ---- 案内すべき画面のスキーマ ----------------------------------------------------------------


def test_screen_schema_cleans_aliases_and_rejects_blank_name() -> None:
    screen = EvaluationScreen(name=" 画面A ", aliases=[" エー画面 ", "", "エー画面"])
    assert screen.name == "画面A" and screen.aliases == ["エー画面"]
    with pytest.raises(ValueError):
        EvaluationScreen(name="  ")
