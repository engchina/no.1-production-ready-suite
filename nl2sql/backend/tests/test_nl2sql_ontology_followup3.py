"""#1758・#1759: 孤立したオントロジーのジョブの記録の掃除・再構築の粒度の競合。

実 OCI / Oracle は使わない（スタブと sql_assist_sample を模した schema context。実 Oracle は
`test_nl2sql_profile_delete_oracle_live.py`）。
"""

from __future__ import annotations

import logging
from contextlib import contextmanager
from typing import Any

import pytest
from test_nl2sql_ontology_quality import _schema
from test_nl2sql_ontology_unify_links import obj, prop
from test_system_schema_manager import _WorkflowManager

from app.features.nl2sql.incremental_store import purge_orphan_profile_ontology_records
from app.features.nl2sql.ontology_definitions import ObjectTypeDefinition
from app.features.nl2sql.ontology_unified_model import (
    ConflictNote,
    merge_definitions,
    settle_grain_conflicts,
)
from app.settings import Settings

# --- #1758 孤立したオントロジーのジョブの記録 ----------------------------------------------


class _RecordingCursor:
    def __init__(self, connection: _RecordingConnection) -> None:
        self.connection = connection
        self.rowcount = 0

    def __enter__(self) -> _RecordingCursor:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def execute(self, sql: str, binds: Any = None) -> None:
        if self.connection.fail:
            raise RuntimeError("ORA-00942: table or view does not exist")
        self.connection.executed.append((sql, binds))
        self.rowcount = 3 if "NL2SQL_ONTOLOGY_JOBS" in sql else 2


class _RecordingConnection:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.executed: list[tuple[str, Any]] = []
        self.commits = 0
        self.rollbacks = 0

    def cursor(self) -> _RecordingCursor:
        return _RecordingCursor(self)

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1


def test_orphan_purge_deletes_only_finished_jobs_of_missing_profiles() -> None:
    """存在しない業務プロファイルの終わったジョブだけを消す（実行中・全体のジョブは残す）。"""

    connection = _RecordingConnection()
    with connection.cursor() as cursor:
        assert purge_orphan_profile_ontology_records(cursor) == (2, 3)
    (artifacts_sql, artifacts_binds), (jobs_sql, jobs_binds) = connection.executed
    assert artifacts_sql.startswith("DELETE FROM NL2SQL_ONTOLOGY_ARTIFACTS")
    assert artifacts_binds == {"session_prefix": "profile-ontology:"}
    assert jobs_sql.startswith("DELETE FROM NL2SQL_ONTOLOGY_JOBS")
    assert "PROFILE_ID <> '-'" in jobs_sql
    assert "STATUS IN ('succeeded', 'succeeded_with_warnings', 'failed', 'cancelled')" in jobs_sql
    assert "NOT EXISTS (SELECT 1 FROM NL2SQL_PROFILES p WHERE p.PROFILE_ID = j.PROFILE_ID)" in (
        jobs_sql
    )
    assert jobs_binds is None
    # NL2SQL の 2 つの表だけ（他の製品の表・業務プロファイルの表は消さない）。
    for sql, _binds in connection.executed:
        assert sql.split()[2].startswith("NL2SQL_ONTOLOGY_")
    # commit は呼び出し側（業務プロファイルの削除・system schema の初期化）。
    assert connection.commits == 0


class _PurgingManager(_WorkflowManager):
    def __init__(self, initial_status: str, connection: _RecordingConnection) -> None:
        super().__init__(initial_status)
        self.recording = connection

    @contextmanager
    def _connection(self) -> Any:
        yield self.recording


@pytest.mark.parametrize("initial", ["ready", "missing"], ids=["no-op", "migrate"])
def test_system_schema_initialize_purges_orphan_ontology_records(initial: str) -> None:
    """冪等な初期化（変更なし・作成）のたびに、孤立した成果物・ジョブの記録を消す（#1758）。"""

    connection = _RecordingConnection()
    result = _PurgingManager(initial, connection).initialize()

    assert result["status"] == "ready"
    deleted = [sql.split()[2] for sql, _binds in connection.executed]
    assert deleted == ["NL2SQL_ONTOLOGY_ARTIFACTS", "NL2SQL_ONTOLOGY_JOBS"]
    assert connection.commits == 1


def test_system_schema_recreate_does_not_purge() -> None:
    connection = _RecordingConnection()
    manager = _PurgingManager("ready", connection)
    manager._assert_no_active_jobs = lambda _connection: None  # type: ignore[method-assign,assignment]
    manager._drop_managed_objects = lambda _connection, _owner: 0  # type: ignore[method-assign,assignment]
    manager.initialize(recreate=True, confirmation=manager.recreate_confirmation)
    assert connection.executed == []


