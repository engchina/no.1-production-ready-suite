"""公開時に型と原文を確認した項目だけを構築ごとに保存する。"""

GRAPH_PUBLICATION_SCHEMA = """
CREATE TABLE rag_kb_graph_nodes (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    node_id NUMBER NOT NULL,
    node_json JSON NOT NULL,
    CONSTRAINT pk_rag_kb_graph_nodes PRIMARY KEY (knowledge_base_id, build_id, node_id),
    CONSTRAINT fk_rag_kb_graph_nodes_build FOREIGN KEY (knowledge_base_id, build_id)
        REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id) ON DELETE CASCADE
);

CREATE TABLE rag_kb_graph_edges (
    knowledge_base_id VARCHAR2(64) NOT NULL,
    build_id VARCHAR2(64) NOT NULL,
    edge_id NUMBER NOT NULL,
    source_id NUMBER NOT NULL,
    target_id NUMBER NOT NULL,
    edge_json JSON NOT NULL,
    CONSTRAINT pk_rag_kb_graph_edges PRIMARY KEY (knowledge_base_id, build_id, edge_id),
    CONSTRAINT fk_rag_kb_graph_edge_source FOREIGN KEY (knowledge_base_id, build_id, source_id)
        REFERENCES rag_kb_graph_nodes (knowledge_base_id, build_id, node_id) ON DELETE CASCADE,
    CONSTRAINT fk_rag_kb_graph_edge_target FOREIGN KEY (knowledge_base_id, build_id, target_id)
        REFERENCES rag_kb_graph_nodes (knowledge_base_id, build_id, node_id) ON DELETE CASCADE
);
CREATE INDEX ix_rag_kb_graph_edge_source
    ON rag_kb_graph_edges (knowledge_base_id, build_id, source_id);
CREATE INDEX ix_rag_kb_graph_edge_target
    ON rag_kb_graph_edges (knowledge_base_id, build_id, target_id);
""".strip()
