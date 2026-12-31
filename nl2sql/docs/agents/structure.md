---
title: "NL2SQL の機能とディレクトリ構成"
version: 1.2.1
status: approved
owner: nl2sql
created: 2026-10-18
updated: 2026-12-30
---

# NL2SQL の機能とディレクトリ構成

> nl2sql/AGENTS.md から移した詳細（#2276）。nl2sql/AGENTS.md の規則と同じ強さで守る。規則を変えるときはこのファイルを直し、AGENTS.md には規則の要約と案内だけを書く。

## プロジェクト概要

> **製品名と固有 namespace は `Production Ready NL2SQL` / `NL2SQL` を正とする。**
> 新規 DB object、cookie、storage key、context、UI の製品ラベルへ汎用 `RAG` prefix を使用しない。
> `GraphRAG`、`RAGAS`、`RAGFlow` など技術・製品の固有名詞はこの置換対象外とする。

Oracle AI Database の業務データに、自然言語で SQL を生成・検証・実行する SQL 専用の NL2SQL の参照実装。特定の業務ドメインに固定しない。

- **AI 活用**: チャット（3 製品で同じ Agent のチャット。NL2SQL を MCP の `nl2sql_query` で呼ぶ。[D-7348](../../../docs/decisions/D-7348-ai-use-one-set.md)）、自然言語の質問から SQL を生成して実行する（SQL 生成。[../sql-generation-job.md](../sql-generation-job.md)）、SELECT SQL の直接実行、SQL から質問の生成、実行履歴。
- **データ準備**: DB 管理チャット（自然言語の質問から全種類の Oracle の SQL を生成し、文ごとに分類して、SELECT は押して実行、それ以外は実行確認語で実行する。複数の文は「すべて実行」で上から順に実行し、最初のエラーで止める（#2333）。会話は履歴に残す（#2319）。[../db-admin-chat.md](../db-admin-chat.md)。#2264）、管理 SQL の実行、テーブル・ビュー・データ・コメント・アノテーション・ドメインの管理、用語・同義語、共通ルール、サンプルデータ。
- **改善・運用**: 品質評価、フィードバック、業務プロファイル（SQL 生成の対象範囲）、オントロジー構築。

新機能の設計・比較検討の前に、外部 OSS / 研究プロジェクトの一覧 [docs/reference-rag-projects.md](../../docs/reference-rag-projects.md) の該当カテゴリを参照する。優れた点は取り込むが、確定スタック（下記）へ必ず再マッピングし、外部ベクトル DB・別 LLM プロバイダをそのまま導入しない（逸脱するなら理由を添えてユーザーに確認する）。

## ディレクトリ構成

```
backend/                  FastAPI アプリ（uv の venv。pyproject.toml に ruff / mypy / pytest の設定）
  app/
    main.py               エントリ（pr_backend_core の create_app、ルーター、lifespan）
    settings.py           設定（PLATFORM_* は platform/.env、NL2SQL_* は backend/.env）
    api/                  ルーターの集約・health / readiness・problem 応答・run_sync_io（concurrency.py）
    features/nl2sql/      NL2SQL の業務機能（SQL 生成・DB 管理・業務プロファイル・オントロジー・
                          フィードバック・評価・合成データ・job と worker）
      db_profiling/       DB 構造の再取得とデータ準備で共有する値の採取・列の説明（D-6347）
      metadata_statements.py  コメント・アノテーション・ドメインの SQL の組み立て
    features/schema/      DB 構造の API
    features/settings/    システム設定の API（platform の pr_system_settings の共通 API ＋
                          Select AI の資格情報・システムテーブル管理）
    features/mcp/         他製品（Agent）から呼ぶ MCP（POST /api/mcp）
    security/             権限管理・Deep Data Security・認可の判定
    clients/              oci_enterprise_ai（LLM/VLM）/ oci_genai（embed・rerank）/ oracle
    cli/                  migration・system schema・各 worker のエントリ
    schemas/              設定 API のスキーマ
  migrations/             Oracle の DDL（番号順）
  scripts/                実 Oracle / Select AI への手動の接続確認
  tests/                  pytest
frontend/                 Vite + React Router + Tailwind v4 + 共有 UI
  src/App.tsx             ルート定義
  src/features/nl2sql/    NL2SQL の画面・状態・ロジック（ontology/ はオントロジーの画面）。「AI 活用」の 3 画面と、
                          ほかの画面と共有する部品・文言・権限は platform の `sql-screens`（Agent でも開く。#7519）
  src/features/security/  ログイン・権限管理・Deep Data Security の画面
  src/components/         layout（AppSidebar・nav-config.ts）/ settings / system（DatabaseGate）
  src/lib/                api / routes / i18n / 作業状態・未保存変更のガード
  tests/                  ロジックテスト（*.test.ts、node --test）/ e2e（Playwright）
docs/                     NL2SQL 固有の設計・運用・テスト計画・UI の差分 spec
scripts/                  開発・Compute 上の起動 / 更新 / ログのスクリプトと、そのテスト
init_script.sh            NL2SQL の配備の手順（systemd の backend・worker。platform/deploy/suite-init.sh が呼ぶ）
```

## 古い Issue 番号

NL2SQL の docs・コメントの `#N` のうち、2026-09-25 の monorepo 統合より前のものは旧 repo `engchina/no.1-production-ready-nl2sql` の番号。
