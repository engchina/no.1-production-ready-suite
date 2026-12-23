"""Graph の費用の設定を消す migration のテスト（#7004）。

SQL の形は ``test_oracle_schema_cli.py`` が確かめる。ここでは実 Oracle で、旧版の設定と履歴へ
migration を 2 回当て、今の形で読めること、止めていた環境が止まったままなことを確かめる
（未到達なら oracle_db fixture が skip する）。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest

from app.clients.graph_limit_schema import (
    removed_graph_cost_settings_sql,
    removed_graph_limits_sql,
)
from app.clients.oracle import _json_loads
from app.rag.oracle_schema import split_sql_statements
from app.schemas.graph_limits import GraphPolicy
from tests import _oracle_test_db

_POLICY = {
    "generation_model": "synthetic",
    "generation_region": "us-chicago-1",
    "max_concurrent": 1,
    "max_documents": 1,
    "timeout_seconds": 60,
}
# #7004 の時点の設定。3 つの上限は #7043 の migration が消す。
_RETIRED_LIMITS = {"max_daily_runs": 1, "max_characters": 1, "max_daily_characters": 1}


@pytest.fixture
def cursor(oracle_schema_locked: None) -> Iterator[Any]:
    # commit しないので、保存済みの設定と履歴は rollback で元に戻る。
    with _oracle_test_db._schema_connection() as connection:
        try:
            yield connection.cursor()
        finally:
            connection.rollback()


def _apply_migration(cursor: Any) -> None:
    for statement in split_sql_statements(removed_graph_cost_settings_sql()):
        cursor.execute(statement)


def _policy(cursor: Any) -> tuple[int, dict[str, Any]]:
    cursor.execute("SELECT revision, JSON_SERIALIZE(policy_json) FROM rag_global_graph_policy")
    revision, saved = cursor.fetchone()
    return revision, _json_loads(saved)


@pytest.mark.parametrize(
    ("allow", "limit", "model"),
    [(True, None, "synthetic"), (False, None, ""), (True, 0, ""), (True, 12.5, "")],
)
def test_policy_is_readable_and_stays_stopped(
    cursor: Any, allow: bool, limit: float | None, model: str
) -> None:
    cursor.execute("DELETE FROM rag_global_graph_policy")
    cursor.execute(
        """INSERT INTO rag_global_graph_policy (policy_id, revision, policy_json, updated_by)
        VALUES (1, 4, JSON(:policy), 'synthetic')""",
        {
            "policy": json.dumps(
                _POLICY
                | _RETIRED_LIMITS
                | {"allow_unknown_cost": allow, "hard_cost_limit_usd": limit}
            )
        },
    )
    for _ in range(2):  # 2 回目は何もしない（冪等）。
        _apply_migration(cursor)
        revision, saved = _policy(cursor)
        assert revision == 5
        assert saved == _POLICY | _RETIRED_LIMITS | {"generation_model": model}
    # 続く migration（#7043）が 3 つの上限を消すと、今の形で読める。設定の更新だけを流し、
    # 表の削除（DDL は commit する）は test_graph_limits_retire_oracle.py が確かめる。
    update = removed_graph_limits_sql()
    cursor.execute(
        "BEGIN" + update[update.index("BEGIN") + 5 : update.index("SELECT COUNT")] + "END;"
    )
    revision, saved = _policy(cursor)
    assert revision == 6 and not _RETIRED_LIMITS.keys() & saved.keys()
    policy = GraphPolicy.model_validate(saved)
    assert policy.model_dump(mode="json") == _POLICY | {
        "generation_model": model,
        "reasoning_effort": "low",
    }


@pytest.mark.parametrize(
    ("surface", "before", "after"),
    [
        ("graph", "auto", "keyword"),
        ("graph", "select_ai", "select_ai"),
        ("search", "auto", "auto"),
        ("graph", None, None),
    ],
)
def test_history_strategy(cursor: Any, surface: str, before: str | None, after: str | None) -> None:
    run_id = uuid4().hex
    stages = {"conditions": {"nodes": 2} | ({"requested_strategy": before} if before else {})}
    cursor.execute(
        """INSERT INTO rag_run_history (run_id, surface, status, stages_json)
        VALUES (:id, :surface, 'success', JSON(:stages))""",
        {"id": run_id, "surface": surface, "stages": json.dumps(stages)},
    )
    _apply_migration(cursor)
    cursor.execute(
        "SELECT JSON_SERIALIZE(stages_json) FROM rag_run_history WHERE run_id = :id", {"id": run_id}
    )
    conditions = _json_loads(cursor.fetchone()[0])["conditions"]
    assert conditions == {"nodes": 2} | ({"requested_strategy": after} if after else {})
