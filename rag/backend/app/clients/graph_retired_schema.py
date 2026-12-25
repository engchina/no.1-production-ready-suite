"""廃止した Graph の訂正・公開待ち・Select AI・推薦の保存先（#7174）と、設定の項目（#7184）。"""

from typing import Any

# 表の定義は、過去の migration だけが使う。
RETIRED_GRAPH_EDIT_SCHEMA = """
CREATE TABLE rag_kb_graph_edits (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    item_kind CHAR(1) NOT NULL,
    item_id NUMBER NOT NULL,
    revision NUMBER(15) NOT NULL,
    state VARCHAR2(16) NOT NULL,
    actor_uuid VARCHAR2(64) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    edit_json JSON NOT NULL,
    CONSTRAINT pk_rag_kb_graph_edits PRIMARY KEY
        (knowledge_base_id, build_id, item_kind, item_id, revision),
    CONSTRAINT fk_rag_kb_graph_edit_build FOREIGN KEY (knowledge_base_id, build_id)
        REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id) ON DELETE CASCADE,
    CONSTRAINT ck_rag_kb_graph_edit_state CHECK (state IN ('PUBLISHED','REVIEW')),
    CONSTRAINT ck_rag_kb_graph_edit_kind CHECK (item_kind IN ('n','e')),
    CONSTRAINT ck_rag_kb_graph_edit_revision CHECK (revision>0)
);
""".strip()

RETIRED_GRAPH_PLAN_QUOTA_SCHEMA = """
CREATE TABLE rag_global_graph_plan_calls (
    reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
""".strip()

RETIRED_GRAPH_RECOMMEND_QUOTA_SCHEMA = """
CREATE TABLE rag_global_graph_rec_calls (
    token_hash VARCHAR2(64) PRIMARY KEY,
    reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
""".strip()

RETIRED_GRAPH_EXTRA_TABLES = (
    "RAG_KB_GRAPH_EDITS",
    "RAG_GLOBAL_GRAPH_PLAN_CALLS",
    "RAG_GLOBAL_GRAPH_REC_CALLS",
)
# 構築の設定から廃止した項目。
RETIRED_CONFIG_FIELDS = (
    "publication",
    "map_relations",
    "relation_types",
    "relation_mappings",
    "normalize_entities",
)
# 型の説明と例。型の提案だけが使っていた。
RETIRED_TYPE_FIELDS = ("description", "examples")


def retire_graph_extras_sql() -> str:
    """廃止した表と行を消し、公開待ちの構築を終わらせる（冪等）。

    公開した Graph に残る手動の関係と、提案の関係（採用済みも含む）も消す。
    """
    names = ", ".join(f"'{name}'" for name in RETIRED_GRAPH_EXTRA_TABLES)
    return f"""
BEGIN
    UPDATE rag_kb_graph_builds SET state = 'CANCELLED', finished_at = SYSTIMESTAMP
    WHERE state = 'REVIEW';

    DELETE FROM rag_kb_graph_edges
    WHERE JSON_VALUE(edge_json, '$.origin') = 'manual'
       OR JSON_EXISTS(edge_json, '$.suggestion')
       OR JSON_EXISTS(edge_json, '$.review')
       OR JSON_EXISTS(edge_json, '$.pending_access');

    UPDATE rag_kb_graph_builds
    SET usage_json = JSON_TRANSFORM(usage_json,
            REMOVE '$.relation_mapping_calls', REMOVE '$.relation_mapping_status',
            REMOVE '$.relation_mapping_proposed', REMOVE '$.relation_mapping_digest',
            REMOVE '$.relation_mapping_pairs', REMOVE '$.relation_mapping_max_calls',
            REMOVE '$.relation_mapping_max_candidates')
    WHERE JSON_EXISTS(usage_json, '$.relation_mapping_max_calls');

    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ({names}) ORDER BY table_name
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
END;
/
""".strip()


def remove_retired_graph_config_fields(connection: Any) -> None:
    """保存済みの構築の設定から廃止した項目を除き、指紋を計算し直す。途中からやり直せる。"""
    from app.clients.oracle import (
        _execute,
        _fetch_all,
        _json_bind,
        _json_input_sizes,
        _json_loads,
    )
    from app.schemas.graph_config import GraphConfigData

    for row in _fetch_all(
        connection,
        "SELECT knowledge_base_id,revision,config_json FROM rag_kb_graph_configs FOR UPDATE",
        {},
    ):
        saved: Any = _json_loads(row["config_json"])
        config = saved["config"]
        kept = {key: value for key, value in config.items() if key not in RETIRED_CONFIG_FIELDS}
        # 「型を指定」と「厳密」は 1 つになった（#7184）。
        if kept.get("mode") in ("guided", "strict"):
            kept["mode"] = "typed"
        kept["entity_types"] = [
            {key: value for key, value in item.items() if key not in RETIRED_TYPE_FIELDS}
            for item in config.get("entity_types", ())
        ]
        if kept == config:
            continue
        data = GraphConfigData.model_validate({**saved, "config": kept})
        _execute(
            connection,
            """UPDATE rag_kb_graph_configs SET config_json=:payload,config_digest=:digest
            WHERE knowledge_base_id=:kb AND revision=:rev""",
            {
                "kb": row["knowledge_base_id"],
                "rev": row["revision"],
                "digest": data.config.digest,
                "payload": _json_bind(data.model_dump(mode="json")),
            },
            input_sizes=_json_input_sizes("payload"),
        )
    connection.commit()
