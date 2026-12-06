---
title: "RAG のディレクトリ構成"
version: 1.1.0
status: approved
owner: rag
created: 2026-10-18
updated: 2026-12-07
---

# RAG のディレクトリ構成

> rag/AGENTS.md から移した詳細（#2276）。rag/AGENTS.md の規則と同じ強さで守る。規則を変えるときはこのファイルを直し、AGENTS.md には規則の要約と案内だけを書く。

## ディレクトリ構成

```text
backend/                  FastAPI アプリ
  app/
    main.py               エントリ(CORS, ルーター, lifespan)
    config.py             設定(pydantic-settings)
    api/routes/           health / documents / document_categories / knowledge_bases /
                          search / chat / chat_attachments / history / feedback /
                          search_answer_profiles / search_answer_profile_knowledge /
                          support_guides / wiki / wiki_search / wiki_graph /
                          support_guide_process_import /
                          evaluation / evaluation_testsets / settings / language_pack /
                          language_pack_reprocessing / services / figures / source_previews / mcp
    clients/              OCI / Oracle / Object Storage と、外部 parser・前処理サービスの clients
    mcp/                  MCP のツール(tools)と業務 Agent のデータの範囲(profile_scope)
    rag/                  ingestion / parsing / chunking / 回答フロー(answer_engine・pipeline) /
                          Wiki / 業務ガイド / 言語資源 / 安全チェック / evaluation / search answer profile /
                          schema の migration(schema_migrations)
    schemas/              API の入出力の型(route と同じ単位)
    security/             認証 / RBAC(platform の共通認証の上に RAG の権限と対象範囲を足す)
    services/             サービス管理(parser / preprocess の状態・起動と停止)と、文書の確認・原本の表示の読み取り
  tests/                  pytest
frontend/                 Vite + React Router + TypeScript
  src/App.tsx             React Router ルート定義
  src/components/         layout / chat / search / wiki-search / history / feedback / upload / file-list /
                          documents / document-categories / knowledge-bases / search-answer-profiles /
                          evaluation / settings / security / system / ui
  src/lib/                api / queries / routes / i18n / utils
  src/lib/i18n.ts         文言の `ja` の組み立てと `t()`（キーは書かない）
  src/lib/i18n/           文言の定義。名前空間ごとの module（足す場所の規則は ui.md）
  e2e/                    Playwright の spec
packages/                 backend と services が共有する Python の package
  rag_engine/             解析・分割・検索・回答の生成・評価の実装(backend と docling サービスが依存する)
  rag_parser_core/        parser・前処理サービスの共通の契約(抽出結果の型・HTTP の形)と言語資源(language)
  rag_pipeline_core/      文書分割・vector index・evaluation の設定を解決する決定論のロジック(backend の中で動く)
services/                 backend から切り離した FastAPI のサービス(venv はサービスごと)
  parsers/                docling / unstructured / structured_records_jsonl / xml_tree_json /
                          oci_document_understanding(準備中)
  preprocess/             office_to_pdf / excel_to_jsonl / csv_to_jsonl / word_to_jsonl
artifacts/                DB の schema の正本(oracle-schema.sql)・migration・parser の互換の表
evaluation/               評価の資料(合成の評価セット・fixture)
examples/                 合成の試験用の文書と、知識源の同期の manifest の例
scripts/                  起動・systemd・評価の資料の生成の script
```
