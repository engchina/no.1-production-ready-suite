"""手動で補う関係は公開済みの端点と権限のある原文に限定する。"""

import json
from dataclasses import replace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from app.clients import graph_manual_edge as store
from app.clients import graph_vectors
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_build_config import EntityType, GraphBuildConfig, RelationType
from app.rag.graph_search import _id, search_graph
from app.schemas.graph_governance import CreateEdge, GraphEdit
from app.schemas.graph_search import GraphSearchRequest
from app.security.permissions import GRAPH_EDIT, permission_for_route

REF = Evidence("d", "v", "c", "合成の原文", ("el",), 1, 1)
A = AuthorizedNode("kb", "合成 KB", "b", 1, "x", "始点", (REF,), "合成 A", "primary")
B = replace(A, item_id=2, type_id="y", type_name="終点", title="合成 B")
LINK = AuthorizedEdge("kb", "合成 KB", "b", -1, "r", "合成関係", (REF,), 1, 2, True)
CONFIG = GraphBuildConfig(
    schema_version=1,
    mode="guided",
    entity_types=(EntityType(id="x", name="始点"), EntityType(id="y", name="終点")),
    relation_types=(
        RelationType(id="r", name="合成関係", source_types=("x",), target_types=("y",)),
    ),
)
REQUEST = CreateEdge(
    build_id="b",
    source=_id(A, "n", 1),
    target=_id(B, "n", 2),
    source_id=_id(A, "s", "d", "v", "c"),
    type_id="r",
    expected_publication="manual",
    confirmed=True,
)


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    data = Mock()
    data.jobs.kb_id = "kb"
    data.head.return_value = {"build_id": "b"}
    data.settings.return_value.config = CONFIG
    data.read.return_value = AuthorizedGraph((A, B), (), False)
    data.fetch.return_value = {"next_id": -1}
    for key, fn in [
        ("_settings", data.settings),
        ("_read", data.read),
        ("_head", data.head),
        ("_execute", data.execute),
        ("_fetch_one", data.fetch),
    ]:
        monkeypatch.setattr(store, key, fn)
    return data


def test_route_permission_and_body() -> None:
    assert permission_for_route(
        "POST", "/knowledge-bases/{knowledge_base_id}/graph/governance/edges"
    ) == frozenset({GRAPH_EDIT})
    for extra in ({"confirmed": 1}, {"source": _id(A, "e", 1)}, {"text": "合成"}, {"target": "no"}):
        with pytest.raises(ValidationError):
            CreateEdge.model_validate({**REQUEST.model_dump(), **extra})


def test_stage_and_release(db: Mock) -> None:
    assert store.stage_edge(db.jobs, REQUEST) == _id(A, "e", -1)
    draft = json.loads(db.execute.call_args.args[2]["payload"])
    assert "evidence" not in draft and draft["origin"] == "manual"
    assert "合成の原文" not in json.dumps(draft, ensure_ascii=False)
    store.release_edge(db.jobs, LINK, CONFIG, GraphEdit(type_id="r"), initial=True)
    public = json.loads(db.execute.call_args.args[2]["payload"])
    assert public["evidence"] == draft["review"]["evidence"] and "review" not in public
    assert public["evidence"][0]["element_ids"] == ["el"]


