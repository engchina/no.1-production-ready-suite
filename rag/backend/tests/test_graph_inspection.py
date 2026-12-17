"""候補の確認は公開処理から独立し、原文・設定・状態が不明なら表示しない。"""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.clients import graph_inspection as inspection
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_build_config import EntityType, GraphBuildConfig
from app.rag.graph_source_evidence import GraphSourceScope
from app.rag.graph_type_policy import Entity, Relation, review_types
from app.security.permissions import GRAPH_PUBLISH, permission_for_route


def test_inspection_is_for_publishers_only() -> None:
    path = "/knowledge-bases/{knowledge_base_id}/graph/builds/{build_id}/inspection"
    assert permission_for_route("GET", path) == frozenset({GRAPH_PUBLISH})


@pytest.fixture
def candidate(monkeypatch: pytest.MonkeyPatch) -> Mock:
    jobs = Mock(kb_id="kb", active=True)
    jobs.get.return_value = SimpleNamespace(state="REVIEW", config_revision=3)
    jobs.preview.return_value = SimpleNamespace(
        document_count=1,
        blocked_document_ids=[],
        generation=2,
        config_revision=3,
        manifest_digest="v",
    )
    scope = GraphSourceScope("tenant", "kb", "build", "owner", "source", 1)
    config = GraphBuildConfig(
        schema_version=1, mode="strict", entity_types=(EntityType(id="n", name="種類"),)
    )
    # 入力の順番を抽出の行番号と逆にする。
    chunks = [
        SimpleNamespace(
            document_id="doc", chunk_id=str(i), metadata={"chunk_set_id": "v"}, text=str(i) * 1001
        )
        for i in [2, 1]
    ]
    inputs = SimpleNamespace(chunks=chunks, config=config, tenant_id_hash="tenant")
    rows = [{"entity_title": f"合成 {i}"} for i in range(21, 0, -1)]
    entities = [Entity(scope, i, "種類") for i in range(21, 0, -1)]
    edges = [Relation(scope, 1, "未定義", 1, 21)]
    links = [
        {"row_id": i, "document_id": "doc", "chunk_set_id": "v", "chunk_id": str(i)}
        for i in [2, 1, 1]
    ]
    refs = {("N", e.key): links for e in entities}
    refs["E", 1] = links[:1]
    review = review_types(scope, config, entities, edges)
    monkeypatch.setattr(inspection, "GraphJobs", Mock(return_value=jobs))
    monkeypatch.setattr(inspection, "load_graph_inputs", Mock(return_value=inputs))
    jobs.check = Mock(return_value=(scope, {"expected_generation": 2, "manifest_digest": "v"}))
    jobs.refs = refs
    monkeypatch.setattr(inspection, "review_scope", jobs.check)
    monkeypatch.setattr(
        inspection, "_extracted", Mock(return_value=(rows, entities, edges, refs, review))
    )
    return jobs


def test_read_only_sample_preserves_sources_and_types(candidate: Mock) -> None:
    result = inspection.inspect_build(candidate, "build")
    assert (result.entity_count, len(result.entities)) == (21, 20)
    assert result.entities[0] and result.relations[0]
    assert result.entities[0].title == "合成 1"
    assert result.entities[0].source_count == 2
    assert result.entities[0].excerpt == "1" * 1000
    assert result.entities[0].excerpt_truncated
    assert result.relations[0].title == "合成 1 → 合成 21"
    assert result.relations[0].reason == "entities_only"
    assert result.relations[0].source_row == 2
    assert result.relations[0].excerpt.startswith("2")
    assert [c.kwargs for c in candidate.check.call_args_list] == [{"lock": False}] * 2
    assert not candidate.conn.mock_calls


@pytest.mark.parametrize(
    "change",
    ["state", "archived", "lost", "generation", "config", "source", "missing", "replaced", "late"],
)
def test_change_invalidates_preview(candidate: Mock, change: str) -> None:
    if change == "state":
        candidate.get.return_value.state = "PUBLISHED"
    if change == "archived":
        candidate.active = False
    if change == "lost":
        candidate.preview.return_value.blocked_document_ids = ["d"]
    if change == "generation":
        candidate.preview.return_value.generation += 1
    if change == "config":
        candidate.preview.return_value.config_revision += 1
    if change == "source":
        candidate.preview.return_value.manifest_digest = "next"
    if change in ("missing", "replaced"):
        links = candidate.refs["N", 1]
        if change == "missing":
            links.clear()
        else:
            links[1]["chunk_set_id"] = "other"
    if change == "late":
        candidate.check.side_effect = [
            candidate.check.return_value,
            BuildConflict(),
        ]
    with pytest.raises(BuildConflict):
        inspection.inspect_build(candidate, "build")


def test_excluded_without_evidence_keeps_position_but_hides_text(candidate: Mock) -> None:
    candidate.refs.pop(("E", 1))
    result = inspection.inspect_build(candidate, "build")
    assert result.relations == [None]
    assert result.entities[0] and result.entities[0].title == "合成 1"
    assert "未定義" not in result.model_dump_json()


def test_unsupported_endpoint_name_is_hidden(candidate: Mock) -> None:
    candidate.refs.pop(("N", 21))
    result = inspection.inspect_build(candidate, "build")
    assert result.relations[0] and result.relations[0].title == "合成 1 → …"
