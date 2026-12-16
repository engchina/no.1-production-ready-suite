"""KB 単位の Graph 構築と公開の保存契約（D-6494）。"""

# KB の主キーはテナントをまたいで一意。テナントは親の KB だけから取得し、
# 子の参照には必ず KB を含める。文書の所属の変更と構築の寿命は切り離す。
GRAPH_BUILD_SCHEMA = """
CREATE TABLE rag_kb_graph_configs (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    revision NUMBER(18) NOT NULL,
    config_digest CHAR(64) NOT NULL,
    config_json JSON NOT NULL,
    actor_uuid VARCHAR2(64) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_rag_kb_graph_configs PRIMARY KEY (knowledge_base_id, revision),
    CONSTRAINT fk_rag_kb_graph_config_kb FOREIGN KEY (knowledge_base_id)
        REFERENCES rag_knowledge_bases (knowledge_base_id) ON DELETE CASCADE,
    CONSTRAINT ck_rag_kb_graph_revision CHECK (revision > 0)
);

CREATE TABLE rag_kb_graph_builds (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    request_key VARCHAR2(128) NOT NULL,
    config_revision NUMBER(18) NOT NULL,
    manifest_digest CHAR(64) NOT NULL,
    expected_generation NUMBER(18) NOT NULL,
    actor_uuid VARCHAR2(64) NOT NULL,
    state VARCHAR2(24) DEFAULT 'QUEUED' NOT NULL,
    lease_token VARCHAR2(64),
    lease_until TIMESTAMP WITH TIME ZONE,
    attempt NUMBER(10) DEFAULT 0 NOT NULL,
    reserved_amount NUMBER(24,10),
    actual_amount NUMBER(24,10),
    currency CHAR(3),
    usage_json JSON,
    graph_name VARCHAR2(128),
    error_code VARCHAR2(128),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    started_at TIMESTAMP WITH TIME ZONE,
    finished_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT pk_rag_kb_graph_builds PRIMARY KEY (knowledge_base_id, build_id),
    CONSTRAINT uq_rag_kb_graph_request UNIQUE (knowledge_base_id, request_key),
    CONSTRAINT uq_rag_kb_graph_state UNIQUE (knowledge_base_id, build_id, state),
    CONSTRAINT uq_rag_kb_graph_name UNIQUE (graph_name),
    CONSTRAINT fk_rag_kb_graph_build_config FOREIGN KEY (knowledge_base_id, config_revision)
        REFERENCES rag_kb_graph_configs (knowledge_base_id, revision),
    CONSTRAINT ck_rag_kb_graph_build_state CHECK (state IN
        ('QUEUED','RUNNING','CANCELLING','REVIEW','PUBLISHED','FAILED','CANCELLED','STALE')),
    CONSTRAINT ck_rag_kb_graph_build_counts CHECK (attempt >= 0 AND expected_generation >= 0),
    CONSTRAINT ck_rag_kb_graph_build_lease CHECK (
        (state IN ('RUNNING','CANCELLING') AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
        OR (state NOT IN ('RUNNING','CANCELLING') AND lease_token IS NULL AND lease_until IS NULL)),
    CONSTRAINT ck_rag_kb_graph_build_cost CHECK (
        (reserved_amount IS NULL OR reserved_amount >= 0)
        AND (actual_amount IS NULL OR actual_amount >= 0)
        AND (currency IS NOT NULL OR (reserved_amount IS NULL AND actual_amount IS NULL))),
    CONSTRAINT ck_rag_kb_graph_build_end CHECK (
        (state IN ('PUBLISHED','FAILED','CANCELLED','STALE') AND finished_at IS NOT NULL)
        OR (state NOT IN ('PUBLISHED','FAILED','CANCELLED','STALE') AND finished_at IS NULL))
);

CREATE UNIQUE INDEX ux_rag_kb_graph_active_build ON rag_kb_graph_builds (
    CASE WHEN state IN ('QUEUED','RUNNING','CANCELLING','REVIEW') THEN knowledge_base_id END
);

CREATE INDEX ix_rag_kb_graph_build_history
    ON rag_kb_graph_builds (knowledge_base_id, created_at DESC, build_id);
CREATE INDEX ix_rag_kb_graph_build_lease
    ON rag_kb_graph_builds (state, lease_until, created_at);
CREATE INDEX ix_rag_kb_graph_build_config
    ON rag_kb_graph_builds (knowledge_base_id, config_revision);

CREATE TABLE rag_kb_graph_heads (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    generation NUMBER(18) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    published_state VARCHAR2(24) DEFAULT 'PUBLISHED' NOT NULL,
    published_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    publisher_uuid VARCHAR2(64) NOT NULL,
    CONSTRAINT pk_rag_kb_graph_heads PRIMARY KEY (knowledge_base_id),
    CONSTRAINT ck_rag_kb_graph_generation CHECK (generation > 0),
    CONSTRAINT ck_rag_kb_graph_head_state CHECK (published_state = 'PUBLISHED'),
    CONSTRAINT fk_rag_kb_graph_published FOREIGN KEY (knowledge_base_id, build_id, published_state)
        REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id, state)
);

CREATE INDEX ix_rag_kb_graph_head_build
    ON rag_kb_graph_heads (knowledge_base_id, build_id, published_state);

CREATE TABLE rag_kb_graph_build_events (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    event_no NUMBER(18) NOT NULL,
    actor_uuid VARCHAR2(64) NOT NULL,
    step_code VARCHAR2(64) NOT NULL,
    completed_count NUMBER(18) DEFAULT 0 NOT NULL,
    total_count NUMBER(18),
    error_code VARCHAR2(128),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_rag_kb_graph_build_events PRIMARY KEY (knowledge_base_id, build_id, event_no),
    CONSTRAINT fk_rag_kb_graph_event_build FOREIGN KEY (knowledge_base_id, build_id)
        REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id) ON DELETE CASCADE,
    CONSTRAINT ck_rag_kb_graph_event_counts CHECK (event_no > 0 AND completed_count >= 0
        AND (total_count IS NULL OR completed_count <= total_count))
);
""".strip()
