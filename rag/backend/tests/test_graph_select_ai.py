"""有界の経路候補のみ採用し、原文や生成文を実行文へ流さない。"""

from collections.abc import Callable
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from app.rag import graph_select_ai as ai
from app.schemas.graph_search import GraphSearchRequest

_SQL = """SELECT DISTINCT found FROM GRAPH_TABLE("OWNER"."DEMO"
    MATCH (s IS "ITEM") -[e IS "LINK"]->{0,2} (t IS "ITEM")
    WHERE s."ID" = 1 COLUMNS (t."ID" AS found))"""

_POLICY = ai.SelectAIPolicy(
    enabled=True,
    profile="MODEL",
    owner="OWNER",
    graph="DEMO",
    vertex_label="ITEM",
    edge_label="LINK",
    id_column="ID",
    knowledge_base_id="kb",
    build_id="v",
    node_type_id="node",
    edge_type_id="edge",
)


def _graph() -> SimpleNamespace:
    def item(key: int, kind: str, **attrs: object) -> SimpleNamespace:
        evidence = SimpleNamespace(
            document_id="d", chunk_set_id="v", chunk_id=str(key), text="合成本文", element_ids=()
        )
        return SimpleNamespace(
            knowledge_base_id="kb",
            knowledge_base_name="合成",
            build_id="v",
            item_id=key,
            type_id=kind,
            type_name=kind,
            evidence=(evidence,),
            **attrs,
        )

    nodes = [
        item(i, "node", title=name, color_role="primary")
        for i, name in enumerate(("起点", "中間", "終点"), 1)
    ]
    edges = [item(i, "edge", source_id=i, target_id=i + 1) for i in [1, 2]]
    return SimpleNamespace(nodes=nodes, edges=edges, partial=False)


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    mock = Mock(side_effect=[{"objects": '[{"owner":"OWNER","name":"DEMO"}]'}, {"candidate": _SQL}])
    monkeypatch.setattr(ai, "_fetch_one", mock)
    return mock


def _search(
    graph: SimpleNamespace,
    policy: ai.SelectAIPolicy | None = _POLICY,
    reserve: Mock | None = None,
    **overrides: object,
) -> ai.SelectAIResult:
    request = GraphSearchRequest.model_validate({"question": "起点からの経路", **overrides})
    return ai.select_ai_search(Mock(), graph, request, policy=policy, reserve=reserve)


@pytest.mark.parametrize(
    "old,new",
    [
        ("OWNER", "OTHER"),
        ("DEMO", "demo"),
        ("ITEM", "OTHER"),
        ("LINK", "OTHER"),
        ("ID", "OTHER"),
        ("{0,2}", "{1,2}"),
        ("{0,2}", "{0,3}"),
        ("{0,2}", "*"),
        ("WHERE", "OR"),
        ("= 1", "= 0"),
        ("= 1", "= 1 OR 1=1"),
        ("DISTINCT", ""),
        ('t."ID"', "VERTEX_ID(t)"),
        ('e IS "LINK"', "e"),
        ("t.", "s."),
        ("s.", "e."),
        ("AS found", "AS other"),
        ("SELECT", "/* x */ SELECT"),
        ("]->", "]-"),
        ("-[", "<-["),
        ("e IS", "t IS"),
        ("found))", "found)); SELECT 1"),
    ],
)
def test_full_plan_only(old: str, new: str) -> None:
    assert ai.parse_plan(_SQL.replace(old, new), _POLICY) is None


def test_plan_direction_and_hard_limits() -> None:
    reverse = _SQL.replace("-[", "<-[").replace("]->", "]-").replace("{0,2}", "{0,1}")
    assert ai.parse_plan(reverse, _POLICY) == ai.TraversalPlan(root=1, hops=1, direction="in")
    assert ai.parse_plan(_SQL, _POLICY.model_copy(update={"max_hops": 1})) is None
    assert not ai.parse_plan(_SQL + " " * 8192, _POLICY)
    with pytest.raises(ValidationError):
        ai.SelectAIPolicy.model_validate({**_POLICY.model_dump(), "max_hops": 3})


