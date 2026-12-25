"""Graph の訂正・公開待ち・Select AI・推薦を消す migration のテスト（#7174）。

実 Oracle で、旧版の表・公開待ちの構築・手で足した関係・旧形式の設定に戻した DB へ migration を
2 回当て、公開した Graph と履歴を残したまま、廃止した物だけが消えることを確かめる。
"""

import json
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest

from app.clients.graph_retired_schema import (
    RETIRED_GRAPH_EDIT_SCHEMA,
    RETIRED_GRAPH_EXTRA_TABLES,
    RETIRED_GRAPH_PLAN_QUOTA_SCHEMA,
    RETIRED_GRAPH_RECOMMEND_QUOTA_SCHEMA,
    remove_retired_graph_config_fields,
    retire_graph_extras_sql,
)
from app.clients.oracle import _fetch_all, _json_loads
from app.rag.graph_build_config import EntityType, GraphBuildConfig, GraphDisplayConfig
from app.rag.oracle_schema import split_sql_statements
from app.schemas.graph_config import GraphConfigData
from tests import _oracle_test_db

_CONFIG = GraphConfigData(
    config=GraphBuildConfig(
        schema_version=1, mode="typed", entity_types=(EntityType(id="a", name="型 A"),)
    ),
    display=GraphDisplayConfig(),
    revision=1,
    display_revision=0,
)


def _apply(connection: Any) -> None:
    with connection.cursor() as cursor:
        for statement in split_sql_statements(retire_graph_extras_sql()):
            cursor.execute(statement)
    remove_retired_graph_config_fields(connection)


def _rows(cursor: Any, sql: str, kb: str) -> list[tuple[Any, ...]]:
    cursor.execute(sql, {"kb": kb})
    return [tuple(row) for row in cursor.fetchall()]


def _tables(cursor: Any) -> set[str]:
    names = ",".join(f"'{name}'" for name in RETIRED_GRAPH_EXTRA_TABLES)
    cursor.execute(f"SELECT table_name FROM user_tables WHERE table_name IN ({names})")
    return {str(row[0]) for row in cursor.fetchall()}


