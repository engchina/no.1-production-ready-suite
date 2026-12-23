"""アプリケーション全体の Graph の構築の設定。"""

GRAPH_LIMIT_SCHEMA = """
CREATE TABLE rag_global_graph_policy (
    policy_id NUMBER(1) NOT NULL,
    revision NUMBER(18) NOT NULL,
    policy_json JSON NOT NULL,
    updated_by VARCHAR2(64) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_rag_global_graph_policy PRIMARY KEY (policy_id),
    CONSTRAINT ck_rag_global_graph_policy CHECK (policy_id=1 AND revision>0)
);
""".strip()

# 当日の回数と文字数を数えた表（#7043 で廃止）。過去の migration だけが使う。
RETIRED_GRAPH_RESERVATION_SCHEMA = """
CREATE TABLE rag_global_graph_reservations (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    operation VARCHAR2(16) NOT NULL,
    revision NUMBER(18) NOT NULL,
    document_count NUMBER(18) NOT NULL,
    input_characters NUMBER(18) NOT NULL,
    reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    released_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT pk_rag_global_graph_reservations PRIMARY KEY (knowledge_base_id,build_id),
    CONSTRAINT ck_rag_global_graph_reservations CHECK
        (operation IN ('build','suggestions','previews') AND input_characters>0
         AND document_count>0)
);

CREATE INDEX ix_rag_global_graph_reservations_time ON rag_global_graph_reservations (reserved_at);
""".strip()


def removed_graph_cost_settings_sql() -> str:
    """費用の許可と上限額を設定から消し、履歴の検索方法の auto を keyword にする（#7004）。

    費用の設定で構築を止めていた環境は、抽出モデルも空にして、更新の後も止めたままにする。
    """
    return """
BEGIN
UPDATE rag_global_graph_policy
SET policy_json = CASE
        WHEN JSON_VALUE(policy_json, '$.allow_unknown_cost') = 'true'
             AND JSON_VALUE(policy_json, '$.hard_cost_limit_usd') IS NULL
        THEN JSON_TRANSFORM(policy_json,
             REMOVE '$.allow_unknown_cost', REMOVE '$.hard_cost_limit_usd')
        ELSE JSON_TRANSFORM(policy_json,
             REMOVE '$.allow_unknown_cost', REMOVE '$.hard_cost_limit_usd',
             SET '$.generation_model' = '""' FORMAT JSON)
    END,
    revision = revision + 1,
    updated_at = SYSTIMESTAMP
WHERE JSON_EXISTS(policy_json, '$.allow_unknown_cost');

UPDATE rag_run_history
SET stages_json = JSON_TRANSFORM(stages_json,
        SET '$.conditions.requested_strategy' = 'keyword')
WHERE surface = 'graph'
  AND JSON_VALUE(stages_json, '$.conditions.requested_strategy') = 'auto';
END;
/
""".strip()


def removed_graph_limits_sql() -> str:
    """1 日の回数と、1 回・1 日の文字数の上限を設定から消し、予約の表を削除する（#7043）。"""
    return """
DECLARE
    v_count NUMBER;
BEGIN
    UPDATE rag_global_graph_policy
    SET policy_json = JSON_TRANSFORM(policy_json, REMOVE '$.max_daily_runs',
            REMOVE '$.max_characters', REMOVE '$.max_daily_characters'),
        revision = revision + 1,
        updated_at = SYSTIMESTAMP
    WHERE JSON_EXISTS(policy_json, '$.max_daily_runs')
       OR JSON_EXISTS(policy_json, '$.max_characters')
       OR JSON_EXISTS(policy_json, '$.max_daily_characters');

    SELECT COUNT(*) INTO v_count FROM user_tables
    WHERE table_name = 'RAG_GLOBAL_GRAPH_RESERVATIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DROP TABLE rag_global_graph_reservations CASCADE CONSTRAINTS PURGE';
    END IF;
END;
/
""".strip()