def test_system_schema_initialize_succeeds_when_the_purge_fails(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """掃除に失敗しても初期化は失敗にしない（rollback して警告を残し、次の契機でやり直す）。"""

    connection = _RecordingConnection(fail=True)
    with caplog.at_level(logging.WARNING):
        result = _PurgingManager("ready", connection).initialize()
    assert result["operation"] == "no_op"
    assert connection.rollbacks == 1 and connection.commits == 0
    record = next(r for r in caplog.records if r.message == "nl2sql_orphan_ontology_purge_failed")
    assert getattr(record, "error_code", "") == "ORA-00942"


def test_legacy_snapshot_state_backend_is_removed() -> None:
    """移行前互換の `NL2SQL_STATE_BACKEND=legacy_snapshot` は無い（oracle は常に incremental）。"""

    assert "nl2sql_state_backend" not in Settings.model_fields
    assert "nl2sql_migration_mirror_enabled" not in Settings.model_fields


# --- #1759 再構築の粒度の競合 -------------------------------------------------------------


def _department(grain: str, *, key: str = "department_id", origin: str = "ai") -> list[Any]:
    column = "DEPARTMENT_ID" if key == "department_id" else "DEPARTMENT_NAME"
    return [
        obj(
            "department",
            "部署",
            "DEPARTMENT",
            [key],
            primary_key=[key],
            grain_ja=grain,
            origin=origin,
        ),
        prop(key, "部門ID", "department", "DEPARTMENT", column, origin=origin),
    ]


def _grain(values: list[Any]) -> str:
    return str(next(d.grain_ja for d in values if d.api_name == "department"))


def _grain_conflicts(conflicts: list[str]) -> list[str]:
    return [c for c in conflicts if isinstance(c, ConflictNote) and c.field == "grain_ja"]


def test_previous_grain_wins_and_ai_rewording_is_not_a_conflict() -> None:
    """前の定義の粒度が正。AI の出力の言い換えは警告にしない（#1759 の実 LLM の 2・3 回目）。"""

    values = [*_department("1 行が 1 つの部門", origin="manual"), *_department("部署")]
    merged, conflicts = merge_definitions("p", values, previous={"department", "department_id"})
    assert _grain(merged) == "1 行が 1 つの部門"
    assert _grain_conflicts(conflicts) == []


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("1 行が 1 つのプロジェクト", "プロジェクト"),
        ("部署ごとに 1 行", "1 行が 1 つの部署"),
    ],
    ids=["one-row-per", "per-row"],
)
def test_ai_rewordings_with_the_same_key_are_not_a_conflict(first: str, second: str) -> None:
    merged, conflicts = merge_definitions("p", [*_department(first), *_department(second)])
    assert _grain(merged) == first
    assert _grain_conflicts(conflicts) == []


def test_ai_grains_on_the_same_table_without_keys_are_not_a_conflict() -> None:
    """主キーが分からなくても、同じ表の 1 行の意味は同じ（文の言い換え）。"""

    values = [
        obj("department", "部署", "DEPARTMENT", grain_ja="1 行が 1 つの部門", origin="ai"),
        obj("department", "部署", "DEPARTMENT", grain_ja="部署", origin="ai"),
    ]
    _merged, conflicts = merge_definitions("p", values)
    assert _grain_conflicts(conflicts) == []


def test_ai_grains_with_different_keys_are_a_plain_two_sentence_conflict() -> None:
    values = [*_department("1 行が 1 つの部署"), *_department("部署名ごと", key="department_name")]
    merged, conflicts = merge_definitions("p", values)
    [note] = _grain_conflicts(conflicts)
    assert isinstance(note, ConflictNote)
    assert note.api_name == "department"
    assert note.values == ("1 行が 1 つの部署", "部署名ごと")
    # 平易な 2 文: どちらか（キーの列）と、業務説明への書き方。
    assert note.count("。") == 2
    assert "DEPARTMENT_ID ごと" in note and "DEPARTMENT_NAME ごと" in note
    assert "業務説明に正しい粒度と主キーを書いて" in note
    assert "profile_concept_" not in note and "grain_ja" not in note
    assert _grain(merged) == "1 行が 1 つの部署"


def test_text_only_grains_that_really_differ_are_still_a_conflict() -> None:
    """表も主キーも分からないときは、言い換えを除いた文で比べる（受注単位と明細単位は違う）。"""

    values: list[Any] = [
        ObjectTypeDefinition(api_name="Order", name_ja="受注", grain_ja="受注単位", origin="ai"),
        ObjectTypeDefinition(api_name="Order", name_ja="受注", grain_ja="明細単位", origin="ai"),
    ]
    _merged, conflicts = merge_definitions("p", values)
    assert len(_grain_conflicts(conflicts)) == 1


def test_grain_conflict_is_settled_by_business_text_then_database_key() -> None:
    """正の順: 前の定義 → 業務説明の文 → DB の主キー・一意キー（決まらないものだけ残す）。"""

    values = [*_department("部署名ごと", key="department_name"), *_department("1 行が 1 つの部署")]
    merged, conflicts = merge_definitions("p", values)
    assert len(_grain_conflicts(conflicts)) == 1
    # 業務説明に粒度が書かれていれば、その業務説明が正（競合は出さない）。
    assert settle_grain_conflicts(conflicts, merged, _schema(), decided={"department"}) == [
        c for c in conflicts if c not in _grain_conflicts(conflicts)
    ]
    # 業務説明が無ければ、DB の主キー（DEPARTMENT_ID）に当たる方の粒度を使う。
    kept = settle_grain_conflicts(conflicts, merged, _schema())
    assert _grain_conflicts(kept) == []
    assert _grain(merged) == "1 行が 1 つの部署"


def test_grain_conflict_without_database_key_is_kept() -> None:
    values = [
        obj("v", "ビュー", "V_EMP_DEPT", ["a"], primary_key=["a"], grain_ja="従業員", origin="ai"),
        prop("a", "A", "v", "V_EMP_DEPT", "EMPLOYEE_ID", origin="ai"),
        obj("v", "ビュー", "V_EMP_DEPT", ["b"], primary_key=["b"], grain_ja="部門", origin="ai"),
        prop("b", "B", "v", "V_EMP_DEPT", "DEPARTMENT_NAME", origin="ai"),
    ]
    merged, conflicts = merge_definitions("p", values)
    assert len(_grain_conflicts(settle_grain_conflicts(conflicts, merged, _schema()))) == 1
