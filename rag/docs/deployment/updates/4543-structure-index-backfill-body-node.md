# 既存環境の更新手順（#4543 「本文」の節点の前の文書構造索引の補建）

「本文」の節点（#4507）の前に構築した文書構造索引は、見出しの無い chunk を「文書全体」の章節に結び、本文の節点への結び付きを持たない（図の「本文」の一覧が 0 件）。補建の計画（`GET /api/knowledge-bases/{kb}/structure-index/plan`）は、構築記録の指紋が一致していても本文の結び付きが本文の chunk より少ない文書を「更新が必要」（`STALE`。項目に `body_links_missing: true`）にし、既定の補建（`missing`）が対象にする。DDL・設定の変更は無く、補建は構造索引の行（`rag_graph_*`・`rag_structure_index_builds`）だけを置き換え、chunk・embedding・モデルは使わない。

1. backend を更新する。
2. 検出（読み取りだけ）: KB ごとに計画を取得し、`body_links_missing: true` の文書を数える。
3. 退避（読み取りだけ・実施の承認が要る）: 対象の KB の `rag_graph_entities`・`rag_graph_entity_chunks`・`rag_graph_relationships`・`rag_graph_references`・`rag_structure_index_builds` の行を export する。
4. 試験（承認が要る）: `POST /api/knowledge-bases/{kb}/structure-index/job` に `{"mode": "missing", "document_ids": [...]}`（数件）を送り、図の「本文」の一覧の件数と原文の表示を確かめる。`document_ids` は KB に属し操作する利用者に見える文書だけで、そうでなければ 404 で作業を始めない。
5. 展開（承認が要る）: KB ごとに `{"mode": "missing"}` で補建し、計画の `body_links_missing` が 0 件になったことを確かめる。退避は確認が終わるまで残す。
