"""履歴を維持しながら期限の過ぎた対象だけを専用接続で回収する。"""

import asyncio
import sqlite3
from contextlib import closing
from unittest.mock import AsyncMock, MagicMock, call

import pytest

from app.clients import graph_candidate_cleanup as cleanup
from app.clients import graph_retention as store
from app.rag import graph_retention as worker
from app.rag.system_schema_runtime import system_schema_runtime


def test_pending_uses_successor_not_archive_or_actor(monkeypatch: pytest.MonkeyPatch) -> None:
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript("""
        CREATE TABLE rag_knowledge_bases(knowledge_base_id,status,tenant_id_hash);
        CREATE TABLE rag_kb_graph_builds(knowledge_base_id,build_id,state,graph_name,
            expected_generation,finished_at,lease_token,lease_until);
        CREATE TABLE rag_kb_graph_heads(knowledge_base_id,build_id,generation,published_at);
        CREATE TABLE rag_kb_graph_build_events(knowledge_base_id,build_id,step_code);
        INSERT INTO rag_knowledge_bases VALUES ('A','ARCHIVED',NULL);
        INSERT INTO rag_kb_graph_heads VALUES ('A','v3',3,1);
        INSERT INTO rag_kb_graph_builds VALUES
          ('A','v1','PUBLISHED','old',0,1,NULL,NULL),
          ('A','v2','PUBLISHED','previous',1,1,NULL,NULL),
          ('A','v3','PUBLISHED','current',2,1,NULL,NULL),
          ('A','v4','REVIEW','draft',3,NULL,NULL,NULL),
          ('A','v5','FAILED','failed',3,1,NULL,NULL);
        """)

        def query(_: object, sql: str, binds: dict[str, object]) -> list[dict[str, object]]:
            # 時計と件数の Oracle 固有の構文だけを置き換える。切替から 1 時間の境界を 0 とする。
            sql = sql.replace("SYSTIMESTAMP-INTERVAL '1' HOUR", "0").replace(
                "FETCH FIRST 10 ROWS ONLY", "LIMIT 10"
            )
            return [dict(row) for row in db.execute(sql, binds)]

        monkeypatch.setattr(store, "_fetch_all", query)
        failed = store.Retired("A", "v5", None, True, False)
        assert store.pending(MagicMock(), None) == [failed]
        db.execute("UPDATE rag_kb_graph_heads SET published_at=0")
        previous = store.Retired("A", "v2", None, True, False)
        assert store.pending(MagicMock(), None) == [
            store.Retired("A", "v1", None, True, True),
            previous,
            failed,
        ]
        db.execute("INSERT INTO rag_kb_graph_build_events VALUES ('A','v1','CANDIDATE_RECLAIMED')")
        assert store.pending(MagicMock(), None)[0] == store.Retired("A", "v1", None, False, True)
        assert store.pending(MagicMock(), ("A", "v1")) == [previous, failed]
        # Graph を削除した KB は公開中の版が無く、1 時間も待たない。
        db.execute("DELETE FROM rag_kb_graph_heads")
        assert store.pending(MagicMock(), None) == [failed]
        db.execute("INSERT INTO rag_kb_graph_build_events VALUES ('A','v3','GRAPH_DELETED')")
        assert store.pending(MagicMock(), None) == [
            store.Retired("A", "v3", None, True, False),
            failed,
        ]


@pytest.mark.parametrize("rows", [False, True])
def test_rechecks_target_after_exclusive_lock(monkeypatch: pytest.MonkeyPatch, rows: bool) -> None:
    db = MagicMock()
    lock = MagicMock(return_value={"rc": 0})
    check = MagicMock(return_value=None)
    command = MagicMock()
    monkeypatch.setattr(cleanup, "_fetch_one", lock)
    monkeypatch.setattr(store, "_fetch_one", check)
    monkeypatch.setattr(cleanup, "_execute", command)
    monkeypatch.setattr(store, "_execute", command)
    with pytest.raises(cleanup.CandidateUnconfirmed):
        store.retire(db, store.Retired("A", "old", "tenant", not rows, rows))
    _, sql, binds = check.call_args.args
    assert "DECODE(k.tenant_id_hash,:tenant,1,0)=1" in sql
    assert "h.build_id<>b.build_id" in sql and "FOR UPDATE OF b.graph_name NOWAIT" in sql
    assert binds["tenant"] == "tenant" and binds["kb"] == "A" and binds["build"] == "old"
    assert "DBMS_LOCK.REQUEST" in lock.call_args_list[0].args[1]
    assert "DBMS_LOCK.RELEASE" in lock.call_args_list[-1].args[1]
    command.assert_not_called()
    db.commit.assert_not_called()


def test_materialized_data_retired_once(monkeypatch: pytest.MonkeyPatch) -> None:
    db = MagicMock()
    read = MagicMock(side_effect=[{"rc": 0}, None, {"rc": 0}, {"rc": 0}, {"marked": 1}, {"rc": 0}])
    monkeypatch.setattr(cleanup, "_fetch_one", read)
    monkeypatch.setattr(store, "_fetch_one", MagicMock(return_value={"graph_name": None}))
    delete = MagicMock()
    event = MagicMock()
    monkeypatch.setattr(store, "_execute", delete)
    monkeypatch.setattr(cleanup, "_execute", event)
    for _ in range(2):
        store.retire(db, store.Retired("A", "old", None, False, True))
    delete.assert_called_once()
    _, sql, binds = delete.call_args.args
    assert (
        "DELETE FROM rag_kb_graph_nodes" in sql
        and "knowledge_base_id=:kb AND build_id=:build" in sql
    )
    assert binds["kb"] == "A" and binds["build"] == "old"
    event.assert_called_once()
    assert event.call_args.args[2]["step"] == "MATERIALIZATION_RECLAIMED"
    assert event.call_args.args[2]["actor"] == "graph-maintenance"
    db.commit.assert_called_once()


@pytest.mark.asyncio
async def test_scheduler_skips_missing_schema_and_continues_after_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stop = asyncio.Event()
    first = store.Retired("A", "a", None, True, False)
    second = store.Retired("B", "b", None, False, True)

    async def wait_for_stop(*args: object, **kwargs: object) -> bool:
        if stop.is_set():
            return True
        raise TimeoutError

    monkeypatch.setattr(stop, "wait", MagicMock(return_value=None))
    monkeypatch.setattr(asyncio, "wait_for", wait_for_stop)
    monkeypatch.setattr(system_schema_runtime, "is_ready", AsyncMock(side_effect=[False, True]))
    client = MagicMock()
    client._run_transaction = AsyncMock(return_value=[first, second])
    monkeypatch.setattr(worker, "OracleClient", lambda: client)

    def run(target: store.Retired) -> None:
        if target == first:
            raise cleanup.CandidateUnconfirmed
        stop.set()

    runner = MagicMock(side_effect=run)
    monkeypatch.setattr(worker, "_run", runner)
    await worker.run_graph_retention(stop)
    client._run_transaction.assert_awaited_once()
    assert runner.call_args_list == [call(first), call(second)]
