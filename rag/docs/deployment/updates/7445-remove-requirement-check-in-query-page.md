# 既存環境の更新手順（#7445 「SQL 生成」の「回答前の確認」を消す）

NL2SQL の「SQL 生成」の画面から「回答前の確認」を消した。migration は無く、画面は止まらない。

## 消えるもの

- 「回答前の確認」のボタンと確認のカード。
- API の `/api/nl2sql/query-sessions*` と `/api/nl2sql/ontology/profile-recommendations*`。
- `.env` の `NL2SQL_ONTOLOGY_PROFILE_CONFIRMATION_REQUIRED` と `NL2SQL_ONTOLOGY_CONFIRMATION_TTL_SECONDS`。

## 残るもの

- チャットと MCP の、SQL を作る前の確認。
- 業務プロファイルの「回答前の確認」の設定（曖昧な質問の扱い・上限）。
- 保存済みの確認の記録。新しい版は画面から使わない。

## 更新

1. `nl2sql/backend/.env` に上の 2 つの変数があれば消す（残しても動くが、`python -m app.cli.config_audit` が知らない変数として失敗する）。
2. [共通の更新手順](../../deployment.md) に従って更新する（`suite-update.sh`）。

## 確認

- 「SQL 生成」に「回答前の確認」が無く、「SQL を生成して実行」で結果が出る。
- チャットであいまいな質問をすると、今までどおり確認事項が出る。

## 戻し方

前の版へそのまま戻せる。
