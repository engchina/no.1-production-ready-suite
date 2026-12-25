---
id: D-7177
status: approved
decided: 2026-12-25
issue: 7177
guards:
  - rag/backend/tests/test_wiki_graph_api.py
  - rag/backend/tests/test_wiki_answer_sources.py
  - rag/backend/tests/test_answer_file_review.py
  - rag/frontend/e2e/knowledge-base-graph.spec.ts
---

# D-7177 Wiki の図は選ばなくても 300 件から始めて最後まで見られ、選択はチャットへ渡す原文だけを決める

[D-5981](./D-5981-wiki-selection-limits.md) を置き換える。

## 決定

- Wiki の図（Wiki 検索・ナレッジベース詳細）の件数は Graph と同じ（D-7176）。最初に 300 件、「さらに表示」と隣の展開で 100 件ずつ、同時に 1,000 件まで。値は 3 製品共通の設定（`PLATFORM_GRAPH_DISPLAY_*`）だけで変え、`scope` の応答で画面へ渡す。画面に固定の値を持たない。
- Wiki 検索は図を先に出す。検索に当たった原文を関連の高い順に、続けてその直接の隣を並べ、選ばなくても図に出す。ナレッジベース詳細の図は、文書を参照の多い順に並べる。
- 選んだ原文は図に印を付けるだけで、図のノードは変えない。図でノードを外しても選択は変えない。
- 上限に達したら、枝を折りたたむかノードを外すと続きを表示できると案内する。残りの件数を示し、黙って打ち切らない。検索の候補が上限（キーワードと意味のそれぞれ）で切れたときも、図と一覧にその件数を示す。
- 選んでチャットへ渡せる原文単位は 10 件まで、回答の下で選び直せる資料（ファイル）は 50 件まで（5 件から [D-7187](./D-7187-search-file-scope.md) で変更）。単位はそろえない。値は RAG の設定（`RAG_WIKI_SELECTION_MAX_UNITS`・`RAG_FILE_REVIEW_MAX_FILES`）に置き、RAG の backend が検証して画面へ返す。Agent の同じ面は RAG が返す値を使う。プロファイルごとの設定・設定画面の入力欄は持たない。上限に達したら選べなくして理由を示し、自動で入れ替えない。
- チャットへ渡すときの既定は「選んだ原文だけで回答」（`wiki_source_mode=only`）。通常検索・自動の Wiki 検索・検索拡張・次の段の自動の追加をしない。根拠は選んだ原文と、その文書の先頭の chunk。「選んだ原文に追加して探す」（`mix`）へ切り替えられる。

## 理由

図が選んだ原文の周りだけだと、選ぶ前に全体を見て当たりを付けられず、最後まで見る方法も無かった（#7177）。同じ「図」なのに、Graph と Wiki で最初の数と続きの出し方が違っていた。選べる数と既定の回答の方法は、D-5981 の理由（選んだ原文をチャットへ渡しても自動の検索が数百件の根拠を足し、選んだ意味が薄かった。実際に引用した数は文書 5 件・原文 10 件以内がほとんど）が今も当てはまる。

## 採らなかった案

- 図を選んだ原文とその次の段だけにする（D-5981）。
- 全件を一度に出す。
- 隣を原文ごとに照会する: 当たりの件数ぶんの往復になる。当たりの全部をまとめて 1 回で返す。
- 原文と資料の上限を同じ数にそろえる。上限に達したら古い選択と自動で入れ替える。
- 「選んだ原文だけ」で答えられないときに自動で検索し直す。
- 「選んだ原文だけ」のとき文書の先頭の chunk も足さない: 根拠不足になった（#5987）。

## AI への指示

- 上の採らなかった案を再提案しない。件数と上限の値を変えるときは設定で変える。

## 守るテスト

- `rag/frontend/e2e/knowledge-base-graph.spec.ts`: 選ばなくても図に出ること、選んでも図が変わらないこと、続き・上限の案内、検索し直すと図を作り直すこと、一覧の失敗で図が消えないこと（D-7177）
- `rag/backend/tests/test_wiki_graph_api.py`: 当たり・隣の順と、照会の本数が原文の数で増えないこと（D-7177）
- `rag/backend/tests/test_wiki_answer_sources.py::test_selected_only_answers_without_search_or_expansion`・`test_selection_over_the_limit_is_rejected`・`test_selected_only_keeps_the_first_chunk_of_the_document`（D-7177）
- `rag/backend/tests/test_answer_file_review.py`（D-7177。資料の数の上限）
