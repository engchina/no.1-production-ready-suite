# 既存環境の更新手順（#2003 取込 job を進捗の停滞で止め、全体の上限を 24 時間にする）

図・表の多い文書の取込が、job の全体の timeout（既定 1200 秒）で Vision の段の途中に止まっていた
（「ingestion job subprocess timed out after 1200s」）。取込の worker は job の進捗（#1999 の `progress_json`）を読み、
進捗を出す段の途中で `RAG_INGESTION_JOB_STALL_TIMEOUT_SECONDS`（既定 7200 秒）進まないときだけ子を止める。
全体の上限 `RAG_INGESTION_JOB_SUBPROCESS_TIMEOUT_SECONDS` の既定は 86400 秒（1 文書 1,000 図を見込む。設定の上限は 604800 秒）。

1. #1999 のシステムテーブルの更新（`progress_json` の列）が済んでいることを確かめる（停滞の判定はこの列を読む）。
2. Compute の `rag/backend/.env` に `RAG_INGESTION_JOB_SUBPROCESS_TIMEOUT_SECONDS`（旧既定の 1200 など）を書いていれば消すか、
   `86400` に書き換える（書いた値が優先され、旧い短い上限のまま止まる）。既定のままなら書かなくてよい。
3. 停滞の時間を変えるなら `RAG_INGESTION_JOB_STALL_TIMEOUT_SECONDS` を書く。解析サービス・Document Understanding・
   Vision の LLM の timeout（再試行を含む）より短い値は起動時の検証で止まる（エラーに直す設定の名前が出る）。
4. backend と取込 worker を再起動する（`sudo systemctl restart production-ready-rag-backend production-ready-rag-ingestion-worker`）。実行中の job は worker の停止で
   `QUEUED` に戻り、再起動の後に新しい止め方で最初から実行する。前に 1200 秒で失敗した文書は、文書の詳細から再実行する。
