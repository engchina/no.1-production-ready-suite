"""Graph の専用接続での中断・応答喪失・再試行の検査。"""

import json
from typing import Any, TypedDict
from unittest.mock import MagicMock

import pytest

from app.clients import graph_candidate_cleanup as cleanup
from app.rag.request_context import AuditRequestContext


class _Scope(TypedDict):
    tenant_id_hash: str
    knowledge_base_id: str
    build_id: str


SCOPE: _Scope = {"tenant_id_hash": "tenant", "knowledge_base_id": "kb", "build_id": "build"}
NAME = "RAG_G_" + "A" * 20


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    data: dict[str, Any] = {
        "name": None,
        "state": "RUNNING",
        "events": [],
        "drops": [],
        "oid": None,
        "graph": None,
        "conn": MagicMock(),
        "busy": False,
    }

    def fetch(conn: Any, sql: str, binds: dict[str, Any]) -> Any:
        if "DBMS_LOCK.REQUEST" in sql:
            assert "FALSE" in sql
            return {"rc": int(data["busy"])}
        if "DBMS_LOCK.RELEASE" in sql:
            return {"rc": 0}
        if "FOR UPDATE" in sql:
            assert "rag_kb_graph_heads" in sql and "NOT EXISTS" in sql
            assert "b.actor_uuid=:actor" in sql and "k.tenant_id_hash" in sql
            assert binds["actor"] == "actor"
            if "b.state='RUNNING'" in sql:
                assert "b.lease_until>SYSTIMESTAMP" in sql and binds["lease"] == "lease"
                if data["state"] != "RUNNING":
                    return None
            else:
                assert "b.state IN ('FAILED','CANCELLED','STALE')" in sql
                if data["state"] not in ("FAILED", "CANCELLED", "STALE"):
                    return None
            return {"graph_name": data["name"]}
        if " AS marked" in sql:
            return {"marked": 1} if binds["step"] in data["events"] else None
        if "object_id FROM user_objects" in sql:
            return {"owner_name": "OWNER", "object_id": data["oid"]} if data["oid"] else None
        if " AS leftover" in sql:
            return data.get("leftover")
        if "SELECT USER AS owner_name FROM dual" in sql:
            return {"owner_name": "OWNER"}
        if "GET_KNOWLEDGE_GRAPH_STATUS" in sql:
            if data.get("disconnect"):
                raise ConnectionError
            if data["graph"] is None:
                raise RuntimeError(f"ORA-20003: knowledge graph OWNER.{NAME} does not exist")
            return {"info": json.dumps(data["graph"])}
        raise AssertionError(sql)

    def update(conn: Any, sql: str, binds: dict[str, Any]) -> int:
        assert "graph_name IS NULL" in sql and binds["kg"] == NAME
        data["name"] = binds["kg"]
        return 1

    def execute(conn: Any, sql: str, binds: dict[str, Any]) -> None:
        if "INSERT INTO rag_kb_graph_build_events" in sql:
            data["events"].append(binds["step"])
        elif sql == f'DROP PROPERTY GRAPH IF EXISTS "{NAME}_P"':
            # 元の表が先に消えると、残った定義の名前で回収が止まる。
            assert data["graph"] is not None
            data["drops"].append("property")
        elif "DROP_KNOWLEDGE_GRAPH" in sql:
            assert binds["kg"] == NAME
            data["drops"].append("graph")
            data["graph"] = None
            if data.get("replace_source"):
                data["oid"] = 8
            if data.get("lost_drop_reply"):
                raise ConnectionError
        elif sql == f'DROP TABLE "{NAME}_S" PURGE':
            assert data["graph"] is None
            data["drops"].append("source")
            data["oid"] = None
        else:
            raise AssertionError(sql)

    monkeypatch.setattr(cleanup, "_fetch_one", fetch)
    monkeypatch.setattr(cleanup, "_execute", execute)
    monkeypatch.setattr(cleanup, "_execute_count", update)
    monkeypatch.setattr("app.clients.graph_candidate_cleanup.secrets.token_hex", lambda n: "a" * 20)
    monkeypatch.setattr(
        cleanup, "current_audit_request_context", lambda: AuditRequestContext(user_uuid="actor")
    )
    with cleanup.reserve_candidate(data["conn"], **SCOPE, lease_token="lease") as reservation:
        assert reservation.name == NAME and data["events"] == ["CANDIDATE_RESERVED"]
        data["oid"] = 7
        reservation.record_source()
    data["state"] = "FAILED"
    data["graph"] = {
        "kg_status": "READY",
        "kg_name": f'"OWNER"."{NAME}"',
        "sources": [
            {
                "source_name": f"OWNER.{NAME}_S",
                "source_status": "READY",
                "source_column": "CONTENT",
                "dml_maintenance": False,
            }
        ],
    }
    return data


def reclaim(db: dict[str, Any]) -> None:
    cleanup.reclaim_candidate(db["conn"], **SCOPE)