def test_bound_generation_only_and_verified_traversal(db: Mock) -> None:
    reserve = Mock(return_value=True)
    outcome = _search(_graph(), reserve=reserve)
    assert outcome.fallback_reason is None and outcome.model_calls == 1
    assert [n.label for n in outcome.result.nodes] == ["起点", "中間", "終点"]
    assert [len(p.edges) for p in outcome.result.paths] == [1, 2]
    reserve.assert_called_once_with()
    assert db.call_count == 2
    assert all(_SQL not in call.args[1] for call in db.call_args_list)
    assert "action=>'showsql'" in db.call_args.args[1]
    params = db.call_args.args[2]
    assert params["profile_name"] == "MODEL"
    assert "起点からの経路" in params["question"] and "ID は 1" in params["question"]
    assert "合成本文" not in params["question"] and "中間" not in params["question"]


@pytest.mark.parametrize(
    "direction,requested,configured,expected,hops",
    [
        ("out", 4, 2, ["out"], 2),
        ("in", 2, 1, ["in"], 1),
        ("both", 1, 2, ["out", "in"], 1),
    ],
)
def test_prompt_only_offers_accepted_traversals(
    db: Mock,
    direction: str,
    requested: int,
    configured: int,
    expected: list[str],
    hops: int,
) -> None:
    graph = _graph()
    graph.edges[1].target_id = 1
    policy = _POLICY.model_copy(update={"max_hops": configured, "id_column": "OBJECT_KEY"})
    _search(
        graph,
        policy=policy,
        direction=direction,
        max_hops=requested,
        reserve=Mock(return_value=True),
        question="起点からの経路\nSELECT 1",
    )
    prompt = db.call_args.args[2]["question"]
    assert "起点からの経路\\nSELECT 1" in prompt
    if direction == "both":
        assert "関係の向きと段数" in prompt and "段数だけ" not in prompt
    else:
        assert "段数だけ" in prompt and "関係の向きと段数" not in prompt
        arrow = '-[e IS "LINK"]->' if direction == "out" else '<-[e IS "LINK"]-'
        assert f"矢印 {arrow} を保ち" in prompt
    candidates = [line for line in prompt.splitlines() if line.startswith("SELECT ")]
    assert [ai.parse_plan(sql, policy) for sql in candidates] == [
        ai.TraversalPlan.model_validate({"root": 1, "direction": d, "hops": hops}) for d in expected
    ]


@pytest.mark.parametrize(
    "source,target,expected",
    [(1, 2, ["out"]), (2, 1, ["in"]), (1, 1, ["out", "in"]), (3, 2, ["out", "in"])],
)
def test_automatic_direction_uses_visible_non_loop_edges_only(
    db: Mock, source: int, target: int, expected: list[str]
) -> None:
    graph = _graph()
    graph.edges[0].source_id = source
    graph.edges[0].target_id = target
    # 根拠のない逆向きの関係を数えない。
    graph.edges[1].source_id = target
    graph.edges[1].target_id = source
    graph.edges[1].evidence = ()
    result = _search(graph, reserve=Mock(return_value=True))
    prompt = db.call_args.args[2]["question"]
    assert ("段数だけ" in prompt) == (len(expected) == 1)
    plans = [
        ai.parse_plan(line, _POLICY) for line in prompt.splitlines() if line.startswith("SELECT ")
    ]
    assert [plan.direction for plan in plans if plan] == expected
    # スタブは常に出方向。入方向しか許されない起点では採用しない。
    assert result.fallback_reason == ("plan" if expected == ["in"] else None)
    assert "_only_direction" not in result.result.model_dump_json()


def test_hidden_middle_cannot_be_reached(db: Mock) -> None:
    graph = _graph()
    graph.nodes.pop(1)
    result = _search(graph, reserve=Mock(return_value=True))
    assert result.fallback_reason is None
    assert [n.label for n in result.result.nodes] == ["起点"]
    assert not result.result.paths


