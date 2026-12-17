"""信頼できる識別子を両方の原文で照合できる場合だけ、別の KB の実体をつなぐ。"""

from dataclasses import replace
from unittest.mock import Mock

import pytest

from app.clients import graph_governance as store
from app.clients.graph_authorized import AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_export import ExportChanged, ExportScope, fingerprints, select_export
from app.rag.graph_search import SearchLimits, _id, search_graph
from app.schemas.graph_governance import GraphEdit, VerifiedIdentifier
from app.schemas.graph_search import GraphSearchRequest


def _node(kb: str, num: int = 1, namespace: str = "sample", code: str = "A-01") -> AuthorizedNode:
    ref = Evidence(kb, "v", kb, f"番号 {code}", (), 1, 1)
    node = AuthorizedNode(
        kb, kb, "job", num, "type", "型", (ref,), "同名", "primary" if kb == "a" else "group"
    )
    proof = VerifiedIdentifier(
        namespace=namespace,
        value=code,
        source_id=_id(node, "s", kb, "v", kb),
        start=3,
        confirmed=True,
    )
    return replace(node, identifier=proof)


def test_both_directions_keep_original_kb_colours_and_proofs() -> None:
    a, b = _node("a"), _node("b")
    for source, target in ((a, b), (b, a)):
        request = GraphSearchRequest(
            source_id=_id(source, "n", 1), target_id=_id(target, "n", 1), direction="out"
        )
        result = search_graph(AuthorizedGraph((a, b), (), False), request, operation="paths")
        assert len(result.edges) == 1 and result.edges[0].same_identity
        assert {n.color_role for n in result.nodes} == {"primary", "group"}
        assert {r.kb_id for r in result.evidence} == {"a", "b"}
        assert set(result.edges[0].evidence_ids) == {r.id for r in result.evidence}


def test_never_join_by_name_or_partial_proof() -> None:
    a, b = _node("a"), _node("b")
    assert b.identifier
    for other in [
        replace(b, identifier=None),
        replace(b, tenant_id_hash="other"),
        _node("b", namespace="other"),
        _node("b", code="a-01"),
        replace(b, evidence=(replace(b.evidence[0], text="番号 A-02"),)),
        replace(b, identifier=b.identifier.model_copy(update={"confirmed": False})),
    ]:
        assert not search_graph(
            AuthorizedGraph((a, other), (), False), GraphSearchRequest(mode="browse")
        ).edges
    request = GraphSearchRequest(mode="browse")
    assert not search_graph(AuthorizedGraph((a, b), (), True), request).edges
    assert not search_graph(AuthorizedGraph((a, b, _node("b", num=2)), (), False), request).edges
    limited = search_graph(
        AuthorizedGraph((a, b, _node("c")), (), False), request, limits=SearchLimits(visits=1)
    )
    assert limited.truncated and limited._stops == {"visits"}


def test_save_rejects_unconfirmed_duplicate_and_wrong_offsets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a = _node("a")
    assert a.identifier
    graph = AuthorizedGraph((a,), (), False)
    exists = Mock(return_value=None)
    monkeypatch.setattr(store, "_fetch_one", exists)
    key = _id(a, "n", 1)
    for update in (
        {"confirmed": False},
        {"start": 0},
        {"value": "A-02"},
        {"source_id": "s_" + "a" * 64},
    ):
        with pytest.raises(BuildConflict):
            store._check_identity(
                Mock(), key, GraphEdit(identifier=a.identifier.model_copy(update=update)), graph
            )
    exists.assert_not_called()
    store._check_identity(Mock(), key, GraphEdit(identifier=a.identifier), graph)
    exists.return_value = {"in_use": 1}
    with pytest.raises(BuildConflict):
        store._check_identity(Mock(), key, GraphEdit(identifier=a.identifier), graph)


@pytest.mark.parametrize("fmt", ["json", "csv", "png"])
def test_export_rechecks_both_sides_of_identity(fmt: str) -> None:
    a, b = _node("a"), _node("b")
    graph = AuthorizedGraph((a, b), (), False)
    result = search_graph(graph, GraphSearchRequest(mode="browse"), operation="search")
    scope = ExportScope.model_validate(
        {"profile_id": "p", "format": fmt, "items": fingerprints(result)}
    )
    assert len(result.edges) == 1 and result.edges[0].id.startswith("i_")
    exported = select_export(graph, scope)
    assert exported.edges[0].same_identity
    assert {exported.edges[0].kb_id, exported.edges[0].peer_kb_id} == {"a", "b"}
    assert {r.kb_id for r in exported.evidence} == {"a", "b"}
    for nodes in ((a,), (b,), (a, replace(b, identifier=None)), (replace(a, build_id="new"), b)):
        with pytest.raises(ExportChanged):
            select_export(AuthorizedGraph(nodes, (), False), scope)
