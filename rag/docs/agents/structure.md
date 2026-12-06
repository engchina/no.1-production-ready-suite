---
title: "RAG のディレクトリ構成"
version: 1.0.0
status: approved
owner: rag
created: 2026-10-18
updated: 2026-10-21
---

# RAG のディレクトリ構成

> rag/AGENTS.md から移した詳細（#2276）。rag/AGENTS.md の規則と同じ強さで守る。規則を変えるときはこのファイルを直し、AGENTS.md には規則の要約と案内だけを書く。

## ディレクトリ構成

```text
backend/                  FastAPI アプリ
  app/
    main.py               エントリ(CORS, ルーター, lifespan)
    config.py             設定(pydantic-settings)
    api/routes/           health / documents / search / knowledge_bases /
                          search_answer_profiles / evaluation / settings / services
    clients/              OCI / Oracle / Object Storage clients
    rag/                  ingestion / parsing / chunking / 回答フロー(answer_engine) /
                          guardrail / evaluation / search answer profile
    schemas/              common / search / knowledge_base / search_answer_profile / settings
  tests/                  pytest
frontend/                 Vite + React Router + TypeScript
  src/App.tsx             React Router ルート定義
  src/components/         layout / search / knowledge-bases / search-answer-profiles / settings
  src/lib/                api / queries / routes / i18n / utils
  src/lib/i18n.ts         文言の `ja` の組み立てと `t()`（キーは書かない）
  src/lib/i18n/           文言の定義。名前空間ごとの module（足す場所の規則は ui.md）
services/                 parser / preprocess / pipeline(graphrag / vector_index / guardrail / evaluation)などのローカル実行単位
```
