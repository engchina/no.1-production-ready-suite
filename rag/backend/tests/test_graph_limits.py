"""アプリケーション単位の料金・入力・並行数と設定権限。"""

from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from app.clients import graph_limits as limits
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_limit_schema import GRAPH_LIMIT_SCHEMA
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
            "graph_allow_unknown_cost": True,
            "graph_generation_model": "synthetic",
            "graph_credential_name": "test",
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


@pytest.mark.parametrize(
    ("allow", "hard", "reason"),
    [
        (False, None, "UNKNOWN_COST"),
        (True, 0, "HARD_COST_LIMIT"),
        (True, 12.5, "HARD_COST_LIMIT"),
        (False, 15, "HARD_COST_LIMIT"),
        (True, None, None),
    ],
)
def test_unknown_cost_never_overrides_hard_limit(
    monkeypatch: pytest.MonkeyPatch,
    config: GraphPolicy,
    allow: bool,
    hard: float | None,
    reason: str | None,
) -> None:
    config.allow_unknown_cost = allow
    config.hard_cost_limit_usd = hard
    monkeypatch.setattr(limits, "policy", lambda *_: (1, config))
    monkeypatch.setattr(limits, "database_ready", lambda *_: True)
    view = limits.status(Mock())
    assert view.can_start is (reason is None)
    assert view.reasons == ([reason] if reason else [])
    assert "credential_name" not in view.model_dump_json()
    if reason:
        assert not limits.available(Mock(), config, 1, 1)


@pytest.mark.parametrize(
    "change",
    [
        {"allow_unknown_cost": 1},
        {"max_daily_runs": 0},
        {"max_documents": 0},
        {"max_concurrent": 0},
        {"max_characters": 0},
        {"hard_cost_limit_usd": -1},
        {"hard_cost_limit_usd": float("nan")},
        {"timeout_seconds": 1},
        {"credential_name": "other"},
        {"generation_region": "other"},
    ],
)
def test_invalid_admin_input(config: GraphPolicy, change: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        GraphPolicy.model_validate(config.model_dump() | change)


def test_stale_admin_update_rejected(monkeypatch: pytest.MonkeyPatch, config: GraphPolicy) -> None:
    write = Mock()
    monkeypatch.setattr(limits, "_execute", write)
    with pytest.raises(BuildConflict):
        limits.status(Mock(), PolicyUpdate(revision=1, policy=config))
    assert write.call_count == 1 and "LOCK TABLE" in write.call_args.args[1]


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
    limits.reserve(
        conn, knowledge_base_id="kb", build_id="b", operation="build", documents=1, characters=25
    )
    assert "LOCK TABLE" in update.call_args_list[0].args[1]
    assert "INSERT" in update.call_args_list[1].args[1]
    used["active"] = config.max_concurrent
    with pytest.raises(BuildConflict):
        limits.reserve(
            conn,
            knowledge_base_id="kb2",
            build_id="p",
            operation="previews",
            documents=1,
            characters=1,
        )
    assert update.call_count == 3
    limits.release(conn, knowledge_base_id="kb", build_id="b")
    assert "released_at" in update.call_args.args[1]
    used.update(active=0, runs=config.max_daily_runs)
    assert not limits.available(conn, config, 1, 1)
