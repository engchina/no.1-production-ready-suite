---
id: D-5481
status: approved
decided: 2026-11-19
issue: 5481
guards:
  - rag/backend/tests/test_wiki_store_oracle.py
---

# D-5481 文書ごとの状態の一覧は名前の順に並べる

## 決定

文書ごとの状態の一覧（Wiki の文書ごとの構築状態など）は、ファイル名の順に並べる。状態（失敗など）で並べ替えない。ページングは server 側で行い、状態ごとの件数はページに関わらず全体で数える。

## 理由

利用者が、文書ごとの一覧は名前で並べると決めている。Wiki の文書ごとの構築状態の表を server 側のページングにしたときも、並びは変えなかった（#5481）。

## 採らなかった案

- 失敗した文書を先頭に寄せる。

## AI への指示

- 失敗を目立たせたいときは、並びを変えず、件数の表示・色・絞り込みで示す。
- 一覧の既定の表示件数は D-1952。

## 守るテスト

- `rag/backend/tests/test_wiki_store_oracle.py::test_shared_document_cache_requires_enabled_current_membership_and_cascades`（D-5481。名前の順の 1 ページ分。実 Oracle が要る）
