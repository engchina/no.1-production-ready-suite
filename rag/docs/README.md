---
title: "RAG の文書の一覧"
version: 1.0.0
status: approved
owner: rag
created: 2026-12-06
updated: 2026-12-06
---

# RAG の文書の一覧

> `rag/docs/` の下の文書を、観点ごとに「何の文書か・いつ読むか」で挙げる（観点の定義は [docs/agents/knowledge.md](../../docs/agents/knowledge.md)「7 つの観点と文書の対応」）。どの作業でも守る規則と作業の前に読む文書は [AGENTS.md](../AGENTS.md) の表にある。
> 文書を足す・移す・保管するときは、この一覧も同じ PR で直す（今の仕様は観点の節へ、1 回きりの調査・比較・移行の記録は「記録」へ）。

## 業務（機能の要求・用語・業務の規則と例外）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/settings-responsibility.md](./agents/settings-responsibility.md) | 文書レシピ・KB・検索・回答プロファイルの 3 層の設定責務と、機能ごとの設定の置き場所の規則 | 設定・取込・検索の工程を足す・変える前 |
| [answer-capability-inventory.md](./answer-capability-inventory.md) | 検索・回答の能力ごとの必須 / 任意、失敗時の縮退、記録の場所と degraded_steps の種類の一覧 | 回答の経路に能力・縮退を足す・変える前 |
| [confirmation-answer-rules.md](./confirmation-answer-rules.md) | 回答の規則を足す場所（回答プロンプトの役割の文・プロファイルの追加の指示）と既定の書き方 | 回答の書き方の規則を足す・変える前 |
| [design/vision-text-projection.md](./design/vision-text-projection.md) | 図・画像の読み取りの文を回答用と検索用に分ける内部契約と、保存版・再処理の規則 | Vision の本文・検索の補助語・分割の対応に触る前 |
| [image-parsing-purpose.md](./image-parsing-purpose.md) | 画像解析の用途（実データ・記録 / 画面例・説明用）の設定・版への固定・保存した読取方針との関係 | 画像の用途の設定・読取方針に触る前 |
| [knowledge-base-management.md](./knowledge-base-management.md) | ナレッジベースのデータモデル・API・画面・項目抽出の仕様と、導入時の設計案・実装計画 | KB の API・所属・項目抽出の定義を変える前 |
| [knowledge-source-sync.md](./knowledge-source-sync.md) | 外部の知識源を継続して同期するときの契約（差分・再開・削除・権限の撤回）と manifest の CLI の使い方 | 知識源の同期の CLI・connector を足す・変える前 |
| [language-resources.md](./language-resources.md) | 言語の書き方をコードからデータへ移す言語資源の設計（構成・保存の層・公開と再処理） | 言語資源の項目・保存・画面・重ね合わせに触る前 |
| [rag-engine.md](./rag-engine.md) | 回答フローの検索・rerank・根拠の拡張・文脈の補完の仕様と、回答の設定の一覧・保存先 | 回答の検索・rerank・補完の工程や回答の設定を変える前 |
| [reference-answer-flow.md](./reference-answer-flow.md) | 回答の生成の入力の選び方（上限内は 1 回・超えたら分割読取）・回答種別・技術的な再試行の仕様 | 回答の生成・分割読取・再試行を変える前 |
| [request-recovery-policy.md](./request-recovery-policy.md) | 根拠不足のときの扱いの方針（生成後に LLM で確かめない・追加の検索は共有の予算）。7 行 | 根拠不足のときの追加の検索を変える前 |
| [retrieval-overflow.md](./retrieval-overflow.md) | 全文検索の式が語・文字数の上限に達したときの、要求ごとの補いの検索と記録の仕様 | 全文検索の上限・補いの検索を変える前 |
| [structured-source-reader.md](./structured-source-reader.md) | JSONL へ変換した資料の原文の構造化表示と記録単位の強調の仕様・API・検証の手順 | 構造化レコードの原文表示・根拠の表示に触る前 |
| [text-source-highlighting.md](./text-source-highlighting.md) | TXT・Markdown・JSON・HTML の原本の文字範囲への定位と強調の仕様・再処理の要否・検証の手順 | 原本の対応箇所の表示・位置表に触る前 |
| [vision-shared-connections.md](./vision-shared-connections.md) | 図の接続・分岐点の読み取りと保存の構造、checkpoint の版、図の領域が無い画像の全体の読取の仕様 | 図の読み取りの構造・Vision の版に触る前 |
| [weighted-rrf.md](./weighted-rrf.md) | ベクトル検索と全文検索の結果を統合する RRF の比重・計算・主検索 1 回の入力・範囲指定の仕様 | 主検索の融合・比重・全文検索の文の作り方を変える前 |
| [wiki-navigation.md](./wiki-navigation.md) | Wiki ナビゲーションの構築・保存・別文書への参照・Wiki 検索・図・チャットでの使い方の仕様 | Wiki の構築・検索・図・チャットの合流に触る前 |

