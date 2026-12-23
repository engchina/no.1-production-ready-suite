"""Select AI の起点が複数ある場合の画面と生成の境界。"""

import secrets
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api.routes import graph_search as api
from app.clients.graph_authorized import AuthorizedGraph
from app.rag import graph_select_ai as ai
from app.rag.graph_search import _id
from app.schemas.common import ApiResponse
from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult
from tests.test_graph_select_ai import _POLICY, _SQL, _graph, _search


@pytest.fixture(autouse=True)
def _identity(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = SimpleNamespace(app_service_token_secret=secrets.token_hex(32))
    monkeypatch.setattr(ai, "get_settings", lambda: settings)
    monkeypatch.setattr(
        ai,
        "current_audit_request_context",
        lambda: SimpleNamespace(user_uuid="actor", tenant_id_hash="tenant"),
    )


def _token(graph: SimpleNamespace) -> str:
    first = _search(graph, _POLICY, None, **_input())
    token = first.result._select_ai_start_token
    assert token and first.model_calls == 0
    return token


def _graph_and_ids() -> tuple[SimpleNamespace, list[str]]:
    graph = _graph()
    graph.nodes[1].title = "起点"
    return graph, [_id(n, "n", n.item_id) for n in graph.nodes]


def _input() -> dict[str, object]:
    return dict(kb_ids=["kb"], profile_id="p", question="起点からの経路")


async def test_only_matching_and_displayed_choices_reach_the_screen(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    graph, ids = _graph_and_ids()
    read = Mock(side_effect=AssertionError)
    monkeypatch.setattr(ai, "_ready", read)
    reserve = Mock(side_effect=AssertionError)
    outcome = _search(graph, _POLICY, reserve, **_input())
    assert outcome.fallback_reason == "start" and outcome.model_calls == 0
    assert set(outcome.result._select_ai_start_ids) == set(ids[:2])
    assert "select_ai_start_ids" not in outcome.result.model_dump_json()
    assert set(ids[:2]) <= {node.id for node in outcome.result.nodes}
    assert ids[2] not in outcome.result._select_ai_start_ids
    result = api._details(
        AuthorizedGraph(tuple(graph.nodes), tuple(graph.edges), False), outcome.result
    ).model_copy(update={"fallback_reason": "start"})

    async def retrieve(*args: object) -> ApiResponse[GraphSearchResult]:
        return ApiResponse(data=result)

    monkeypatch.setattr(api, "_retrieve", retrieve)
    request = GraphSearchRequest.model_validate(dict(**_input(), strategy="select_ai"))
    display = await api._explore(request, "search")
    assert display.data and set(display.data.model_dump()["select_ai_start_ids"]) == set(ids[:2])
    assert (
        display.data.select_ai_start_token
        and display.data.select_ai_start_token == outcome.result._select_ai_start_token
    )
    assert "select_ai_start_token" not in outcome.result.model_dump_json()
    assert "select_ai_start_id" not in request.model_dump()
    read.assert_not_called()
    reserve.assert_not_called()


@pytest.mark.parametrize(
    "chosen,generated,reason",
    [(0, 1, None), (1, 2, None), (1, 1, "start_mismatch"), (0, 2, "start_mismatch")],
)
def test_generated_plan_cannot_substitute_another_matching_node(
    monkeypatch: pytest.MonkeyPatch,
    chosen: int,
    generated: int,
    reason: str | None,
) -> None:
    graph, ids = _graph_and_ids()
    monkeypatch.setattr(ai, "_ready", lambda *_: True)
    generate = Mock(return_value=_SQL.replace("= 1", f"= {generated}"))
    monkeypatch.setattr(ai, "_generate", generate)
    reserve = Mock(return_value=True)
    result = _search(
        graph,
        _POLICY,
        reserve,
        select_ai_start_id=ids[chosen],
        select_ai_start_token=_token(graph),
        **_input(),
    )
    assert result.fallback_reason == reason and result.model_calls == 1
    reserve.assert_called_once()
    assert f"ID は {chosen + 1} " in generate.call_args.args[2]
    assert not result.result._select_ai_start_ids
    if not reason:
        assert result.result.nodes[0].id == ids[chosen]


@pytest.mark.parametrize(
    "case",
    [
        "old",
        "hidden",
        "ambiguous_limit",
        "missing",
        "other",
        "question",
        "alias",
        "partial",
        "stale",
    ],
)
def test_stale_or_incomplete_selection_does_not_reserve(
    monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    graph, ids = _graph_and_ids()
    token = _token(graph)
    selected = ids[1]
    args = _input()
    if case == "old":
        for item in graph.nodes + graph.edges:
            item.build_id = "next"
    elif case == "hidden":
        graph.nodes.pop(1)
        graph.edges = []
    elif case == "ambiguous_limit":
        args["limit"] = 1
    elif case == "other":
        selected = ids[2]
    elif case == "missing":
        selected = "n_" + "0" * 64
    elif case == "question":
        args["question"] = "終点からの経路"
    elif case == "alias":
        graph.nodes[1].title = "別の実体"
    elif case == "partial":
        graph.partial = True
    else:
        selected = _id(SimpleNamespace(knowledge_base_id="kb", build_id="v0"), "n", 2)
    check = Mock(side_effect=AssertionError)
    monkeypatch.setattr(ai, "_ready", check)
    reserve = Mock(side_effect=AssertionError)
    outcome = _search(
        graph, _POLICY, reserve, select_ai_start_id=selected, select_ai_start_token=token, **args
    )
    assert outcome.model_calls == 0 and outcome.fallback_reason in ("scope", "start_invalid")
    assert not outcome.result._select_ai_start_ids
    check.assert_not_called()
    reserve.assert_not_called()


@pytest.mark.parametrize(
    "changes",
    [
        {"strategy": "keyword"},
        {"mode": "browse"},
        {"mode": "entity"},
        {"kb_ids": None},
        {"kb_ids": ["kb", "x"]},
        {"profile_id": None},
        {"node_id": "n"},
        {"cursor": "x"},
    ],
)
async def test_manual_start_requires_explicit_single_scope(changes: dict[str, object]) -> None:
    _, ids = _graph_and_ids()
    request = GraphSearchRequest.model_validate(
        {
            **_input(),
            "strategy": "select_ai",
            "select_ai_start_id": ids[0],
            "select_ai_start_token": "test",
            **changes,
        }
    )
    with pytest.raises(HTTPException) as exc:
        await api._explore(request, "search")
    assert exc.value.status_code == 422


@pytest.mark.parametrize("invalid", ["", "1", "n_1", "e_" + "a" * 64, "n_" + "A" * 64])
def test_invalid_start_id_is_rejected(invalid: str) -> None:
    with pytest.raises(ValidationError):
        GraphSearchRequest(select_ai_start_id=invalid)


@pytest.mark.parametrize(
    "case",
    [
        "token",
        "question",
        "profile",
        "alias",
        "identity",
        "tenant",
        "evidence",
        "other",
        "direction",
        "secret",
        "unavailable",
        "expired",
    ],
)
def test_changed_snapshot_cannot_be_charged(case: str, monkeypatch: pytest.MonkeyPatch) -> None:
    graph, ids = _graph_and_ids()
    token = _token(graph)
    args = _input()
    if case == "token":
        token += "x"
    elif case == "question":
        args["question"] = "起点からの別の経路"
    elif case == "profile":
        args["profile_id"] = "other"
    elif case == "alias":
        args["alias_document_id"] = "d"
    elif case in {"identity", "tenant"}:
        monkeypatch.setattr(
            ai,
            "current_audit_request_context",
            lambda: SimpleNamespace(
                user_uuid="other" if case == "identity" else "actor",
                tenant_id_hash="other" if case == "tenant" else "tenant",
            ),
        )
    elif case == "evidence":
        graph.nodes[0].evidence[0].text = "更新"
        graph.edges[0].evidence[0].text = "更新"
    elif case == "other":
        graph.nodes[1].title = "別の実体"
    elif case == "direction":
        args["direction"] = "in"
    elif case in {"secret", "unavailable"}:
        monkeypatch.setattr(
            ai,
            "get_settings",
            lambda: SimpleNamespace(
                app_service_token_secret=secrets.token_hex(32) if case == "secret" else ""
            ),
        )
    else:
        import time

        now = time.time()
        monkeypatch.setattr(time, "time", lambda: now + 600)
    reserve = Mock(side_effect=AssertionError)
    outcome = _search(
        graph, _POLICY, reserve, select_ai_start_id=ids[0], select_ai_start_token=token, **args
    )
    assert not outcome.model_calls and outcome.fallback_reason == "start_invalid"
    assert not outcome.result._select_ai_start_ids and outcome.result._select_ai_start_token is None
    reserve.assert_not_called()


@pytest.mark.parametrize("stage", ["metadata", "lock"])
async def test_confirmation_expiring_while_waiting_does_not_reserve(
    monkeypatch: pytest.MonkeyPatch, stage: str
) -> None:
    import time

    from app.clients import graph_call_quota as quota
    from app.rag import graph_plan as plan

    now = time.time()
    graph, ids = _graph_and_ids()
    request = GraphSearchRequest.model_validate(
        {
            **_input(),
            "strategy": "select_ai",
            "select_ai_start_id": ids[0],
            "select_ai_start_token": _token(graph),
        }
    )
    conn = Mock(call_timeout=30000)
    settings = SimpleNamespace(
        graph_select_ai_timeout_seconds=30,
        graph_select_ai_hourly_calls=5,
        graph_select_ai_policy_json=_POLICY.model_dump_json(),
    )
    monkeypatch.setattr(plan, "get_settings", lambda: settings)
    monkeypatch.setattr(
        plan, "OracleClient", lambda: Mock(open_dedicated_connection=Mock(return_value=conn))
    )

    def wait(*_: object) -> bool:
        monkeypatch.setattr(time, "time", lambda: now + 600)
        return True

    monkeypatch.setattr(ai, "_ready", wait if stage == "metadata" else lambda *_: True)
    monkeypatch.setattr(plan, "_ready", wait)
    execute = Mock()
    insert, release = Mock(return_value="row"), Mock()
    generate = Mock(return_value=_SQL)
    monkeypatch.setattr(quota, "_execute", execute)
    monkeypatch.setattr(quota, "_insert", insert)
    monkeypatch.setattr(quota, "_execute_count", release)
    monkeypatch.setattr(ai, "_generate", generate)
    outcome = await plan.generate(
        AuthorizedGraph(tuple(graph.nodes), tuple(graph.edges), False),
        request,
        _POLICY,
        still_current=lambda _: True,
    )
    assert outcome and outcome.fallback_reason == "start_invalid" and not outcome.model_calls
    assert execute.called == (stage == "lock")
    # 確保した後に失効した要求は枠を返す。
    assert insert.called == release.called == (stage == "lock")
    generate.assert_not_called()


def test_only_visible_confirmed_root_constrains_direction(monkeypatch: pytest.MonkeyPatch) -> None:
    graph, ids = _graph_and_ids()
    graph.edges.pop()
    monkeypatch.setattr(ai, "_ready", lambda *_: True)
    generate = Mock(return_value=_SQL.replace("= 1", "= 2"))
    monkeypatch.setattr(ai, "_generate", generate)
    args = _input()
    token = _token(graph)
    outcome = _search(
        graph,
        _POLICY,
        Mock(return_value=True),
        select_ai_start_id=ids[1],
        select_ai_start_token=token,
        **args,
    )
    # 確認した二番目の実体は入方向だけ。先頭の実体の出方向を流用しない。
    assert outcome.fallback_reason == "plan"
    prompt = generate.call_args.args[2]
    assert '<-[e IS "LINK"]-' in prompt and "]->" not in prompt
    assert prompt.count("SELECT DISTINCT") == 1

    graph.nodes[2].title = "起点"
    args["limit"] = 2
    reserve = Mock(side_effect=AssertionError)
    limited = _search(graph, _POLICY, reserve, **args)
    assert limited.fallback_reason == "start" and not limited.result._select_ai_start_token
    assert not limited.result._select_ai_start_ids
    refused = _search(
        graph,
        _POLICY,
        reserve,
        select_ai_start_id=ids[2],
        select_ai_start_token=token,
        **args,
    )
    assert refused.fallback_reason == "start_invalid"
    reserve.assert_not_called()
    generate.assert_called_once()
