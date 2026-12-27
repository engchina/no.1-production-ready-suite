"""公開データ・根拠・世代の境界を合成候補で検査する。"""

import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.clients import graph_publication as publication
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_publication_schema import GRAPH_PUBLICATION_SCHEMA
from app.rag.graph_build_config import EntityType, GraphBuildConfig
from app.rag.graph_source_evidence import GraphSourceRow, GraphSourceScope
from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from app.rag.system_schema import MANAGED_INDEXES, MANAGED_TABLES
from app.schemas.document import DocumentChunkView
from app.schemas.graph_overview import member_key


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
        mode="typed",
        entity_types=(EntityType(id="a", name="甲"), EntityType(id="b", name="乙")),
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
        dict(
            relationship_id=i,
            relationship_type=None,
            source_entity_id=a,
            target_entity_id=b,
            relationship_summary=f"説明{i}",
        )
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
        kind=None,
        live_build="previous",
        live_name="RAG_G_" + "B" * 20,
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
    jobs.preview.return_value = snapshot

    def stub(attr: str, value: object = None) -> Mock:
        mock = Mock(return_value=value)
        monkeypatch.setattr(publication, attr, mock)
        return mock

    stub("GraphJobs", jobs)
    stub("confirmed_source", "marker")
    graph = stub("_graph_exists", True)
    verify = stub("_verify", SimpleNamespace(failed=frozenset()))
    stub("_fetch_one").side_effect = [candidate]
    stub("_fetch_all").side_effect = [[stored], refs, entities, edges]
    write = stub("_executemany")
    update = stub("_execute_count", 1)
    control = stub("_execute")

    def call() -> str:
        return publication.publish(
            jobs.conn, knowledge_base_id="kb", build_id="job", load_inputs=Mock(return_value=inputs)
        ).state

    return SimpleNamespace(**locals())


def test_only_listed_types_and_relations_between_them_are_written(setup: SimpleNamespace) -> None:
    """型を指定しても関係は残る。Oracle は関係の種類を付けない（#7184）。"""
    assert setup.call() == "PUBLISHED"
    node_call, edge_call = setup.write.call_args_list
    nodes, edges = node_call.args[2], edge_call.args[2]
    assert [v["item"] for v in nodes] == [1, 2]
    assert [(v["src"], v["tgt"]) for v in edges] == [(1, 2), (2, 1)]
    assert [json.loads(v["payload"])["type_id"] for v in nodes + edges] == ["a", "b", None, None]
    for item in nodes + edges:
        (ref,) = json.loads(item["payload"])["evidence"]
        assert ref["chunk_pk"] == 7 and ref["chunk_id"] == "chunk" and ref["element_ids"] == ["one"]
        assert "合成本文" not in item["payload"]
    # 検索で使う関係の説明は、根拠と同じ版のものを写す（D-7325）。
    assert [json.loads(v["payload"])["summary"] for v in edges] == ["説明1", "説明2"]
    assert setup.update.call_args.args[2] == dict(kb="kb", job="job", actor="publisher", expected=1)
    setup.jobs._event.assert_called_once_with("job", "PUBLISHED")


def test_every_type_is_kept_when_types_are_not_specified(setup: SimpleNamespace) -> None:
    setup.inputs.config = GraphBuildConfig(schema_version=1, mode="automatic")
    setup.candidate["config_digest"] = setup.inputs.config.digest
    assert setup.call() == "PUBLISHED"
    nodes, edges = (call.args[2] for call in setup.write.call_args_list)
    assert [v["item"] for v in nodes] == [1, 2, 3] and len(edges) == 3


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
    assert setup.update.call_count == 1
    assert "INSERT INTO rag_kb_graph_heads" in setup.control.call_args.args[1]
    assert setup.control.call_args.args[2] == {"kb": "kb", "job": "job", "actor": "publisher"}


@pytest.mark.parametrize("state", ["PUBLISHED", "RUNNING", "FAILED"])
def test_only_a_finished_extraction_is_published(setup: SimpleNamespace, state: str) -> None:
    setup.jobs.get.side_effect = [SimpleNamespace(state=state)]
    with pytest.raises(BuildConflict):
        setup.call()
    setup.write.assert_not_called()
    setup.update.assert_not_called()
    setup.jobs._event.assert_not_called()


def test_diff_takes_over_the_live_graph(setup: SimpleNamespace) -> None:
    """差分は同じ Graph を使い続け、名前と所有の記録を新しい版だけが持つ（D-7325）。

    前の版に名前が残ると、置き換え済みの版の回収が使用中の Graph を消す。
    """
    setup.candidate.update(kind="diff", graph_name=None)
    # 消した行の番号は抜けたままになる。
    setup.stored["id"] = 9
    for ref in setup.refs:
        ref["row_no"] = 9
    setup.verify.return_value.failed = frozenset({9})
    seen: list[dict[str, object]] = [{"member_id": "m", "source_id": "doc"}]
    setup.jobs.preview.side_effect = lambda capture=None: (
        (capture.extend(seen) if capture is not None else None) or setup.snapshot
    )
    assert setup.call() == "PUBLISHED"
    assert setup.verify.call_args.kwargs == {"partial": True}
    live = setup.candidate["live_name"]
    published, released, taken, _head = (c.args[2] for c in setup.update.call_args_list)
    assert published["code"] == "DIFF_PARTIAL"
    assert released == {"kb": "kb", "id": "previous", "name": live}
    assert taken == {"kb": "kb", "id": "job", "name": live}
    assert [c.args[1] for c in setup.jobs._event.call_args_list] == [
        "CANDIDATE_RESERVED",
        "marker",
        "PUBLISHED",
    ]
    saved = next(c.args[2] for c in setup.control.call_args_list if "failed_members" in str(c))
    assert json.loads(saved["payload"]) == {"failed_members": [member_key("m")]}


def test_diff_is_rolled_back_when_the_live_graph_changed(setup: SimpleNamespace) -> None:
    setup.candidate.update(kind="diff", graph_name=None)
    setup.update.side_effect = [1, 0]
    with pytest.raises(BuildConflict):
        setup.call()
    assert setup.control.call_args.args[1] == "ROLLBACK TO graph_publish"
