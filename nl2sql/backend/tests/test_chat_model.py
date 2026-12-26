"""利用者がチャットで選んだモデルを、そのジョブの生成に使う（#7234）。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from pr_system_settings.model import EnterpriseAiConfiguredModel
from test_nl2sql_job_runtime import _repository, _worker
from test_sql_chat import RecordingClient
from test_sql_chat_job_execution import chat_turn, run

from app.features.nl2sql.enterprise_ai_client import OciEnterpriseAiDirectClient
from app.features.nl2sql.models import JobStatus
from app.features.nl2sql.router import create_job
from app.settings import get_settings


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
