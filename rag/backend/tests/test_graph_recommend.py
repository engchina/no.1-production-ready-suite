"""原文の推薦は、本人が選んだ原文だけを送り、利用枠を一度だけ使用する。"""

import json
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import replace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.clients import graph_limits
from app.clients.graph_authorized import AuthorizedGraph
from app.rag import graph_citation_plan
from app.rag import graph_recommend as rec
from app.rag.graph_search import _id
from app.security.permissions import MENU_CHAT, MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS
from tests.test_graph_citation_scope import node
from tests.test_reference_expansion_plan import chunk

URL = "/graph/citations/recommend"


@pytest.fixture
def case(monkeypatch: pytest.MonkeyPatch) -> Mock:
    rows = [chunk("a", "第一章"), chunk("b", "第二章"), chunk("c", "第三章")]
    other = chunk("d", "第二章")
    other.document_id = "other-doc"
    rows.append(other)
    nodes = []
    for i, row in enumerate(rows):
        row.text = f"本文 {i}"
        row.metadata["chunk_set_id"] = "version-a"
        nodes.append(node("A" if i == 0 else "B", row, i))
    ids = [
        _id(n, "s", r.document_id, "version-a", r.chunk_id)
        for n, r in zip(nodes, rows, strict=True)
    ]
    settings = Mock(
        rag_chat_enabled=True,
        graph_recommend_hourly_calls=2,
        graph_recommend_low_effort_model="",
        db_read_timeout_seconds=30,
    )
    policy = Mock(generation_model="test", generation_region="us-chicago-1")
    policy.model_dump.side_effect = lambda: dict(model=policy.generation_model)
    state = Mock(
        settings=settings,
        policy=policy,
        context=Mock(user_uuid="u", tenant_id_hash="a"),
        user=Mock(),
        guard=AsyncMock(
            return_value=Mock(allowed=True, backend_degraded=False, sanitized_text="質問")
        ),
        data=dict(profile_id="p", kb_ids=["A", "B"], source_ids=ids[:2], question="質問"),
        scope=Mock(return_value={"A": "甲", "B": "乙"}),
        load=Mock(return_value=AuthorizedGraph(tuple(nodes), (), False)),
        rows=rows,
        ids=ids,
        generate=Mock(return_value={"proposal": '{"choices":[[1],[2]]}'}),
        reserve=Mock(side_effect=lambda *a, **kw: kw["validate"]()),
    )
    state.user.has_permission.return_value = True

    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    monkeypatch.setattr(rec, "OracleClient", lambda: Mock(_run_transaction=transaction))
    monkeypatch.setattr(rec, "applied_call_timeout", lambda conn: nullcontext())
    monkeypatch.setattr(rec.graph_limits, "prerequisites", lambda _conn: (True, True))
    monkeypatch.setattr(rec, "current_audit_request_context", lambda: state.context)
    monkeypatch.setattr(rec, "check_question_text", state.guard)
    monkeypatch.setattr(rec, "get_profile_scope", state.scope)
    monkeypatch.setattr(rec, "load_authorized_graph", state.load)
    monkeypatch.setattr(rec, "_originals", lambda *args: rows)
    monkeypatch.setattr(graph_limits, "policy", lambda *args: (1, policy))
    monkeypatch.setattr(rec, "reserve_recommend_call", state.reserve)
    monkeypatch.setattr(rec, "_fetch_one", state.generate)
    monkeypatch.setattr(api, "current_principal", lambda req: state.user)
    monkeypatch.setattr(api, "enforce_rate_limit", Mock())
    for module in (rec, api):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    app = FastAPI()
    app.include_router(api.router)
    state.client = TestClient(app)
    return state


@pytest.mark.parametrize("reverse", [False, True])
def test_same_location_keeps_document_and_number(case: Mock, reverse: bool) -> None:
    headings = ["文書甲 第四節", "文書乙 第四節"]
    for row, heading in zip(case.rows[:2], headings, strict=True):
        row.metadata["xml_tree_citation_label"] = heading
    if reverse:
        case.data["source_ids"].reverse()
    question = "第四節の内容は何ですか。"
    case.data["question"] = question
    case.guard.return_value.sanitized_text = question
    result = case.client.post(URL, json=case.data).json()["data"]
    assert result["source_ids"] == case.data["source_ids"]
    prompt = case.generate.call_args.args[2]["prompt"]
    payload = json.loads(prompt.removeprefix(rec._PROMPT))
    assert payload["question"] == question
    assert "synthetic-doc" not in prompt
    assert [len(group) for group in payload["documents"]] == [1, 1]
    assert [
        (c["number"], c["heading"], c["text"]) for group in payload["documents"] for c in group
    ] == [(n, headings[i], f"本文 {i}") for n, i in enumerate([1, 0], 1)]


