# 既存環境の更新手順（#3235 実行の記録の既定の保存期間を無期限にする）

回答の記録（`rag_answer_records`）・チャット・RAG 検索・Wiki 検索の実行履歴（`rag_run_history`）・品質評価の job（`rag_evaluation_jobs`）は、既定で無期限に保存し、自動では削除しない。

- **環境変数**: `RAG_ANSWER_RECORD_RETENTION_DAYS` の既定は `0`（無期限）。明示した正の値がある環境はその値で期限切れを削除するため、無期限にするときは `0` にする。画面には保存期間の編集を出さない。
- **品質評価の job**: 終わった job を 7 日で消す処理をやめた（設定は無い）。ケースごとの結果（`rag_evaluation_job_case_results`。#4208）は job と一緒に残る。
- **データベース**: DDL・データの移行は要らない。以前に削除した記録は戻らない。
- **手順**: コードを更新して backend を再起動する（`sudo platform/deploy/suite-update.sh`）。
