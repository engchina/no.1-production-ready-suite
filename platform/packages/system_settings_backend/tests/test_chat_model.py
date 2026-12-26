"""チャットで選べるモデルの選択肢と検査（#7234）。"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from test_model import PAYLOAD, FakeSettings, make_client, make_store

from pr_system_settings.chat_model import build_chat_model_router, ensure_chat_model_selectable
from pr_system_settings.model import EnterpriseAiConfiguredModel


def _settings() -> SimpleNamespace:
    return SimpleNamespace(
        oci_enterprise_ai_models=[
            EnterpriseAiConfiguredModel(model_id="on", display_name="A", chat_selectable=True),
            EnterpriseAiConfiguredModel(model_id="off", display_name="B"),
            EnterpriseAiConfiguredModel(model_id="on-2", chat_selectable=True),
        ]
    )


def test_only_enabled_models_are_listed_without_connection_details() -> None:
    app = FastAPI()
    app.include_router(build_chat_model_router(get_settings=_settings))
    assert TestClient(app).get("/chat-models").json()["data"] == [
        {"model_id": "on", "display_name": "A"},
        {"model_id": "on-2", "display_name": "on-2"},
    ]


@pytest.mark.parametrize("model_id", ["off", "removed"])
def test_a_model_that_cannot_be_selected_is_rejected(model_id: str) -> None:
    with pytest.raises(HTTPException) as raised:
        ensure_chat_model_selectable(_settings(), model_id)
    assert raised.value.status_code == 422
    assert model_id in raised.value.detail


@pytest.mark.parametrize("model_id", [None, "", "on"])
def test_no_selection_and_enabled_model_pass(model_id: str | None) -> None:
    ensure_chat_model_selectable(_settings(), model_id)


def test_the_flag_is_saved_and_defaults_to_off(tmp_path: Path) -> None:
    client = make_client(FakeSettings(), make_store(tmp_path))
    payload = json.loads(json.dumps(PAYLOAD))
    payload["enterprise_ai"]["models"][0]["chat_selectable"] = True
    response = client.patch("/api/settings/model", json=payload)
    assert response.status_code == 200, response.text
    models = client.get("/api/settings/model").json()["data"]["settings"]["enterprise_ai"]["models"]
    assert [item["chat_selectable"] for item in models] == [True] + [False] * (len(models) - 1)
