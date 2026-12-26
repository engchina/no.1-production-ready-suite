"""利用者が選んだ資料の範囲を、Graph の取得上限より先に適用する。"""

import json
from unittest.mock import Mock

import pytest

from app.clients import graph_authorized as auth
from app.clients.graph_query import GraphHead, GraphSource
from app.mcp import graph_tools as tools
from app.mcp.file_selection import FileSelection
from app.rag import graph_lookup
from app.rag.graph_lookup import Found


@pytest.mark.parametrize("edge", [False, True])
def test_document_selection_applies_before_complete_item_count_and_limit(
    monkeypatch: pytest.MonkeyPatch, edge: bool
) -> None:
    fetch = Mock(return_value=[])
    monkeypatch.setattr(auth, "_fetch_all", fetch)
    filters = {
        "include_document_ids": json.dumps(["doc-a", "doc-b"]),
        "exclude_document_ids": json.dumps(["doc-b"]),
    }
    auth._rows(Mock(), "kb", "job", filters, edge=edge, remaining=2, node_ids=(1, 2))
    _, sql, binds = fetch.call_args.args
    for key in filters:
        assert binds[key] == filters[key] and "doc-a" not in sql
        assert (
            sql.index(f":{key}")
            < sql.index("AS visible_count")
            < sql.index("FETCH FIRST :row_limit")
        )
    assert "visible_count=ref_count" in sql


@pytest.mark.parametrize("required_only", [True, False])
def test_read_and_recheck_use_identical_selection(
    monkeypatch: pytest.MonkeyPatch, required_only: bool
) -> None:
    monkeypatch.setattr(tools, "get_profile_scope", lambda *args: {"kb": "合成"})
    load = Mock(return_value=auth.AuthorizedGraph((), (), False))
    monkeypatch.setattr(tools, "load_authorized_graph", load)
    hit = GraphSource("doc-b", "v", "c", "hash")
    found = Found({hit: GraphHead("kb", "job", "G")}, only={"kb": {1}})
    monkeypatch.setattr(graph_lookup, "graph_head", lambda *_: None)
    find = Mock(return_value=found)
    monkeypatch.setattr(tools, "find", find)
    reach = Mock(return_value=({"kb": {1}}, False))
    monkeypatch.setattr(tools, "reach", reach)
    current = Mock(return_value={})
    monkeypatch.setattr(tools, "_current", current)
    selected = (
        FileSelection(required=["doc-c"])
        if required_only
        else FileSelection(
            include=["doc-b", "doc-a", "doc-b"], exclude=["doc-a"], required=["doc-c"]
        )
    )
    tools._read(
        Mock(), tools.Search(search_answer_profile_id="p", query="合成", file_selection=selected)
    )
    assert load.call_count == 2
    current.assert_called_once()
    originals = current.call_args.args[2]
    # 件数で切る前に除く条件も、読み直しと同じ選択にする（#7221）。
    narrowed = {k: v for k, v in originals.items() if k != "knowledge_base_id"}
    assert find.call_args.kwargs["filters"] == originals
    assert find.call_args.kwargs["entity_filters"] == narrowed
    for request in (
        tools.Neighbors(search_answer_profile_id="p", node_id="a", file_selection=selected),
        tools.Paths(
            search_answer_profile_id="p", source_id="a", target_id="b", file_selection=selected
        ),
    ):
        tools._read(Mock(), request)
        assert reach.call_args.kwargs["filters"] == narrowed
    assert originals.pop("knowledge_base_id") == "kb"
    for call in load.call_args_list:
        assert call.kwargs["knowledge_base_ids"] == ["kb"]
        assert originals == (call.kwargs.get("filters") or {})
        filters = call.kwargs.get("filters") or {}
        if required_only:
            assert not filters
        else:
            assert json.loads(filters["include_document_ids"]) == ["doc-a", "doc-b"]
            assert json.loads(filters["exclude_document_ids"]) == ["doc-a"]


def test_a_shared_entity_keeps_only_the_selected_evidence() -> None:
    """外した資料の根拠を落として残す。関係は根拠が全部選んだ資料のときだけ（D-7225）。"""
    a, b = (auth.Evidence(f"doc-{key}", "v", key, key, (), 1, 1) for key in "ab")
    graph = auth.AuthorizedGraph(
        tuple(
            auth.AuthorizedNode("kb", "合成", "job", i, None, None, refs, "名前", "primary")
            for i, refs in ((1, (a, b)), (2, (b,)), (3, (a,)))
        ),
        tuple(
            auth.AuthorizedEdge("kb", "合成", "job", i, None, None, refs, 1, end)
            for i, end, refs in ((1, 2, (b,)), (2, 2, (a, b)), (3, 3, (b,)))
        ),
        False,
    )
    for selection in (FileSelection(exclude=["doc-a"]), FileSelection(include=["doc-b"])):
        found = tools._within_files(graph, selection)
        assert [(n.item_id, n.evidence) for n in found.nodes] == [(1, (b,)), (2, (b,))]
        assert [e.item_id for e in found.edges] == [1]
