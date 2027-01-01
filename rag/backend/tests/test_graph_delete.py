"""Graph の削除で消すものと残すもの、断る条件を確かめる（#7167）。

決定 D-7167（rag/docs/decisions/D-7167-graph-delete.md）を守る。
"""

import json
import re
from typing import Any
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest
from fastapi import HTTPException
from oracledb import DatabaseError

from app.api.routes import knowledge_graph_builds as api
from app.clients import graph_candidate_cleanup as cleanup
from app.clients import graph_delete, graph_expiration
from app.clients import graph_retention as retention
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_retention import Retired
from app.rag import graph_retention
from app.schemas.graph_jobs import Blocked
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
    with pytest.raises(BuildConflict) as error:
        graph_delete.delete_graph(_jobs())
    assert error.value.reason == "BUSY"
    execute.assert_not_called()


@pytest.mark.parametrize(
    ("reason", "text"),
    [
        ("BUSY", "構築中"),
        ("CONCURRENCY_LIMIT", "同時実行数の上限"),
        ("INCOMPLETE", "最新の対象と状態"),
        (None, "最新の対象と状態"),
    ],
)
async def test_refusal_tells_why(
    monkeypatch: pytest.MonkeyPatch, reason: Blocked | None, text: str
) -> None:
    """後から操作した人に、実行中か上限かを伝える（#7614）。"""
    client = Mock()
    client.return_value._run_transaction = AsyncMock(side_effect=BuildConflict(reason))
    monkeypatch.setattr(api, "OracleClient", client)
    with pytest.raises(HTTPException) as error:
        await api.delete_knowledge_graph("A")
    assert error.value.status_code == 409
    assert text in error.value.detail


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


_USED, _STUCK = ("RAG_G_" + letter * 20 for letter in "AB")


class _Graphs:
    """公開中の `used` と、使っていない `stuck` がある DB。回収の処理は本物を通す。"""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.names = {"used": _USED, "stuck": _STUCK}
        self.status = dict.fromkeys(self.names.values(), "READY")
        self.sources = dict.fromkeys(self.names.values(), 7)
        self.heads = {"used"}
        self.busy: list[bool] = []
        self.refused: set[str] = set()
        self.log: list[str] = []
        self.expired: list[list[graph_expiration.Pending]] = []
        self.expire = Mock()
        self.alive = Mock()
        self.conn = Mock()
        for module in (cleanup, retention, graph_delete):
            for name, fake in (
                ("_fetch_one", self._one),
                ("_fetch_all", self._all),
                ("_execute", self._run),
            ):
                if hasattr(module, name):
                    monkeypatch.setattr(module, name, fake)
        self.events = {
            build: {"CANDIDATE_RESERVED", cleanup._source(self.conn, name)}
            for build, name in self.names.items()
        }
        monkeypatch.setattr(
            graph_expiration, "pending", lambda *_: self.expired.pop(0) if self.expired else []
        )
        monkeypatch.setattr(graph_expiration, "process", self.expire)

    def delete(self) -> None:
        graph_delete.delete_all_graphs(self.conn, self.alive)

    def _one(self, _: object, sql: str, binds: dict[str, Any]) -> dict[str, object] | None:
        if "DBMS_LOCK" in sql:
            return {"rc": 0}
        if "FOR UPDATE" in sql:
            build = binds["build"]
            return None if build in self.heads else {"graph_name": self.names[build]}
        if " AS marked" in sql:
            return {"marked": 1} if binds["step"] in self.events[binds["build"]] else None
        if "object_id FROM user_objects" in sql:
            found = self.sources.get(binds["source_name"][:-2])
            return {"owner_name": "O", "object_id": found} if found else None
        if "GET_KNOWLEDGE_GRAPH_STATUS" in sql:
            name = binds["kg"]
            if name not in self.status:
                raise RuntimeError(f"ORA-20003: knowledge graph O.{name} does not exist")
            source = {
                "source_name": f"O.{name}_S",
                "source_column": "CONTENT",
                "source_status": self.status[name],
                "dml_maintenance": True,
            }
            info = {"kg_status": self.status[name], "kg_name": f'"O"."{name}"', "sources": [source]}
            return {"info": json.dumps(info)}
        return None if " AS leftover" in sql else {"owner_name": "O"}

    def _all(self, _: object, sql: str, __: object) -> list[dict[str, object]]:
        if " AS busy" in sql:
            return [{"busy": 1}] if self.busy and self.busy.pop(0) else []
        if " AS head" in sql:
            return [{"head": 1} for _ in self.heads]
        if " AS remaining" in sql:
            return [
                {"remaining": 1}
                for build in self.names
                if "CANDIDATE_RECLAIMED" not in self.events[build]
            ]
        published = "NOT EXISTS (\n                SELECT 1 FROM rag_kb_graph_heads" not in sql
        return [
            {
                "knowledge_base_id": "K",
                "build_id": build,
                "graph_name": name,
                "tenant_id_hash": None,
            }
            for build, name in self.names.items()
            if (build in self.heads) == published
            and "CANDIDATE_RECLAIMED" not in self.events[build]
        ]

    def _run(self, _: object, sql: str, binds: dict[str, Any]) -> None:
        if "DROP_KNOWLEDGE_GRAPH" in sql:
            if binds["kg"] in self.refused:
                raise DatabaseError("synthetic")
            self.status.pop(binds["kg"])
            self.log.append("drop " + binds["kg"])
        elif sql.startswith("DROP TABLE"):
            self.sources.pop(sql.split('"')[1][:-2])
        elif "DELETE FROM" in sql:
            self.log.append(sql)
            if "heads" in sql:
                self.heads.clear()
        elif "INSERT INTO" in sql and "step" in binds:
            self.events[binds["build"]].add(binds["step"])
        elif "GRAPH_DELETED" in sql:
            self.log.append("mark deleted")


