"""公開データ・根拠・世代の境界を合成候補で検査する。"""

import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.clients import graph_publication as publication
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_publication_schema import GRAPH_PUBLICATION_SCHEMA
from app.rag.graph_build_config import EntityType, GraphBuildConfig, RelationType
from app.rag.graph_source_evidence import GraphSourceRow, GraphSourceScope
from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from app.rag.system_schema import MANAGED_INDEXES, MANAGED_TABLES
from app.schemas.document import DocumentChunkView


def test_publication_migration_only_adds_managed_tables_and_indexes() -> None:
    migration = next(
        s for s in oracle_schema_migration_sections() if s.name == "20261216_6520_graph_publication"
    )
    assert not migration.data_step and not migration.destructive_note
    for stmt in split_sql_statements(GRAPH_PUBLICATION_SCHEMA):
        kind, name, *_ = stmt.upper().removeprefix("CREATE ").split()
        assert kind in {"TABLE", "INDEX"}
        assert name in (MANAGED_TABLES if kind == "TABLE" else MANAGED_INDEXES)
        assert name in migration.sql


@pytest.fixture
def setup(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    config = GraphBuildConfig(
        schema_version=1,
        mode="strict",
        entity_types=(EntityType(id="a", name="甲"), EntityType(id="b", name="乙")),
        relation_types=(
            RelationType(id="r", name="関係", source_types=("a",), target_types=("b",)),
        ),
    )
    name = "RAG_G_" + "A" * 20
    scope = GraphSourceScope("tenant", "kb", "job", "owner", name + "_S", 1)
    chunk = DocumentChunkView(
        document_id="doc",
        chunk_id="chunk",
        text="合成本文",
        metadata={"chunk_set_id": "version"},
        element_ids=["one"],
    )
    row = GraphSourceRow.capture(scope, 1, "version", chunk)
    inputs = SimpleNamespace(
        config=config, tenant_id_hash="tenant", chunks=[chunk], versions={("doc", "version"): 1}
    )
    stored = dict(
        id=1,
        document_id="doc",
        chunk_set_id="version",
        chunk_id="chunk",
        text_sha256=row.text_sha256,
        element_ids='["one"]',
    )
    entities = [
        dict(entity_id=i, entity_type=t, entity_title="同名")
        for i, t in enumerate(("甲", "乙", "未定義"), 1)
    ]
    edges = [
        dict(relationship_id=i, relationship_type="関係", source_entity_id=a, target_entity_id=b)
        for i, (a, b) in enumerate(((1, 2), (2, 1), (1, 3)), 1)
    ]
    refs = [
        dict(kind=kind, item_id=i, row_no=1, chunk_pk=7) for kind in ("N", "E") for i in (1, 2, 3)
    ]
    candidate = dict(
        tenant_id_hash="tenant",
        config_digest=config.digest,
        graph_name=name,
        owner_name="owner",
        expected_generation=1,
        manifest_digest="digest",
    )
    snapshot = SimpleNamespace(
        document_count=1,
        blocked_document_ids=[],
        generation=1,
        config_revision=2,
        manifest_digest="digest",
    )
    jobs = Mock(kb_id="kb", active=True, actor="publisher")
    jobs.get.side_effect = [
        SimpleNamespace(state="REVIEW", config_revision=2),
        SimpleNamespace(state="PUBLISHED"),
    ]
    final_snapshot = SimpleNamespace(**vars(snapshot))
    final_snapshot.generation += 1
    jobs.preview.side_effect = [snapshot, final_snapshot]

    def stub(attr: str, value: object = None) -> Mock:
        mock = Mock(return_value=value)
        monkeypatch.setattr(publication, attr, mock)
        return mock

    stub("GraphJobs", jobs)
    stub("_source", "marker")
    graph = stub("_graph_exists", True)
    stub("_verify")
    pending = stub("draft_token")
    inherit = stub("carry_hidden")
    replay = stub("carry_edits")
    stub("_fetch_one").side_effect = [candidate, {"confirmed": 1}]
    stub("_fetch_all").side_effect = [[stored], refs, entities, edges]
    write = stub("_executemany")
    update = stub("_execute_count", 1)
    control = stub("_execute")

    def call() -> str:
        return publication.publish(
            jobs.conn, knowledge_base_id="kb", build_id="job", load_inputs=Mock(return_value=inputs)
        ).state

    return SimpleNamespace(**locals())


def test_only_verified_types_endpoints_and_evidence_are_written(setup: SimpleNamespace) -> None:
    assert setup.call() == "PUBLISHED"
    setup.replay.assert_called_once_with(setup.jobs, "job", 1, setup.config)
    node_call, edge_call = setup.write.call_args_list
    nodes, edges = node_call.args[2], edge_call.args[2]
    assert [v["item"] for v in nodes] == [1, 2]
    assert [(v["src"], v["tgt"]) for v in edges] == [(1, 2)]
    assert [json.loads(v["payload"])["type_id"] for v in nodes + edges] == ["a", "b", "r"]
    for item in nodes + edges:
        (ref,) = json.loads(item["payload"])["evidence"]
        assert ref["chunk_pk"] == 7 and ref["chunk_id"] == "chunk" and ref["element_ids"] == ["one"]
        assert "合成本文" not in item["payload"]
    assert setup.update.call_args.args[2] == dict(kb="kb", job="job", actor="publisher", expected=1)
    setup.jobs._event.assert_called_once_with("job", "PUBLISHED")


@pytest.mark.parametrize(
    "field,value",
    [
        ("generation", 2),
        ("config_revision", 3),
        ("manifest_digest", "other"),
        ("blocked_document_ids", ["doc"]),
        ("document_count", 0),
    ],
)
def test_changed_snapshot_does_not_replace_previous_head(
    setup: SimpleNamespace, field: str, value: object
) -> None:
    setattr(setup.snapshot, field, value)
    with pytest.raises(BuildConflict):
        setup.call()
    setup.update.assert_not_called()
    assert setup.control.call_args.args[1] == "ROLLBACK TO graph_publish"


@pytest.mark.parametrize(
    "field,value",
    [("graph_name", "foreign"), ("tenant_id_hash", "other"), ("config_digest", "other")],
)
def test_unrelated_candidate_is_not_read(setup: SimpleNamespace, field: str, value: str) -> None:
    setup.candidate[field] = value
    with pytest.raises(BuildConflict):
        setup.call()
    setup.graph.assert_not_called()


@pytest.mark.parametrize(
    "field,value",
    [("text_sha256", "changed"), ("chunk_set_id", "other"), ("id", 2), ("element_ids", "[]")],
)
def test_unconfirmed_originals_block_publication(
    setup: SimpleNamespace, field: str, value: object
) -> None:
    setup.stored[field] = value
    with pytest.raises(BuildConflict):
        setup.call()
    setup.write.assert_not_called()


def test_partial_update_is_rolled_back(setup: SimpleNamespace) -> None:
    setup.update.side_effect = [1, 0]
    with pytest.raises(BuildConflict):
        setup.call()
    setup.replay.assert_not_called()
    setup.jobs._event.assert_not_called()
    assert setup.control.call_args.args[1] == "ROLLBACK TO graph_publish"


def test_missing_edge_support_is_not_publishable(setup: SimpleNamespace) -> None:
    setup.refs[:] = [r for r in setup.refs if r["kind"] == "N"]
    with pytest.raises(BuildConflict):
        setup.call()
    setup.write.assert_not_called()


def test_no_approved_entities_does_not_erase_existing_graph(setup: SimpleNamespace) -> None:
    for r in setup.entities:
        r["entity_type"] = "未定義"
    with pytest.raises(BuildConflict):
        setup.call()
    setup.write.assert_not_called()


def test_first_publication_initializes_the_head(setup: SimpleNamespace) -> None:
    setup.snapshot.generation = setup.candidate["expected_generation"] = 0
    assert setup.call() == "PUBLISHED"
    setup.replay.assert_not_called()
    assert setup.update.call_count == 1
    assert "INSERT INTO rag_kb_graph_heads" in setup.control.call_args.args[1]
    assert setup.control.call_args.args[2] == {"kb": "kb", "job": "job", "actor": "publisher"}


@pytest.mark.parametrize("current", [True, False])
def test_only_current_publication_can_be_replayed(
    setup: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, current: bool
) -> None:
    setup.jobs.get.side_effect = [SimpleNamespace(state="PUBLISHED")]
    monkeypatch.setattr(
        publication, "_fetch_one", Mock(return_value={"generation": 1} if current else None)
    )
    if current:
        assert setup.call() == "PUBLISHED"
    else:
        with pytest.raises(BuildConflict):
            setup.call()
    setup.write.assert_not_called()
    setup.update.assert_not_called()
    setup.replay.assert_not_called()
    setup.jobs._event.assert_not_called()


def test_unresolved_hidden_relations_rollback_head_and_materialized_data(
    setup: SimpleNamespace,
) -> None:
    from app.clients.graph_hidden import HiddenReview

    setup.inherit.side_effect = HiddenReview("new")
    with pytest.raises(HiddenReview):
        setup.call()
    setup.inherit.assert_called_once_with(setup.jobs, "job", 1, None)
    assert "ROLLBACK TO graph_publish" in setup.control.call_args.args[1]
    setup.replay.assert_not_called()
    setup.jobs._event.assert_not_called()


def test_source_change_during_replay_rolls_back_the_entire_publication(
    setup: SimpleNamespace,
) -> None:
    setup.final_snapshot.manifest_digest = "changed"
    with pytest.raises(BuildConflict):
        setup.call()
    setup.replay.assert_called_once()
    assert setup.control.call_args.args[1] == "ROLLBACK TO graph_publish"
    setup.jobs._event.assert_not_called()


@pytest.mark.parametrize("both", [False, True])
def test_unapproved_edits_never_advance_the_head_without_confirmation(
    setup: SimpleNamespace,
    both: bool,
) -> None:
    from app.clients.graph_draft_review import DraftReview
    from app.clients.graph_hidden import HiddenReview

    setup.pending.return_value = "first"
    if both:
        setup.inherit.side_effect = HiddenReview("second")
    with pytest.raises(DraftReview) as error:
        setup.call()
    assert error.value.token == "first"
    assert (error.value.hidden is not None) is both
    assert "ROLLBACK TO graph_publish" in setup.control.call_args.args[1]
    setup.replay.assert_not_called()
    setup.jobs._event.assert_not_called()


@pytest.mark.parametrize("changed", [False, True])
def test_review_before_switch_requires_the_same_drafts(
    setup: SimpleNamespace, changed: bool
) -> None:
    setup.pending.return_value = "new" if changed else "old"

    def submit() -> str:
        return publication.publish(
            setup.jobs.conn,
            knowledge_base_id="kb",
            build_id="job",
            load_inputs=Mock(return_value=setup.inputs),
            acknowledge_drafts="old",
        ).state

    if changed:
        with pytest.raises(BuildConflict):
            submit()
        setup.jobs._event.assert_not_called()
        assert "ROLLBACK TO graph_publish" in setup.control.call_args.args[1]
    else:
        assert submit() == "PUBLISHED"
        setup.jobs._event.assert_any_call("job", "DRAFT_REVIEW_CONFIRMED")
