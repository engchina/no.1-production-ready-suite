"""明示参照の自動起点は質問・料金確認・全候補の再照合を必要とする。"""

from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.rag import graph_citation_plan, graph_citation_scope
from app.rag import graph_citations as service
from app.rag.graph_citation_scope import Candidate, CitationPreview, CitationSource
from app.security.permissions import MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS

URL = "/graph/citations"
AUTO = {"profile_id": "p", "question": "質問", "confirm_cost": True}
ROOT = Candidate("a", "s_" + "a" * 64, "節")
MANUAL = {"profile_id": "p", "kb_id": "a", "source_id": ROOT.source_id}


@pytest.fixture
def case(monkeypatch: pytest.MonkeyPatch) -> Mock:
    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    state = Mock(
        settings=Mock(graph_citation_policy_json="{}", graph_select_ai_hourly_calls=1),
        guard=AsyncMock(
            return_value=Mock(allowed=True, backend_degraded=False, sanitized_text="確認済み")
        ),
        scope=Mock(return_value={"b": "B", "a": "A"}),
        catalog=Mock(return_value=(ROOT,)),
        choose=AsyncMock(return_value=0),
        walk=AsyncMock(
            return_value=CitationPreview(
                sources=[
                    CitationSource(
                        kb_id=ROOT.kb_id,
                        source_id=ROOT.source_id,
                        index=0,
                        file_name=None,
                        section_path=None,
                        text="原文",
                    )
                ],
                edges=[],
                unresolved=[],
                truncated=False,
            )
        ),
    )
    monkeypatch.setattr(service, "OracleClient", lambda: Mock(_run_transaction=transaction))
    monkeypatch.setattr(service, "get_settings", lambda: state.settings)
    monkeypatch.setattr(service, "check_question_text", state.guard)
    monkeypatch.setattr(service, "get_profile_scope", state.scope)
    monkeypatch.setattr(graph_citation_scope, "catalog", state.catalog)
    monkeypatch.setattr(graph_citation_scope, "walk", state.walk)
    monkeypatch.setattr(graph_citation_plan, "choose", state.choose)
    app = FastAPI()
    app.include_router(api.router)
    state.client = TestClient(app)
    return state


def test_full_scope_and_checked_question(case: Mock) -> None:
    assert ROUTE_PERMISSIONS["POST", URL] == {MENU_GRAPH_SEARCH}
    assert case.client.post(URL, json=AUTO).json()["data"]["strategy"] == "select_ai"
    assert case.choose.await_args.args == ("p", ["a", "b"], "確認済み", ["節"])
    case.walk.assert_awaited_once_with("p", ["a", "b"], ROOT)


def test_manual_can_narrow_without_model(case: Mock) -> None:
    case.settings.graph_citation_policy_json = ""
    assert (
        case.client.post(URL, json={**MANUAL, "kb_ids": ["a"]}).json()["data"]["strategy"]
        == "manual"
    )
    case.walk.assert_awaited_once_with("p", ["a"], ROOT)
    case.choose.assert_not_awaited()
    case.guard.assert_not_awaited()


@pytest.mark.parametrize(
    "change",
    [
        {"confirm_cost": False},
        {"confirm_cost": 1},
        {"kb_ids": []},
        {"kb_id": "a"},
        {"question": ""},
    ],
)
def test_invalid_request(case: Mock, change: dict[str, object]) -> None:
    assert case.client.post(URL, json={**AUTO, **change}).status_code == 422
    case.choose.assert_not_awaited()


@pytest.mark.parametrize("reason", ["policy", "quota", "denied", "unknown", "guard"])
def test_reject_before_selection(case: Mock, reason: str) -> None:
    if reason == "policy":
        case.settings.graph_citation_policy_json = ""
    if reason == "quota":
        case.settings.graph_select_ai_hourly_calls = 0
    if reason == "denied":
        case.guard.return_value.allowed = False
    if reason == "guard":
        case.guard.return_value.backend_degraded = True
    payload = {**AUTO, "kb_ids": ["c"]} if reason == "unknown" else AUTO
    assert case.client.post(URL, json=payload).status_code == {"unknown": 404, "guard": 503}.get(
        reason, 422
    )
    case.choose.assert_not_awaited()
    case.walk.assert_not_awaited()


@pytest.mark.parametrize("index", [None, -1, 1])
def test_no_guess_when_selection_invalid(case: Mock, index: int | None) -> None:
    case.choose.return_value = index
    assert case.client.post(URL, json=AUTO).status_code == 422
    case.walk.assert_not_awaited()


def test_revoked_during_selection(case: Mock) -> None:
    case.scope.side_effect = [{"a": "A", "b": "B"}, {"a": "A"}]
    assert case.client.post(URL, json=AUTO).status_code == 404
    case.walk.assert_not_awaited()


def test_changed_before_response(case: Mock) -> None:
    case.catalog.side_effect = [(ROOT,), (ROOT,), ()]
    assert case.client.post(URL, json=AUTO).status_code == 404
    case.walk.assert_awaited_once()


@pytest.mark.parametrize("request_body", [AUTO, MANUAL])
def test_citation_source_key_is_returned(case: Mock, request_body: dict[str, Any]) -> None:
    response = case.client.post(URL, json=request_body)
    assert response.status_code == 200
    source = response.json()["data"]["sources"][0]
    assert (source["kb_id"], source["source_id"]) == (ROOT.kb_id, ROOT.source_id)
