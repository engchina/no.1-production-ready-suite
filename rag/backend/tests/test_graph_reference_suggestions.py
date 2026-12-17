"""参照候補は同じ公開版の一意な見出しと、直接参照する原文だけに限る。"""

from collections.abc import Callable
from dataclasses import replace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api.routes.graph_governance import reference_suggestions
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph
from app.rag import graph_citation_scope
from app.rag import graph_reference_suggestions as service
from app.rag.cross_references import ReferenceTarget
from app.rag.graph_build_config import EntityType, GraphBuildConfig, RelationType
from app.rag.graph_search import _id
from app.rag.reference_graph import walk_references
from app.schemas.search import RetrievedChunk
from tests.test_graph_citation_scope import node
from tests.test_reference_expansion_plan import chunk, target
from tests.test_reference_graph import GraphOracle


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    root = chunk("a", "第1章", [ReferenceTarget("第2章", "chapter", "2", "合成手順書")])
    mid = chunk("b", "合成手順書 > 第2章", [replace(target(3), section_path="合成手順書 > 第3章")])
    last = chunk("c", "合成手順書 > 第3章")
    for r in (mid, last):
        r.document_id = "other"
        r.file_name = "合成手順書.pdf"
    nodes = []
    for i, row in enumerate([root, mid, last], 1):
        label = f"第{i}章"
        heading = ("資料" if i == 1 else "合成手順書") + " " + label
        row.metadata.update(
            xml_tree_label=label,
            xml_tree_citation_label=heading,
            xml_tree_parent_caption="（表題）",
        )
        row.text = heading + "（表題）\n" + f"第{i + 1}章を参照。"
        nodes.append(replace(node("kb", row, i), title=label, type_id="unit"))
    nodes.append(replace(nodes[0], title="第2章", item_id=4))
    config = GraphBuildConfig(
        schema_version=1,
        mode="strict",
        entity_types=(EntityType(id="unit", name="項目"),),
        relation_types=(
            RelationType(id="ref", name="関連", source_types=("unit",), target_types=("unit",)),
        ),
    )
    graph = AuthorizedGraph(tuple(nodes), (), False)
    repo = GraphOracle(
        [root], [mid, last], knowledge_bases={"kb": {root.document_id, mid.document_id}}
    )

    async def run(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    hooks = Mock(
        graph=graph,
        repo=repo,
        current=AsyncMock(return_value=True),
        settings=Mock(return_value=Mock(config=config)),
        snapshot=Mock(return_value=graph),
        head=Mock(return_value={"build_id": "build"}),
        jobs=Mock(return_value=Mock(active=True)),
        request=service.SuggestionInput(
            build_id="build",
            source_id=_id(nodes[0], "s", root.document_id, "version-a", "a"),
            type_id="ref",
        ),
    )
    monkeypatch.setattr(repo, "_run_transaction", run, raising=False)
    monkeypatch.setattr(repo, "truncated", False, raising=False)
    monkeypatch.setattr(repo, "graph_sources_current", hooks.current)
    monkeypatch.setattr(service, "_Reader", lambda: repo)
    monkeypatch.setattr(service, "_head", hooks.head)
    monkeypatch.setattr(service, "_snapshot", hooks.snapshot)
    monkeypatch.setattr(service, "GraphJobs", hooks.jobs)
    monkeypatch.setattr(service, "_settings", hooks.settings)
    monkeypatch.setattr(graph_citation_scope, "_originals", Mock(return_value=[root, mid, last]))
    return hooks


async def test_direct_cross_document_only(db: Mock) -> None:
    data = (await reference_suggestions("kb", db.request)).data
    assert data and not data.ambiguous and not data.unresolved
    (item,) = data.items
    a, b = db.graph.nodes[:2]
    assert item.source == _id(a, "n", 1) and item.target == _id(b, "n", 2)
    assert item.quote == "第2章" and item.quote in item.source_text
    assert item.target_source_id == _id(b, "s", "other", "version-a", "b")
    assert item.target_text == b.evidence[0].text
    assert [row.chunk_id for row in db.current.await_args.args[1]] == ["a", "b"]
    assert db.current.await_args.args[0] == {"knowledge_base_id": "kb"}
    assert db.head.call_count == 2 and all("write" not in c.kwargs for c in db.jobs.call_args_list)


@pytest.mark.parametrize("side", [0, 1])
async def test_no_guess_on_multiple_nodes(db: Mock, side: int) -> None:
    nodes = db.graph.nodes
    db.snapshot.return_value = replace(db.graph, nodes=(*nodes, replace(nodes[side], item_id=8)))
    response = await service.suggest("kb", db.request)
    assert not response.items and response.ambiguous == 1


async def test_body_mention_is_not_a_heading(db: Mock) -> None:
    db.snapshot.return_value = replace(db.graph, nodes=db.graph.nodes[1:])
    response = await service.suggest("kb", db.request)
    assert not response.items and response.unresolved == 1


async def test_shared_heading_does_not_break_a_tie(db: Mock) -> None:
    nodes = db.graph.nodes
    target, other = db.repo.sections
    other.metadata.update(
        xml_tree_label=target.metadata["xml_tree_label"],
        xml_tree_citation_label=target.metadata["xml_tree_citation_label"],
    )
    other.text = target.text
    shared = replace(nodes[1], item_id=9, evidence=nodes[1].evidence + nodes[2].evidence)
    db.snapshot.return_value = replace(db.graph, nodes=(*nodes, shared))
    response = await service.suggest("kb", db.request)
    assert not response.items and response.ambiguous == 1


async def test_duplicate_in_pending_review(db: Mock) -> None:
    pending = AuthorizedEdge(
        "kb", "kb", "build", -1, "ref", "関連", db.graph.nodes[0].evidence, 1, 2
    )
    original = replace(db.graph, edges=(pending,))
    db.snapshot.side_effect = [db.graph, original] * 2
    result = await service.suggest("kb", db.request)
    assert not result.items and result.existing == 1


@pytest.mark.parametrize(
    ("case", "status"),
    [
        ("missing", 404),
        ("version", 409),
        ("revoked", 409),
        ("changed", 409),
        ("mode", 422),
        ("undirected", 422),
        ("truncated", 422),
    ],
)
async def test_stale_or_unavailable(db: Mock, case: str, status: int) -> None:
    cfg = db.settings.return_value.config
    if case == "missing":
        db.request.source_id = "s_" + "0" * 64
    if case == "version":
        db.head.return_value = {"build_id": "new"}
    if case == "revoked":
        db.current.return_value = False
    if case == "changed":
        db.snapshot.side_effect = [
            db.graph,
            db.graph,
            replace(db.graph, nodes=db.graph.nodes[:-1]),
            db.graph,
        ]
    if case == "mode":
        db.settings.return_value.config = cfg.model_copy(update={"mode": "guided"})
    if case == "undirected":
        db.settings.return_value.config = cfg.model_copy(
            update={"relation_types": (RelationType(id="ref", name="関連", directed=False),)}
        )
    if case == "truncated":
        db.repo.truncated = True
    with pytest.raises(HTTPException) as error:
        await service.suggest("kb", db.request)
    assert error.value.status_code == status


@pytest.mark.parametrize("includes_root", [True, False])
async def test_overlapping_labels_keep_all_targets(db: Mock, includes_root: bool) -> None:
    view = service._view(Mock(), "kb", db.request)
    root = view.root.chunk
    root.text += " 第3章も参照。"
    first = view.entries["b"].chunk
    other = view.entries["c"].chunk

    async def links(source: RetrievedChunk) -> list[ReferenceTarget]:
        assert source == root
        return [target(2), target(3)]

    async def read(source: RetrievedChunk, link: ReferenceTarget) -> list[RetrievedChunk]:
        return [first] if link.key == "2" else [root if includes_root else first, other]

    path = await walk_references(root, links, read, lambda: False, 3, 1000, direct_only=True)
    assert path.rows == [first, other]
    response = service._proposals(view, db.request.type_id, path)
    assert response.ambiguous == 1
    assert [r.quote for r in response.items] == ["第2章"]
