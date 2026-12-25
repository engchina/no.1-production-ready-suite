# 既存環境の更新手順（#7195 Wiki 検索の質問を本文で送る）

長い日本語の質問で Wiki 検索が URL の長さの上限（Nginx の 414）に当たらないよう、質問を要求の本文で送るようにした。

- **migration・設定**: 無い。Nginx の設定も変えない。
- **API**: `GET …/search` と `GET …/search/stream`（`/api/wiki-search/profiles/{id}` と `/api/knowledge-bases/{id}/wiki/explore` の下）を、`POST` に変えた。本文は `question`・`document_ids`・`offset`・`limit`。前の `GET` は無くした。
- **変わらないもの**: 検索の結果、権限、実行履歴、MCP の Wiki 検索。

## 更新

[共通の更新手順](../../deployment.md) に従って、backend と frontend を同時に更新する。片方だけ更新すると、Wiki 検索が失敗する。

## 確認

Wiki 検索に 2,000 字以上の日本語の質問を入れて「検索」を押すと、結果が出る。

## 戻し方

旧版の backend と frontend に同時に戻す。保存したデータは変わらない。
