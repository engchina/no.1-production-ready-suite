# 既存環境の更新手順（#7187 Graph 検索と Wiki 検索のファイルの絞り込み）

Graph 検索と Wiki 検索の結果を、選んだファイルで絞れるようにした。

- **migration**: 無い。
- **設定**: `RAG_FILE_REVIEW_MAX_FILES`（`rag/backend/.env`）の既定が 5 から 50 に変わり、2 つの検索の「ファイル」にも効く。以前の `.env.example` を写した環境には `RAG_FILE_REVIEW_MAX_FILES=5` が残っているので、50 に書き換える。残すと、どちらの画面でも 5 件までしか選べない。
- **API**: `POST /api/graph/search` に `document_ids`、Wiki 検索に `document`（繰り返し）を足した。応答に `files`、`scope` の応答に `file_limit` を足した。Graph と Wiki の構築のやり直しは要らない。

## 更新

[共通の更新手順](../../deployment.md) に従って、backend と frontend を同時に更新する。

## 確認

1. Graph 検索で検索し、結果の上の「ファイル」で 1 つ選んで閉じると、そのファイルの内容で検索し直す。
2. Wiki 検索へ移ると、同じファイルが選ばれている。
3. ファイルを多く選んで、50 件の上限まで選べる。

## 戻し方

旧版の backend と frontend に同時に戻す。保存したデータは変わらない。`RAG_FILE_REVIEW_MAX_FILES` は、必要なら 5 に戻す。
