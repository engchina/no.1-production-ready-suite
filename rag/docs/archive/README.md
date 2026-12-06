# 保管した RAG の文書

> `rag/docs/` から保管（archive）へ移した文書の一覧。**今の仕様ではない。** 経緯をたどるときだけ読み、実装の根拠には今の仕様の文書（[../README.md](../README.md) の一覧）とコードを使う。
> 保管の基準と手順は [docs/agents/knowledge.md](../../../docs/agents/knowledge.md)「文書の大きさと保管」。本文は保管した時点のままで、文中の相対リンク・path・既定の値は直していない（リンクは移す前の場所からの相対）。保管の理由は各文書の先頭の `reason` にもある。

## 計測・比較・照合の記録

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [answer-baseline-2026-10.md](./answer-baseline-2026-10.md) | 2026-10 の検索・回答の所要時間の計測と、業務ガイドあり / なし / Agent の経路の比較 | 生成後の根拠確認と修復の round を持つ旧フロー（#4714 で削除）の値で、今の回答フローの値ではない | 2026-12-06 |
| [answer-evaluation-comparison.md](./answer-evaluation-comparison.md) | 正確性の評価の判定の形（rubric 28 の時点） | 今の判定の形（rubric 47）は evaluation-observability-guardrails.md にある | 2026-12-06 |
| [answer-prompt-pipeline-review.md](./answer-prompt-pipeline-review.md) | 回答プロンプト画面の段の表示順と、変更履歴との 1 回の照合の結果 | 段の数と名前が今の定義（`app/rag/answer_prompts.py` の `PROMPT_STAGES`）と違う | 2026-12-06 |
| [retrieval-threshold-validation.md](./retrieval-threshold-validation.md) | 類似度と rerank の関連度の下限を合成データで比べた検証（#4017・#4019） | 採用値が今の既定と違う。原生方式での下限の適用は weighted-rrf.md へ移した | 2026-12-06 |
| [retrieval-candidate-cap-comparison-4114.md](./retrieval-candidate-cap-comparison-4114.md) | rerank の前の基本候補の上限の比較と、最低点の下の原文の回復の案の比較（#4114） | 当時の既定での 1 回の記録で、基本候補の上限と多様化は #5443 で削除済み。今の段ごとの予算は retrieval-budget-evaluation.md にある | 2026-12-07 |
| [text-matching-inventory-2026-10.md](./text-matching-inventory-2026-10.md) | rag_engine.matching の導入時の全製品の照合の棚卸しと、合成入力での 1 回の測定（2026-10） | ルールをラベルで照合する経路と測定の module は今のコードに無い。今の契約と利用者は text-matching.md にある | 2026-12-07 |
| [vector-recall-measurement-2592.md](./vector-recall-measurement-2592.md) | 絞り込みを含む実検索 SQL の再現率と実行計画の 1 回の測定の結果（#2592） | 小さい検証環境での 1 回の値。測り方と、測定で決めた今の検索の条件は oracle-hnsw-vector-index.md にある | 2026-12-07 |

## 改修・移行の記録

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [business-support-implementation.md](./business-support-implementation.md) | 業務支援の改修（#1218 / #1254）の要求ごとの実装の対応表と 2026-10 の判断 | 2026-10 時点の状態で、今のコードに無い関数・検査を含む。回答の経路の記録は reference-answer-flow.md へ移した | 2026-12-06 |
| [knowledge-base-management-initial-plan.md](./knowledge-base-management-initial-plan.md) | ナレッジベース管理を導入したとき（2026-06）の設計案・DDL 案・画面案・段階の実装計画・受け入れ基準 | 導入は終わった。KB ごとの構築設定・tab の詳細・KB binding など今の実装に無い案を含む。今の仕様は knowledge-base-management.md | 2026-12-07 |
| [language-resources-migration-plan.md](./language-resources-migration-plan.md) | 言語の書き方をコードから言語資源へ移す段ごとの計画（「移す順序」の表） | 計画は終わった。後で消した節を含む。今の節の一覧は language-resources.md | 2026-12-07 |
| [oracle-variant-backfill-runbook.md](./oracle-variant-backfill-runbook.md) | V3 の chunk_set・抽出・layer の migration と回填を検証する手順（2026-06） | 対象の表 `rag_kb_chunk_set_bindings` は migration で削除済み。今の runbook は `app.rag.variant_backfill_cli` が出す | 2026-12-06 |
| [rag-engine-removed-features.md](./rag-engine-removed-features.md) | rag-engine.md にあった削除の経緯の節（標準の回答フローの設定・#593 の取り込み・旧の分割方式・移植元との差分・外部 DomainProfile・削除した並びと切りの規則） | 削除した機能の経緯で、今の仕様ではない。今も正しい記述は rag-engine.md に残した | 2026-12-07 |
| [reference-rag-projects-implementation-notes-2026-06.md](./reference-rag-projects-implementation-notes-2026-06.md) | 参考プロジェクトに対する 2026-06 の時点の実装差分の一覧と未完了の点検、KB ごとの構築設定の表示の判断 | その後に削除した解析の adapter・backend の中の解析・補正検索・KB ごとの構築設定を含む。今の対応は reference-rag-projects.md の §1.1・§4.2 | 2026-12-07 |

## 採らなかった・形を変えて実装した設計の案

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [pipeline-advanced-strategies.md](./pipeline-advanced-strategies.md) | 未着手の高度な検索・回答方式（章節の木の推論検索・視覚検索・Self-RAG など）の設計メモ | 土台だった検索モードの選択と章節の木の検索は #595 で削除済みで、どの方式も未着手 | 2026-12-06 |
| [variant-materialization-staging-handoff.md](./variant-materialization-staging-handoff.md) | 1 文書に複数の chunk 構成を持たせる旧設計（KB の取込設定で決める）の staging 引き継ぎ | 今は文書レシピが chunk_set を持つ（agents/settings-responsibility.md） | 2026-12-06 |
| [variant-parser-axis-reextraction-spike.md](./variant-parser-axis-reextraction-spike.md) | parser・前処理の違いごとに抽出を分ける設計の spike（2026-06。未実装の時点の案） | 抽出の版は別の形（`rag_document_extractions`・`compute_extraction_recipe_id`）で実装済み | 2026-12-06 |

## ほかの文書に取り込んだ文書

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [aidb-memory-engineering.md](./aidb-memory-engineering.md) | 外部の講演の RAG 手法（AIDB Memory Engineering）の各要素と回答フローの対応、#595 で削除したものの一覧 | 今も正しい記述は rag-architecture.md「AIDB Memory Engineering の手法と回答フローの対応」へ取り込んだ | 2026-12-06 |

## 作業の記録（`rag/.learnings/` から移したもの）

| 文書 | 何の記録か | 保管の理由 | 保管した日 |
|---|---|---|---|
| [learnings-2026/ERRORS.md](./learnings-2026/ERRORS.md) | 2026-06〜2026-07 に、作業中の AI エージェントが残したエラーの記録（3,900 行余り） | monorepo になる前の repo の記録で、どこからも読まれず、path・コマンド・構成が今と違う。今の知見は `docs/knowledge/playbook/` に置く | 2026-12-06 |
| [learnings-2026/LEARNINGS.md](./learnings-2026/LEARNINGS.md) | 2026-06 に、作業中の AI エージェントが残した学びの記録（3 件） | 同上 | 2026-12-06 |
