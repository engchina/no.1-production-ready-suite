---
title: "絞り込みを含む実検索 SQL の再現率の測定（#2592）"
version: 1.0.0
status: archived
archived: 2026-12-07
reason: "#2592 の 1 回の測定の記録（ADB Free・合成の約 5 千 chunk・1024 次元の環境）。測り方（CLI）と、測定で決めた今の検索の条件は oracle-hnsw-vector-index.md にある"
owner: rag
created: 2026-06-14
updated: 2026-12-06
---

# 絞り込みを含む実検索 SQL の再現率の測定（#2592）

> `rag/docs/oracle-hnsw-vector-index.md` の「絞り込みを含む実検索 SQL の再現率と実行計画(#2592)」の節のうち、測定の結果の部分を、保管した時点の本文のまま分けたもの（#6161）。測り方（`app.rag.vector_recall_cli`）は元の文書に残した。

ADB Free(Oracle Database 23.9、`vector_memory_size` 約 45 MB)での結果(Recall@10 の平均 / 最小):

| 段・計画 | 絞り込みなし | 文書 1 件 | ほかの 7 場面 |
|---|---|---|---|
| 変更前 `ingested`(optimizer が HNSW PRE-FILTER を選んだ) | 0.975 / 0.700 | 1.000(全件走査) | 1.000 |
| 変更前 `rebuilt` + 索引を強制 | 0.975 / 0.700 | 0.715 / 0.500 | 1.000 |
| 変更前 `after_dml`(再取込の途中の chunk_set が無い) | 1.000 | 1.000 | 1.000 |
| 変更後(全段・両方の計画) | 1.000 | 1.000 | 1.000 |

- 原因: active な chunk_set の条件(相関の `EXISTS` を `OR` で結んだもの)は HNSW の PRE-FILTER に入らず、
  索引の後の `FILTER` で評価されていた。再取込の途中(active でない chunk_set)の chunk が問に近いと、
  k 件のうち数件しか残らない。
- 変更: vector の検索だけ、この条件を 1 つの列の式の `IN` / `NOT IN`(`_ACTIVE_CHUNK_PREFILTER_SQL`)にした。
  選ぶ行は従来と同じ(実 Oracle のテスト `test_vector_prefilter_oracle.py`)。`OR` や 2 つの列を使う式は
  PRE-FILTER に入らない(23.9 で確かめた)。keyword の検索・ID で読む入口の条件は変えていない。
- optimizer の選んだ計画の時間(p50)は 5 千 chunk で約 30 ms → 約 40 ms(全件走査のまま、条件の
  副問い合わせの分)。
- target accuracy・HNSW のビルドの値は変えない(索引を使う計画でも Recall@10 が 1.0 のため)。
- 未確認: この ADB Free コンテナでは Vector Pool が約 45〜60 MB しか割り当てられず（`V$VECTOR_MEMORY_POOL` の実測。ADB Free の公式文書に Vector Pool の上限の記載は無く、Autonomous では HNSW の索引に要る分を自動で確保する）、公式の目安 `1.3 × 件数 × 次元数 × 4 バイト`（[Size the Vector Pool](https://docs.oracle.com/en/database/oracle/oracle-database/23/vecse/size-vector-pool.html)）では 1024 次元の 5 千件で約 27 MB・1536 次元で約 40 MB を使うため、約 5 千 vector までしか測れなかった（下の測定は 1024 次元の環境のもの。1536 次元ではさらに Vector Pool が要る）（公式の上限ではなく、この環境での実測）。10 万件を超える
  規模の計画と時間は、実際の ADB で同じ CLI を流して確かめる。
