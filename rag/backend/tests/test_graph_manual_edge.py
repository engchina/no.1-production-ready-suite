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
from app.security.permissions import KNOWLEDGE_BASES_MANAGE, permission_for_route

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
    ) == frozenset({KNOWLEDGE_BASES_MANAGE})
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