def test_same_heading_in_two_documents_of_one_kb(case: Mock) -> None:
    case.data["source_ids"] = [case.ids[1], case.ids[3]]
    case.data["kb_ids"] = ["B"]
    case.generate.return_value = {"proposal": '{"choices":[[],[2]]}'}
    result = case.client.post(URL, json=case.data).json()["data"]
    assert result["source_ids"] == [case.ids[3]]
    prompt = case.generate.call_args.args[2]["prompt"]
    assert "other-doc" not in prompt
    groups = json.loads(prompt.removeprefix(rec._PROMPT))["documents"]
    assert [[c["heading"] for c in group] for group in groups] == [["第二章"], ["第二章"]]


@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize("selected", [{1, 2}, {1, 0, 2}, {2}])
def test_separated_sources_in_same_document_share_group(
    case: Mock, reverse: bool, selected: set[int]
) -> None:
    order = [2, 0, 1] if reverse else [1, 0, 2]
    case.data["source_ids"] = [case.ids[i] for i in order]
    # 複数の起点を同じ文書内でも文書をまたいでも維持し、未選択の参照先を足さない。
    groups = [[1], [2, 3]]
    model_order = [0, 2, 1]
    choices = [[n for n in group if model_order[n - 1] in selected] for group in groups]
    case.generate.return_value = {"proposal": json.dumps({"choices": choices})}
    response = case.client.post(URL, json=case.data)
    assert response.status_code == 200
    assert response.json()["data"]["source_ids"] == [case.ids[i] for i in order if i in selected]
    case.generate.assert_called_once()
    prompt = case.generate.call_args.args[2]["prompt"]
    payload = json.loads(prompt.removeprefix(rec._PROMPT))
    assert [[c["number"] for c in group] for group in payload["documents"]] == groups
    assert payload["allowed_numbers"] == groups


@pytest.mark.parametrize("choices", [[2, 1], [1], []])
def test_only_selected_sources(case: Mock, choices: list[int]) -> None:
    assert ("POST", URL) in ROUTE_PERMISSIONS
    case.generate.return_value = {
        "proposal": json.dumps({"choices": [[n] if n in choices else [] for n in (1, 2)]})
    }
    response = case.client.post(URL, json=case.data)
    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "source_ids": [case.data["source_ids"][i - 1] for i in sorted(choices)]
    }
    case.generate.assert_called_once()
    prompt = case.generate.call_args.args[2]["prompt"]
    assert "本文 0" in prompt and "本文 1" in prompt and "本文 2" not in prompt
    assert all(key not in prompt for key in case.data["source_ids"])
    assert "test_cred" not in prompt
    case.reserve.assert_called_once()


@pytest.mark.parametrize("change", ["user", "tenant", "scope", "partial", "model", "source"])
def test_no_generation_after_change(case: Mock, change: str) -> None:
    """質問の安全チェックの間に対象か設定が変わったら、枠を使わず送信もしない。"""
    checked = case.guard.return_value

    async def changed(*args: Any) -> Any:
        match change:
            case "user":
                case.context.user_uuid = "v"
            case "tenant":
                case.context.tenant_id_hash = "b"
            case "scope":
                case.scope.return_value = {"A": "甲"}
            case "partial":
                case.load.return_value = replace(case.load.return_value, partial=True)
            case "model":
                case.policy.generation_model = "other"
            case "source":
                case.rows[0].text = "変更"
        return checked

    case.guard.side_effect = changed
    assert case.client.post(URL, json=case.data).status_code == 409
    case.generate.assert_not_called()


