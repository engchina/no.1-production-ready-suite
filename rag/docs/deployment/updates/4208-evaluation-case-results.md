# 既存環境の更新手順（#4208 品質評価のケースごとの結果の保存）

ケースが終わるたびに結果を 1 行保存し、最後の保存の失敗・致命的な失敗・取り消し・プロセスの停止でも、終わったケースの結果を API（`partial_result`）と Excel で読めるようにした。

1. システムテーブルを更新する（migration `20261103_4208_evaluation_job_case_results`。表 `rag_evaluation_job_case_results` を無ければ作るだけで、既存の表とデータは変えない）。
2. backend を再起動する。表が無い間は、ケースの保存がログの警告（`evaluation_job_case_result_save_failed`）になるだけで評価は動く（途中までの結果は出ない）。
3. 更新の前に失敗した job の結果は保存されていないので、取り戻せない。
