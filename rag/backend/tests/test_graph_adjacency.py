"""別の版や閲覧できない中間ノードを経由しないことを検証する。"""

import json
from unittest.mock import Mock

import pytest

from app.clients import graph_adjacency as ad
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence


@pytest.mark.parametrize("method", ["sql", "pgq"])
def test_fixed_relation_read(method: str, monkeypatch: pytest.MonkeyPatch) -> None:
    ev = (Evidence("d", "v", "c", "合成", (), 1, 1),)
    nodes = tuple(
        AuthorizedNode(k, "KB", "ver", i, None, None, ev, str(i), "primary")
        for k in "AB"
        for i in ([1, 2, 3] if k == "A" else [1, 3])
    )
    edges = tuple(
        AuthorizedEdge(k, "KB", "ver", i, None, None, ev, i, i + 1) for k in "AB" for i in [1, 2]
    )
    graph = AuthorizedGraph(nodes, edges, False)
    read = Mock(return_value=[{"eid": 1, "src": 1, "dst": 2}, {"eid": 2, "src": 2, "dst": 3}])
    monkeypatch.setattr(ad, "_fetch_all", read)
    result = ad.adjacency(Mock(), graph, "pgq" if method == "pgq" else "sql")
    assert result.edges == edges[:2]
    read.assert_called_once()
    _, sql, binds = read.call_args.args
    assert ("GRAPH_TABLE" in sql) == (method == "pgq")
    assert binds["kb"] == "A" and binds["ver"] == "ver"
    assert json.loads(binds["allowed"]) == [[1, 1, 2], [2, 2, 3]]
    read.return_value = [{"eid": 1, "src": 1, "dst": 3}]
    with pytest.raises(KeyError):
        ad.adjacency(Mock(), graph, "pgq" if method == "pgq" else "sql")
