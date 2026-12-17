"""Graph 修正の公開境界、版の照合と対象範囲。"""

from datetime import UTC, datetime
from unittest.mock import Mock

import pytest
from pr_backend_core.api import OffsetParams

from app.clients import graph_governance as store
from app.clients.graph_authorized import AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_build_config import GraphBuildConfig, GraphDisplayConfig
from app.rag.graph_search import _id, search_graph
from app.schemas.graph_config import GraphConfigData
from app.schemas.graph_governance import GraphEdit, PublishEdit, SaveEdit
from app.schemas.graph_search import GraphSearchRequest
from app.security.permissions import GRAPH_EDIT, GRAPH_PUBLISH, permission_for_route


@pytest.mark.parametrize(
    ("method", "suffix"), [("GET", "/changes"), ("GET", ""), ("POST", ""), ("POST", "/publish")]
)
def test_review_read_and_write_are_separate(method: str, suffix: str) -> None:
    endpoint = "/knowledge-bases/{knowledge_base_id}/graph/governance" + suffix
    assert permission_for_route(method, endpoint) == frozenset(
        {GRAPH_EDIT, GRAPH_PUBLISH}
        if method == "GET"
        else {GRAPH_PUBLISH}
        if suffix
        else {GRAPH_EDIT}
    )


def _node() -> AuthorizedNode:
    evidence = Evidence("doc", "v", "c", "原文", (), 1, 1)
    return AuthorizedNode(
        "kb", "合成 KB", "b", 1, None, None, (evidence,), "修正名", "primary", ("別名",)
    )


def test_alias_is_searchable_without_replacing_the_source() -> None:
    graph = AuthorizedGraph((_node(),), (), False)
    result = search_graph(graph, GraphSearchRequest(question="別名", mode="entity"))
    assert result.nodes[0].label == "修正名"
    assert result.evidence[0].text == "原文"


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    state = Mock()
    config = GraphConfigData(
        config=GraphBuildConfig(schema_version=1, mode="automatic", publication="manual"),
        display=GraphDisplayConfig(),
        revision=1,
        display_revision=0,
    )
    head = {
        "revision": 1,
        "config_json": config.model_dump_json(),
        "config_digest": config.config.digest,
        "latest_revision": 1,
        "latest_json": config.model_dump_json(),
        "latest_digest": config.config.digest,
        "build_id": "b",
    }
    state.head = head
    monkeypatch.setattr(store, "_head", Mock(return_value=head))
    monkeypatch.setattr(store, "_read", Mock(return_value=AuthorizedGraph((_node(),), (), False)))
    monkeypatch.setattr(store, "_fetch_all", state.revisions)
    monkeypatch.setattr(store, "_fetch_one", state.visible)
    monkeypatch.setattr(store, "_execute", state.insert)
    state.visible.return_value = None
    state.revisions.return_value = []
    state.jobs.kb_id = "kb"
    state.key = _id(_node(), "n", 1)
    return state


def test_only_the_current_draft_can_be_approved(db: Mock) -> None:
    row = {
        "revision": 1,
        "created_at": datetime.now(UTC),
        "actor_uuid": "a",
        "state": "REVIEW",
        "edit_json": {"name": "下書き"},
    }
    db.revisions.return_value = [row]
    details = store.governance(db.jobs, db.key)
    assert details.draft and not details.published
    assert "actor_uuid" not in details.history[0].model_dump()
    stale = PublishEdit(item_id=db.key, build_id="b", expected_revision=0)
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, db.key, stale)
    db.insert.assert_not_called()
    store.governance(db.jobs, db.key, stale.model_copy(update={"expected_revision": 1}))
    args = db.insert.call_args.args[2]
    assert args["state"] == "PUBLISHED" and args["rev"] == 2 and args["item"] == 1


def test_edit_does_not_publish_or_accept_another_build(db: Mock) -> None:
    request = SaveEdit(
        expected_publication="manual",
        item_id=db.key,
        build_id="other",
        expected_revision=0,
        edit=GraphEdit(name="下書き"),
    )
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, db.key, request)
    with pytest.raises(KeyError):
        store.governance(db.jobs, _id(_node(), "n", 9))
    db.insert.assert_not_called()
    store.governance(db.jobs, db.key, request.model_copy(update={"build_id": "b"}))
    assert db.insert.call_args.args[2]["state"] == "REVIEW"


