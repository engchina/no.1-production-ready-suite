# 既存環境の更新手順（#5831 Wiki の検索の起点を通常検索と同じ下限・rerank・件数で決める）

Wiki の検索は、案内のベクトル検索の候補を通常検索と同じ設定で絞る: 候補数は `RAG_RETRIEVAL_QUERY_LIMIT`、コサイン類似度の下限は `RAG_MIN_SIMILARITY`、原文の rerank の関連度の下限は `RAG_RERANK_MIN_RELEVANCE_SCORE`（引き下げは `RAG_RERANK_MIN_RELEVANCE_FALLBACK_RATIO`）、起点数は要求の `top_k`（省略時 `RAG_SEARCH_TOP_K_DEFAULT`）。

- **設定**: `RAG_WIKI_CANDIDATES`・`RAG_WIKI_SELECTED_UNITS` は使わない（`backend/.env` に残っていても読み捨てる。消してよい）。`RAG_WIKI_LINK_DEPTH`・`RAG_WIKI_LINK_MAX_UNITS`・`RAG_WIKI_QUERY_TIMEOUT_SECONDS` は今までどおり。
- **migration・DDL**: 変更なし。案内の作り直しも要らない。
- **挙動**: Wiki の経路で rerank の呼び出しが回答ごとに 1 回増える（全体設定で rerank を無効にしていれば呼ばない）。起点の数の上限は 32 から起点数（既定 50）に変わる。
