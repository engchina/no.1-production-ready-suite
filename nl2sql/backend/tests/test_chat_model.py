"""利用者がチャットで選んだモデルを、そのジョブの生成に使う（#7234）。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
import test_mcp
from fastapi import HTTPException
from pr_system_settings.model import EnterpriseAiConfiguredModel
from test_mcp import _call, _run, _structured, _token, _Users
from test_nl2sql_job_runtime import _repository, _request, _wait_terminal, _worker
from test_sql_chat import RecordingClient
from test_sql_chat_job_execution import chat_turn, run

from app.features.mcp import tools as mcp_tools
from app.features.nl2sql import job_requirement
from app.features.nl2sql import router as nl2sql_router
from app.features.nl2sql.enterprise_ai_client import OciEnterpriseAiDirectClient
from app.features.nl2sql.job_requirement import RequirementDecision, RequirementOutput
from app.features.nl2sql.models import (
    FeedbackRating,
    HistoryItem,
    JobRequirementStep,
    JobStatus,
    Nl2SqlEngine,
)
from app.features.nl2sql.router import create_job
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.settings import get_settings

users = test_mcp.users


class ModelRecordingClient(RecordingClient):
    """生成のときに本物の client が使うモデルを記録する。"""

    def __init__(self) -> None:
        super().__init__()
        self.models: list[str] = []

    def generate(self, **kwargs: object) -> str:
        self.models.append(OciEnterpriseAiDirectClient(get_settings()).model_id())
        return super().generate(**kwargs)


def _models(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "oci_enterprise_ai_default_text_model", "default-model")
    monkeypatch.setattr(
        settings,
        "oci_enterprise_ai_models",
        [
            EnterpriseAiConfiguredModel(model_id="default-model"),
            EnterpriseAiConfiguredModel(model_id="chosen", chat_selectable=True),
        ],
    )


def test_job_uses_the_selected_model_only_for_that_turn(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "nl2sql_job_worker_mode", "external")
    _models(monkeypatch)
    client = ModelRecordingClient()
    service = _worker(_repository(), client)

    chosen = run(service, chat_turn().model_copy(update={"model_id": "chosen"}))
    assert chosen.status == JobStatus.DONE, chosen.error_message
    assert set(client.models) == {"chosen"}

    client.models.clear()
    run(service, chat_turn(previous=chosen.job_id))
    assert set(client.models) == {"default-model"}


@pytest.mark.parametrize("model_id", ["default-model", "removed"])
def test_a_model_that_cannot_be_selected_is_rejected(
    monkeypatch: pytest.MonkeyPatch, model_id: str
) -> None:
    _models(monkeypatch)
    monkeypatch.setattr("app.features.nl2sql.router._assert_profile_access", lambda *_a, **_k: None)
    request: Any = SimpleNamespace(state=SimpleNamespace(principal=None))
    with pytest.raises(HTTPException) as raised:
        create_job(chat_turn().model_copy(update={"model_id": model_id}), request)
    assert raised.value.status_code == 422


def test_mcp_job_uses_the_selected_model_after_the_default_model_confirms(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """MCP のジョブも、確認は既定のモデル、SQL の生成は選んだモデルで行う（#7352）。"""
    _models(monkeypatch)
    confirmed_with: list[str] = []

    def confirm(request: Any, **_kwargs: Any) -> RequirementDecision:
        confirmed_with.append(OciEnterpriseAiDirectClient(get_settings()).model_id())
        return RequirementDecision(
            requirement=RequirementOutput(session_id="", status="skipped"),
            job_request=request.model_copy(update={"requirement_step": None}),
        )

    monkeypatch.setattr(job_requirement, "decide_requirement", confirm)
    client = ModelRecordingClient()
    service = _worker(_repository(), client)
    request = _request().model_copy(
        update={"requirement_step": JobRequirementStep(), "model_id": "chosen"}
    )

    created = service.start_job(request, actor_user_uuid="user-1")
    job = _wait_terminal(service, created.job_id)

    assert job.status == JobStatus.DONE, job.error_message
    assert confirmed_with == ["default-model"]
    assert set(client.models) == {"chosen"}
    # 選んだモデルで作ったときと、選んでいないときは知らせない。Select AI は選択を使わない。
    assert mcp_tools._job_result(job).model_notice is None
    assert job.result is not None
    by_select_ai = job.model_copy(
        update={"result": job.result.model_copy(update={"engine": Nl2SqlEngine.SELECT_AI})}
    )
    assert "選んだモデルは使っていません" in str(mcp_tools._job_result(by_select_ai).model_notice)
    unselected = by_select_ai.model_copy(update={"model_id": None})
    assert mcp_tools._job_result(unselected).model_notice is None


def test_mcp_rejects_a_model_that_cannot_be_selected(
    monkeypatch: pytest.MonkeyPatch,
    users: _Users,
) -> None:
    _models(monkeypatch)
    user = users.create("chooser", permissions={"menu.query"}, allowed_profile_ids={"default"})
    arguments = {"question": "合成の質問", "profile_id": "default", "model_id": "default-model"}
    is_error, content = _structured(
        _run(_call("nl2sql_query", arguments), token=_token(user.user_uuid))
    )
    assert is_error is True
    assert content["status"] == 422


def test_agent_feedback_is_saved_only_for_the_owner_and_the_screen_operation(
    monkeypatch: pytest.MonkeyPatch,
    users: _Users,
) -> None:
    owner = users.create("rater", permissions={"menu.query"}, allowed_profile_ids={"default"})
    other = users.create("other", permissions={"menu.query"}, allowed_profile_ids={"default"})
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    service._history = [
        HistoryItem(
            id="history-1",
            question="合成の質問",
            engine=Nl2SqlEngine.SELECT_AI,
            generated_sql="SELECT 1 FROM DUAL",
            created_at="2026-12-28T00:00:00+00:00",
            profile_id="default",
            actor_user_uuid=owner.user_uuid,
        )
    ]
    monkeypatch.setattr(nl2sql_router, "nl2sql_service", service)
    monkeypatch.setattr(mcp_tools, "nl2sql_service", service)
    claims = {"purpose": mcp_tools.ANSWER_FEEDBACK_PURPOSE}
    # コメントの無い「違う」も受け取る（Agent のチャットの評価と同じ）。
    arguments = {"history_id": "history-1", "rating": "bad", "agent_answer": "combined"}
    call = _call("nl2sql_submit_answer_feedback", arguments)

    # Run の中の呼び出し（purpose 無し）と、他人の履歴は保存しない。
    for token, status in (
        (_token(owner.user_uuid), 403),
        (_token(other.user_uuid, claims=claims), 404),
    ):
        is_error, content = _structured(_run(call, token=token))
        assert is_error is True
        assert content["status"] == status
    [row] = service._history
    assert row.feedback_rating is None

    is_error, content = _structured(_run(call, token=_token(owner.user_uuid, claims=claims)))
    assert is_error is False, content
    [row] = service._history
    assert (row.feedback_rating, row.feedback_agent_answer) == (FeedbackRating.BAD, "combined")
    # 画面で付け直した評価には、Agent の印を残さない。
    service.save_feedback("history-1", FeedbackRating.GOOD, actor_user_uuid=owner.user_uuid)
    assert service._history[0].feedback_agent_answer is None
