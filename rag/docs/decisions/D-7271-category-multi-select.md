---
id: D-7271
status: approved
decided: 2026-12-26
issue: 7271
guards:
  - rag/backend/tests/test_category_filter.py
  - rag/backend/tests/test_support_guide_select.py
  - rag/backend/tests/test_answer_flows.py
  - rag/frontend/e2e/category-bulk-and-sort.spec.ts
  - rag/frontend/e2e/graph-search.spec.ts
  - rag/frontend/e2e/knowledge-base-graph.spec.ts
---

# D-7271 文書の分類は、同じ段の中はどれか、段の間はすべてで絞る

> チャットでの分類の絞り込みは、RAG の前のチャットと一緒に無くなった（#7354。[D-7348](../../../docs/decisions/D-7348-ai-use-one-set.md)）。RAG 検索・Wiki 検索・Graph 検索・MCP の規則は保つ。

## 決定

- 大分類・中分類・小分類のそれぞれで複数選べる。同じ段の中はどれかに一致し、段の間はすべてに一致する文書だけを探す。名前の比べ方は完全一致のまま（[D-7071](./D-7071-category-names-exact.md)）。
- RAG 検索・Wiki 検索・Graph 検索と MCP の `rag_search` で、条件の意味を同じにする。
- 中分類・小分類は、画面では大分類からの名前の並びで送る。別の大分類の下にある同じ名前の中分類を混ぜない。名前だけの値は、今までどおりその段の名前だけを比べる。
- ファイルも選んでいれば、両方に合うものだけを探す（[D-7188](../../../docs/decisions/D-7188-chat-uses-selected-files.md)）。
- 分類で絞った質問には、業務ガイドを当てない。
- 回答の下の「資料を選んで再検索」では、選んだ資料を分類で落とさない。「選んだ資料だけで回答」は分類の選択を外し、「ほかの資料も探して回答」は分類の外の選んだ資料も必ず根拠に渡す。

## 理由

1 つの段に 1 つしか選べず、2 つの分類にまたがる調べ物は検索を繰り返す必要があった。チャット・Wiki 検索・Graph 検索では分類で絞れなかった。

## 採らなかった案

- 名前だけの一覧で送る。「経理 > 申請」だけを選んでも、大分類を 2 つ選んでいると「人事 > 申請」も当たる。
- 段の間も「どれか」にする。下の段を選ぶほど結果が増え、絞り込みにならない。

## AI への指示

- 分類の SQL の条件は `_classification_where` だけで作る。検索の経路ごとに別の条件を書かない。

## 守るテスト

- `rag/backend/tests/test_category_filter.py`: ベクトル・字句・Wiki・Graph で同じ文書が当たること、従来の 1 値の条件が変わらないこと
- `rag/backend/tests/test_support_guide_select.py`・`test_answer_flows.py`: 分類で絞った質問に業務ガイドを当てないこと、選んだ資料を分類で落とさないこと
- `rag/frontend/e2e/category-bulk-and-sort.spec.ts`・`graph-search.spec.ts`・`knowledge-base-graph.spec.ts`: 画面が送る条件
