"""構築者が KB の権限を失ったときにも、期限の切れた構築だけを記録する。"""

import sqlite3
from contextlib import closing
from unittest.mock import MagicMock

import pytest

from app.clients import graph_candidate_cleanup as cleanup
from app.clients import graph_expiration as store


def test_scan_finds_only_expired_builds(monkeypatch: pytest.MonkeyPatch) -> None:
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript("""
        CREATE TABLE rag_knowledge_bases(knowledge_base_id,status,tenant_id_hash);
        CREATE TABLE rag_kb_graph_builds(knowledge_base_id,build_id,state,graph_name,
            created_at,lease_until);
        INSERT INTO rag_knowledge_bases VALUES ('A','ARCHIVED',NULL);
        INSERT INTO rag_kb_graph_builds VALUES
          ('A','a','PUBLISHED','current',0,NULL),
          ('A','b','RUNNING','active',0,15),
          ('A','c','QUEUED',NULL,5,NULL),
          ('A','d','QUEUED',NULL,6,NULL),
          ('A','e','CANCELLING','late',0,10),
          ('A','f','REVIEW','draft',0,NULL);
        """)

        def query(_: object, sql: str, binds: dict[str, object]) -> list[dict[str, object]]:
            sql = sql.replace("SYSTIMESTAMP-INTERVAL '5' MINUTE", "5").replace("SYSTIMESTAMP", "10")
            return [
                dict(row)
                for row in db.execute(sql.replace("FETCH FIRST 10 ROWS ONLY", "LIMIT 10"), binds)
            ]

        monkeypatch.setattr(store, "_fetch_all", query)
        expected = [
            store.Pending("A", "c", None),
            store.Pending("A", "e", None),
        ]
        assert store.pending(MagicMock(), None) == expected
        for i, entry in enumerate(expected):
            assert store.pending(MagicMock(), entry) == expected[i + 1 :]


@pytest.mark.parametrize(
    ("state", "target", "event"),
    [
        ("QUEUED", "FAILED", "START_EXPIRED"),
        ("CANCELLING", "CANCELLED", "LEASE_EXPIRED"),
        ("RUNNING", "FAILED", "LEASE_EXPIRED"),
    ],
)
def test_expiry_records_but_does_not_drop_or_replay(
    monkeypatch: pytest.MonkeyPatch, state: str, target: str, event: str
) -> None:
    conn = MagicMock()
    monkeypatch.setattr(cleanup, "_fetch_one", MagicMock(return_value={"rc": 0}))
    monkeypatch.setattr(store, "_fetch_one", MagicMock(return_value={"state": state}))
    update = MagicMock(return_value=1)
    record = MagicMock()
    monkeypatch.setattr(store, "_execute_count", update)
    monkeypatch.setattr(cleanup, "_execute", record)
    store.process(conn, store.Pending("kb", "id", None))
    assert update.call_args.args[2]["state"] == target
    assert update.call_args.args[2]["previous"] == state
    assert record.call_args.args[2]["step"] == event
    assert "INSERT INTO" in record.call_args.args[1]
    record.assert_called_once()
    conn.commit.assert_called_once()


def test_live_or_changed_job_not_touched(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = MagicMock()
    lock = MagicMock(return_value={"rc": 0})
    read = MagicMock(return_value=None)
    write = MagicMock()
    monkeypatch.setattr(cleanup, "_fetch_one", lock)
    monkeypatch.setattr(store, "_fetch_one", read)
    monkeypatch.setattr(store, "_execute_count", write)
    monkeypatch.setattr(cleanup, "_execute", write)
    with pytest.raises(cleanup.CandidateUnconfirmed):
        store.process(conn, store.Pending("kb", "id", "other"))
    assert "DBMS_LOCK.REQUEST" in lock.call_args_list[0].args[1]
    assert "DBMS_LOCK.RELEASE" in lock.call_args_list[-1].args[1]
    assert read.call_args.args[2]["tenant"] == "other"
    write.assert_not_called()
    conn.commit.assert_not_called()
