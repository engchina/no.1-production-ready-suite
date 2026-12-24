---
id: D-2651
status: approved
decided: 2026-11-17
issue: 2651
guards:
  - agent/backend/tests/test_rag_final_answer.py
---

# D-2651 RAG が回答まで作り、Agent は RAG の回答をそのまま返す

## 決定

RAG の MCP は、回答のツールを 2 つ公開する（`rag_search`＝RAG 検索の経路、`rag_chat`＝チャットの経路）。根拠だけを返す検索のツールは持たない。RAG だけで答えるスキル（`rag-search`・`rag-chat`）では、RAG の回答を Agent が書き直さずに Run の回答にする。

業務データと資料を合わせて答えるスキルでは、Agent が両方の結果から回答を作る。原文を確かめる読み取りのツール（`rag_read_source` など）は残す。

## 理由

根拠だけを返すと、RAG の検索・業務ガイド・登録済み Q&A・引用の扱いを Agent 側でもう一度作ることになり、同じ質問でも RAG の画面と Agent で回答が変わる（#5339・#5342・#5352）。

## 採らなかった案

- 根拠の取得だけを RAG に任せ、推論と回答を Agent で編成する（#2651）。一度作った `planning=caller`（PR #2661）と `rag_retrieve_evidence` は消した。
- 根拠が足りないときに、Agent のモデルの外の処理で補う（D-5154）。

## AI への指示

- 根拠だけを返す検索のツールや、RAG の回答を Agent のモデルに書き直させる流れを、新しく提案しない。
- RAG の回答の質は、RAG の指示・検索・評価で直す。

## 守るテスト

- `agent/backend/tests/test_rag_final_answer.py`（D-2651）
