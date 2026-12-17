"""関係の確認と原文の範囲を公開時、閲覧時に再照合する。"""

from dataclasses import replace
from unittest.mock import Mock

import pytest

from app.api.routes.graph_search import _details
from app.clients import graph_rematch
from app.clients.graph_assessment import checked, context, prepare, sanitized
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_search import _id, search_graph
from app.schemas.graph_governance import Assessment, ConditionQuote, GraphEdit
from app.schemas.graph_search import GraphSearchRequest

ref = Evidence("d", "set", "c", "𠮷の原文", (), 1, 1)
node = AuthorizedNode("a", "A", "g", 1, None, None, (ref,), "A", "primary")
other = replace(node, item_id=2, title="B")
edge = AuthorizedEdge("a", "A", "g", 1, None, None, (ref,), 1, 2)
graph = AuthorizedGraph((node, other), (edge,), False)
quote = ConditionQuote(source_id=_id(edge, "s", "d", "set", "c"), start=2, value="原文")
edit = GraphEdit(assessment=Assessment(status="verified", condition=quote))


def test_published_assessment_is_only_for_the_exact_authorized_edge() -> None:
    saved = prepare(edge, graph, edit, save=True)
    assert "assessment_stamp" not in saved.model_dump()
    assert prepare(edge, graph, saved, save=False) == saved
    detail = checked(edge, {1: node, 2: other}, saved)
    assert detail and detail.condition and detail.condition.start == 2 and detail.condition.end == 4
    visible = replace(graph, edges=(replace(edge, assessment=detail),))
    result = search_graph(visible, GraphSearchRequest(mode="browse"))
    assert not result.assessments
    assert _details(visible, result).assessments == {result.edges[0].id: detail}
    assert not _details(visible, result.model_copy(update={"evidence": []})).assessments
    assert not _details(visible, result.model_copy(update={"partial": True})).assessments
    result.edges[0].source = result.edges[0].target
    assert not _details(visible, result).assessments


@pytest.mark.parametrize(
    "change", [{"start": 1}, {"value": "別の記述"}, {"value": " "}, {"source_id": "s_" + "b" * 64}]
)
def test_quote_cannot_be_inferred_or_moved(change: dict[str, object]) -> None:
    with pytest.raises(BuildConflict):
        prepare(
            edge,
            graph,
            GraphEdit(
                assessment=Assessment(status="verified", condition=quote.model_copy(update=change))
            ),
            save=True,
        )


@pytest.mark.parametrize(
    "changed",
    [
        replace(node, title="変更"),
        replace(node, revision=1),
        replace(node, build_id="j"),
        replace(node, knowledge_base_id="b"),
        replace(node, evidence=(replace(ref, text="改訂"),)),
        replace(node, merge_into=_id(other, "n", 2)),
    ],
)
def test_endpoint_changes_invalidate_pending_and_published_assessment(
    changed: AuthorizedNode,
) -> None:
    saved = prepare(edge, graph, edit, save=True)
    current = replace(graph, nodes=(changed, other))
    assert context(edge, current) != context(edge, graph)
    with pytest.raises(BuildConflict):
        prepare(edge, current, saved, save=False)
    sanitized(edge, current, [saved])
    assert not saved.assessment


def test_rebuilding_can_retain_corrections_but_not_approval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    saved = prepare(edge, graph, edit, save=True)
    row = {
        "item_kind": "e",
        "item_id": 1,
        "edit_json": {
            **saved.model_dump(),
            "assessment_stamp": saved.assessment_stamp,
            "description": "訂正",
        },
    }
    monkeypatch.setattr(graph_rematch, "_fetch_all", Mock(return_value=[row]))
    restored = graph_rematch._edits(Mock(), "old", [("e", 1)], published=True)["e", 1]
    assert (
        restored.description == "訂正" and not restored.assessment and not restored.assessment_stamp
    )
