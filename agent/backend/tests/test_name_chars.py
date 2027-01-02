"""名前・説明に使えない文字の検査（#7988）。入力でだけ断り、保存済みのものは読める。"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel, ValidationError

from app.features.agent.automations import Automation, AutomationRequest
from app.features.agent.evaluation import EvaluationSet, EvaluationSetRequest
from app.features.agent.router import (
    AgentSkillCreate,
    AgentSkillPatch,
    McpConnectionCreate,
    McpConnectionPatch,
)
from app.features.agent.runtime import (
    AgentProfile,
    AgentProfileCreate,
    AgentProfilePatch,
    ThreadUpdateRequest,
)
from app.main import app

_CASES = [{"id": "case-1", "question": "質問", "expected": "期待"}]
_AUTOMATION = {"agent_id": "agent-1", "goal": "目標"}
_EVALUATION = {"agent_id": "agent-1", "cases": _CASES}


@pytest.mark.parametrize(
    ("model", "values", "field"),
    [
        (AgentProfileCreate, {"id": "agent-1"}, "name"),
        (AgentProfilePatch, {}, "name"),
        (AgentSkillCreate, {"id": "skill-1"}, "name"),
        (AgentSkillPatch, {}, "name"),
        (McpConnectionCreate, {"server_id": "server-1"}, "label"),
        (McpConnectionPatch, {}, "label"),
        (AutomationRequest, _AUTOMATION, "name"),
        (EvaluationSetRequest, _EVALUATION, "name"),
        (ThreadUpdateRequest, {}, "title"),
    ],
)
def test_names_reject_unusable_chars(
    model: type[BaseModel], values: dict[str, Any], field: str
) -> None:
    for char in ("\n", "\x00", "\u200b", "\u202e", "\ud83d"):
        with pytest.raises(ValidationError, match="名前に使えない文字"):
            model.model_validate({**values, field: f"名前{char}A"})
    model.model_validate({**values, field: "名前 👨\u200d👩\u200d👧"})


@pytest.mark.parametrize(
    ("model", "values"),
    [
        (AgentProfileCreate, {"id": "agent-1", "name": "名前"}),
        (AgentProfilePatch, {}),
        (AgentSkillCreate, {"id": "skill-1", "name": "名前"}),
        (AgentSkillPatch, {}),
        (EvaluationSetRequest, {**_EVALUATION, "name": "名前"}),
    ],
)
def test_descriptions_keep_line_breaks(model: type[BaseModel], values: dict[str, Any]) -> None:
    parsed = model.model_validate({**values, "description": "1 行目\r\n2 行目\u200b"})
    assert parsed.model_dump()["description"] == "1 行目\r\n2 行目\u200b"
    for char in ("\x00", "\ud83d"):
        with pytest.raises(ValidationError, match="使えない文字（制御文字など）"):
            model.model_validate({**values, "description": f"説明{char}"})


@pytest.mark.parametrize(
    ("model", "values"),
    [
        (AgentProfile, {"id": "agent-1"}),
        (
            Automation,
            {**_AUTOMATION, "run_as_user_uuid": "user-1", "created_by_user_uuid": "user-1"},
        ),
        (EvaluationSet, _EVALUATION),
    ],
)
def test_saved_names_are_still_readable(model: type[BaseModel], values: dict[str, Any]) -> None:
    saved = model.model_validate({**values, "name": "保存\u200b済み\n"})
    assert "保存\u200b済み" in saved.model_dump()["name"]


def test_broken_char_is_422_in_japanese_not_500() -> None:
    """外部接続は 500、スキルは 409 と英語の文になっていた。"""
    client = TestClient(app, raise_server_exceptions=False)
    for path, body in (
        ("/api/agents", '{"id":"agent-broken","name":"A\\ud83d"}'),
        ("/api/skills", '{"id":"skill-broken","name":"A\\ud83d"}'),
        ("/api/settings/mcp-connections", '{"server_id":"server-broken","label":"A\\ud83d"}'),
    ):
        response = client.post(path, content=body, headers={"Content-Type": "application/json"})
        assert response.status_code == 422, (path, response.text)
        assert response.json()["error_messages"] == [
            "名前に使えない文字（改行や見えない文字など）が含まれています。入力し直してください。"
        ]
