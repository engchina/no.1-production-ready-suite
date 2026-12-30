# 既存環境の更新手順（#7429 NL2SQL の SQL の生成を Select AI だけにする）

**この版の更新は、SQL 生成評価のうち、Select AI 以外の方式の結果を消す。消した結果は戻せない。** 管理者が承認して更新するまで、NL2SQL の画面は設定のページを除いて止まる（「システムテーブルの作成・更新が必要です」と出る）。RAG と Agent に migration は無く、画面は止まらない。

## 消えるもの

- SQL 生成評価の、Select AI 以外の方式の結果。Select AI を使わなかった評価は、評価ごと消える。混ぜて測った評価は Select AI の分だけが残り、件数を数え直す。
- 「SQL 生成」の「実行エンジン」と「参考履歴」、業務プロファイルの「既定の生成方式」。
- MCP の `nl2sql_query` の方式と `model_id` の引数、結果の `generation_diagnostics` と `model_notice`（`schema_version` は 7 になる）。

## 残るもの

- 実行履歴・フィードバック・管理者レビュー・業務プロファイル。前にほかの方式で作った SQL も、実行履歴で開ける。
- DB 管理チャット・SQL の解析・回答前の確認など、OCI Enterprise AI を使う機能。

## 手で消せるもの

「参考履歴」の索引を作った環境には、質問と SQL の写しを持つ表 `NL2SQL_FEEDBACK_VECTORS` が残る（名前は前の `NL2SQL_FEEDBACK_VECTOR_TABLE` の値）。新しい版は読まず、フィードバックを消しても一緒には消えない。要らなければ、更新が済んで前の版へ戻さないと決めた後に消す。

```sql
DROP TABLE NL2SQL_FEEDBACK_VECTORS PURGE;
```

## 更新の前に

1. 残したい評価の結果を、「SQL 生成評価」からダウンロードする。
2. 実行中の SQL 生成と評価が終わるのを待つ。
3. すべての業務プロファイルで「LLM Model」が選ばれ、Select AI の Credential が使えることを確かめる。SQL はこのモデルで作る。
4. Autonomous AI Database の自動バックアップが有効で、保持期間の中にあることを確かめる（[共通の注意](../../deployment.md) の「データを削除する migration」）。

## 更新

[共通の更新手順](../../deployment.md) に従い、3 製品を一緒に更新する（`suite-update.sh`）。NL2SQL で system_admin が「運用設定 › システムテーブル」の「作成・更新」を押し、確認ダイアログで「削除して更新」を押す（コマンドなら `initialize --allow-destructive`）。当たるのは `034_evaluation_select_ai_only.sql` で、途中で止まったらもう一度実行してよい。

`nl2sql/backend/.env` に次の変数があれば消す（読まれなくなる）: `NL2SQL_SELECT_AI_ENABLED`・`NL2SQL_SELECT_AI_AGENT_ENABLED`・`NL2SQL_ENTERPRISE_AI_DIRECT_ENABLED`・`NL2SQL_FEEDBACK_VECTOR_TABLE`・`NL2SQL_FEEDBACK_VECTOR_INDEX`。

## 確認

1. 「SQL 生成」で質問し、SQL と結果が返る。「実行エンジン」の選択は無い。
2. 「チャット」で、データの質問に SQL を使って答える。
3. 「SQL 生成評価」で、前の評価の Select AI の結果が開ける。

## 戻し方

**migration を実行する前**なら、3 製品を同時に前の版へ戻せる。データは変わっていない。

**migration を実行した後**は、プログラムだけを前の版へ戻せない（前の版は、消した列を読む）。不具合は新しい版の修正で直す。消した評価の結果が要るときは、[共通の注意](../../deployment.md) に従い、バックアップから作った別のデータベースから `NL2SQL_EVALUATION_JOBS` と `NL2SQL_EVALUATION_RESULTS` を取り出す。
