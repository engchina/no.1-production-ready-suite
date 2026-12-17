"""アプリケーション全体の設定と受付履歴。KB を削除しても当日分の消費は戻さない。"""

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