@pytest.mark.parametrize(
    "reason", ["disabled", "guard", "budget", "chat", "graph", "confirm_cost", "token"]
)
def test_no_generation_when_rejected(case: Mock, reason: str) -> None:
    match reason:
        case "disabled":
            case.settings.graph_recommend_hourly_calls = 0
        case "guard":
            case.guard.return_value.sanitized_text = "別の文"
        case "budget":
            case.reserve.side_effect = None
            case.reserve.return_value = False
        case "chat" | "graph":
            allowed = MENU_CHAT if reason == "graph" else MENU_GRAPH_SEARCH
            case.user.has_permission.side_effect = lambda permission: permission == allowed
        case "confirm_cost" | "token":
            case.data[reason] = True
    assert case.client.post(URL, json=case.data).status_code in (403, 404, 422, 429)
    case.generate.assert_not_called()
    assert case.reserve.call_count == int(reason == "budget")


def test_change_during_generation(case: Mock) -> None:
    def revoke(*args: Any) -> dict[str, str]:
        case.scope.return_value = {}
        return {"proposal": '{"choices":[[1],[]]}'}

    case.generate.side_effect = revoke
    response = case.client.post(URL, json=case.data)
    assert response.status_code == 409
    assert case.data["source_ids"][0] not in response.text


@pytest.mark.parametrize(
    "raw",
    [
        '{"choices":{}}',
        '{"choices":[[1]]}',
        '{"choices":[[2],[1]]}',
        '{"choices":[1,2]}',
        '{"choices":[[],[],[]]}',
        '{"choices":[[true],[]]}',
        '{"choices":[[1,1],[]]}',
        '{"choices":[[0],[]]}',
        '{"choices":[[3],[]]}',
        '{"choices":[[1.0],[]]}',
        '{"choices":[[],[]],"choices":[[1],[]]}',
        '{"choices":[[],[]],"extra":1}',
        "[]",
        "説明",
    ],
)
def test_invalid_output(raw: str) -> None:
    with pytest.raises(ValueError):
        rec._choices(raw, [[1], [2]])


def test_malformed_model_result_is_not_an_empty_answer(case: Mock) -> None:
    case.generate.return_value = {"proposal": '{"choices":[[4],[]]}'}
    assert case.client.post(URL, json=case.data).status_code == 503
    case.generate.assert_called_once()


def test_too_large_or_untrusted_input(case: Mock) -> None:
    assert case.client.post(URL, json={**case.data, "text": "別の文"}).status_code == 422
    assert (
        case.client.post(
            URL, json={**case.data, "source_ids": case.data["source_ids"] * 2}
        ).status_code
        == 422
    )
    case.rows[0].metadata["xml_tree_citation_label"] = "節" * 10001
    assert case.client.post(URL, json=case.data).status_code == 422
    case.generate.assert_not_called()


@pytest.mark.parametrize(
    "missing",
    ["none", "scope", "quota", "graph", "chat", "disabled", "credential", "model"],
)
def test_scope_offers_only_available_recommendation(
    case: Mock, monkeypatch: pytest.MonkeyPatch, missing: str
) -> None:
    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    monkeypatch.setattr(api, "OracleClient", lambda: Mock(_run_transaction=transaction))
    monkeypatch.setattr(api, "get_profile_scope", case.scope)
    monkeypatch.setattr(api, "capable", lambda *args: False)
    monkeypatch.setattr(graph_citation_plan, "capable_scope", lambda *args: set())
    case.settings.graph_vector_enabled = False
    case.settings.rag_search_top_k_default = 5
    match missing:
        case "scope":
            case.scope.return_value = {}
        case "quota":
            case.settings.graph_recommend_hourly_calls = 0
        case "graph" | "chat":
            allowed = MENU_CHAT if missing == "graph" else MENU_GRAPH_SEARCH
            case.user.has_permission.side_effect = lambda permission: permission == allowed
        case "disabled":
            case.settings.rag_chat_enabled = False
        case "credential":
            monkeypatch.setattr(rec.graph_limits, "prerequisites", lambda _conn: (False, True))
        case "model":
            case.policy.generation_model = ""
    response = case.client.get("/graph/profiles/p/scope")
    assert response.status_code == 200
    assert response.json()["data"]["source_recommendation"] is (missing == "none")
    case.generate.assert_not_called()
    case.reserve.assert_not_called()