## 構成（構成・技術の選定・責務の境界）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/development.md](./agents/development.md) | RAG 固有の技術スタック・systemd での配備・実 Oracle のテスト・旧名の置き換えの規則 | 依存・配備・実 Oracle のテスト・migration に触る前 |
| [agents/structure.md](./agents/structure.md) | RAG の backend・frontend・services のディレクトリ構成 | コードの置き場所を決めるとき |
| [aidb-memory-engineering.md](./aidb-memory-engineering.md) | 外部の講演の RAG 手法（Memory Engineering）の各要素と今の回答フローの対応 | 手法と回答フローの対応を確かめるとき |
| [oracle-hnsw-vector-index.md](./oracle-hnsw-vector-index.md) | 主検索の HNSW ベクトル索引の推奨 DDL・検索精度プロファイル・メモリ見積もり・再現率の測り方 | ベクトル索引の値・検索精度・再作成の手順に触る前 |
| [rag-architecture.md](./rag-architecture.md) | 取込から検索・回答・MCP までの全体の流れと、認可の範囲・監査・DDL 例・trace の構成 | 取込・検索・MCP の入口や認可の範囲の全体像を確かめるとき |
| [reference-rag-projects.md](./reference-rag-projects.md) | 外部の RAG の OSS・研究の一覧と、各手法を確定スタックへ再マップした採否のメモ | 新機能の設計で外部の手法を比べるとき |

## 書き方（実装の規約・頻出の型・避ける型）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/ui.md](./agents/ui.md) | RAG のナビの構成・権限での出し分け・「AI 活用」のデータの見え方と RAG 固有の UI の規則 | 画面・ナビ・権限・データの見え方に触る前 |
| [frontend-messaging-spec.md](./frontend-messaging-spec.md) | 保存の失敗と文書詳細の失敗表示について、共通の UX 契約に対する RAG の適用先 | 文書詳細・エディタの失敗や案内の表示を変える前 |
| [frontend-page-archetypes-spec.md](./frontend-page-archetypes-spec.md) | RAG の各画面のページの型（A〜D）と、対象の操作の置き場所・例外の割り当て | RAG の画面・一覧・行の操作を足す・変える前 |
| [frontend-workspace-state-spec.md](./frontend-workspace-state-spec.md) | RAG の離脱ガードの対象と、sessionStorage / URL に保つ作業状態の field の割り当て | 画面の入力・絞り込み・下書きの保持を変える前 |
| [text-matching.md](./text-matching.md) | モデルを使わない語の照合の 4 層（rag_engine.matching）の契約と、導入時の棚卸し・測定の記録 | rag_engine.matching か業務ガイドの照合に触る前 |

## 確かめ方（何が正しいか・テストと評価の方法）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [evaluation-observability-guardrails.md](./evaluation-observability-guardrails.md) | 品質評価の指標・閾値・API・判定の形、Prometheus と監査ログ、安全チェックの仕様 | 評価の指標・判定・metrics・安全チェックを変える前 |
| [evaluation-testsets.md](./evaluation-testsets.md) | 品質評価のテストセットの作成・確認・評価の実行・Excel の入出力の使い方と保存の規則 | テストセットの画面・保存・Excel の列を変える前 |
| [retrieval-budget-evaluation.md](./retrieval-budget-evaluation.md) | 検索の段ごとの件数の予算（取得・rerank・起点・回答本文）の契約と、上限の比較の準備・記録 | 検索の件数の既定・上限を変える前、比較するとき |

