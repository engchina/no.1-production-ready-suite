---
title: "NL2SQL システム設定 テストデータ"
version: 1.1.0
status: approved
owner: nl2sql
created: 2026-08-12
updated: 2026-12-07
---

# NL2SQL システム設定 テストデータ

このディレクトリは [NL2SQL システム設定 全機能テスト仕様](../../nl2sql-system-settings-test-plan.md) で参照する fixture 一式です。対象は「システム設定」の 5 画面（OCI 認証・アップロード保存先・モデル・データベース・外観と証明書）と「運用設定」のシステムテーブルで、軌跡の記録・チャットの添付・回答の注意書き・Select AI Credential・API キーの fixture は持ちません（テスト仕様の対象外）。

この directory は repo の直下の `.gitleaksignore` が path で指す（ダミーの鍵の誤検知の除外）ので、名前と場所を変えません。

## ディレクトリ

| パス | 内容 |
| --- | --- |
| `api/` | PATCH / POST リクエスト payload のサンプル |
| `mock-responses/` | Playwright / API mock 用の response JSON |
| `oci/` | OCI config / 秘密鍵アップロード用ファイル |
| `upload-storage/` | 保存先設定の異常系データ |
| `model/` | モデル設定の正常 / 異常 payload |
| `database/` | wallet ZIP、tnsnames、DB 設定関連ファイル |
| `system-tables/` | システムテーブル説明用 SQL / migration メモ |
| `appearance/` | `production-ready-nl2sql.ui` localStorage fixture |

## 注意

- すべてダミー値です。実 OCI / DB へ接続するための secret は含みません。
- `.pem` と `.zip` はアップロード UI の拡張子検証と mock テスト用です。
- `wallet-valid.zip` は最小構成のダミー wallet であり、Oracle へ接続できません。
- JSON は CI / Playwright fixture としてそのまま import できます。

