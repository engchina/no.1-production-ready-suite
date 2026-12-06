# 既存環境の更新手順（#4212 品質評価の結果をアップロードした Excel に足す）

検証を通った評価リクエストの Excel をアップロードの保存先に保存し、結果のダウンロードはそのファイルのケースの行の右に結果の列を足した形にした（元のシート・セル・書式は変えない）。

1. システムテーブルを更新する（migration `20261103_4212_evaluation_source_workbooks`。表 `rag_evaluation_source_workbooks`（索引 `rag_evaluation_source_workbooks_owner_idx`）を作り、`rag_evaluation_jobs` に列 `source_workbook_id`、FK（`ON DELETE SET NULL`）、索引 `rag_evaluation_jobs_source_workbook_idx` を足す。既存の行は変えない）。
2. backend を更新する（依存に `lxml` を足した）。保存先は `PLATFORM_UPLOAD_STORAGE_BACKEND` の設定のまま（prefix `evaluation-workbooks/`）。
3. 保存するファイルには質問・標準回答などの本文が入る。見られるのは投入した本人だけで、job が使うファイルは job と同じく残る（#3235）。評価に使わなかったファイルは、同じ本人の次の保存のときに 24 時間を過ぎたものから消す。
4. 更新の前に投入した job・API で Excel なしで投入した job の結果のファイルは、これまでの結果だけのファイルになる。
