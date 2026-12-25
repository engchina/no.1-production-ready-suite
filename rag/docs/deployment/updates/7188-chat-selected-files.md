# 既存環境の更新手順（#7188 選んだファイルをチャットでも使う）

Graph 検索・Wiki 検索で選んだファイルを、チャットでもそのまま使うようにした。原文を選んでチャットへ渡す機能は無くした。

- **migration**: 無い。
- **設定**: `RAG_WIKI_SELECTION_MAX_UNITS`（`rag/backend/.env`）は読まなくなった。残っていても動くが、行を消す。上限は `RAG_FILE_REVIEW_MAX_FILES`（既定 50）1 つになった。
- **API**: `POST /api/chat/conversations/{id}/messages/stream` の `graph_source_id`・`wiki_sources`・`wiki_source_mode`・`wiki_run_id`、Wiki 検索の `scope` の `selection_limit`、原文の応答の `source`、`GET /api/wiki-search/profiles-for-kb/{id}` を削除した。選んだファイルは今までの `file_scope`（`method=only`）で送る。
- **保存済みの会話と実行履歴**: そのまま開ける。原文を選んで答えた回答の印と、元の Wiki 検索へのリンクも残る。

## 更新

[共通の更新手順](../../deployment.md) に従って、backend と frontend を同時に更新する。片方だけ更新すると、前の画面から送った原文の選択は拒否される。

## 確認

1. Graph 検索か Wiki 検索でファイルを 1 つ選び、「チャットで質問する」を押すと、入力欄の上に同じファイルが出る。
2. 質問を送ると、引用がそのファイルだけになり、選択は残る。
3. 「すべて外す」を押すと、全体から探す。

## 戻し方

旧版の backend と frontend に同時に戻す。保存したデータは変わらない。
