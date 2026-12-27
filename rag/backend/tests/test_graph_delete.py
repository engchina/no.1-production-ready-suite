"""Graph の削除で消すものと残すもの、断る条件を確かめる（#7167）。

決定 D-7167（rag/docs/decisions/D-7167-graph-delete.md）を守る。
"""

import re
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest
from oracledb import DatabaseError

from app.api.routes import knowledge_graph_builds as api
from app.clients import graph_delete, graph_expiration
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_retention import Retired
from app.rag import graph_retention
from app.security.permissions import GRAPH_PUBLISH, permission_for_route


def _build(
    key: str, state: str, name: str | None = "g", *, reclaimed: int = 0, deleted: int = 0
) -> dict[str, object]:
    return {
        "build_id": key,
        "state": state,
        "graph_name": name,
        "tenant_id_hash": None,
        "reclaimed": reclaimed,
        "deleted": deleted,
    }


def _jobs() -> MagicMock:
    jobs = MagicMock(spec=GraphJobs)
    jobs.conn, jobs.kb_id = Mock(), "A"
    return jobs


@pytest.mark.parametrize("state", ["QUEUED", "RUNNING", "CANCELLING"])
def test_running_build_blocks_deletion(monkeypatch: pytest.MonkeyPatch, state: str) -> None:
    execute = Mock()
    monkeypatch.setattr(graph_delete, "_execute", execute)
    monkeypatch.setattr(
        graph_delete,
        "_fetch_all",
        Mock(return_value=[_build("1", "PUBLISHED"), _build("2", state)]),
    )
    with pytest.raises(BuildConflict):
        graph_delete.delete_graph(_jobs())
    execute.assert_not_called()


def test_deletes_generated_data_and_keeps_history(monkeypatch: pytest.MonkeyPatch) -> None:
    execute = Mock()
    monkeypatch.setattr(graph_delete, "_execute", execute)
    monkeypatch.setattr(
        graph_delete,
        "_fetch_all",
        Mock(
            return_value=[
                _build("current", "PUBLISHED"),
                _build("deleted", "PUBLISHED", reclaimed=1, deleted=1),
                _build("failed", "FAILED"),
                _build("never", "FAILED", None),
            ]
        ),
    )
    jobs = _jobs()
    targets = graph_delete.delete_graph(jobs)
    assert targets == [Retired("A", key, None, True, False) for key in ("current", "failed")]
    jobs._event.assert_called_once_with("current", "GRAPH_DELETED")
    sql = [call.args[1] for call in execute.call_args_list]
    assert {m[1] for s in sql if (m := re.match(r"DELETE FROM (\w+)", s))} == {
        "rag_kb_graph_heads",
        "rag_kb_graph_nodes",
    }
    assert all("knowledge_base_id=:kb" in s for s in sql)
    assert all(call.args[2] == {"kb": "A"} for call in execute.call_args_list)


async def test_route_reports_what_is_left(monkeypatch: pytest.MonkeyPatch) -> None:
    targets = [Retired("A", key, None, True, False) for key in ("1", "2")]
    client = Mock()
    client.return_value._run_transaction = AsyncMock(return_value=targets)
    monkeypatch.setattr(api, "OracleClient", client)
    run = Mock(side_effect=[CandidateUnconfirmed, None])
    monkeypatch.setattr(graph_retention, "_run", run)
    result = await api.delete_knowledge_graph("A")
    assert result.data is not None and result.data.remaining == 1
    assert run.call_count == 2


def test_deletion_needs_the_publish_permission() -> None:
    assert permission_for_route("DELETE", "/knowledge-bases/{knowledge_base_id}/graph") == (
        frozenset({GRAPH_PUBLISH})
    )


def _all_graphs(monkeypatch: pytest.MonkeyPatch, *answers: list[dict[str, object]]) -> Mock:
    db = Mock()
    db.fetch.side_effect = list(answers)
    for name in ("fetch_all", "execute"):
        mock = db.fetch if name == "fetch_all" else db.execute
        monkeypatch.setattr(graph_delete, f"_{name}", mock)
    monkeypatch.setattr(graph_delete, "retire", db.retire)
    db.pending.return_value = []
    monkeypatch.setattr(graph_expiration, "pending", db.pending)
    monkeypatch.setattr(graph_expiration, "process", db.expire)
    return db


_NAMED: list[dict[str, object]] = [
    {"knowledge_base_id": kb, "build_id": "1", "tenant_id_hash": None} for kb in ("A", "B")
]


def test_all_graphs_are_unpublished_then_deleted(monkeypatch: pytest.MonkeyPatch) -> None:
    """システムテーブルの全再作成の前に、全 KB の Graph を消す（#7325）。"""
    db = _all_graphs(monkeypatch, [], _NAMED, [], [])
    conn = Mock()
    graph_delete.delete_all_graphs(conn, db.alive)
    assert "DELETE FROM rag_kb_graph_heads" in db.execute.call_args_list[0].args[1]
    assert "GRAPH_DELETED" in db.execute.call_args_list[1].args[1]
    assert [call.args[1] for call in db.retire.call_args_list] == [
        Retired(kb, "1", None, True, False) for kb in ("A", "B")
    ]
    assert db.alive.call_count == 2


def test_all_graphs_wait_for_a_running_build(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _all_graphs(monkeypatch, [{"busy": 1}])
    with pytest.raises(BuildConflict):
        graph_delete.delete_all_graphs(Mock(), db.alive)
    db.execute.assert_not_called()
    db.retire.assert_not_called()


def test_expired_builds_are_closed_before_all_graphs(monkeypatch: pytest.MonkeyPatch) -> None:
    """schema が使えない間は定期の処理が動かないので、期限の切れた構築で止まり続けない。"""
    db = _all_graphs(monkeypatch, [], [], [], [])
    first, second, third = (graph_expiration.Pending("A", build, None) for build in "123")
    db.pending.side_effect = [[first, second], [third], []]
    db.expire.side_effect = [CandidateUnconfirmed(), DatabaseError("synthetic"), None]
    conn = Mock()
    graph_delete.delete_all_graphs(conn, db.alive)
    assert [call.args[1] for call in db.expire.call_args_list] == [first, second, third]
    assert [call.args[1] for call in db.pending.call_args_list] == [None, second, third]
    names = [call[0] for call in db.mock_calls]
    assert names.index("expire") < names.index("fetch")


def test_a_graph_that_cannot_be_deleted_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    db = _all_graphs(monkeypatch, [], _NAMED, [], [{"remaining": 1}])
    db.retire.side_effect = [CandidateUnconfirmed(), None]
    with pytest.raises(graph_delete.GraphsRemain):
        graph_delete.delete_all_graphs(Mock(), db.alive)
    # 1 件が消せなくても、残りは消す。
    assert db.retire.call_count == 2