@pytest.mark.parametrize(
    ("output", "reason"),
    [
        (None, "missing_output"),
        ("", "missing_output"),
        ("機密の生成結果 ORA-00001", "invalid_json"),
        ('{"unknown":[]}', "invalid_object"),
        ('{"choices":[[]]}', "document_count"),
        ('{"choices":[[true],[]]}', "invalid_numbers"),
        ('{"choices":[[2],[]]}', "outside_document"),
        ('{"choices":[[1,1],[]]}', "duplicate_number"),
        (RuntimeError("機密の例外 ORA-20000 DRG-50857"), "generation"),
    ],
)
def test_failed_recommendation_records_only_category(
    case: Mock, caplog: pytest.LogCaptureFixture, output: str | Exception | None, reason: str
) -> None:
    if isinstance(output, Exception):
        case.generate.side_effect = output
    else:
        case.generate.return_value = {"proposal": output}
    response = case.client.post(URL, json=case.data)
    assert response.status_code == 503
    assert not response.json().get("data")
    case.reserve.assert_called_once()
    case.generate.assert_called_once()
    records = [r for r in caplog.records if r.name == rec.__name__]
    assert len(records) == 1
    assert records[0].args == (reason,)
    assert records[0].exc_info is None
    assert vars(records[0])["event"] == "graph_recommend_failed"
    assert vars(records[0])["oracle_error_codes"] == (
        ["ORA-20000", "DRG-50857"] if reason == "generation" else []
    )
    for value in ("機密", "本文 0", "質問", "test_cred", *case.data["source_ids"]):
        assert value not in records[0].getMessage()
        assert value not in response.text


@pytest.mark.parametrize("stage", ["reservation", "revalidation"])
def test_database_failure_does_not_retry(
    case: Mock, caplog: pytest.LogCaptureFixture, stage: str
) -> None:
    if stage == "reservation":
        case.reserve.side_effect = RuntimeError("機密")
    else:

        def fail_after_generation(*args: Any) -> dict[str, str]:
            case.load.side_effect = RuntimeError("機密")
            return {"proposal": '{"choices":[[],[]]}'}

        case.generate.side_effect = fail_after_generation
    assert case.client.post(URL, json=case.data).status_code == 503
    case.reserve.assert_called_once()
    assert case.generate.call_count == int(stage == "revalidation")
    assert [r.args for r in caplog.records if r.name == rec.__name__] == [(stage,)]


@pytest.mark.parametrize("configured", ["", "other", "test", "test-v2"])
def test_effort_only_for_configured_generation_model(case: Mock, configured: str) -> None:
    case.settings.graph_recommend_low_effort_model = configured
    response = case.client.post(URL, json=case.data)
    assert response.status_code == 200
    case.generate.assert_called_once()
    params = json.loads(case.generate.call_args.args[2]["params"])
    assert params["model"] == "test"
    expected: dict[str, Any] = {"maxTokens": 1400}
    if configured == "test":
        expected["reasoningEffort"] = "LOW"
    assert params["chatRequest"] == expected


def test_model_numbers_are_stable_even_for_identical_passages() -> None:
    candidates = [
        rec.Candidate(
            source_id=key,
            kb_id="kb",
            heading="見出し",
            text=text,
            entities=[],
            relations=[],
        )
        for key, text in [("a", "短文"), ("b", "長い原文"), ("c", "短文"), ("d", "短文")]
    ]
    for order, groups in [
        ([0, 1, 2, 3], [[1, 2], [3], [4]]),
        ([3, 1, 2, 0], [[1], [2, 4], [3]]),
    ]:
        visible = [candidates[i] for i in order]
        numbers, model_groups = rec._model_order(visible, groups)
        assert [visible[i - 1].source_id for i in numbers] == ["c", "d", "b", "a"]
        assert model_groups == [[1], [2], [3, 4]]


def test_model_order_does_not_accept_number_from_another_document(case: Mock) -> None:
    case.data["source_ids"] = [case.ids[1], case.ids[0], case.ids[2]]
    # 画面の先頭にあった文書の番号を、モデルの先頭の文書には使えない。
    case.generate.return_value = {"proposal": '{"choices":[[3],[]]}'}
    assert case.client.post(URL, json=case.data).status_code == 503
    case.generate.assert_called_once()