@pytest.fixture
def graphs(monkeypatch: pytest.MonkeyPatch) -> _Graphs:
    return _Graphs(monkeypatch)


@pytest.mark.parametrize("status", ["READY", "READY_PARTIAL", "CREATING", "FAILED"])
def test_unused_graphs_are_deleted_before_the_published_ones(graphs: _Graphs, status: str) -> None:
    """システムテーブルの全再作成の前に、作りかけのものも含めて全部消す（#7325）。"""
    graphs.status[_STUCK] = status
    graphs.delete()
    assert graphs.log == [
        "drop " + _STUCK,
        "DELETE FROM rag_kb_graph_heads",
        "DELETE FROM rag_kb_graph_nodes",
        "mark deleted",
        "drop " + _USED,
    ]
    assert not graphs.status and not graphs.sources


def test_an_interrupted_graph_is_left_to_the_recreation(graphs: _Graphs) -> None:
    """定期の回収は、作成が終わったと分かるものだけを消す。"""
    graphs.status[_STUCK] = "FAILED"
    with pytest.raises(CandidateUnconfirmed):
        retention.retire(graphs.conn, Retired("K", "stuck", None, True, False))
    assert _STUCK in graphs.status


@pytest.mark.parametrize("blocked", ["stuck", "used"])
@pytest.mark.parametrize("reason", ["unrecorded source", "unreserved", "foreign name"])
def test_published_graphs_stay_when_one_cannot_be_deleted(
    graphs: _Graphs, blocked: str, reason: str
) -> None:
    """何度やり直しても、使用中の Graph と公開を失わない。所有を確かめられないものは消さない。"""
    if reason == "unrecorded source":
        graphs.sources[graphs.names[blocked]] = 8
    elif reason == "unreserved":
        graphs.events[blocked].discard("CANDIDATE_RESERVED")
    else:
        name = graphs.names[blocked]
        graphs.names[blocked] = "OTHER"
        graphs.status["OTHER"] = graphs.status.pop(name)
    for _ in range(3):
        with pytest.raises(graph_delete.GraphsRemain) as raised:
            graphs.delete()
        assert not raised.value.unpublished
    assert graphs.heads == {"used"} and graphs.names["used"] in graphs.status
    assert graphs.names[blocked] in graphs.status
    assert not any("DELETE" in entry for entry in graphs.log)


def test_published_graphs_stay_while_oracle_is_still_creating_another(graphs: _Graphs) -> None:
    graphs.status[_STUCK] = "CREATING"
    graphs.refused.add(_STUCK)
    with pytest.raises(graph_delete.GraphsRemain) as raised:
        graphs.delete()
    assert not raised.value.unpublished
    assert graphs.heads == {"used"} and graphs.sources[_STUCK]


def test_a_refused_drop_after_unpublishing_is_reported(graphs: _Graphs) -> None:
    graphs.refused.add(_USED)
    # やり直しで先に止まっても、検索が使えないことを伝え続ける。
    for _ in range(2):
        with pytest.raises(graph_delete.GraphsRemain) as raised:
            graphs.delete()
        assert raised.value.unpublished and not graphs.heads
    graphs.refused.clear()
    graphs.delete()
    assert not graphs.status


@pytest.mark.parametrize("answers", [[True], [False, True]])
def test_published_graphs_stay_while_a_build_is_running(
    graphs: _Graphs, answers: list[bool]
) -> None:
    graphs.busy = answers
    with pytest.raises(BuildConflict):
        graphs.delete()
    assert graphs.heads == {"used"} and _USED in graphs.status


def test_a_build_finished_during_the_deletion_stops_the_recreation(
    graphs: _Graphs, monkeypatch: pytest.MonkeyPatch
) -> None:
    """公開を外した後に受け付けた構築が、消している間に公開まで終わっても、記録ごと取り残さない。"""
    late = "RAG_G_" + "C" * 20
    run = graphs._run

    def finish(conn: object, sql: str, binds: dict[str, Any]) -> None:
        run(conn, sql, binds)
        if "DROP_KNOWLEDGE_GRAPH" in sql and binds["kg"] == _USED:
            graphs.names["late"] = late
            graphs.status[late] = "READY"
            graphs.heads.add("late")
            graphs.events["late"] = {"CANDIDATE_RESERVED"}

    monkeypatch.setattr(cleanup, "_execute", finish)
    with pytest.raises(BuildConflict):
        graphs.delete()
    assert graphs.status == {late: "READY"}


def test_expired_builds_are_closed_before_all_graphs(graphs: _Graphs) -> None:
    """schema が使えない間は定期の処理が動かないので、期限の切れた構築で止まり続けない。"""
    first, second, third = (graph_expiration.Pending("A", build, None) for build in "123")
    graphs.expired = [[first, second], [third], []]
    graphs.expire.side_effect = [CandidateUnconfirmed(), DatabaseError("synthetic"), None]
    graphs.delete()
    assert [call.args[1] for call in graphs.expire.call_args_list] == [first, second, third]
    assert not graphs.status
