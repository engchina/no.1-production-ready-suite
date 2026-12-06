---
title: "NL2SQL の文書の一覧"
version: 1.0.0
status: approved
owner: nl2sql
created: 2026-12-06
updated: 2026-12-06
---

# NL2SQL の文書の一覧

> `nl2sql/docs/` の下の文書を、観点ごとに「何の文書か・いつ読むか」で挙げる（観点の定義は [docs/agents/knowledge.md](../../docs/agents/knowledge.md)「7 つの観点と文書の対応」）。どの作業でも守る規則と作業の前に読む文書は [AGENTS.md](../AGENTS.md) の表にある。
> 文書を足す・移す・保管するときは、この一覧も同じ PR で直す（今の仕様は観点の節へ、1 回きりの調査・比較・移行の記録は「記録」へ）。

## 業務（機能の要求・用語・業務の規則と例外）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/ontology-standard.md](./agents/ontology-standard.md) | オントロジーの中身・用語の訳・画面の説明・生成の方針の規則 | オントロジーの生成・検証・Markdown・画面を変える前 |
| [agents/security-contracts.md](./agents/security-contracts.md) | 「AI 活用」のデータの見え方・role の権限昇格の防止・安全チェック・状態保持の規則 | 権限・会話・実行履歴・安全チェックの判定を変える前 |
| [db-admin-chat.md](./db-admin-chat.md) | DB 管理チャットの仕様（権限・生成・文ごとの実行・確認語・止める文・列の検査・API・会話の履歴・画面） | DB 管理チャットの生成・実行・監査・画面を変える前 |
| [profile-ontology-capabilities.md](./profile-ontology-capabilities.md) | 業務プロファイルのオントロジーの 13 分類・AI 構築・Markdown の公開・診断・統合の規則の設計 | オントロジーの構築・公開・検証を変える前 |
| [sample-data.md](./sample-data.md) | 「サンプルデータ管理」の 3 種の取り込み・削除の動作、API、同名オブジェクトの扱い | サンプルデータの取り込み・削除を変える前 |
| [security-rbac-deepsec.md](./security-rbac-deepsec.md) | 認証・RBAC・データの見え方・MCP の権限・Deep Data Security の設定と識別子の引用の規則 | 権限・Data Grant・MCP の認可を変える前 |
| [sql-chat.md](./sql-chat.md) | 「チャット」（SQL の生成と実行）の画面・ジョブ・処理の経過・結果の受け渡し・API・安全確認の設計 | チャットの生成・実行・履歴を変える前 |
| [sql-structure-roundtrip.md](./sql-structure-roundtrip.md) | 「SQL から質問を生成」の 3 段階の生成、論理構造・質問からの SQL の再生成、段階ごとの再試行の設計 | SQL から質問を生成する機能を変える前 |
| [synthetic-data-generation.md](./synthetic-data-generation.md) | 合成データ生成の受付・worker の実行・Oracle の記録との照合・状態の表示・配置の設計 | 合成データ生成の受付・worker を変える前 |
| [synthetic-data-preview.md](./synthetic-data-preview.md) | 合成データを一時表に生成し、確認してから対象の表へ適用・破棄する動作と整合性の設計 | 合成データの確認・適用・破棄を変える前 |

## 構成（構成・技術の選定・責務の境界）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/stack.md](./agents/stack.md) | NL2SQL の技術スタック（LLM・埋め込み・DB・ベクトルの次元・ライブラリ）の表 | モデル・DB・ライブラリを選ぶ・変える前 |
| [agents/structure.md](./agents/structure.md) | NL2SQL の機能の全体（AI 活用・データ準備・改善と運用）とディレクトリ構成 | 機能の全体とコードの置き場所を確かめるとき |
| [performance-architecture.md](./performance-architecture.md) | 画面の要求の種類ごとの時間の予算と、長い処理を永続 job・worker に出す構成の方針 | 一覧・詳細の API や長い処理を足す前 |
| [reference-rag-projects.md](./reference-rag-projects.md) | 新機能の設計で比べる外部の製品・手法の一覧と、採る点・採らない点のメモ | 新機能の設計で他の製品と比べるとき |