## 運用（配備・監視・復旧・更新手順）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [deployment.md](./deployment.md) | RAG のローカル開発・本番構成（systemd・sudoers）・リリース前の検査・運用パラメータの手順 | 配備・起動・運用の設定に触る前、再配備するとき |
| [language-pack-current-contract.md](./language-pack-current-contract.md) | 保存済みの言語資源の読み取りの契約（欠けた項目の補完・hash）と配備前後の確認・NG の対処 | 言語資源の項目を足す・廃止する前、配備の確認が NG のとき |
| [native-index-maintenance.md](./native-index-maintenance.md) | 原生 hybrid 索引の削除の残りを整理する処理の動き・FULL の間隔の根拠・運用の確認 SQL | 索引の整理の間隔を変える前、候補の不足を調べるとき |

## 記録（1 回きりの調査・比較・移行の記録。今の仕様ではない）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [answer-baseline-2026-10.md](./answer-baseline-2026-10.md) | 2026-10 の検索・回答の所要時間の計測と、業務ガイドあり / なし / Agent 経路の比較の記録 | 当時の計測と判断の経緯をたどるとき |
| [answer-evaluation-comparison.md](./answer-evaluation-comparison.md) | 正確性の評価の判定の形（rubric 28 の時点。矛盾・未評価・対象外の区分と集約の規則） | 旧 rubric の判定の形の経緯をたどるとき |
| [answer-prompt-pipeline-review.md](./answer-prompt-pipeline-review.md) | 回答プロンプト画面の段の表示順と、変更履歴との照合の結果（1 回の照合の記録） | プロンプトの段の当時の照合結果をたどるとき |
| [business-support-implementation.md](./business-support-implementation.md) | 業務支援の改修（#1218 / #1254）の要求ごとの実装の対応表と 2026-10 の判断の記録 | 業務ガイド・回答の対応の経緯を Issue からたどるとき |
| [injection-quarantine.md](./injection-quarantine.md) | 注入の疑いの根拠を隔離するかの比較の測定と、隔離を採用しない判断の記録（#2578） | 注入の検知・根拠の扱いを変える前、測り直すとき |
| [oracle-variant-backfill-runbook.md](./oracle-variant-backfill-runbook.md) | V3 の chunk_set・抽出・layer の migration と回填を検証する手順（2026-06） | V3 の移行の経緯をたどるとき |
| [pipeline-advanced-strategies.md](./pipeline-advanced-strategies.md) | 未着手の高度な検索・回答方式（章節の木の推論検索・視覚検索・Self-RAG など）の設計メモ | これらの方式を新しく検討するとき |
| [retrieval-threshold-validation.md](./retrieval-threshold-validation.md) | 類似度と rerank の関連度の下限を合成データで比べた検証の記録（#4017・#4019） | 下限を導入した当時の根拠をたどるとき |
| [search-answer-profile-upgrade.md](./search-answer-profile-upgrade.md) | 検索・回答プロファイルへの改名（#860）の一括更新の手順・保存値の対応・公開契約 | 改名の migration と旧名の残る範囲を確かめるとき |
| [section-completion-evaluation.md](./section-completion-evaluation.md) | 章節の補完の候補ごとの実装の状態と採否の判断、追加の比較の計画（#2759〜#2761） | 章節の拡張の方式を足す・比べる前 |
| [variant-materialization-staging-handoff.md](./variant-materialization-staging-handoff.md) | 1 文書に複数の chunk 構成を持たせる旧設計（KB の設定で決める）の staging 引き継ぎ | chunk_set の設計の経緯をたどるとき |
| [variant-parser-axis-reextraction-spike.md](./variant-parser-axis-reextraction-spike.md) | parser・前処理の違いごとに抽出を分ける設計の spike（2026-06。未実装の時点の案） | 抽出の版の設計の経緯をたどるとき |
