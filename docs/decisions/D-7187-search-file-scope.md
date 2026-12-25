---
id: D-7187
status: approved
decided: 2026-12-25
issue: 7187
guards:
  - rag/backend/tests/test_graph_http.py
  - rag/backend/tests/test_graph_query.py
  - rag/backend/tests/test_profile_wiki_search.py
  - rag/backend/tests/test_wiki_run_history.py
  - rag/backend/tests/test_answer_file_review.py
  - rag/frontend/e2e/graph-search.spec.ts
  - rag/frontend/e2e/knowledge-base-graph.spec.ts
---

# D-7187 Graph 検索と Wiki 検索は、同じ「ファイル」の選択で検索全体を絞る

## 決定

- Graph 検索と Wiki 検索の結果のタブの上に、同じ部品の「ファイル」の欄を 1 つ置く。複数選べ、名前で探せる。候補は選ばずに検索したときに当たったファイルで、名前の順に件数つきで並べる。
- 選ぶと検索し直し、総数・図の最初の 300 件・一覧を選んだファイルで数え直す。画面に出ている分だけを隠さない。検索し直すのは一覧を閉じたときの 1 回だけにする。
- 関係の相手が別のファイルにあるときは消さず、「選んでいないファイル」と示す（点線の灰色の丸、凡例、一覧の文字）。選んだファイルのものを先に、相手を後に並べる。
- 選択は Graph 検索と Wiki 検索で共通にし、画面を移っても残す。検索・回答プロファイルを変えたら外す。
- 図の詳細からも「このファイルを選ぶ」「このファイルを外す」で変えられる。
- 一度に選べる数は 50 件まで。回答の下の「資料を選んで再検索」（これまで 5 件）と同じ設定 1 つ（`RAG_FILE_REVIEW_MAX_FILES`）にする。上限に達したら選べなくして理由を示す。

## 理由

結果が多いとき、見たいファイルの内容だけを最後まで見る方法が無かった。Graph には文書の絞り込みがあったが、1 つしか選べず、画面に出ている分だけを隠すので、出ていないものは見つからなかった。Wiki には無かった（#7187）。

## 採らなかった案

- 画面に出ている分だけを隠す: 総数と図が、選んだファイルのものにならない。
- 別のファイルの相手を図から消す: 選んだファイルの関係が途切れて見える。
- 1 つ選ぶたびに検索し直す: 選び終えるまでに何度も待つ。
- Graph と Wiki で別々に選ぶ。上限を別の設定にする。
- `QUERY_KNOWLEDGE_GRAPH` の返す件数を既定のままにして、結果をファイルで絞る: 選んだファイルのものが上位に無いと 0 件になる。関数はファイルの条件を受け取らないので、全部受け取ってから絞る。

## AI への指示

- 上の採らなかった案を再提案しない。上限を変えるときは設定で変える。
- 選んだファイルはチャットでも使う（[D-7188](./D-7188-chat-uses-selected-files.md)）。別の選択機能は作らない。

## 守るテスト

- `rag/backend/tests/test_graph_http.py`・`test_graph_query.py`: 選んだファイルで絞ること、並びの順、候補が選択で変わらないこと、上限を超えたら 422 になること（D-7187）
- `rag/backend/tests/test_profile_wiki_search.py`・`test_wiki_run_history.py`: Wiki 検索の同じ動きと、実行履歴に残る件数（D-7187）
- `rag/backend/tests/test_answer_file_review.py`: 上限の既定が 50 件であること（D-7187）
- `rag/frontend/e2e/graph-search.spec.ts`・`knowledge-base-graph.spec.ts`: 閉じたときの 1 回の検索、選んでいないファイルの表示、画面を移っても残ること、プロファイルを変えると外れること、見つからない・失敗したときも選び直せること（D-7187）
