"""名前・説明・題が、日本語でも上限の字数まで保存できること（実 Oracle。#7795）。

未到達なら oracle_db fixture が skip する（CI の実 Oracle の job は skip を失敗にする）。
内容はすべて合成の値。
"""

from __future__ import annotations

from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient
from app.clients.support_guide_store import SupportGuideStore
from app.rag.oracle_schema import (
    _CHARACTER_LENGTH_COLUMNS,
    oracle_schema_migration_sections,
    split_sql_statements,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.support_guide import SupportGuideContent
from tests import _oracle_test_db

_MIGRATION = "20270102_7795_character_length_columns"
_NAMED_TABLES = ("RAG_KNOWLEDGE_BASES", "RAG_SEARCH_ANSWER_PROFILES")


@pytest.mark.usefixtures("oracle_db")
def test_migration_widens_old_columns_and_keeps_the_values() -> None:
    """#7795 より前の形の表に当てると、新しい表と同じ形になり、前の説明も読める。"""
    section = next(item for item in oracle_schema_migration_sections() if item.name == _MIGRATION)
    lengths_sql = (
        "SELECT table_name, column_name, char_length, char_used, nullable FROM user_tab_columns "
        "WHERE table_name LIKE 'RAG\\_%' ESCAPE '\\' AND data_type = 'VARCHAR2'"
    )
    index_sql = (
        "SELECT i.index_name, i.uniqueness, e.column_position, e.column_expression "
        "FROM user_indexes i JOIN user_ind_expressions e ON e.index_name = i.index_name "
        "WHERE i.table_name IN ('RAG_KNOWLEDGE_BASES', 'RAG_SEARCH_ANSWER_PROFILES') "
        "ORDER BY 1, 3"
    )
    kb_id = f"pytest-{uuid4().hex[:12]}"
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        cursor.execute(lengths_sql)
        fresh_lengths = sorted(cursor.fetchall())
        cursor.execute(index_sql)
        fresh_indexes = cursor.fetchall()
        assert len(fresh_indexes) >= 4
        try:
            for table in _NAMED_TABLES:
                cursor.execute(f"DROP INDEX {table}_TENANT_NAME_UIDX")
                cursor.execute(f"ALTER TABLE {table} MODIFY (NAME VARCHAR2(256 BYTE))")
            for table, column in _CHARACTER_LENGTH_COLUMNS:
                length = 256 if column == "CATEGORY_NAME" else 400
                cursor.execute(f"ALTER TABLE {table} MODIFY ({column} VARCHAR2({length} BYTE))")
            cursor.execute("ALTER TABLE rag_knowledge_bases DROP COLUMN description_text")
            cursor.execute(
                "INSERT INTO rag_knowledge_bases (knowledge_base_id, name, description) "
                "VALUES (:id, :id, '前からの説明')",
                {"id": kb_id},
            )
            connection.commit()
        finally:
            for _ in range(2):  # 2 回目は何も変えない（冪等）。
                for statement in split_sql_statements(section.sql):
                    cursor.execute(statement)
            connection.commit()
        try:
            cursor.execute(lengths_sql)
            assert sorted(cursor.fetchall()) == fresh_lengths
            cursor.execute(index_sql)
            assert cursor.fetchall() == fresh_indexes
            cursor.execute(
                "SELECT description, DBMS_LOB.SUBSTR(description_text, 100, 1) "
                "FROM rag_knowledge_bases WHERE knowledge_base_id = :id",
                {"id": kb_id},
            )
            assert cursor.fetchone() == ("前からの説明", "前からの説明")
        finally:
            cursor.execute(
                "DELETE FROM rag_knowledge_bases WHERE knowledge_base_id = :id", {"id": kb_id}
            )
            connection.commit()


@pytest.mark.usefixtures("oracle_db")
async def test_japanese_text_is_saved_up_to_the_limit() -> None:
    client = OracleClient()
    await client.ensure_default_search_answer_profile()
    token = uuid4().hex[:12]
    name = token + "名" * (256 - len(token))
    # 先頭の 1,300 字の境目と、末尾にある語も、一覧の検索で見つかる。
    boundary, tail = f"境目{token}", f"末尾{token}"
    description = ("説" * 1295 + boundary).ljust(2000 - len(tail), "明") + tail
    assert len(name) == 256 and len(description) == 2000

    knowledge_base = await client.create_knowledge_base(name=name, description="短い説明")
    await client.update_knowledge_base(
        knowledge_base.id, description=description, update_fields={"description"}
    )
    profile = await client.create_search_answer_profile(
        name=name,
        description=description,
        config=SearchAnswerProfileConfig(knowledge_base_ids=[knowledge_base.id]),
    )
    try:
        saved = await client.get_knowledge_base(knowledge_base.id)
        assert saved is not None
        assert (saved.name, saved.description) == (name, description)
        saved_profile = await client.get_search_answer_profile(profile.id)
        assert saved_profile is not None
        assert (saved_profile.name, saved_profile.description) == (name, description)
        for word in (boundary, tail):
            bases = await client.list_knowledge_bases(query=word)
            assert [(item.id, item.description) for item in bases] == [
                (knowledge_base.id, description)
            ]
            assert await client.count_knowledge_bases(query=word) == 1
            profiles = await client.list_search_answer_profiles(query=word)
            assert [(item.id, item.description) for item in profiles] == [(profile.id, description)]
        assert await client.list_knowledge_bases(query=f"無い語{token}") == []
    finally:
        with _oracle_test_db._schema_connection() as connection:
            cursor = connection.cursor()
            cursor.execute(
                "DELETE FROM rag_search_answer_profiles WHERE search_answer_profile_id = :id",
                {"id": profile.id},
            )
            cursor.execute(
                "DELETE FROM rag_knowledge_bases WHERE knowledge_base_id = :id",
                {"id": knowledge_base.id},
            )
            connection.commit()


@pytest.mark.usefixtures("oracle_db")
async def test_support_guide_title_is_saved_up_to_the_limit() -> None:
    oracle = OracleClient()
    profile = await oracle.ensure_default_search_answer_profile()
    store = SupportGuideStore(oracle)
    content = SupportGuideContent.model_validate(
        {
            "title": "題" * 200,
            "when_to_use": "手順 A を知りたいとき。",
            "steps": [{"id": "s1", "instruction": "手順 1"}],
        }
    )
    guide_id = await store.create_guide(profile.id, content, user=None)
    try:
        revision = await store.publish(profile.id, guide_id, content, base_revision=1, user=None)
        assert (await store.get_guide(profile.id, guide_id))[0].title == content.title
        assert (await store.get_revision(guide_id, revision)).title == content.title
    finally:
        with _oracle_test_db._schema_connection() as connection:
            connection.cursor().execute(
                "DELETE FROM rag_support_guides WHERE guide_id = :id", {"id": guide_id}
            )
            connection.commit()