@pytest.mark.parametrize(
    "edit", [GraphEdit(type_id="unknown"), GraphEdit(hidden=True), GraphEdit(aliases=["a", "a"])]
)
def test_invalid_edit_is_not_written(db: Mock, edit: GraphEdit) -> None:
    request = SaveEdit(
        expected_publication="manual", item_id=db.key, build_id="b", expected_revision=0, edit=edit
    )
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, db.key, request)
    db.insert.assert_not_called()


def test_changes_include_only_authorized_items(db: Mock) -> None:
    db.revisions.return_value = [
        dict(item_kind="n", item_id=1, revision=1, last_state="REVIEW", hidden=None)
    ]
    result = store.changes(db.jobs)
    assert result.items[0].has_draft and result.items[0].item_id == db.key
    assert db.revisions.call_args.args[2]["ids"] == '[["n", 1]]'


def test_strict_correction_must_preserve_relation_endpoints(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    from dataclasses import replace

    from app.clients.graph_authorized import AuthorizedEdge
    from app.rag.graph_build_config import EntityType, RelationType

    config = GraphBuildConfig(
        schema_version=1,
        mode="strict",
        entity_types=(EntityType(id="a", name="A"), EntityType(id="b", name="B")),
        relation_types=(
            RelationType(id="r", name="link", source_types=("a",), target_types=("b",)),
        ),
    )
    first = replace(_node(), type_name="A", type_id="a")
    second = replace(_node(), item_id=2, type_name="B", type_id="b")
    edge = AuthorizedEdge("kb", "kb", "b", 1, "r", "link", first.evidence, 1, 2)
    graph = AuthorizedGraph((first, second), (edge,), False)
    db.visible.return_value = {"n": 3}
    monkeypatch.setattr(store, "_read", Mock(return_value=graph))
    store._check_types(db.jobs, "b", config, graph)
    changed = replace(graph, nodes=(replace(first, type_name="B", type_id="b"), second))
    monkeypatch.setattr(store, "_read", Mock(return_value=changed))
    with pytest.raises(BuildConflict):
        store._check_types(db.jobs, "b", config, graph)


@pytest.mark.parametrize(
    ("shown", "actual"),
    [
        ("manual", "automatic"),
        ("automatic", "manual"),
        ("manual", "manual"),
        ("automatic", "automatic"),
    ],
)
@pytest.mark.parametrize("can_publish", [True, False])
def test_mode_switch_cannot_change_the_confirmed_action(
    db: Mock, shown: str, actual: str, can_publish: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        store,
        "current_audit_request_context",
        lambda: Mock(graph_actions={GRAPH_PUBLISH} if can_publish else set()),
    )
    head = db.head
    assert head
    config = GraphConfigData.model_validate_json(str(head["latest_json"]))
    changed = config.model_copy(
        update={"config": config.config.model_copy(update={"publication": actual})}
    )
    head.update(latest_json=changed.model_dump_json(), latest_digest=changed.config.digest)
    request = SaveEdit.model_validate(
        dict(
            expected_publication=shown,
            item_id=db.key,
            build_id="b",
            expected_revision=0,
            edit=GraphEdit(name="確認した修正"),
        )
    )
    if shown == actual:
        store.governance(db.jobs, db.key, request)
        assert db.insert.call_args.args[2]["state"] == (
            "REVIEW" if actual == "manual" or not can_publish else "PUBLISHED"
        )
        return
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, db.key, request)
    db.insert.assert_not_called()