@pytest.mark.parametrize("state", ["FAILED", "CANCELLED", "STALE"])
def test_drop_in_order_once(db: dict[str, Any], state: str) -> None:
    db["state"] = state
    reclaim(db)
    reclaim(db)
    assert db["drops"] == ["property", "graph", "source"]
    assert db["events"].count("CANDIDATE_RECLAIMED") == 1


@pytest.mark.parametrize("state", ["QUEUED", "RUNNING", "CANCELLING", "REVIEW", "PUBLISHED"])
def test_active_or_published(db: dict[str, Any], state: str) -> None:
    db["state"] = state
    with pytest.raises(cleanup.CandidateUnconfirmed):
        reclaim(db)
    assert not db["drops"]


@pytest.mark.parametrize(
    "change",
    [
        {"name": "OTHER"},
        {"events": []},
        {"oid": 8},
        {"oid": None},
        {"busy": True},
        {"graph": None, "leftover": {"leftover": 1}},
    ],
)
def test_unconfirmed_owner_or_activity(db: dict[str, Any], change: dict[str, Any]) -> None:
    db.update(change)
    with pytest.raises(cleanup.CandidateUnconfirmed):
        reclaim(db)
    assert not db["drops"]


@pytest.mark.parametrize(
    "change",
    [
        {"kg_status": "BUILDING"},
        {"kg_status": "FAILED"},
        {"sources": []},
        {"kg_name": "OTHER"},
        {"source_status": "RUNNING"},
        {"dml_maintenance": None},
        {"source_name": "OWNER.OTHER"},
    ],
)
def test_inconsistent_catalog(db: dict[str, Any], change: dict[str, Any]) -> None:
    target = db["graph"] if change.keys() <= db["graph"].keys() else db["graph"]["sources"][0]
    target.update(change)
    with pytest.raises(cleanup.CandidateUnconfirmed):
        reclaim(db)
    assert not db["drops"]


def test_graph_that_takes_changes_is_reclaimed_even_when_partly_failed(db: dict[str, Any]) -> None:
    """差分を反映できる Graph は、抽出の失敗や処理中のものが残っていても消せる（D-7325）。"""
    db["graph"]["kg_status"] = "READY_PARTIAL"
    db["graph"]["sources"][0]["dml_maintenance"] = True
    reclaim(db)
    assert db["drops"]


def test_lost_status_response(db: dict[str, Any]) -> None:
    db["disconnect"] = True
    with pytest.raises(ConnectionError):
        reclaim(db)
    assert not db["drops"]


def test_lost_drop_response(db: dict[str, Any]) -> None:
    db["lost_drop_reply"] = True
    with pytest.raises(ConnectionError):
        reclaim(db)
    assert db["drops"] == ["property", "graph"]
    reclaim(db)
    assert db["drops"] == ["property", "graph", "source"]


def test_no_second_candidate(db: dict[str, Any]) -> None:
    db["state"] = "RUNNING"
    with (
        pytest.raises(cleanup.CandidateUnconfirmed),
        cleanup.reserve_candidate(db["conn"], **SCOPE, lease_token="lease"),
    ):
        pytest.fail("候補を二重に予約した")


def test_concurrent_reservation_declined(db: dict[str, Any]) -> None:
    db.update(state="RUNNING", busy=True, name=None)
    with (
        pytest.raises(cleanup.CandidateUnconfirmed),
        cleanup.reserve_candidate(db["conn"], **SCOPE, lease_token="lease"),
    ):
        pytest.fail("構築中のセッションの排他を無視した")
    assert db["name"] is None


def test_changed_source_after_drop(db: dict[str, Any]) -> None:
    db["replace_source"] = True
    with pytest.raises(cleanup.CandidateUnconfirmed):
        reclaim(db)
    assert db["drops"] == ["property", "graph"]


def test_check_lease_releases_row_even_if_cancelled(db: dict[str, Any]) -> None:
    db.update(state="RUNNING", name=None, oid=None, graph=None)
    db["conn"].reset_mock()
    with cleanup.reserve_candidate(db["conn"], **SCOPE, lease_token="lease") as reservation:
        reservation.check_lease()
        db["conn"].rollback.assert_called_once()
        db["state"] = "CANCELLING"
        with pytest.raises(cleanup.CandidateUnconfirmed):
            reservation.check_lease()
        assert db["conn"].rollback.call_count == 2


def test_disconnect_preserves_original_candidate_error(db: dict[str, Any]) -> None:
    from app.clients.graph_candidate import CandidateError

    db.update(state="RUNNING", name=None, oid=None, graph=None)
    with (
        pytest.raises(CandidateError, match="creation_unknown") as error,
        cleanup.reserve_candidate(db["conn"], **SCOPE, lease_token="lease") as reservation,
    ):
        db["conn"].rollback.side_effect = ConnectionError("lost")
        raise CandidateError("creation_unknown", reservation.name)
    assert error.value.name == NAME
    assert "専用接続" in error.value.__notes__[0]
