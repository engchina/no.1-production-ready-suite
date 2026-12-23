"""アプリケーション単位の入力・並行数と設定権限。"""

import asyncio
from types import SimpleNamespace
from unittest.mock import Mock

import oracledb
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api.routes import graph_limits as route
from app.clients import graph_limits as limits
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_limit_schema import GRAPH_LIMIT_SCHEMA
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag.oracle_schema import oracle_schema_migration_sections
from app.rag.system_schema import MANAGED_INDEXES, MANAGED_TABLES
from app.schemas.graph_limits import GraphPolicy, PolicyUpdate
from app.security.permissions import MENU_SETTINGS_MODEL, ROUTE_PERMISSIONS


@pytest.fixture
def config(monkeypatch: pytest.MonkeyPatch) -> GraphPolicy:
    monkeypatch.setattr(limits, "_fetch_one", Mock(return_value=None))
    settings = get_settings().model_copy(
        update={
            "graph_generation_model": "synthetic",
        }
    )
    monkeypatch.setattr(limits, "get_settings", lambda: settings)
    return limits.policy(Mock(), settings)[1]


def test_schema_and_permissions() -> None:
    section = next(
        s for s in oracle_schema_migration_sections() if s.name == "20261216_6587_graph_limits"
    )
    assert section.data_step is None and not section.destructive_note
    for table in ("RAG_GLOBAL_GRAPH_POLICY", "RAG_GLOBAL_GRAPH_RESERVATIONS"):
        assert table in MANAGED_TABLES and table in section.sql
    assert "IX_RAG_GLOBAL_GRAPH_RESERVATIONS_TIME" in MANAGED_INDEXES
    assert "INSERT" not in GRAPH_LIMIT_SCHEMA
    for verb in ("GET", "PATCH"):
        assert ROUTE_PERMISSIONS[verb, "/settings/graph-policy"] == {MENU_SETTINGS_MODEL}


@pytest.mark.parametrize("model", ["synthetic", ""])
def test_empty_model_stops_builds(
    monkeypatch: pytest.MonkeyPatch, config: GraphPolicy, model: str
) -> None:
    config.generation_model = model
    monkeypatch.setattr(limits, "policy", lambda *_: (1, config))
    monkeypatch.setattr(limits, "prerequisites", lambda *_: (True, True))
    view = limits.status(Mock())
    assert view.can_start is bool(model)
    assert view.reasons == ([] if model else ["MISSING_MODEL"])
    assert "credential_name" not in view.model_dump_json()


@pytest.mark.parametrize(
    ("row", "reasons"),
    [
        ({"credentials": 1, "packages": 2}, []),
        ({"credentials": 0, "packages": 2}, ["MISSING_CREDENTIAL"]),
        ({"credentials": 1, "packages": 1}, ["DATABASE_UNAVAILABLE"]),
        (oracledb.DatabaseError("synthetic"), ["DATABASE_UNAVAILABLE"]),
    ],
)
def test_credential_and_packages_are_checked_in_the_database(
    monkeypatch: pytest.MonkeyPatch, config: GraphPolicy, row: object, reasons: list[str]
) -> None:
    monkeypatch.setattr(limits, "policy", lambda *_: (1, config))
    fetch = Mock(side_effect=[row])
    monkeypatch.setattr(limits, "_fetch_one", fetch)
    settings = get_settings().model_copy(update={"oci_genai_embedding_model": "synthetic"})
    monkeypatch.setattr(limits, "get_settings", lambda: settings)
    view = limits.status(Mock())
    assert view.reasons == reasons and view.can_start is (not reasons)
    assert fetch.call_args.args[2] == {"credential": "RAG_OCI_CRED"}


