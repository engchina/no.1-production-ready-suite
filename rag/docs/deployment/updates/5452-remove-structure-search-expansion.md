# 既存環境の更新手順（#5452 文書構造による検索拡張の削除）

回答の検索で文書構造索引の章節・表 / 図の見出しから根拠を足す「文書構造による検索拡張」（#2055。既定 OFF）を削除した。同じ章節の根拠は章節の拡張（`RAG_SECTION_EXPANSION_*`）が読む。

- **schema の変更は無い。** 文書構造索引の構築（`RAG_GRAPH_PROFILE`）と表（`rag_graph_entities`・`rag_graph_entity_chunks`）、ナレッジベースの「文書構造グラフ」はそのまま使う。
- **消えた設定**: `RAG_GRAPH_EXPANSION_ENABLED`・`RAG_GRAPH_EXPANSION_MAX_CHUNKS`。`backend/.env` に残っていても読まない（消してよい）。評価の上書き（`rag_overrides`）の `graph_expansion_enabled`・`graph_expansion_max_chunks` と、`ablate` の工程 `graph_expansion` も削除した（送ると検証エラー）。