@pytest.fixture
def legacy(oracle_schema_locked: None) -> Iterator[tuple[Any, Any, str]]:
    """旧版の表と保存済みの行を作り、後で必ず片付ける。"""
    kb = f"pytest-kb-{uuid4().hex}"
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        try:
            for schema in (
                RETIRED_GRAPH_EDIT_SCHEMA,
                RETIRED_GRAPH_PLAN_QUOTA_SCHEMA,
                RETIRED_GRAPH_RECOMMEND_QUOTA_SCHEMA,
            ):
                for statement in split_sql_statements(schema):
                    cursor.execute(statement)
            cursor.execute(
                "INSERT INTO rag_knowledge_bases (knowledge_base_id, name) VALUES (:kb, :kb)",
                {"kb": kb},
            )
            saved = _CONFIG.model_dump(mode="json")
            saved["config"] |= {
                "publication": "manual",
                "map_relations": True,
                # #7184 で廃止した項目と抽出方法。
                "mode": "strict",
                "relation_types": [{"id": "r", "name": "関係", "directed": False}],
                "relation_mappings": [],
                "normalize_entities": True,
            }
            saved["config"]["entity_types"][0] |= {"description": "説明", "examples": ["例"]}
            cursor.execute(
                """INSERT INTO rag_kb_graph_configs
                (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
                VALUES (:kb,1,:digest,JSON(:config),'actor')""",
                {"kb": kb, "digest": "0" * 64, "config": json.dumps(saved)},
            )
            usage = {"document_count": 3, "relation_mapping_max_calls": 1}
            for build, state, finished in (
                ("shown", "PUBLISHED", "SYSTIMESTAMP"),
                ("waiting", "REVIEW", "NULL"),
            ):
                cursor.execute(
                    f"""INSERT INTO rag_kb_graph_builds
                    (knowledge_base_id,build_id,request_key,config_revision,manifest_digest,
                    expected_generation,actor_uuid,state,finished_at,usage_json)
                    VALUES (:kb,:build,:build,1,:digest,0,'actor',:state,{finished},
                    JSON(:usage))""",
                    {
                        "kb": kb,
                        "build": build,
                        "digest": "0" * 64,
                        "state": state,
                        "usage": json.dumps(usage),
                    },
                )
            cursor.execute(
                """INSERT INTO rag_kb_graph_heads
                (knowledge_base_id,build_id,generation,publisher_uuid)
                VALUES (:kb,'shown',1,'actor')""",
                {"kb": kb},
            )
            cursor.executemany(
                """INSERT INTO rag_kb_graph_nodes (knowledge_base_id,build_id,node_id,node_json)
                VALUES (:1,'shown',:2,JSON('{}'))""",
                [(kb, 1), (kb, 2)],
            )
            cursor.executemany(
                """INSERT INTO rag_kb_graph_edges
                (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
                VALUES (:1,'shown',:2,1,2,JSON(:3))""",
                [
                    (kb, 1, '{"type_name":"抽出した関係"}'),
                    (kb, 2, '{"origin":"manual"}'),
                    (kb, 3, '{"suggestion":{"state":"open"}}'),
                ],
            )
            cursor.execute(
                """INSERT INTO rag_kb_graph_edits
                (knowledge_base_id,build_id,item_kind,item_id,revision,state,actor_uuid,edit_json)
                VALUES (:kb,'shown','n',1,1,'PUBLISHED','actor',JSON('{"hidden":true}'))""",
                {"kb": kb},
            )
            # 採用した提案は、訂正の行だけが増え、関係の行は提案のまま残っていた。
            cursor.execute(
                """INSERT INTO rag_kb_graph_edits
                (knowledge_base_id,build_id,item_kind,item_id,revision,state,actor_uuid,edit_json)
                VALUES (:kb,'shown','e',3,1,'PUBLISHED','actor',
                JSON('{"type_id":"r","hidden":false}'))""",
                {"kb": kb},
            )
            connection.commit()
            yield connection, cursor, kb
        finally:
            connection.rollback()
            for table in _tables(cursor):
                cursor.execute(f"DROP TABLE {table} CASCADE CONSTRAINTS PURGE")
            for table in ("heads", "edges", "nodes", "builds", "configs"):
                cursor.execute(
                    f"DELETE FROM rag_kb_graph_{table} WHERE knowledge_base_id = :kb", {"kb": kb}
                )
            cursor.execute(
                "DELETE FROM rag_knowledge_bases WHERE knowledge_base_id = :kb", {"kb": kb}
            )
            connection.commit()


def test_retire_graph_extras_on_real_oracle(legacy: tuple[Any, Any, str]) -> None:
    connection, cursor, kb = legacy
    assert _tables(cursor) == set(RETIRED_GRAPH_EXTRA_TABLES)
    for _ in range(2):  # 2 回目は何もしない（冪等）。
        _apply(connection)
        assert _tables(cursor) == set()
        assert _rows(
            cursor,
            """SELECT build_id,state,CASE WHEN finished_at IS NULL THEN 0 ELSE 1 END,
            JSON_VALUE(usage_json,'$.document_count'),
            JSON_VALUE(usage_json,'$.relation_mapping_max_calls')
            FROM rag_kb_graph_builds WHERE knowledge_base_id=:kb ORDER BY build_id""",
            kb,
        ) == [("shown", "PUBLISHED", 1, "3", None), ("waiting", "CANCELLED", 1, "3", None)]
        assert _rows(
            cursor, "SELECT build_id FROM rag_kb_graph_heads WHERE knowledge_base_id=:kb", kb
        ) == [("shown",)]
        assert _rows(
            cursor, "SELECT edge_id FROM rag_kb_graph_edges WHERE knowledge_base_id=:kb", kb
        ) == [(1,)]
        [row] = _fetch_all(
            connection,
            """SELECT config_digest,config_json FROM rag_kb_graph_configs
            WHERE knowledge_base_id=:kb""",
            {"kb": kb},
        )
        # 今の形で読めて、指紋も合う。合わないと、保存しただけで再構築が要ると出る。
        assert GraphConfigData.model_validate(_json_loads(row["config_json"])) == _CONFIG
        assert row["config_digest"] == _CONFIG.config.digest
