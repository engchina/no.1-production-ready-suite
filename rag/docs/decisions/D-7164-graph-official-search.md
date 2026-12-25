---
id: D-7164
status: approved
decided: 2026-12-25
issue: 7164
guards:
  - rag/backend/tests/test_graph_answer.py
  - rag/backend/tests/test_graph_history.py
---

# D-7164 Graph の検索は Oracle の QUERY_KNOWLEDGE_GRAPH を使う

## 決定

- Graph の目的は、質問の答えを見つけること。プロファイルで有効にしたチャットは、通常の検索と一緒に、プロファイルの KB ごとの Graph を `DBMS_AI_GRAPHRAG.QUERY_KNOWLEDGE_GRAPH`（`HYBRID`）で探す。
- 関数が返した原文は、通常の検索と同じ条件で DB から読み直す。構築の後に外した・削除した・解析し直したファイルの原文と、利用者が読めない原文は、Graph を再構築しなくても根拠に使わない。Graph 自体は変えない（D-6494）。
- 関数の `generate_answer` は使わない。回答はチャットで作る。
- 構築・再構築は利用者がボタンを押したときだけ行い、毎回その KB の全文書を抽出し直す。ある KB の抽出の結果を、ほかの KB で使い回さない（`use_llm_cache` を使わない）。
- Select AI for Property Graphs は使わない。

## 理由

2026-12-16 の要求は、構築と検索の 2 つの公式の関数を使うことだった。検索の関数だけが、説明の無いまま外れていた。`generate_answer` はファイルや権限で絞れず、読めない原文が回答に混ざる。Oracle の抽出のキャッシュには KB の区別が無い。

## 採らなかった案

- アプリの公開表をキーワードの一致で探す（以前の実装）。
- 文書の増減を自動で Graph に反映する（`dml_maintenance`）。
- 複数の KB で 1 つの Graph を作る。
- 前の抽出の結果を使って再構築を速くする。

## AI への指示

利用者が名指しした関数・製品の機能を使わない設計にするときは、理由を示して確認する。使い回し・自動の反映・Select AI を再提案しない。

## 守るテスト

- `rag/backend/tests/test_graph_answer.py` で、KB ごとに 1 回呼ぶこと、`generate_answer` を使わないこと、外した・変わった原文だけを除くことを確かめる。
- `rag/backend/tests/test_graph_history.py` で、自動で見つけた根拠が Graph の再構築・削除の後も文書の権限で見えることを確かめる。