@pytest.mark.parametrize(
    "change",
    [
        {"allow_unknown_cost": True},
        {"max_daily_runs": 0},
        {"max_documents": 0},
        {"max_concurrent": 0},
        {"max_characters": 0},
        {"hard_cost_limit_usd": None},
        {"timeout_seconds": 1},
        {"credential_name": "other"},
        {"generation_region": "other"},
        {"reasoning_effort": "minimal"},
        {"reasoning_effort": ""},
    ],
)
def test_invalid_admin_input(config: GraphPolicy, change: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        GraphPolicy.model_validate(config.model_dump() | change)


@pytest.mark.parametrize(
    ("effort", "sent"), [("none", None), ("low", "LOW"), ("medium", "MEDIUM"), ("high", "HIGH")]
)
def test_reasoning_effort_is_sent_unless_none(
    config: GraphPolicy, effort: str, sent: str | None
) -> None:
    saved = GraphPolicy.model_validate(config.model_dump() | {"reasoning_effort": effort})
    assert limits.chat_request(saved, 10) == {"maxTokens": 10} | (
        {"reasoningEffort": sent} if sent else {}
    )


def test_saved_policy_without_reasoning_effort_is_low(config: GraphPolicy) -> None:
    saved = config.model_dump()
    del saved["reasoning_effort"]
    assert GraphPolicy.model_validate(saved).reasoning_effort == "low"


def test_stale_admin_update_rejected(monkeypatch: pytest.MonkeyPatch, config: GraphPolicy) -> None:
    write = Mock()
    monkeypatch.setattr(limits, "_execute", write)
    with pytest.raises(BuildConflict):
        limits.status(Mock(), PolicyUpdate(revision=1, policy=config))
    assert write.call_count == 1 and "LOCK TABLE" in write.call_args.args[1]


def test_tokyo_is_not_offered_and_cannot_be_newly_saved(
    monkeypatch: pytest.MonkeyPatch, config: GraphPolicy
) -> None:
    write = Mock()
    monkeypatch.setattr(limits, "_execute", write)
    monkeypatch.setattr(limits, "prerequisites", lambda *_: (True, True))
    monkeypatch.setattr(
        limits, "current_audit_request_context", lambda: SimpleNamespace(user_uuid="u")
    )
    assert limits.status(Mock()).generation_regions == ["ap-osaka-1", "us-chicago-1"]
    tokyo = config.model_copy(update={"generation_region": "ap-tokyo-1"})
    with pytest.raises(limits.RegionNotSelectable):
        limits.status(Mock(), PolicyUpdate(revision=0, policy=tokyo))
    assert write.call_count == 1 and "LOCK TABLE" in write.call_args.args[1]
    # 保存済みの東京は、勝手に変えずに他の項目だけを保存できる。
    monkeypatch.setattr(limits, "policy", lambda *_: (3, tokyo))
    kept = tokyo.model_copy(update={"timeout_seconds": 120})
    view = limits.status(Mock(), PolicyUpdate(revision=3, policy=kept))
    assert view.policy == kept and view.can_start
    assert "MERGE INTO rag_global_graph_policy" in write.call_args.args[1]


def test_region_rejection_is_reported_as_422(
    monkeypatch: pytest.MonkeyPatch, config: GraphPolicy
) -> None:
    async def reject(*_: object) -> None:
        raise limits.RegionNotSelectable

    monkeypatch.setattr(OracleClient, "_run_transaction", reject)
    with pytest.raises(HTTPException) as caught:
        asyncio.run(route.write_graph_policy(PolicyUpdate(revision=0, policy=config)))
    assert caught.value.status_code == 422 and "選び直してください" in caught.value.detail


def test_shared_caps_and_release(monkeypatch: pytest.MonkeyPatch, config: GraphPolicy) -> None:
    conn = Mock()
    update = Mock()
    monkeypatch.setattr(limits, "policy", lambda *_: (1, config))
    monkeypatch.setattr(limits, "_execute", update)
    used = {
        "runs": config.max_daily_runs - 1,
        "total": config.max_daily_characters - 25,
        "active": 0,
    }
    monkeypatch.setattr(limits, "_fetch_one", lambda *_: used)
    assert limits.available(conn, config, config.max_documents, 25)
    assert not limits.available(conn, config, 1, 26)
    assert not limits.available(conn, config, config.max_documents + 1, 1)
    assert not limits.available(conn, config, 0, 1)
    limits.reserve(conn, knowledge_base_id="kb", build_id="b", documents=1, characters=25)
    assert "LOCK TABLE" in update.call_args_list[0].args[1]
    assert "INSERT" in update.call_args_list[1].args[1]
    used["active"] = config.max_concurrent
    with pytest.raises(BuildConflict):
        limits.reserve(
            conn,
            knowledge_base_id="kb2",
            build_id="p",
            documents=1,
            characters=1,
        )
    assert update.call_count == 3
    limits.release(conn, knowledge_base_id="kb", build_id="b")
    assert "released_at" in update.call_args.args[1]
    used.update(active=0, runs=config.max_daily_runs)
    assert not limits.available(conn, config, 1, 1)