@pytest.mark.parametrize(
    "case",
    [
        "missing",
        "merged",
        "reversed",
        "self",
        "partial",
        "stale",
        "duplicate",
        "unconfirmed",
        "bad_ref",
        "wrong_type",
        "text",
        "inactive",
        "entities_only",
    ],
)
def test_invalid_stage(db: Mock, case: str) -> None:
    options: dict[str, dict[str, object]] = {
        "reversed": {"source": REQUEST.target, "target": REQUEST.source},
        "self": {"target": REQUEST.source},
        "stale": {"build_id": "old"},
        "wrong_type": {"type_id": "other"},
        "unconfirmed": {"confirmed": False},
        "bad_ref": {"source_id": _id(A, "s", "z", "v", "c")},
        "text": {"label": "任意"},
    }
    values = options.get(case, {})
    if case == "inactive":
        db.jobs.active = False
    if case == "entities_only":
        db.settings.return_value.config = CONFIG.model_copy(
            update={"mode": "strict", "relation_types": ()}
        )
    if case == "merged":
        db.read.return_value = AuthorizedGraph(
            (A, replace(B, merge_into=REQUEST.source)), (), False
        )
    if case == "missing":
        db.read.return_value = AuthorizedGraph((A,), (), False)
    if case == "duplicate":
        db.read.return_value = AuthorizedGraph((A, B), (LINK,), False)
    if case == "partial":
        db.read.return_value = AuthorizedGraph((A, B), (), True)
    with pytest.raises((BuildConflict, KeyError)):
        store.stage_edge(db.jobs, REQUEST.model_copy(update=values))
    db.execute.assert_not_called()


def test_recheck_at_publication(db: Mock) -> None:
    for changed in (
        replace(A, evidence=()),
        replace(A, type_id="y"),
        replace(A, merge_into=REQUEST.target),
    ):
        db.read.return_value = AuthorizedGraph((changed, B), (), False)
        with pytest.raises(BuildConflict):
            store.release_edge(db.jobs, LINK, CONFIG, GraphEdit(), initial=True)
    db.execute.assert_not_called()


def test_reverse_and_duplicate() -> None:
    config = CONFIG.model_copy(
        update={
            "relation_types": (CONFIG.relation_types[0].model_copy(update={"directed": False}),)
        }
    )
    assert store._check(config, B, A, "r", None, ()) == "合成関係"
    with pytest.raises(BuildConflict):
        store._check(config, B, A, "r", None, (LINK,))


def test_search_and_vector(monkeypatch: pytest.MonkeyPatch) -> None:
    graph = AuthorizedGraph((A, B), (LINK,), False)
    result = search_graph(graph, GraphSearchRequest(mode="browse"))
    assert result.edges[0].manual and result.edges[0].evidence_ids
    fetch = Mock(return_value=[{"item_id": i, "dimensions": 2, "distance": 0.1} for i in (1, 2)])
    monkeypatch.setattr(graph_vectors, "_fetch_all", fetch)
    graph_vectors.ranks(
        Mock(),
        graph,
        (graph_vectors.VectorSource("kb", "b", "RAG_G_" + "A" * 20),),
        [1.0, 0.0],
        dimension=2,
        minimum=0.75,
        limit=3,
        weights=(1.0, 1.0),
        k=60,
    )
    fetch.assert_called_once()
    assert json.loads(fetch.call_args.args[2]["allowed"]) == [1, 2]


