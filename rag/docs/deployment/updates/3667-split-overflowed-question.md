# 既存環境の更新手順（#3667 全文検索の語の上限を超えた質問を要求に分ける）

質問が全文検索の語の上限（`RAG_TEXT_SEARCH_MAX_TOKENS`）を超えたとき、チャットの経路で回答のモデルの呼び出しが 1 回増え、要求ごとの検索が動く。migration は無い。

1. `RAG_REQUEST_COVERAGE_MAX_CHUNKS` の既定を 4 から 8 に変えた。`backend/.env` に `4` の行があれば `8` にする（4 のままだと、5 つ以上の要求の後ろが検索されない）。
   `RAG_REQUEST_COVERAGE_DEADLINE_SECONDS` の既定も 10 から 60 に変えた。`10` の行があれば `60` にする（1 回の検索に数秒かかるので、10 のままだと後ろの要求が検索されない）。
2. backend と frontend を更新して再起動する。

止める場合は `RAG_REQUEST_COVERAGE_MAX_CHUNKS=0` にする（要求別の補完の全体が止まり、モデルも呼ばない）。
