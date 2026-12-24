# 既存環境の更新手順（#7128 効かない追加検索の設定 3 つの削除）

削除した設定（`backend/.env` に残っていても読まない。起動は止まらない）:
`RAG_REQUEST_COVERAGE_MAX_QUERIES`・`RAG_REQUEST_COVERAGE_MAX_SUBQUESTIONS`・`RAG_REQUEST_COVERAGE_CHUNKS_PER_SUBQUESTION`。
どれも検索の処理は読んでいなかったので、検索・回答の動きは変わらない。migration は無い。

1. `backend/.env` に上の 3 つの行があれば消す。
2. backend を再起動する。

診断の設定の fingerprint は項目が減るので、同じ設定でも更新の前後で値が変わる。
