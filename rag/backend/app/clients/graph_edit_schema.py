"""Graph の抽出結果と修正履歴は別に保持する。"""

GRAPH_EDIT_SCHEMA = """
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