@pytest.mark.parametrize(
    "option", ["disabled", "scope", "partial", "missing", "build", "type", "keyword", "hops"]
)
def test_unavailable_never_reserves_or_calls_db(db: Mock, option: str) -> None:
    graph = _graph()
    policy: ai.SelectAIPolicy | None = _POLICY
    args: dict[str, object] = {}
    if option == "disabled":
        policy = None
    elif option == "scope":
        graph.edges[0].knowledge_base_id = "foreign"
    elif option == "partial":
        graph.partial = True
    elif option == "missing":
        graph.nodes.pop(0)
    elif option == "build":
        graph.nodes[0].build_id = "old"
    elif option == "type":
        graph.edges[0].type_id = "other"
    elif option == "keyword":
        args["strategy"] = "keyword"
    else:
        args["max_hops"] = 0
    reserve = Mock(return_value=True)
    if option == "build":
        for item in graph.nodes + graph.edges:
            item.build_id = "old"
    result = _search(graph, policy, reserve, **args)
    assert result.fallback_reason and result.model_calls == 0
    reserve.assert_not_called()
    db.assert_not_called()


@pytest.mark.parametrize(
    "reserve", [None, Mock(return_value=False), Mock(side_effect=RuntimeError)]
)
def test_reservation_required(db: Mock, reserve: Mock | None) -> None:
    outcome = _search(_graph(), reserve=reserve)
    assert outcome.fallback_reason == "budget" and outcome.model_calls == 0
    assert db.call_count == 1


@pytest.mark.parametrize("objects", ["[]", "not-json", '[{"owner":"OWNER","name":"OTHER"}]'])
def test_profile_scope_mismatch_skips_generation(db: Mock, objects: str) -> None:
    db.side_effect = [{"objects": objects}]
    outcome = _search(_graph(), reserve=Mock(return_value=True))
    assert outcome.fallback_reason == "unavailable" and outcome.model_calls == 0


@pytest.mark.parametrize(
    "response,reason",
    [
        ({"candidate": _SQL.replace("= 1", "= 2")}, "start_mismatch"),
        ({"candidate": _SQL + " extra"}, "plan"),
        (RuntimeError("応答不明"), "generation"),
        (TimeoutError(), "timeout"),
        (RuntimeError("DPY-4024: call timeout exceeded"), "timeout"),
    ],
)
def test_rejects_unmatched_starts_and_invalid_candidate_without_retry(
    db: Mock, response: object, reason: str
) -> None:
    db.side_effect = [{"objects": '[{"owner":"OWNER","name":"DEMO"}]'}, response]
    result = _search(_graph(), reserve=Mock(return_value=True))
    assert result.fallback_reason == reason and result.model_calls == 1
    assert result.result.strategy == "keyword" and db.call_count == 2


@pytest.mark.parametrize("params", [{"direction": "in"}, {"max_hops": 1}])
def test_request_limits_cannot_be_widened_by_model(db: Mock, params: dict[str, object]) -> None:
    result = _search(_graph(), _POLICY, Mock(return_value=True), **params)
    assert result.fallback_reason == "plan" and result.model_calls == 1


@pytest.mark.parametrize("limit", [1, 30])
def test_ambiguous_name_never_selects_an_arbitrary_root(db: Mock, limit: int) -> None:
    graph = _graph()
    graph.nodes[1].title = graph.nodes[0].title
    result = _search(graph, reserve=Mock(return_value=True), limit=limit)
    assert result.fallback_reason == "start" and not result.model_calls
    db.assert_not_called()


