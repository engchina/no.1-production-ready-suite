# 送り直した質問のフィードバックの集計と、使わない列の削除（#6058）

資料を選んで送り直した質問の回答を、元の質問の回答へ結び付ける。フィードバックの集計（「質問の解決率」「解決しなかった・再回答なし」「再回答後の解決率」）は、この結び付きで質問ごとの最新の評価と、送り直した質問の数を数える（#6053 の後は、送り直しが別の質問として数えられ、「再回答」の数に入らなかった）。

- **更新の手順（データを消す migration がある）**: migration `20261130_6058_drop_answer_review_state` は、`rag_answer_records` の列 `review_state`・`review_request` を消す（#6053 より前に作った再回答の版の状態と、再回答に使った検索の要求。新しい回答では書かれない）。回答の記録そのもの・評価・質問ごとの結び付き（`review_root_id`・`review_version`）は残る。
  1. 再配備（`suite-update.sh`）は、データを消す未適用の migration があると system schema の作成・更新を止める（配備の確認は `rag schema NG`）。承認するまで DB の状態は `setup_required` で、画面は「システムテーブルの作成・更新が必要です」の案内になり、システム設定のページ以外は開けない（API は動く。消す列は読まれない）。再配備に続けて手順 3 まで行う。
  2. 以前の版の内容が要るなら、適用前に 2 つの列を書き出す（配備先によっては ADB の自動バックアップの保持が短く、後から戻せない）。例: `SELECT trace_id, JSON_SERIALIZE(review_state RETURNING CLOB), JSON_SERIALIZE(review_request RETURNING CLOB) FROM rag_answer_records WHERE review_state IS NOT NULL OR review_request IS NOT NULL`。
  3. `rag/backend` で `.venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive` を実行する（画面は「システム設定 › データベース › RAG システムテーブル」の「作成・更新」で、データを消す migration を承認する）。索引 `RAG_ANSWER_RECORDS_REVIEW_ROOT_IDX` も同じ操作で作られる。
  4. `sudo -n ./platform/deploy/suite-restart.sh --no-build` で再起動と確認を行う（`rag schema OK`）。
- **結び付け**: 画面は、資料を選んだ元の回答の `trace_id` を送る（チャットは `file_scope.source_trace_id`、RAG 検索は `resend_of_trace_id`）。回答の記録の保存のときに、同じ持ち主の元の回答へ `review_root_id`（最初の回答）と `review_version`（元の版 + 1）を付ける。元の回答が無い・ほかの利用者の回答なら付けない（検索と回答には影響しない）。
- **集計**: 「送り直した質問」は、その質問（最初の回答）へ結び付いた回答の記録が 1 つでもあるもの。#6053 より前の再回答も同じ列に結び付いているので、同じ数え方で入る。#6053 の配備からこの更新までの間の送り直しは結び付きが無く、別の質問として数えたまま（さかのぼって直さない）。
- **API の変更**: `ChatMessageRequest.file_scope.source_trace_id`、`SearchRequest.resend_of_trace_id`（どちらも省略できる）。フィードバックの集計の応答の形は変えていない。
