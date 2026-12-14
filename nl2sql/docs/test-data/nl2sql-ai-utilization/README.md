---
title: "NL2SQL AI 活用 テストデータ"
version: 1.1.0
status: approved
owner: nl2sql
created: 2026-08-12
updated: 2026-12-11
---

# NL2SQL AI 活用 テストデータ

このディレクトリは [NL2SQL AI 活用 全機能テスト仕様](../../nl2sql-ai-utilization-test-plan.md) で参照する fixture 一式です。対象は SQL 生成・SELECT SQL を実行・SQL から質問を生成・実行履歴の 4 画面で、チャット（`/chat`）の API（会話・ジョブ・処理の経過）の fixture は持ちません（チャットはテスト仕様の対象外。確かめるテストは [sql-chat.md](../../sql-chat.md)「検証」）。

## ディレクトリ

| パス | 内容 |
| --- | --- |
| `api/` | POST request payload のサンプル |
| `mock-responses/` | Playwright / API mock 用 response JSON |
| `sql/` | textarea / file upload 用 SQL 入力ファイル |
| `questions/` | 自然言語質問、rewrite、edge case 入力 |
| `schema/` | profile / schema をまとめて確認する補助 fixture |
| `history/` | 履歴・feedback 検証用の補助 fixture |

[オントロジーを使う SQL 生成の合成 20 問](questions/ontology-generation-benchmark.json) は、専用の空の Oracle スキーマに `tables` の順で表・注釈（COMMENT）・行を作り、`cases` の質問・参照 SQL・期待行で照合する。行の列順は `columns` に従い、`ordered` が false の問題では重複を保って順序だけを無視する。

[同名の対象の粒度の 2 問](questions/distinct-granularity-cases.json)（#6426）は同じ形式で、番号の違う同名の未使用の分類を 1 件ずつ出す問題（期待 2 行）と、異なる名前だけを求める問題（期待 1 行）を、同じ合成データで分ける。

## 注意

- すべてダミー値です。実 OCI / Oracle secret は含みません。
- DML / 複文 SQL は「ブロックされること」を確認するための異常系データです。
- `mock-responses/` の JSON は `{ data, error_messages, warning_messages }` envelope 形式です。
- `api/` の JSON は request body としてそのまま利用できます。

