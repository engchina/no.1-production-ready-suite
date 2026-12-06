# 既存環境の更新手順（#1430 品質評価の job の上限を回答の回数に比例させる）

品質評価の job の全体の上限を、投入時の回答の回数（ケース × 往復）×
`RAG_ANSWER_TIMEOUT_SECONDS` にした（推論型のモデルでは 1 回の回答が数分かかり、固定の 3600 秒では 20 問程度の評価でも
打ち切られたため）。`RAG_EVALUATION_JOB_TIMEOUT_SECONDS` は「最小の上限」の意味になり（既定 3600 秒）、上限は 86400 秒を超えない。

1. backend を再起動する。`backend/.env` の `RAG_EVALUATION_JOB_TIMEOUT_SECONDS=3600`（`.env.example` から写した値）は
   そのままでよい（回答の回数から決めた上限のほうが長ければ、そちらを使う）。
2. 評価 CLI は、`--timeout` / `RAG_EVALUATION_TIMEOUT_SECONDS` を指定しなければ、job の上限（job の `time_limit_seconds`）に
   300 秒を足して待つ。自前の CI で待つ時間を固定している場合は、その CI の timeout と評価の問の数に合わせて見直す
   （待つ時間を超えると CLI が job を取り消す）。
