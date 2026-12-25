---
id: D-5981
status: superseded
decided: 2026-11-28
issue: 5981
guards:
  - rag/backend/tests/test_wiki_answer_sources.py
  - rag/backend/tests/test_answer_file_review.py
---

# D-5981 Wiki 検索は一覧から選び、選べる数を絞り、既定は選んだ原文だけで回答する

> この決定は [D-7177](./D-7177-wiki-graph-first.md) に置き換えた（選べる数の上限と、既定が「選んだ原文だけで回答」であることは D-7177 が引き継いだ後、[D-7188](./D-7188-chat-uses-selected-files.md) が「選んだファイル」に置き換えた）。

## 決定

- Wiki 検索で選んでチャットへ渡せる原文単位は 10 件まで、回答の下で選び直せる資料（ファイル）は 5 件まで。単位はそろえない。値は RAG の設定（`RAG_WIKI_SELECTION_MAX_UNITS`・`RAG_FILE_REVIEW_MAX_FILES`）に置き、RAG の backend が検証して画面へ返す。Agent の同じ面は RAG が返す値を使う。プロファイルごとの設定・設定画面の入力欄は持たない。
- Wiki 検索の画面は、検索の後に一覧を先に出して選ばせる。上限に達したら選べなくして理由を示し、自動で入れ替えない。図は選んだ原文とその次の段だけを描く。
- チャットへ渡すときの既定は「選んだ原文だけで回答」（`wiki_source_mode=only`）。通常検索・自動の Wiki 検索・検索拡張・次の段の自動の追加をしない。根拠は選んだ原文と、その文書の先頭の chunk。「選んだ原文に追加して探す」（`mix`）へ切り替えられる。

## 理由

検索結果の全部を図にすると、どれを見ればよいか分からなかった。選んだ原文をチャットへ渡しても、自動の検索が数百件の根拠を足し、選んだ意味が薄かった。保存済みの回答が実際に引用した数は、文書は 5 件以内がほとんど、原文は 10 件以内が 8 割ほどだった（#5981）。

## 採らなかった案

- 原文と資料の上限を同じ数にそろえる。
- 上限に達したら古い選択と自動で入れ替える。
- 「選んだ原文だけ」で答えられないときに自動で検索し直す。
- 「選んだ原文だけ」のとき文書の先頭の chunk も足さない: 根拠不足になった（#5987）。

## AI への指示

- 上の採らなかった案を再提案しない。上限の値を変えるときは設定で変える。

## 守るテスト

- `rag/backend/tests/test_wiki_answer_sources.py::test_selected_only_answers_without_search_or_expansion`・`test_selection_over_the_limit_is_rejected`・`test_selected_only_keeps_the_first_chunk_of_the_document`（D-5981）
- `rag/backend/tests/test_answer_file_review.py`（D-5981。資料の数の上限）
