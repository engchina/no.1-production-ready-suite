# 既存環境の更新手順（#635 RAG 検索の検索・回答プロファイルを 1 つにする）

- **画面**: RAG 検索の「対象の検索・回答プロファイル」を 1 つだけ選ぶ欄にし、チャットの検索・回答プロファイルの欄と同じ部品・文言・幅にした。以前の画面で複数を選んでいた作業状態（sessionStorage の `search.searchAnswerProfileIds`）は読まず、再読込後は未選択から始まる。
- **API**: `POST /api/search`・`POST /api/search/stream` は検索・回答プロファイルを `search_answer_profile_id`（1 つ）だけで受ける。`search_answer_profile_ids` を送ると 422 を返す（読み捨てると検索・回答プロファイルの外を検索するため）。検索の絞り込みの候補 `GET /api/search/extraction-fields` の query も `search_answer_profile_ids` から `search_answer_profile_id` に変えた。MCP の `rag_search`（当時あったチャットの送信のツールは #787 で削除）と検証 CLI（`app.rag.answer_verify_cli`）は元から 1 つで、入力は変わらない。
- **データベース**: DDL・データの移行は要らない。回答の記録・質問の履歴は元から検索・回答プロファイルを 1 つだけ保存している。以前に複数の検索・回答プロファイルで検索した監査（`rag_search_audit` の `search_answer_profile_applied`）は `bv-1,bv-2` の文字列のまま残り、表示・集計は変わらない。
- **手順**: コードを更新して backend と frontend を再起動する。`/api/search` を直接呼ぶ独自のスクリプトがあれば、`search_answer_profile_ids: [id]` を `search_answer_profile_id: id` に変える。
