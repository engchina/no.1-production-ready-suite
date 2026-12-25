"""利用者が指定した実体の統合、分離、再確認と閲覧制限。"""

from dataclasses import replace
from unittest.mock import Mock

import pytest

from app.clients import graph_governance as store
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_search import _id, search_graph
from app.schemas.graph_governance import GraphEdit
from app.schemas.graph_search import GraphSearchRequest


def _graph() -> AuthorizedGraph:
    ref = Evidence("d", "v", "c", "本文", (), 1, 1)
    a = AuthorizedNode("kb", "KB", "job", 1, "a", "A", (ref,), "代表名", "primary")
    b = replace(a, item_id=2, title="別の名称", evidence=(replace(ref, chunk_id="b"),))
    c = replace(a, item_id=3, title="代表名")
    edge = AuthorizedEdge("kb", "KB", "job", 4, "r", "関係", (ref,), 2, 3)
    return AuthorizedGraph((a, b, c), (edge,), False)


def test_only_combine_explicit_members_and_keep_all_evidence() -> None:
    graph = _graph()
    a, b, c = graph.nodes
    key = _id(a, "n", 1)
    member = replace(b, merge_into=key)
    view = replace(graph, nodes=(a, member, c))
    browse = GraphSearchRequest(mode="browse")
    merged = search_graph(view, browse)
    assert len(merged.nodes) == 2 and merged.edges[0].source == key
    assert len(next(node for node in merged.nodes if node.id == key).evidence_ids) == 2
    req = GraphSearchRequest(mode="entity", question=b.title, max_hops=0)
    assert search_graph(view, req).nodes[0].id == key
    assert len(search_graph(graph, browse).nodes) == 3
    no_owner = search_graph(replace(view, nodes=(member, c)), browse)
    assert len(no_owner.nodes) == 2 and no_owner.edges[0].source == _id(b, "n", 2)
    assert len(search_graph(replace(view, nodes=(a, c)), browse).nodes) == 2


@pytest.mark.parametrize(
    "case", ["self", "type", "unknown", "chain", "cycle", "restricted", "allowed"]
)
def test_validate_target_again_at_publication(case: str, monkeypatch: pytest.MonkeyPatch) -> None:
    graph = _graph()
    a, b, c = graph.nodes
    key = _id(b, "n", 2)
    owner = _id(a, "n", 1)
    if case == "type":
        a = replace(a, type_id="different")
    if case == "chain":
        a = replace(a, merge_into=_id(c, "n", 3))
    if case == "cycle":
        c = replace(c, merge_into=key)
    active = replace(graph, nodes=(a, b, c))
    monkeypatch.setattr(store, "_read", Mock(return_value=active))
    monkeypatch.setattr(
        store, "_fetch_one", Mock(return_value={"in_use": 1} if case == "restricted" else None)
    )
    edit = GraphEdit(merge_into={"self": key, "unknown": _id(a, "n", 9)}.get(case, owner))
    if case == "allowed":
        store._check_merge(Mock(), key, edit, graph)
    else:
        with pytest.raises(BuildConflict):
            store._check_merge(Mock(), key, edit, graph)
