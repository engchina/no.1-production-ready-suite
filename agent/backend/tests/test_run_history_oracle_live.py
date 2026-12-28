"""実行履歴の一覧の DDL と SQL を、一時の表を使って実 Oracle で確かめる（#7353）。"""

from __future__ import annotations

import os
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pr_system_settings.run_history import records
from pr_system_settings.run_history.records import (
    OracleRunHistoryStore,
    RunHistoryQuery,
    RunRecord,
)

from app.oracle_connection import connect_platform_oracle

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)

BASE = datetime(2026, 12, 1, 0, 0, 0, 123456, tzinfo=UTC)


@pytest.fixture
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[OracleRunHistoryStore]:
    """本番と同じ DDL で一時の表を作り、終わったら消す（共通の表には触らない）。"""
    table = f"TMP_RH_{uuid4().hex[:12].upper()}"
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        try:
            for statement in records.RUN_HISTORY_DDL:
                cursor.execute(statement.replace(records.RUN_HISTORY_TABLE, table))
            monkeypatch.setattr(
                records,
                "_merge_sql",
                lambda *, known_only=False, build=records._merge_sql: build(
                    known_only=known_only
                ).replace("PLATFORM_RUN_HISTORY", table),
            )
            monkeypatch.setattr(records, "RUN_HISTORY_TABLE", table)
            yield OracleRunHistoryStore(connect_platform_oracle)
        finally:
            cursor.execute(f"DROP TABLE IF EXISTS {table} PURGE")


def test_oracle_store_round_trip(store: OracleRunHistoryStore) -> None:
    question = '100%_ の "合成" 😀\n' + "あ" * 5000
    first = RunRecord(
        product="nl2sql",
        run_id="r-000",
        kind="sql_generation",
        status="succeeded",
        question=question,
        started_at=BASE,
        target_name="プロファイル A",
        models=("model-a", "model-b"),
        total_tokens=12,
        usage_measurement="partial",
        executor_user_uuid="a",
        elapsed_ms=345,
    )
    store.upsert([replace(first, started_at=BASE - timedelta(days=1))], known_only=True)
    mine = RunHistoryQuery("a", False)
    assert store.search(mine, limit=1, offset=0).total == 0

    empty = RunRecord("agent", "r-old", "chat", "running", None, BASE - timedelta(days=1))
    others = [
        RunRecord(
            "agent",
            f"r-{index:03}",
            "evaluation" if index % 5 == 0 else "chat",
            "failed",
            None,
            BASE + timedelta(seconds=index),
            executor_user_uuid="b",
            owner_user_uuid="a" if index % 2 else "b",
        )
        for index in range(1, 231)
    ]
    store.upsert([first])
    store.upsert([empty, *others], known_only=True)

    page = store.search(mine, limit=100, offset=100)
    assert (page.total, page.unfiltered_total, page.evaluation_total) == (116, 116, 23)
    assert (len(page.items), page.others_visible) == (16, True)
    # CLOB の長さは UTF-16 で数える（絵文字は 2）。境目で絵文字が割れても読める。
    assert page.items[-1] == replace(first, question=question[: records.QUESTION_PREVIEW_CHARS - 1])
    store.upsert([replace(first, question="あ" * (records.QUESTION_PREVIEW_CHARS - 1) + "😀")])
    preview = store.search(replace(mine, executor="mine"), limit=1, offset=0).items[0].question
    assert preview is not None and preview.startswith("あ" * (records.QUESTION_PREVIEW_CHARS - 1))
    store.upsert([first])
    everyone = RunHistoryQuery("admin", True)
    ids = [
        row.run_id
        for offset in (0, 100, 200)
        for row in store.search(everyone, limit=100, offset=offset).items
    ]
    assert ids == [f"r-{index:03}" for index in reversed(range(231))]
    for query, expected in (
        (replace(mine, keyword="100%_"), 1),
        (replace(mine, keyword="プロファイル"), 1),
        (replace(mine, keyword="r-001"), 1),
        (replace(mine, keyword="r-002"), 0),
        (replace(mine, kind="not_evaluation"), 93),
        (replace(mine, status="failed"), 115),
        (replace(mine, executor="mine"), 1),
        (replace(mine, executor="others"), 115),
        (replace(mine, since=BASE + timedelta(seconds=100)), 65),
        (RunHistoryQuery("c", False), 0),
        (RunHistoryQuery("", False), 0),
    ):
        assert store.search(query, limit=1, offset=0).total == expected

    store.upsert([replace(others[0], conversation_deleted=True, status="cancelled")])
    assert store.search(mine, limit=1, offset=0).total == 115
    assert store.search(everyone, limit=1, offset=0).total == 231
    store.delete("agent", ["r-001", "r-none"])
    store.delete("rag", ["r-002"])
    assert store.search(everyone, limit=1, offset=0).total == 230
