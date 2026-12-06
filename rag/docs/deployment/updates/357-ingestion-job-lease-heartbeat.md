# 既存環境の更新手順（#357 取込 job の lease と heartbeat）

取込 job（`rag_ingestion_jobs`）に lease の列（`lease_owner` / `heartbeat_at`）を追加し、実行中かどうかを
「開始からの経過時間」ではなく worker の heartbeat で判定するようにした。長い job が実行中に再キューされる
（worker が 1 つなら後ろの job が流れない・2 つ以上なら二重実行になる）ことと、worker の停止で job が
`RUNNING` のまま残ることを防ぐ。

1. システムテーブルを更新する（migration `20260928_004_ingestion_jobs_lease`。列と index
   `rag_ingestion_jobs_lease_idx` を追加するだけで、既存の行は変えない）。更新するまで取込 worker は
   「システムテーブルの作成・更新が必要」のログを出して待つ。
2. 取込 worker を再起動する（Compute の stack では `init_script.sh` の再実行が unit を書き直して restart する）。
   更新前から `RUNNING` の行は `heartbeat_at` が無いため、従来どおり `RAG_INGESTION_QUEUE_STALE_RUNNING_SECONDS`
   （開始から 300 秒）で回復する。
3. `backend/.env` で `RAG_INGESTION_QUEUE_HEARTBEAT_INTERVAL_SECONDS` / `RAG_INGESTION_QUEUE_LEASE_TTL_SECONDS` を
   変える場合は、TTL を間隔の 3 倍以上にする（満たさないと起動時にエラーになる）。
