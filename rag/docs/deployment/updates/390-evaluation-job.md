# 既存環境の更新手順（#390 品質評価の job）

品質評価（評価・比較）を job にした。画面と評価 CLI（nightly を含む）は job の API を使う。

1. システムテーブルを更新する（migration `20260928_005_evaluation_jobs`。表 `rag_evaluation_jobs` と index
   `rag_evaluation_jobs_status_idx`・`rag_evaluation_jobs_owner_created_idx` を無ければ作るだけで、既存の表は変えない）。
   更新するまで、評価の実行は表が無いためエラーになる（同期の `/api/evaluation/run`・`/compare` は引き続き使える）。
2. backend を再起動する。job 全体の上限の最小値を変える場合は `backend/.env` の `RAG_EVALUATION_JOB_TIMEOUT_SECONDS` を設定する
   （#1430 で、job の上限は回答の回数に比例し、この値を最小値にする）。
3. 評価 CLI を自前の CI から呼んでいる場合は、待つ時間（`--timeout` / `RAG_EVALUATION_TIMEOUT_SECONDS`。未指定なら job の
   上限 + 300 秒。#1430）が
   その CI の job の timeout に収まるようにする。以前の同期 API の URL を指定していても、CLI が job の API に読み替える。
