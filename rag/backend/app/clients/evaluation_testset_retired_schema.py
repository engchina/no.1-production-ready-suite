"""廃止した品質評価のテストセットの保存先（#7476）。"""

# 表の定義は、過去の migration だけが使う。
RETIRED_EVALUATION_TESTSET_SCHEMA = """CREATE TABLE rag_evaluation_testsets (
    draft_id VARCHAR2(64) PRIMARY KEY,
    tenant_id_hash VARCHAR2(64),
    user_id_hash VARCHAR2(64) NOT NULL,
    name VARCHAR2(200 CHAR) NOT NULL,
    revision NUMBER(10) NOT NULL,
    item_count NUMBER(10) NOT NULL,
    confirmed_count NUMBER(10) NOT NULL,
    draft_json JSON NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
CREATE INDEX rag_evaluation_testsets_owner_idx
    ON rag_evaluation_testsets (tenant_id_hash, user_id_hash, updated_at DESC)"""
