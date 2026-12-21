"""Graph の試行の表（#6998 で廃止）。過去の migration だけが使う。

適用済みの記録と checksum が合わなくなるため、SQL は変えない。
"""

GRAPH_TRIAL_SCHEMA = """
CREATE TABLE rag_kb_graph_trials (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    actor_uuid VARCHAR2(64) NOT NULL,
    request_key VARCHAR2(128) NOT NULL,
    operation VARCHAR2(16) NOT NULL,
    usage_json JSON NOT NULL,
    state VARCHAR2(16) NOT NULL,
    graph_name VARCHAR2(128),
    lease_token VARCHAR2(64),
    lease_until TIMESTAMP WITH TIME ZONE,
    started_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    finished_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT pk_rag_kb_graph_trial PRIMARY KEY (knowledge_base_id, build_id),
    CONSTRAINT uq_rag_kb_graph_trial_request UNIQUE (knowledge_base_id, request_key),
    CONSTRAINT uq_rag_kb_graph_trial_name UNIQUE (graph_name),
    CONSTRAINT fk_rag_kb_graph_trial_kb FOREIGN KEY (knowledge_base_id)
        REFERENCES rag_knowledge_bases (knowledge_base_id) ON DELETE CASCADE,
    CONSTRAINT ck_rag_kb_graph_trial_operation CHECK (operation IN ('suggestions','previews')),
    CONSTRAINT ck_rag_kb_graph_trial_state CHECK (
        (state='RUNNING' AND finished_at IS NULL
            AND lease_until IS NOT NULL AND lease_token IS NOT NULL)
        OR (state IN ('DONE','FAILED') AND finished_at IS NOT NULL
            AND lease_until IS NULL AND lease_token IS NULL))
);

CREATE UNIQUE INDEX ux_rag_kb_graph_trial_active ON rag_kb_graph_trials (
    CASE WHEN state='RUNNING' THEN knowledge_base_id END
);

CREATE TABLE rag_kb_graph_trial_events (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    event_no NUMBER(18) NOT NULL,
    actor_uuid VARCHAR2(64) NOT NULL,
    step_code VARCHAR2(128) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_rag_kb_graph_trial_events PRIMARY KEY (knowledge_base_id, build_id, event_no),
    CONSTRAINT fk_rag_kb_graph_trial_events FOREIGN KEY (knowledge_base_id, build_id)
        REFERENCES rag_kb_graph_trials (knowledge_base_id, build_id) ON DELETE CASCADE
);
"""