## 書き方（実装の規約・頻出の型・避ける型）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/ui.md](./agents/ui.md) | NL2SQL の用語（質問・検索）の細則、サイドナビ・lint・固有の部品の規則 | NL2SQL の画面・ナビ・文言・lint に触る前 |
| [backend-concurrency-contract.md](./backend-concurrency-contract.md) | event loop を塞がない規約と、job の期限・lease・再実行、一括の LLM 呼び出しの並行の契約 | backend の route・job・一括の LLM 呼び出しを書く前 |
| [enterprise-ai-structured-outputs.md](./enterprise-ai-structured-outputs.md) | Enterprise AI の構造化出力（json_schema・strict）の通信契約・適用範囲・失敗と再試行 | LLM の構造化出力の Schema・検証・再試行を変える前 |
| [frontend-button-spec.md](./frontend-button-spec.md) | ボタンの共通規約に対する NL2SQL の割り当て・グラフ操作部の例外・リセット操作の命名 | NL2SQL の画面のボタンを足す・文言を変える前 |
| [frontend-messaging-spec.md](./frontend-messaging-spec.md) | メッセージの共通規約に対する NL2SQL の差分と、回答前の確認（SQL 生成・チャット共通）の仕様 | NL2SQL の通知・エラー表示・回答前の確認を変える前 |
| [frontend-page-archetypes-spec.md](./frontend-page-archetypes-spec.md) | NL2SQL の各ページの型（A〜D）の割り当てと、一覧 + 詳細・分割ペインの使い分け | NL2SQL の画面を足す・一覧や詳細の構成を変える前 |
| [frontend-workspace-state-spec.md](./frontend-workspace-state-spec.md) | NL2SQL の作業状態の保存の境界・namespace と期限・画面ごとの復元する内容・検証の spec | 画面の作業状態に残す field を足す・変える前 |
| [nl2sql-route-access-checks.md](./nl2sql-route-access-checks.md) | 運用系 API と MCP が業務プロファイル単位のデータの境界を確かめる規則と、確認済みの route の表 | 業務プロファイルに関わる route・MCP のツールを足す前 |

## 確かめ方（何が正しいか・テストと評価の方法）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [nl2sql-ai-utilization-test-plan.md](./nl2sql-ai-utilization-test-plan.md) | AI 活用（SQL 生成・SELECT SQL・SQL から質問・実行履歴）の手動 / E2E のテスト仕様 | AI 活用の画面を手動・mock で通して確かめるとき |
| [nl2sql-data-preparation-test-plan.md](./nl2sql-data-preparation-test-plan.md) | データ準備の全メニューの手動 / E2E / API のテスト仕様と、テストデータの準備の手順 | データ準備の画面を実 DB・mock で通して確かめるとき |
| [nl2sql-legacy-absorption.md](./nl2sql-legacy-absorption.md) | 旧製品から取り込んだ管理 API の一覧・環境変数・実環境の smoke（手動の結合確認）の手順 | 旧製品由来の API・手動の結合確認の CLI に触る前 |
| [nl2sql-system-settings-test-plan.md](./nl2sql-system-settings-test-plan.md) | システム設定（OCI 認証・保存先・モデル・DB・システムテーブル・外観）の手動 / E2E のテスト仕様 | システム設定の画面を手動・mock で通して確かめるとき |
| [test-data/nl2sql-ai-utilization/README.md](./test-data/nl2sql-ai-utilization/README.md) | 「AI 活用」のテスト仕様で使う fixture（要求・mock の応答・SQL・質問）の directory の説明 | AI 活用のテスト仕様の fixture を使う前 |
| [test-data/nl2sql-data-preparation/README.md](./test-data/nl2sql-data-preparation/README.md) | 「データ準備」のテスト仕様で使う SQL・取り込みファイル・payload の一覧と実行の順 | データ準備のテスト仕様の fixture を使う前 |
| [test-data/nl2sql-system-settings/README.md](./test-data/nl2sql-system-settings/README.md) | システム設定のテスト仕様で使う fixture（payload・mock の応答・ダミーの鍵と wallet）の説明 | システム設定のテスト仕様の fixture を使う前 |

## 運用（配備・監視・復旧・更新手順）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [compute-operations.md](./compute-operations.md) | Compute 上の NL2SQL の構成・更新（update-after-pull.sh）・ログ・復旧の手順 | Compute の NL2SQL を更新・調査・復旧するとき |
| [configuration.md](./configuration.md) | 共通 .env と製品 .env の分担・優先順位・secret の扱い・設定の監査・既存環境の更新手順 | .env の置き場所を決める・設定を監査する・旧環境を更新するとき |

## 記録（1 回きりの調査・比較・移行の記録。今の仕様ではない）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [ai-utilization-action-review.md](./ai-utilization-action-review.md) | AI 活用の 4 画面のボタン別の再レビューの記録（2026-09-11。不具合 5 件と検証の結果） | 当時の点検の範囲と結果をたどるとき |
| [monorepo-server-migration.md](./monorepo-server-migration.md) | 稼働中の Compute を単独 repo の配置から monorepo の配置へ 1 回だけ移す手順書 | 単独 repo の時代の Compute を移した経緯をたどるとき |
| [no1-sql-assist-gap-audit.md](./no1-sql-assist-gap-audit.md) | 旧版（Gradio の SQL 支援ツール）の機能を今の構成へ移した対応表と Wallet 自動取得の移し方の記録 | 旧版から移した機能の経緯を調べるとき |
| [ontology-playground-study.md](./ontology-playground-study.md) | 外部のオントロジー作成ツールを調べ、採った手法と採らなかった機能を書いた調査の記録 | オントロジーの接地の確認の由来を調べるとき |
| [operations-action-review.md](./operations-action-review.md) | 「改善・運用」の 5 画面のボタンごとの確認と直した 8 件の記録（2026-09-11） | 当時の確認の範囲と結果を調べるとき |
| [system-settings-action-review.md](./system-settings-action-review.md) | システム設定の 6 画面のボタンごとの確認と直した 7 件の記録（2026-09-11） | 当時の確認の範囲と結果を調べるとき |
