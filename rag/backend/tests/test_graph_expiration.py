"""管理者が KB の権限を失ったときにも、終わった試行だけを回収する。"""

import sqlite3
from contextlib import closing
from unittest.mock import MagicMock

import pytest

from app.clients import graph_candidate_cleanup as cleanup
from app.clients import graph_expiration as store


def test_scan_separates_submitted_jobs_and_finished_trials(monkeypatch: pytest.MonkeyPatch) -> None:
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript("""
        CREATE TABLE rag_knowledge_bases(knowledge_base_id,status,tenant_id_hash);
        CREATE TABLE rag_kb_graph_builds(knowledge_base_id,build_id,state,graph_name,
            created_at,lease_until);
        CREATE TABLE rag_kb_graph_trials(knowledge_base_id,build_id,state,graph_name,
            operation,finished_at,lease_token,lease_until);
        CREATE TABLE rag_kb_graph_trial_events(knowledge_base_id,build_id,step_code);
        INSERT INTO rag_knowledge_bases VALUES ('A','ARCHIVED',NULL);
        INSERT INTO rag_kb_graph_builds VALUES
          ('A','a','PUBLISHED','current',0,NULL),
          ('A','b','RUNNING','active',0,15),
          ('A','c','QUEUED',NULL,5,NULL),
          ('A','d','QUEUED',NULL,6,NULL),
          ('A','e','CANCELLING','late',0,10),
          ('A','f','REVIEW','draft',0,NULL);
        INSERT INTO rag_kb_graph_trials VALUES
          ('A','a','DONE','current','previews',1,NULL,NULL),
          ('A','b','DONE','finished','previews',1,NULL,NULL),
          ('A','c','RUNNING','wait','previews',NULL,'token',10),
          ('A','d','RUNNING','busy','previews',NULL,'token',11),
          ('A','e','FAILED','orphan','suggestions',0,NULL,NULL),
          ('A','f','FAILED','stale','previews',1,NULL,NULL);
        INSERT INTO rag_kb_graph_trial_events VALUES ('A','f','CANDIDATE_RECLAIMED');
        """)

        def query(_: object, sql: str, binds: dict[str, object]) -> list[dict[str, object]]:
            sql = sql.replace("SYSTIMESTAMP-INTERVAL '5' MINUTE", "5").replace("SYSTIMESTAMP", "10")
            return [
                dict(row)
                for row in db.execute(sql.replace("FETCH FIRST 10 ROWS ONLY", "LIMIT 10"), binds)
            ]

        monkeypatch.setattr(store, "_fetch_all", query)
        expected = [
            store.Pending("A", "b", True, None, False),
            store.Pending("A", "c", False, None, True),
            store.Pending("A", "c", True, None, True),
            store.Pending("A", "e", False, None, True),
        ]
        assert store.pending(MagicMock(), None) == expected
        for i, entry in enumerate(expected):
            assert store.pending(MagicMock(), entry) == expected[i + 1 :]


@pytest.mark.parametrize(
    ("state", "trial", "target", "event"),
    [
        ("QUEUED", False, "FAILED", "START_EXPIRED"),
        ("CANCELLING", False, "CANCELLED", "LEASE_EXPIRED"),
        ("RUNNING", False, "FAILED", "LEASE_EXPIRED"),
        ("RUNNING", True, "FAILED", "LEASE_EXPIRED"),
    ],
)
def test_expiry_records_but_does_not_drop_or_replay(
    monkeypatch: pytest.MonkeyPatch, state: str, trial: bool, target: str, event: str
) -> None:
    conn = MagicMock()
    monkeypatch.setattr(cleanup, "_fetch_one", MagicMock(return_value={"rc": 0}))
    monkeypatch.setattr(store, "_fetch_one", MagicMock(return_value={"state": state}))
    update = MagicMock(return_value=1)
    record = MagicMock()
    monkeypatch.setattr(store, "_execute_count", update)
    monkeypatch.setattr(cleanup, "_execute", record)
    store.process(conn, store.Pending("kb", "id", trial, None, True))
    assert update.call_args.args[2]["state"] == target
    assert update.call_args.args[2]["previous"] == state
    assert record.call_args.args[2]["step"] == event
    assert ("trial_events" in record.call_args.args[1]) == trial
    assert "INSERT INTO" in record.call_args.args[1]
    record.assert_called_once()
    conn.commit.assert_called_once()


@pytest.mark.parametrize("expired", [False, True])
def test_live_or_changed_job_not_touched(monkeypatch: pytest.MonkeyPatch, expired: bool) -> None:
    conn = MagicMock()
    lock = MagicMock(return_value={"rc": 0})
    read = MagicMock(return_value=None)
    write = MagicMock()
    monkeypatch.setattr(cleanup, "_fetch_one", lock)
    monkeypatch.setattr(store, "_fetch_one", read)
    monkeypatch.setattr(store, "_execute_count", write)
    monkeypatch.setattr(cleanup, "_execute", write)
    with pytest.raises(cleanup.CandidateUnconfirmed):
        store.process(conn, store.Pending("kb", "id", True, "other", expired))
    assert "DBMS_LOCK.REQUEST" in lock.call_args_list[0].args[1]
    assert "DBMS_LOCK.RELEASE" in lock.call_args_list[-1].args[1]
    assert read.call_args.args[2]["tenant"] == "other"
    write.assert_not_called()
    conn.commit.assert_not_called()


@pytest.mark.parametrize(
    ("operation", "name", "allowed"),
    [
        ("suggestions", None, True),
        ("previews", "expected", True),
        ("previews", "other", False),
        ("previews", None, False),
    ],
)
def test_trial_holds_session_not_row_lock_during_use(
    monkeypatch: pytest.MonkeyPatch, operation: str, name: str | None, allowed: bool
) -> None:
    from app.clients import graph_trial_store as trials
    from app.clients.graph_job_store import BuildConflict

    conn, trial = MagicMock(), MagicMock()
    trial.sample.estimate.operation = operation
    trial.kb, trial.id, trial.token = "kb", "job", "token"
    monkeypatch.setattr(trials, "GraphJobs", MagicMock())
    candidate = MagicMock()
    candidate.name = "expected"
    monkeypatch.setattr(trials, "build_candidate", MagicMock(return_value=candidate))
    order: list[str] = []

    def query(_: object, sql: str, binds: dict[str, object]) -> dict[str, object] | None:
        if "DBMS_LOCK.REQUEST" in sql:
            order.append("enter")
            return {"rc": 0}
        if "DBMS_LOCK.RELEASE" in sql:
            order.append("release")
            return {"rc": 0}
        assert "b.lease_until>SYSTIMESTAMP" in sql and binds["lease"] == trial.token
        order.append("lease")
        return None if name is None and operation == "previews" else {"graph_name": name}

    monkeypatch.setattr(cleanup, "_fetch_one", query)
    monkeypatch.setattr(cleanup, "current_audit_request_context", MagicMock())
    conn.rollback.side_effect = lambda: order.append("rollback")
    monkeypatch.setattr(trials, "suggest_types", lambda *_: order.append("suggestions"))
    monkeypatch.setattr(trials, "inspect_sample", lambda *_: order.append("previews"))
    if allowed:
        trials.extract(conn, trial)
        assert order == ["enter", "lease", "rollback", operation, "rollback", "release"]
    else:
        with pytest.raises((cleanup.CandidateUnconfirmed, BuildConflict)):
            trials.extract(conn, trial)
        assert order == ["enter", "lease", "rollback", "release"]
