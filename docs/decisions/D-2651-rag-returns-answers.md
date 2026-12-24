---
id: D-2651
status: approved
decided: 2026-11-17
issue: 2651
guards:
  - agent/backend/tests/test_rag_final_answer.py
  - agent/backend/tests/test_builtin_agents.py
  - rag/backend/tests/test_mcp_api.py
---

# D-2651 RAG が回答まで作り、Agent は RAG の回答をそのまま返す

## 決定

RAG の MCP は、回答のツールを 2 つ公開する（`rag_search`＝RAG 検索の経路、`rag_chat`＝チャットの経路）。この 2 つと同じ検索をして根拠だけを返すツール（消した `rag_retrieve_evidence` に当たるもの）は持たない。RAG だけで答えるスキル（`rag-search`・`rag-chat`）では、RAG の回答を Agent が書き直さずに Run の回答にする。

次のときは、Agent のモデルが結果を合わせて回答を書く。

- 業務データと資料を合わせて答えるスキル（`rag-chat-and-data`・`rag-search-and-data`）や、ファイルを作るスキルなど、「回答をそのまま返す」と宣言せずにツールを使うスキルを選んだとき（RAG だけのスキルと一緒に選んだときを含む）
- 回答のツールが 2 回以上回答を返したとき
- 業務 Agent が出力の項目か参照付きレポートを持つとき

Wiki・Graph の探索（`rag_wiki_search`・`rag_graph_*`）、字のとおりの検索（`rag_grep`）、原文の読み取り（`rag_read_source` など）は、この決定の対象外で、残す。

## 理由

根拠だけを返すと、RAG の検索・業務ガイド・登録済み Q&A・引用の扱いを Agent 側でもう一度作ることになり、同じ質問でも RAG の画面と Agent で回答が変わる（#5339・#5342・#5352）。

## 採らなかった案

- 根拠の取得だけを RAG に任せ、推論と回答を Agent で編成する（#2651）。一度作った `planning=caller`（PR #2661）と `rag_retrieve_evidence` は消した。
- 根拠が足りないときに、Agent のモデルの外の処理で補う（D-5154）。

## AI への指示

- `rag_search`・`rag_chat` と同じ検索をして根拠だけを返すツールや、上の例外のほかに RAG の回答を Agent のモデルに書き直させる流れを、新しく提案しない。
- RAG の回答の質は、RAG の指示・検索・評価で直す。

## 守るテスト

- `agent/backend/tests/test_rag_final_answer.py`（D-2651）: Agent がそのまま返すときと、例外
- `agent/backend/tests/test_builtin_agents.py`（D-2651）: 組み込みのスキルの宣言
- `rag/backend/tests/test_mcp_api.py`（D-2651）: RAG が公開するツールの一覧