@pytest.mark.asyncio
async def test_history_shows_names_and_omits_deleted_accounts(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.routes import graph_governance as routes
    from app.schemas.common import ApiResponse

    db.revisions.return_value = [
        dict(
            revision=i,
            created_at=datetime.now(UTC),
            actor_uuid=user,
            state="REVIEW",
            edit_json={"name": "修正"},
        )
        for i, user in [(2, "active"), (1, "deleted")]
    ]
    monkeypatch.setattr(routes, "user_display_names", lambda _: {"active": "管理者"})
    response = await routes._names(ApiResponse(data=store.governance(db.jobs, db.key)))
    assert response.data
    assert [item.actor_display_name for item in response.data.history] == ["管理者", None]
    assert "actor_uuid" not in response.model_dump_json()


def test_implicit_owner_retained_explicit_null_splits(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    from dataclasses import replace

    owner = replace(_node(), item_id=2)
    key = _id(owner, "n", 2)
    db.visible.return_value = {"edit_json": {"merge_into": key}}
    details = store.governance(db.jobs, db.key)
    assert details.published and not details.published.merge_into
    monkeypatch.setattr(
        store, "_read", Mock(return_value=AuthorizedGraph((_node(), owner), (), False))
    )
    monkeypatch.setattr(store, "_not_representative", Mock())
    for edit, expected in [(GraphEdit(name="訂正"), key), (GraphEdit(merge_into=None), None)]:
        action = SaveEdit(
            build_id="b",
            item_id=db.key,
            expected_revision=0,
            expected_publication="manual",
            edit=edit,
        )
        store.governance(db.jobs, db.key, action)
        assert json.loads(db.insert.call_args.args[2]["payload"])["merge_into"] == expected


def test_cannot_merge_edge_into_an_entity(db: Mock, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.clients.graph_authorized import AuthorizedEdge

    edge = AuthorizedEdge("kb", "合成 KB", "b", 3, None, None, _node().evidence, 1, 1)
    monkeypatch.setattr(
        store, "_read", Mock(return_value=AuthorizedGraph((_node(),), (edge,), False))
    )
    key = _id(edge, "e", 3)
    action = SaveEdit(
        build_id="b",
        item_id=key,
        expected_revision=0,
        expected_publication="manual",
        edit=GraphEdit(merge_into=db.key),
    )
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, key, action)
    db.insert.assert_not_called()


def test_new_alias_without_source_is_not_saved(db: Mock) -> None:
    request = SaveEdit(
        expected_publication="manual",
        item_id=db.key,
        build_id="b",
        expected_revision=0,
        edit=GraphEdit(aliases=["新しい呼称"]),
    )
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, db.key, request)
    db.insert.assert_not_called()


def test_assessment_needs_an_explicit_action_and_current_endpoints(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    from dataclasses import replace

    from app.clients.graph_authorized import AuthorizedEdge
    from app.schemas.graph_governance import Assessment

    a = _node()
    b = replace(a, item_id=2)
    edge = AuthorizedEdge("kb", "合成 KB", "b", 1, None, None, a.evidence, 1, 2)
    graph = AuthorizedGraph((a, b), (edge,), False)
    read = Mock(return_value=graph)
    monkeypatch.setattr(store, "_read", read)
    monkeypatch.setattr(store, "_json_bind", lambda data: data)
    key = _id(edge, "e", 1)
    info = store.governance(db.jobs, key)
    assert info.assessment_context and info.identifier_sources[0].document_id == "doc"
    req = SaveEdit(
        item_id=key,
        build_id="b",
        expected_revision=0,
        expected_publication="manual",
        assess=True,
        assessment_context=info.assessment_context,
        edit=GraphEdit(assessment=Assessment(status="verified")),
    )
    updates: list[dict[str, object]] = [
        {"assess": False},
        {"assessment_context": None},
        {"assessment_context": "0" * 64},
    ]
    for update in updates:
        with pytest.raises(BuildConflict):
            store.governance(db.jobs, key, req.model_copy(update=update))
    db.insert.assert_not_called()
    store.governance(db.jobs, key, req)
    args = db.insert.call_args.args[2]
    assert args["state"] == "REVIEW" and args["payload"]["assessment_stamp"]
    db.revisions.return_value = [
        dict(
            revision=1,
            state="REVIEW",
            actor_uuid="a",
            created_at=datetime.now(UTC),
            edit_json=args["payload"],
        )
    ]
    details = store.governance(db.jobs, key)
    assert (
        details.draft
        and details.draft.assessment
        and "assessment_stamp" not in details.model_dump_json()
    )
    read.return_value = replace(graph, nodes=(a, replace(b, revision=1)))
    stale = store.governance(db.jobs, key)
    assert stale.draft and not stale.draft.assessment and not stale.history[0].edit.assessment
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, key, PublishEdit(item_id=key, build_id="b", expected_revision=1))
    db.insert.assert_called_once()
    read.side_effect = [graph, graph, replace(graph, edges=())]
    with pytest.raises(BuildConflict):
        store.governance(db.jobs, key)


def test_history_pages_keep_current_draft_and_require_current_revision(db: Mock) -> None:
    def row(revision: int) -> dict[str, object]:
        return {
            "revision": revision,
            "state": "REVIEW" if revision == 51 else "PUBLISHED",
            "history_total": 51,
            "actor_uuid": "a",
            "created_at": datetime.now(UTC),
            "edit_json": {"name": f"修正 {revision}"},
        }

    db.revisions.return_value = [row(51), row(1)]
    page = OffsetParams(limit=50, offset=50)
    result = store.governance(db.jobs, db.key, paging=page, expected_revision=51)
    assert result.revision == result.history_total == 51
    assert result.draft and result.draft.name == "修正 51"
    assert [h.revision for h in result.history] == [1]
    binds = db.revisions.call_args.args[2]
    assert binds["first_pos"] == 50 and binds["last_pos"] == 100
    for expected in (None, 50):
        with pytest.raises(BuildConflict):
            store.governance(db.jobs, db.key, paging=page, expected_revision=expected)
    db.revisions.return_value = [row(51)]
    assert not store.governance(
        db.jobs, db.key, paging=OffsetParams(limit=50, offset=100), expected_revision=51
    ).history
    db.jobs.active = False
    with pytest.raises(KeyError):
        store.governance(db.jobs, db.key, paging=page, expected_revision=51)
    db.insert.assert_not_called()


@pytest.mark.parametrize("policy", ["automatic", "manual"])
def test_missing_proof_never_publishes(
    db: Mock, monkeypatch: pytest.MonkeyPatch, policy: str
) -> None:
    from dataclasses import replace

    from app.clients.graph_authorized import AuthorizedEdge

    a = _node()
    b = replace(a, item_id=2, title="合成 B")
    edge = AuthorizedEdge(
        "kb", "合成 KB", "b", -1, None, "関係", (), 1, 2, manual=True, requires_proof=True
    )
    graph = AuthorizedGraph((a, b), (edge,), False)
    db.key = _id(edge, "e", -1)
    monkeypatch.setattr(store, "_read", Mock(return_value=graph))
    monkeypatch.setattr(
        store,
        "current_audit_request_context",
        Mock(return_value=Mock(graph_actions={GRAPH_PUBLISH})),
    )
    cfg = GraphBuildConfig(schema_version=1, mode="automatic").model_copy(
        update={"publication": policy}
    )
    monkeypatch.setattr(store, "_settings", Mock(return_value=Mock(config=cfg)))
    attach = Mock()
    monkeypatch.setattr(store, "attach_proof", attach)
    req = SaveEdit.model_validate(
        dict(
            build_id="b", item_id=db.key, expected_revision=0, expected_publication=policy, edit={}
        )
    )
    result = store.governance(db.jobs, db.key, req, creating_pending=True)
    assert db.insert.call_args.args[2]["state"] == "REVIEW"
    assert (
        result.requires_proof and not result.identifier_sources and len(result.proof_sources) == 1
    )
    assert not search_graph(graph, GraphSearchRequest(question="別名", mode="entity")).edges
    db.revisions.return_value = [
        dict(revision=1, created_at=datetime.now(UTC), actor_uuid="a", state="REVIEW", edit_json={})
    ]
    proof = result.proof_sources[0].source_id
    ready = req.model_copy(update={"expected_revision": 1, "proof_source_id": proof})
    for invalid in [
        PublishEdit(build_id="b", item_id=db.key, expected_revision=1),
        req.model_copy(update={"expected_revision": 1}),
        ready.model_copy(update={"expected_revision": 0}),
        ready.model_copy(update={"edit": GraphEdit(hidden=True)}),
    ]:
        with pytest.raises(BuildConflict):
            store.governance(db.jobs, db.key, invalid)
    attach.assert_not_called()
    store.governance(db.jobs, db.key, ready)
    attach.assert_called_once_with(db.jobs, edge, cfg, proof)
    assert db.insert.call_args.args[2]["state"] == "REVIEW"


@pytest.mark.parametrize(("strict", "directed"), [(True, True), (True, False), (False, True)])
def test_reference_proposal_needs_strict_directed_choice(
    db: Mock, monkeypatch: pytest.MonkeyPatch, strict: bool, directed: bool
) -> None:
    from dataclasses import replace

    from app.rag.graph_build_config import EntityType, RelationType

    cfg = GraphBuildConfig(
        schema_version=1,
        mode="strict" if strict else "guided",
        entity_types=(EntityType(id="x", name="項目"),),
        relation_types=(RelationType(id="r", name="関連", directed=directed),),
    )
    graph = AuthorizedGraph((_node(), replace(_node(), item_id=2)), (), False)
    monkeypatch.setattr(store, "_read", Mock(return_value=graph))
    monkeypatch.setattr(store, "_settings", Mock(return_value=Mock(config=cfg)))
    assert store.governance(db.jobs, db.key).reference_suggestions is (strict and directed)
