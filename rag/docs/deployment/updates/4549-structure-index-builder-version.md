# 既存環境の更新手順（#4549 文書構造索引の構築器の版の更新）

構築器の版を版の指紋に入れた（`structure-graph-v2`。参照の辺の起点・参照先の誤りの修正 #4551 を含む）。この版の前に構築した文書構造索引は、すべて補建の計画で「更新が必要」（`STALE`。項目の `reason` が `builder_changed`）になり、既定の補建（`missing`）の対象になる。DDL・設定の変更は無く、補建は構造索引の行（`rag_graph_*`・`rag_structure_index_builds`）だけを置き換え、chunk・embedding・モデルは使わない。

1. backend を更新する。
2. 検出（読み取りだけ）: KB ごとに計画を取得し、`reason` が `builder_changed` の文書を数える。
3. 退避・試験・展開は下の #4543 の手順 3〜5 と同じ（展開の後は計画の `builder_changed` が 0 件になったことを確かめる）。
