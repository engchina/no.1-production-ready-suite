"""ジョブの中の SQL の生成前の確認（MCP の nl2sql_query。#6030）。

確認（LLM）が呼び出しの待ち時間を超えても、ジョブはすぐ作られて job_id を返せること、確認で
SQL を作らずに終えたジョブ（確認待ち・回答不可）が結果と実行履歴の行を残すことを、実の worker
（in-process）で確かめる。確認の中身の判定は `test_nl2sql_guided_clarification.py` が確かめる。
"""

from __future__ import annotations

import threading
from typing import Any

import pytest
from test_nl2sql_job_runtime import _PROFILE_ID, _repository, _request, _wait_terminal, _worker

from app.features.mcp.tools import _job_result
from app.features.nl2sql import job_requirement
from app.features.nl2sql.job_requirement import RequirementDecision, RequirementOutput
from app.features.nl2sql.models import (
    FeedbackRating,
    JobRequirementStep,
    JobStatus,
    JobStepStatus,
)
from app.features.nl2sql.service import HistoryNotRatableError


def _mcp_request() -> Any:
    return _request().model_copy(update={"requirement_step": JobRequirementStep()})


def _asking(session_id: str = "session-1") -> RequirementOutput:
    return RequirementOutput(session_id=session_id, status="needs_answer", remaining_count=1)


def test_slow_confirmation_returns_job_at_once_and_ends_waiting_for_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    entered = threading.Event()
    release = threading.Event()
    seen: list[dict[str, Any]] = []

    def slow(request: Any, **kwargs: Any) -> RequirementDecision:
        seen.append({"request": request, **kwargs})
        entered.set()
        assert release.wait(timeout=10), "テストが release しないまま timeout"
        return RequirementDecision(requirement=_asking(), outcome="needs_clarification")

    monkeypatch.setattr(job_requirement, "decide_requirement", slow)
    service = _worker(_repository())
    created = service.start_job(_mcp_request(), actor_user_uuid="user-1")
    # 確認（LLM）が終わる前に job_id を返し、ジョブは確認の間 running。
    assert entered.wait(timeout=10)
    running = service.get_job(created.job_id)
    assert running is not None and running.status == JobStatus.RUNNING
    assert _job_result(running).status == "running"
    release.set()
    job = _wait_terminal(service, created.job_id)

    assert seen[0]["actor_user_uuid"] == "user-1"
    assert seen[0]["apply_answer"] is True
    assert seen[0]["profile_assumes"] is False
    # SQL を作らずに終えたジョブ: 結果なし・段階はすべて飛ばした・確認の状態を残す。
    assert job.status == JobStatus.DONE and job.result is None
    assert job.requirement_outcome == "needs_clarification"
    assert {step.status for step in job.steps} == {JobStepStatus.SKIPPED}
    output = _job_result(job)
    assert output.job_id == created.job_id
    assert output.status == "needs_clarification"
    assert output.requirement is not None and output.requirement.session_id == "session-1"
    assert output.error_code is None

    # 実行履歴の行（確認待ち）。SQL・安全性の判定が無いので、完了の絞り込みと評価から外す。
    [row] = service.list_history().items
    assert row.run_status == "needs_clarification" and row.generated_sql == ""
    assert service.list_history(status="succeeded").items == []
    with pytest.raises(HistoryNotRatableError):
        service.save_feedback(row.id, rating=FeedbackRating.GOOD, actor_user_uuid="user-1")


def test_unanswerable_confirmation_ends_job_with_reason(monkeypatch: pytest.MonkeyPatch) -> None:
    def unanswerable(request: Any, **kwargs: Any) -> RequirementDecision:
        return RequirementDecision(
            requirement=_asking().model_copy(update={"status": "unanswerable"}),
            outcome="unanswerable",
            error_code=job_requirement.REQUIREMENT_UNANSWERABLE_CODE,
            error_message="範囲の表では答えられません。",
        )

    monkeypatch.setattr(job_requirement, "decide_requirement", unanswerable)
    service = _worker(_repository())
    created = service.start_job(_mcp_request(), actor_user_uuid="user-1")
    job = _wait_terminal(service, created.job_id)

    output = _job_result(job)
    assert output.status == "unanswerable"
    assert output.error_code == "REQUIREMENT_UNANSWERABLE"
    assert output.error_message == "範囲の表では答えられません。"
    [row] = service.list_history().items
    assert row.run_status == "unanswerable"


def test_confirmed_job_generates_with_decided_request(monkeypatch: pytest.MonkeyPatch) -> None:
    def ready(request: Any, **kwargs: Any) -> RequirementDecision:
        return RequirementDecision(
            requirement=RequirementOutput(session_id="", status="skipped", message="確認なし"),
            job_request=request.model_copy(update={"requirement_step": None}),
        )

    monkeypatch.setattr(job_requirement, "decide_requirement", ready)
    service = _worker(_repository())
    created = service.start_job(_mcp_request(), actor_user_uuid="user-1")
    job = _wait_terminal(service, created.job_id)

    # 確認で決めた要求で SQL を作り、確認の状態は結果と一緒に返す。
    assert job.status == JobStatus.DONE and job.result is not None
    assert job.requirement_outcome == ""
    output = _job_result(job)
    assert output.status == "done"
    assert output.requirement is not None and output.requirement.status == "skipped"
    stored = service._jobs[created.job_id]  # noqa: SLF001 - 確認を終えた要求を確かめる
    assert stored.request.requirement_step is None
    assert stored.request.profile_id == _PROFILE_ID
    [row] = service.list_history().items
    assert row.run_status == ""


def test_screen_jobs_skip_confirmation_step(monkeypatch: pytest.MonkeyPatch) -> None:
    def must_not_confirm(*_args: Any, **_kwargs: Any) -> RequirementDecision:
        raise AssertionError("確認の無いジョブで確認しない")

    monkeypatch.setattr(job_requirement, "decide_requirement", must_not_confirm)
    service = _worker(_repository())
    created = service.start_job(_request(), actor_user_uuid="user-1")
    job = _wait_terminal(service, created.job_id)
    assert job.status == JobStatus.DONE and job.requirement_result is None