@pytest.mark.parametrize("mode", ["automatic", "manual"])
def test_review_only_becomes_readable_after_publication(
    db: Mock,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
) -> None:
    from datetime import UTC, datetime

    from app.clients import graph_governance as governance
    from app.schemas.graph_governance import PublishEdit
    from app.security.permissions import GRAPH_PUBLISH

    monkeypatch.setattr(
        governance, "current_audit_request_context", lambda: Mock(graph_actions={GRAPH_PUBLISH})
    )
    db.settings.return_value.config = CONFIG.model_copy(update={"publication": mode})
    head = {"build_id": "b", "latest_revision": 1, "latest_json": "{}", "latest_digest": "d"}
    db.head.return_value = head
    db.jobs.actor = "actor"
    monkeypatch.setattr(governance, "_settings", db.settings)
    monkeypatch.setattr(governance, "_head", db.head)

    def read(*args: object, original: bool = False, **kwargs: object) -> AuthorizedGraph:
        return AuthorizedGraph((A, B), (LINK,) if original and db.execute.called else (), False)

    monkeypatch.setattr(governance, "_read", read)
    monkeypatch.setattr(store, "_read", read)
    records: list[dict[str, object]] = []

    def insert(conn: object, sql: str, args: dict[str, object], **kwargs: object) -> None:
        records.insert(
            0,
            {
                "revision": args["rev"],
                "state": args["state"],
                "actor_uuid": args["actor"],
                "created_at": datetime.now(UTC),
                "edit_json": args["payload"],
            },
        )

    monkeypatch.setattr(governance, "_execute", insert)
    monkeypatch.setattr(governance, "_fetch_all", Mock(return_value=records))
    monkeypatch.setattr(
        governance,
        "_fetch_one",
        lambda *_: next((r for r in records if r["state"] == "PUBLISHED"), None),
    )
    result = governance.create_edge(
        db.jobs, REQUEST.model_copy(update={"expected_publication": mode})
    )
    assert result.manual and result.source_label == A.title and result.target_label == B.title
    assert [r.text for r in result.identifier_sources] == [REF.text]
    if mode == "manual":
        assert not result.published and result.draft and db.execute.call_count == 1
        assert records[0]["state"] == "REVIEW"
        result = governance.governance(
            db.jobs,
            result.item_id,
            PublishEdit(build_id="b", item_id=result.item_id, expected_revision=1),
        )
    assert result.published and not result.draft and records[0]["state"] == "PUBLISHED"
    assert len(result.history) == (2 if mode == "manual" else 1)
    assert db.execute.call_count == 2
    assert "UPDATE rag_kb_graph_edges" in db.execute.call_args.args[1]