def test_plan_reservation(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.clients import graph_plan_quota as quota
    from app.rag import graph_plan as plan

    settings = SimpleNamespace(
        graph_select_ai_hourly_calls=0, graph_select_ai_policy_json=_POLICY.model_dump_json()
    )
    conn, write = Mock(), Mock()
    monkeypatch.setattr(plan, "get_settings", lambda: settings)
    monkeypatch.setattr(quota, "monotonic", lambda: 1)
    monkeypatch.setattr(quota, "_execute", write)
    take = Mock(side_effect=[1, 0])
    monkeypatch.setattr(quota, "_execute_count", take)
    assert not plan.policy_for(["kb"])
    assert not plan._reserve(conn, _POLICY, 10, validate=lambda: True)
    settings.graph_select_ai_hourly_calls = 2
    assert plan.policy_for(["kb"]) == _POLICY
    assert not plan.policy_for(["kb", "other"])
    assert not plan.policy_for(["other"])
    assert not plan._reserve(conn, _POLICY, 1, validate=lambda: True)
    write.assert_not_called()
    assert plan._reserve(conn, _POLICY, 10, validate=lambda: True)
    conn.commit.assert_called_once()
    assert "EXCLUSIVE MODE" in write.call_args_list[0].args[1]
    assert "SYSTIMESTAMP - INTERVAL '1' HOUR" in write.call_args_list[1].args[1]
    assert take.call_args.args[2] == {"max_calls": 2}
    assert not plan._reserve(conn, _POLICY, 10, validate=lambda: True)
    conn.rollback.assert_called_once()
    settings.graph_select_ai_policy_json = "{}"
    assert not plan._reserve(conn, _POLICY, 10, validate=lambda: True)
    assert take.call_count == 2


@pytest.mark.parametrize("elapsed", [1, 2, 3, 4])
def test_deadline_during_reservation(monkeypatch: pytest.MonkeyPatch, elapsed: int) -> None:
    from app.clients import graph_plan_quota as quota

    conn = Mock()
    monkeypatch.setattr(quota, "monotonic", Mock(side_effect=[0] * elapsed + [10]))
    monkeypatch.setattr(quota, "_execute", Mock())
    monkeypatch.setattr(quota, "_execute_count", Mock(return_value=1))
    assert not quota.reserve_plan_call(conn, 1, 10, validate=lambda: True)
    assert conn.commit.call_count == int(elapsed == 4)
    assert conn.rollback.call_count == int(elapsed != 4)


def test_uncertain_reservation_never_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.clients import graph_plan_quota as quota

    conn = Mock()
    conn.commit.side_effect = ConnectionError
    monkeypatch.setattr(quota, "_execute", Mock())
    monkeypatch.setattr(quota, "_execute_count", Mock(return_value=1))
    with pytest.raises(ConnectionError):
        quota.reserve_plan_call(conn, 1, float("inf"), validate=lambda: True)
    conn.commit.assert_called_once()
    conn.rollback.assert_called_once()


def test_capability_checks_published_build_and_profile(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.rag import graph_plan as plan

    conn = Mock()
    monkeypatch.setattr(plan, "policy_for", lambda keys: _POLICY)
    head = Mock(
        side_effect=[
            None,
            {"build_id": "old"},
            {"build_id": "v"},
            {"build_id": "v"},
            RuntimeError(),
        ]
    )
    monkeypatch.setattr(plan, "_head", head)
    load = Mock(return_value=_graph())
    monkeypatch.setattr(plan, "load_authorized_graph", load)
    ready = Mock(side_effect=[False, True])
    monkeypatch.setattr(plan, "_ready", ready)
    assert [plan.capable(conn, "kb") for _ in range(5)] == [False, False, False, True, False]
    assert ready.call_count == 2
    load.assert_called_once_with(conn, knowledge_base_ids=["kb"])


@pytest.mark.parametrize("case", ["node", "edge", "partial", "empty", "version", "other"])
def test_capability_requires_current_authorized_types(
    monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    from app.rag import graph_plan as plan

    graph = _graph()
    if case == "partial":
        graph.partial = True
    elif case == "empty":
        graph.edges = []
    elif case == "version":
        graph.nodes[0].build_id = "old"
    elif case == "node":
        graph.nodes[0].type_id = "other"
    elif case == "edge":
        graph.edges[0].type_id = None
    monkeypatch.setattr(plan, "policy_for", lambda keys: _POLICY if keys == ["kb"] else None)
    monkeypatch.setattr(plan, "_head", lambda *_: {"build_id": "v"})
    monkeypatch.setattr(plan, "_ready", lambda *_: True)
    loader = Mock(return_value=graph)
    monkeypatch.setattr(plan, "load_authorized_graph", loader)
    reserve = Mock(side_effect=AssertionError)
    monkeypatch.setattr(plan, "reserve_plan_call", reserve)
    assert not plan.capable(Mock(), "other" if case == "other" else "kb")
    assert loader.call_count == int(case != "other")
    reserve.assert_not_called()


def test_ready_timeout_before_reservation(db: Mock) -> None:
    db.side_effect = TimeoutError()
    reserve = Mock()
    result = _search(_graph(), reserve=reserve)
    assert result.fallback_reason == "unavailable" and result.model_calls == 0
    reserve.assert_not_called()


@pytest.mark.parametrize("case", ["success", "timeout", "connect", "precheck_timeout"])
def test_generation_never_retries(monkeypatch: pytest.MonkeyPatch, case: str) -> None:
    import asyncio

    from app.rag import graph_plan as plan

    conn = Mock(call_timeout=0)
    connect = Mock(return_value=conn, side_effect=RuntimeError() if case == "connect" else None)
    monkeypatch.setattr(plan, "OracleClient", lambda: Mock(open_dedicated_connection=connect))
    monkeypatch.setattr(
        plan, "get_settings", lambda: SimpleNamespace(graph_select_ai_timeout_seconds=1)
    )
    monkeypatch.setattr(plan, "_reserve", Mock(return_value=True))

    def slow(*args: object, **kwargs: object) -> None:
        reserve = kwargs["reserve"]
        if case == "timeout":
            assert callable(reserve) and reserve()
        raise TimeoutError

    generate = Mock(side_effect=slow if case in ("timeout", "precheck_timeout") else None)
    monkeypatch.setattr(plan, "select_ai_search", generate)
    req = GraphSearchRequest(question="合成", strategy="select_ai")
    if case == "timeout":
        with pytest.raises(TimeoutError):
            asyncio.run(plan.generate(Mock(), req, _POLICY, still_current=lambda conn: True))
        result = None
    else:
        result = asyncio.run(plan.generate(Mock(), req, _POLICY, still_current=lambda conn: True))
    connect.assert_called_once()
    if case == "connect":
        generate.assert_not_called()
    else:
        generate.assert_called_once()
        assert generate.call_args.args[2].strategy == "auto"
        conn.close.assert_called_once()
        assert conn.call_timeout == 0
    assert result is (generate.return_value if case == "success" else None)


@pytest.mark.parametrize(
    "change",
    [
        "none",
        "profile",
        "build",
        "source",
        "policy",
        "binding",
        "after",
        "binding_error",
        "after_error",
    ],
)
@pytest.mark.parametrize("pinned", [True, False])
async def test_recheck_under_quota_lock(
    monkeypatch: pytest.MonkeyPatch, change: str, pinned: bool
) -> None:
    from fastapi import HTTPException

    from app.api.routes import graph_search as api
    from app.clients import graph_plan_quota as quota
    from app.rag import graph_plan as plan

    configured = _POLICY
    if pinned:
        configured = _POLICY.model_copy(
            update={
                "binding": ai.SourceBinding(
                    vertex_object="NODES",
                    edge_object="LINKS",
                    vertex_key="NODE_NO",
                    source_column="SRC_NO",
                    destination_column="DST_NO",
                )
            }
        )
    settings = SimpleNamespace(
        graph_select_ai_timeout_seconds=10,
        graph_select_ai_hourly_calls=1,
        graph_select_ai_policy_json=configured.model_dump_json(),
    )
    conn = Mock(call_timeout=0)
    events: list[str] = []
    original = _graph()

    def execute(c: object, sql: str, params: object) -> None:
        assert c is conn
        if "LOCK TABLE" in sql:
            events.append("locked")
            if change == "policy":
                settings.graph_select_ai_policy_json = "{}"

    def scope(c: object, profile_id: str) -> dict[str, str]:
        if change == "profile" and "locked" in events:
            raise KeyError
        return {"kb": "KB"}

    def visible(c: object, *, knowledge_base_ids: list[str]) -> SimpleNamespace:
        assert knowledge_base_ids == ["kb"]
        if "locked" not in events:
            return original
        if c is conn:
            events.append("checked")
        current = _graph()
        if change == "build":
            for item in [*current.nodes, *current.edges]:
                item.build_id = "new"
        if change == "source":
            current.nodes[-1].evidence[0].text = "変更後"
        return current

    async def transaction(fn: Callable[[object], object]) -> object:
        return fn(Mock())

    client = Mock(open_dedicated_connection=Mock(return_value=conn), _run_transaction=transaction)
    monkeypatch.setattr(plan, "OracleClient", lambda: client)
    monkeypatch.setattr(api, "OracleClient", lambda: client)
    monkeypatch.setattr(plan, "get_settings", lambda: settings)
    monkeypatch.setattr(api, "get_profile_scope", scope)
    monkeypatch.setattr(api, "load_authorized_graph", visible)
    monkeypatch.setattr(quota, "_execute", execute)
    take = Mock(return_value=1)
    monkeypatch.setattr(quota, "_execute_count", take)
    monkeypatch.setattr(ai, "_ready", lambda *_: True)
    generate = Mock(return_value=_SQL)

    def check_binding(c: object, policy: ai.SelectAIPolicy) -> bool:
        assert c is conn and policy == configured
        if not generate.called:
            assert events == ["locked", "checked"]
            assert 0 < conn.call_timeout <= 1000
            assert not take.called
            stage = "binding"
        else:
            assert conn.commit.called and take.called
            assert 0 < conn.call_timeout <= 1000
            stage = "after"
        if change == stage + "_error":
            raise TimeoutError
        return change != stage

    monkeypatch.setattr(plan, "_ready", check_binding)
    monkeypatch.setattr(ai, "_generate", generate)
    req = GraphSearchRequest(
        profile_id="p", kb_ids=["kb"], strategy="select_ai", question="起点からの経路"
    )
    if change == "profile":
        with pytest.raises(HTTPException) as err:
            await api._plan(req)
        assert err.value.status_code == 404
    else:
        response = await api._plan(req)
        assert response.data
        if change.startswith(("binding", "after")):
            assert response.data.fallback_reason == "unavailable"
            assert response.data.strategy == "keyword"
            assert response.data._generation_calls == int(change.startswith("after"))
        else:
            assert response.data.fallback_reason == (None if change == "none" else "changed")
        assert events == ["locked", "checked"]
    called = change == "none" or change.startswith("after")
    assert take.call_count == conn.commit.call_count == generate.call_count == int(called)
    assert conn.rollback.call_count == int(not called)
    assert conn.call_timeout == 0
    if generate.called:
        assert "SRC_NO" not in generate.call_args.args[2]


@pytest.mark.parametrize("code", ["ORA-00054", "ORA-30006"])
def test_reservation_lock_conflict_is_not_a_usage_limit(db: Mock, code: str) -> None:
    outcome = _search(_graph(), reserve=Mock(side_effect=RuntimeError(code)))
    assert outcome.fallback_reason == "unavailable" and outcome.model_calls == 0
    assert db.call_count == 1


@pytest.mark.parametrize("alias", [False, True])
def test_partial_names_do_not_consume_select_ai_root_budget(db: Mock, alias: bool) -> None:
    graph = _graph()
    if alias:
        graph.nodes[0].title = "別名を持つ実体"
        graph.nodes[0].aliases = ("起点",)
    graph.nodes[1].title = "経路の候補"
    graph.nodes[2].title = "起点以外"
    reserve = Mock(return_value=True)
    result = _search(graph, reserve=reserve, limit=2)
    assert result.fallback_reason is None
    assert result.model_calls == 1
    reserve.assert_called_once_with()
    assert len(result.result.nodes) == 2
    assert len(result.result.paths) == 1
    assert result.result.truncated
    assert db.call_count == 2


@pytest.mark.parametrize("case", ["partial_only", "alias_conflict", "single_slot", "timeout"])
def test_select_ai_never_pays_for_unusable_roots(
    db: Mock, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    from app.rag import graph_search

    graph = _graph()
    if case == "partial_only":
        graph.nodes[0].title = "起点以外"
    elif case == "alias_conflict":
        graph.nodes[2].aliases = ("起点",)
    elif case == "timeout":
        monkeypatch.setattr(graph_search._Index, "seeds", Mock(side_effect=TimeoutError))
    reserve = Mock(return_value=True)
    result = _search(graph, reserve=reserve, limit=1 if case == "single_slot" else 2)
    assert result.fallback_reason in ("start", "scope")
    assert result.model_calls == 0
    reserve.assert_not_called()
    db.assert_not_called()
