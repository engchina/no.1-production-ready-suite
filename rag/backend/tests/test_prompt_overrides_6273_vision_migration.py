"""図・画像の読み取りで編集欄を外した指示の保存値だけを消す migration（#6273・D-6273）。"""

from typing import Any
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient, _execute, _fetch_all
from app.rag.answer_prompts import EDITABLE_PROMPT_KEYS, PROMPT_STAGES, READONLY_PROMPT_KEYS
from app.rag.oracle_schema import oracle_schema_migration_sections
from app.rag.prompt_overrides_6273_vision_migration import (
    REMOVED_PROMPT_KEYS,
    removed_prompt_overrides_sql,
)

# 編集欄を残す key と、指示の統合が残した控え。消さない。
KEPT_KEYS = (*EDITABLE_PROMPT_KEYS, "raptor_summary_archived")


def test_migration_is_registered_as_destructive_and_removes_every_fixed_vision_part() -> None:
    section = next(
        s
        for s in oracle_schema_migration_sections()
        if s.name == "20261209_6273_vision_prompt_overrides"
    )
    assert section.sql == removed_prompt_overrides_sql()
    assert section.destructive_note
    assert set(REMOVED_PROMPT_KEYS).isdisjoint(EDITABLE_PROMPT_KEYS)
    # 図・画像の読み取りで編集できるのは、テンプレートと共通の読み取り指示だけ。
    assert {"image_retrieval", "picture_description.rules"} <= set(EDITABLE_PROMPT_KEYS)
    stage = next(stage for stage in PROMPT_STAGES if stage.id == "picture_description")
    fixed = {f"{stage.id}.{part}" for part, _ref in stage.parts} - set(EDITABLE_PROMPT_KEYS)
    assert set(REMOVED_PROMPT_KEYS) == fixed
    assert fixed <= READONLY_PROMPT_KEYS


@pytest.mark.usefixtures("oracle_db")
async def test_migration_removes_only_the_fixed_vision_rows() -> None:
    oracle = OracleClient()
    table = "RAG_PROMPT_TEST_" + uuid4().hex[:16].upper()

    def verify(connection: Any) -> None:
        _execute(
            connection,
            f"CREATE TABLE {table} (prompt_key VARCHAR2(64) PRIMARY KEY, "
            "content CLOB, updated_at TIMESTAMP)",
            {},
        )
        try:
            for key in (*REMOVED_PROMPT_KEYS, *KEPT_KEYS):
                _execute(
                    connection,
                    f"INSERT INTO {table} (prompt_key, content) VALUES (:key, :content)",
                    {"key": key, "content": f"合成の保存値 {key}"},
                )
            sql = removed_prompt_overrides_sql().replace("RAG_ANSWER_PROMPTS", table)
            for _ in range(2):
                _execute(connection, sql, {})
            rows = {
                str(row["prompt_key"]): str(row["content"])
                for row in _fetch_all(connection, f"SELECT prompt_key, content FROM {table}", {})
            }
            assert rows == {key: f"合成の保存値 {key}" for key in KEPT_KEYS}
        finally:
            _execute(connection, f"DROP TABLE {table} PURGE", {})

    await oracle._run_transaction(verify)
