-- 公開表の作成後に管理者が一度だけ実行する。本文と型の説明は公開しない。
CREATE PROPERTY GRAPH rag_published_graph
  VERTEX TABLES (
    rag_kb_graph_nodes KEY (knowledge_base_id, build_id, node_id)
      LABEL rag_entity PROPERTIES (knowledge_base_id, build_id, node_id)
  )
  EDGE TABLES (
    rag_kb_graph_edges KEY (knowledge_base_id, build_id, edge_id)
      SOURCE KEY (knowledge_base_id, build_id, source_id)
        REFERENCES rag_kb_graph_nodes (knowledge_base_id, build_id, node_id)
      DESTINATION KEY (knowledge_base_id, build_id, target_id)
        REFERENCES rag_kb_graph_nodes (knowledge_base_id, build_id, node_id)
      LABEL rag_relation PROPERTIES (knowledge_base_id, build_id, edge_id)
  );
