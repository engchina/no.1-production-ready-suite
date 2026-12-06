# 既存環境の更新手順（#1890 実行履歴）

「AI 活用」に「実行履歴」（チャット・RAG 検索の実行の一覧と詳細）を足した。実行ごとに表 `rag_run_history` に 1 行を
残す（保存期間は回答の記録と同じ `RAG_ANSWER_RECORD_RETENTION_DAYS`）。

1. システムテーブルを更新する（migration `20261015_002_run_history`。表 `rag_run_history` と索引を無ければ作る。データを
   削除しないので承認は要らない）。更新するまで実行は記録されない（チャット・RAG 検索は続ける。backend のログに
   `run history record failed`）。画面の一覧は表が無くて失敗する。
2. backend を再起動する。更新より前の実行は一覧に出ない（遡って作らない）。
3. 新しいメニュー権限 `menu.history`（実行履歴）は既存のロールに付かない。SYSTEM_ADMIN 以外の利用者に見せるときは、
   「セキュリティ設定 > 権限管理」で付ける（見えるのは自分の実行だけ。全員の実行を見られるのは SYSTEM_ADMIN だけ）。
