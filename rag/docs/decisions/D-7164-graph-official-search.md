---
id: D-7164
status: approved
decided: 2026-12-25
issue: 7164
guards:
  - rag/backend/tests/test_graph_query.py
  - rag/backend/tests/test_graph_answer.py
  - rag/backend/tests/test_graph_history.py
---

# D-7164 Graph の検索は Oracle の QUERY_KNOWLEDGE_GRAPH を使う

## 決定

- Graph の目的は、質問の答えを見つけること。プロファイルで有効にしたチャットは、通常の検索と一緒に、プロファイルの KB ごとの Graph を `DBMS_AI_GRAPHRAG.QUERY_KNOWLEDGE_GRAPH`（`HYBRID`）で探す。
- 関数が返した原文は、通常の検索と同じ条件で DB から読み直す。構築の後に外した・削除した・解析し直したファイルの原文と、利用者が読めない原文は、Graph を再構築しなくても根拠に使わない。Graph 自体は変えない（D-6494）。
- 関数の `generate_answer` は使わない。回答はチャットで作る。
- 構築・再構築は利用者がボタンを押したときだけ行い、その KB の全文書を抽出し直す。変わったファイルだけの反映は、別のボタン「差分を反映」で行う（[D-7325](./D-7325-graph-diff.md)）。ある KB の抽出の結果を、ほかの KB で使い回さない（`use_llm_cache` を使わない）。
- Select AI for Property Graphs は使わない。
- Graph 検索の画面と MCP も、質問を同じ関数で探す（#7171）。画面に検索の対象と方法の選択は置かず、入力欄は 1 つにする。画面では回答文を作らない。
- 隣の展開と 2 点間の経路は、構築で作ったプロパティ・グラフを固定の `GRAPH_TABLE` の SQL でたどる。画面では「Graph」1 つとして見せる。
- 関数と `GRAPH_TABLE` の結果は候補の番号だけを使い、内容は現在の権限と版で読み直す。根拠の原文を今も全部読める関係だけを出す。実体は、読める根拠が 1 つでもあれば出す（[D-7225](./D-7225-graph-shared-entity-evidence.md)）。
- チャットには、原文に加えて見つかった関係も渡す。引用元にするのは原文だけにする。
- 「チャットで質問する」は質問とプロファイルを渡し、通常の検索と Graph 検索の両方で答える。ファイルを選んでいるときは、その中だけを探す（[D-7188](../../../docs/decisions/D-7188-chat-uses-selected-files.md)）。
- プロファイルの「グラフ検索を使用する」の既定は「使わない」にする。

## 理由

2026-12-16 の要求は、構築と検索の 2 つの公式の関数を使うことだった。検索の関数だけが、説明の無いまま外れていた。`generate_answer` はファイルや権限で絞れず、読めない原文が回答に混ざる。Oracle の抽出のキャッシュには KB の区別が無い。

## 採らなかった案

- アプリの公開表をキーワードの一致で探す（以前の実装）。
- 文書の増減を自動で Graph に反映する（`dml_maintenance` は、ボタンを押したときの反映にだけ使う。D-7325）。
- 複数の KB で 1 つの Graph を作る。
- 前の抽出の結果を使って再構築を速くする（変わったファイルだけの反映は D-7325）。

## AI への指示

利用者が名指しした関数・製品の機能を使わない設計にするときは、理由を示して確認する。使い回し・自動の反映・Select AI を再提案しない。

## 守るテスト

- `rag/backend/tests/test_graph_query.py` で、関数と `GRAPH_TABLE` の呼び方、プロパティ・グラフが無い以前の Graph には再構築を案内することを確かめる。
- `rag/backend/tests/test_graph_answer.py` で、KB ごとに呼ぶこと、`generate_answer` を使わないこと、外した・変わった原文だけを除くこと、根拠を全部読める関係だけを渡すことを確かめる。
- `rag/backend/tests/test_graph_history.py` で、自動で見つけた根拠が Graph の再構築・削除の後も文書の権限で見えることを確かめる。