def test_review_evidence_only_available_for_management(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.clients import graph_authorized as auth
    from app.rag.request_context import (
        AuditRequestContext,
        reset_audit_request_context,
        set_audit_request_context,
    )

    # 端点が一つも読めない場合は関係を問い合わせない。読める端点を用意して分岐を検査する。
    row = {"item_id": 1, "ref_count": 1, "type_id": None, "type_name": None, "title": "合成"}
    proof = auth.Evidence("d", "set", "c", "合成原文", (), 1, 1)
    monkeypatch.setattr(auth, "_evidence", Mock(return_value=proof))
    query = Mock(side_effect=[[row], [], [row], []])
    monkeypatch.setattr(auth, "_fetch_all", query)
    monkeypatch.setattr(
        auth,
        "_head",
        Mock(return_value={"build_id": "b", "generation": 1, "latest_revision": 1, "name": "A"}),
    )
    config = Mock(revision=1, config=CONFIG)
    monkeypatch.setattr(auth, "_settings", Mock(return_value=config))
    token = set_audit_request_context(AuditRequestContext(user_uuid="actor"))
    try:
        for original in (False, True):
            auth._read(Mock(), "kb", {}, auth._Budget(50), original=original)
            sql = query.call_args.args[1]
            assert "g.edge_json" in sql and "$.evidence[*]" in sql
            assert ("$.review" in sql) == original
    finally:
        reset_audit_request_context(token)


def test_type_options_follow_the_same_direction_and_mappings_as_validation() -> None:
    from app.rag.graph_build_config import TypeMapping

    alias = EntityType(id="alias", name="別名")
    mapped = CONFIG.relation_types[0].model_copy(update={"source_types": ("alias",)})
    old = RelationType(id="old", name="旧関係")
    config = CONFIG.model_copy(
        update={
            "entity_types": (*CONFIG.entity_types, alias),
            "entity_mappings": (TypeMapping(source="alias", target="x"),),
            "relation_types": (mapped, old),
            "relation_mappings": (TypeMapping(source="old", target="r"),),
        }
    )
    assert store.allowed_types(config, "x", "y") == ["r"]
    assert store.allowed_types(config, "y", "x") == []
    assert store.allowed_types(config, None, "y") == []
    assert store._check(config, A, B, "r", None, ()) == "合成関係"
    with pytest.raises(BuildConflict):
        store._check(config, A, B, "old", None, ())


@pytest.mark.parametrize("entities_only", [True, False])
def test_governance_limits_endpoints_but_keeps_merge_choices(
    db: Mock,
    monkeypatch: pytest.MonkeyPatch,
    entities_only: bool,
) -> None:
    from app.clients import graph_governance as governance

    config = CONFIG
    if entities_only:
        config = CONFIG.model_copy(update={"mode": "strict", "relation_types": ()})
    db.settings.return_value.config = config
    db.head.return_value = {
        "build_id": "b",
        "latest_revision": 1,
        "latest_json": "{}",
        "latest_digest": "d",
    }
    third = replace(A, item_id=3, title="合成 C")
    db.read.return_value = AuthorizedGraph((A, B, third), (), False)
    monkeypatch.setattr(governance, "_settings", db.settings)
    monkeypatch.setattr(governance, "_head", db.head)
    monkeypatch.setattr(governance, "_read", db.read)
    monkeypatch.setattr(governance, "_fetch_all", Mock(return_value=[]))
    monkeypatch.setattr(governance, "_fetch_one", Mock(return_value=None))
    out = governance.governance(db.jobs, REQUEST.source)
    assert [option.label for option in out.merge_choices] == [third.title]
    assert out.entities_only == entities_only
    if entities_only:
        assert not out.relation_choices
    else:
        assert {option.label: option.allowed_type_ids for option in out.relation_choices} == {
            B.title: ["r"],
            third.title: [],
        }


@pytest.mark.parametrize(("latest", "symbol"), [("r", "→"), ("s", "↔"), (None, "→")])
def test_change_list_uses_latest_relation_type(
    db: Mock, monkeypatch: pytest.MonkeyPatch, latest: str | None, symbol: str
) -> None:
    from app.clients import graph_governance as governance

    extra = RelationType(id="s", name="相互", directed=False)
    db.settings.return_value.config = CONFIG.model_copy(
        update={"relation_types": (*CONFIG.relation_types, extra)}
    )
    monkeypatch.setattr(governance, "_head", db.head)
    monkeypatch.setattr(governance, "_settings", db.settings)
    monkeypatch.setattr(
        governance,
        "_fetch_all",
        Mock(
            return_value=[
                {
                    "item_kind": "e",
                    "item_id": -1,
                    "last_state": "REVIEW",
                    "latest_type": latest,
                    "hidden": "false",
                    "revision": 2,
                }
            ]
        ),
    )
    out = governance.changes_for_graph(
        db.jobs, AuthorizedGraph((A, B), (LINK,), False), partial=False
    )
    assert out.items[0].label == f"{A.title} {symbol} {B.title}"


def test_pending_proof_must_be_explicit(db: Mock) -> None:
    for patch in (
        {"source_id": None},
        {"defer_proof": True},
        {"source_id": None, "defer_proof": 1},
    ):
        with pytest.raises(ValidationError):
            CreateEdge.model_validate({**REQUEST.model_dump(), **patch})
    req = CreateEdge.model_validate(
        {**REQUEST.model_dump(), "source_id": None, "defer_proof": True}
    )
    store.stage_edge(db.jobs, req)
    payload = json.loads(db.execute.call_args.args[2]["payload"])
    assert "pending_access" in payload and "review" not in payload and "evidence" not in payload
    edge = replace(LINK, requires_proof=True, evidence=())
    with pytest.raises(BuildConflict):
        store.release_edge(db.jobs, edge, CONFIG, GraphEdit(), initial=True)
    with pytest.raises(BuildConflict):
        store.attach_proof(db.jobs, edge, CONFIG, _id(A, "s", "d", "v", "other"))
    assert REQUEST.source_id
    store.attach_proof(db.jobs, edge, CONFIG, REQUEST.source_id)
    draft = json.loads(db.execute.call_args.args[2]["payload"])
    assert "pending_access" not in draft and "evidence" not in draft
    assert draft["review"]["evidence"][0]["chunk_id"] == "c"
    db.read.return_value = AuthorizedGraph((A,), (), False)
    with pytest.raises(BuildConflict):
        store.attach_proof(db.jobs, edge, CONFIG, REQUEST.source_id)
    assert db.execute.call_count == 2
