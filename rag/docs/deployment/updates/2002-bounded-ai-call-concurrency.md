# 既存環境の更新手順（#2002 取込の AI の呼び出しの上限つきの並行と、エラーの種類ごとの扱い）

取込の図・表の説明（Vision）・ナビゲーション要約・Embedding を、上限つきの並行（既定 Vision 4・要約 4・Embedding 2）で
呼ぶようにした。429 は同じ段の呼び出し全体で待って並行の数を減らし、権限・モデルの設定の誤り・割り当ての使い切りは
再試行せずに取込を止める（設定の説明は「設定」の `RAG_VISION_CONCURRENCY` の項）。表の変更（migration）は無い。

1. backend・取込 worker を再起動する（`sudo systemctl restart production-ready-rag-backend production-ready-rag-ingestion-worker`）。
2. 並行の数を変えるときは `rag/backend/.env` の `RAG_VISION_CONCURRENCY`（1〜16）・`RAG_NAVIGATION_SUMMARY_CONCURRENCY`
   （1〜16）・`RAG_EMBEDDING_CONCURRENCY`（1〜8）を書く。OCI Enterprise AI・OCI Generative AI の流量の制限が低い
   tenancy で 429 が続くときは下げる（上げても、429 を受けると自動で減らす）。
3. 失敗した図を残さずに取込を失敗にしたいときは `RAG_AI_CALL_FAIL_JOB_ON_ITEM_ERROR=true` を書く。
4. PDF を段ごとに解析する文書は、段の解析が終わるとその段の図・表の Vision を始め、次の段の解析と並べる（流水線）。
   段ごとの Vision の応答は段の artifact（`<RAG_EXTRACTION_ARTIFACT_PREFIX>/<文書>/vision/<段>.json`）に残り、再実行で
   済んだ段の図を呼び直さない（この更新の前に途中まで読んだ図は残っていないため、更新の後の最初の再実行では読み直す）。
5. Vision の同時の数は、文書解析の画面の「解析後の処理」からも変えられる（`RAG_VISION_CONCURRENCY` を `backend/.env` に書く）。
