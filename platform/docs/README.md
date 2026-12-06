---
title: "platform の文書の一覧"
version: 1.0.0
status: approved
owner: platform
created: 2026-12-06
updated: 2026-12-06
---

# platform の文書の一覧

> `platform/docs/` の下の文書を、観点ごとに「何の文書か・いつ読むか」で挙げる（観点の定義は [docs/agents/knowledge.md](../../docs/agents/knowledge.md)「7 つの観点と文書の対応」）。どの作業でも守る規則と作業の前に読む文書は [AGENTS.md](../AGENTS.md) の表にある。
> 文書を足す・移す・保管するときは、この一覧も同じ PR で直す（今の仕様は観点の節へ、1 回きりの調査・比較・移行の記録は「記録」へ）。

## 案内（入口・目次・どの作業でも守る規則）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [ux-contracts/README.md](./ux-contracts/README.md) | UX 契約（3 製品共通の画面の振る舞い）の 7 本の目次と、デザインシステム・製品の文書との優先順位 | 画面の振る舞いの規約を探すとき |

## 業務（機能の要求・用語・業務の規則と例外）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [mcp-api-keys.md](./mcp-api-keys.md) | 外部の MCP クライアントが API キーで 3 製品を使う仕様と接続の手順 | API キー・MCP の入口・外部クライアントの接続を変える前 |

## 構成（構成・技術の選定・責務の境界）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [design-system/ARCHITECTURE.md](./design-system/ARCHITECTURE.md) | 3 製品が共有 UI を使う契約（依存の向き・画面の型・責任の境界・禁止事項・版の運用） | UI（画面・共有部品・図）に触る前 |

## 書き方（実装の規約・頻出の型・避ける型）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [agents/lint.md](./agents/lint.md) | デザインシステムの遵守 lint の正本・対象・製品からの参照の書き方・規則を変える手順 | lint の規則を足す・変える・製品から参照するとき |
| [backend-standard.md](./backend-standard.md) | 3 製品共通の backend の規約（スタック・API の形・DB の状態・MCP 連携・trace・設定） | backend の API・設定・DB 接続・製品間の連携を実装する前 |
| [design-system/README.md](./design-system/README.md) | 共有 UI のトークン（色・文字・余白）と部品ごとの決定と理由、見た目の変更の一覧、検収基準の正本 | 共有 UI の部品・トークン・画面の見た目に触る前 |
| [design-system/components-reference.md](./design-system/components-reference.md) | 共有 UI の部品ごとの参照実装・props の型・使い方・製品の分担と単体テストの場所の一覧 | 共有 UI の部品を足す・変える前、props を確かめるとき |
| [logging-standard.md](./logging-standard.md) | 診断ログの共通の契約（項目・時刻・相関 ID・event と level・脱機密化・閲覧の手順） | ログの出力・項目・閲覧の script を変える前 |
| [ux-contracts/buttons.md](./ux-contracts/buttons.md) | ボタンの 3 製品共通の規約（役割・配置・操作の置き場所・命名・loading・実行と停止） | ボタン・操作の行・操作のメニューを足す・直す前 |
| [ux-contracts/confirm-before-answer.md](./ux-contracts/confirm-before-answer.md) | 回答前の確認（曖昧な質問を回答の前に確かめる）の用語・出し方・操作・上限・製品の割り当て | 回答前の確認のカード・文言・設定を変える前 |
| [ux-contracts/cross-cutting.md](./ux-contracts/cross-cutting.md) | 3 製品共通の保守の原則（更新 API の所有範囲・認可の強制・i18n と e2e・ロール / 利用者の表示） | 更新 API・認可・i18n の文言・ロールや利用者の表示を変える前 |
| [ux-contracts/messaging.md](./ux-contracts/messaging.md) | 通知・エラー・確認・読み込み中・処理の失敗・チャットの送信の出し方を決める 3 製品共通の UX 契約 | 通知・エラー・空/読込の表示やチャットの送信を作る・直す前 |
| [ux-contracts/page-archetypes.md](./ux-contracts/page-archetypes.md) | ページの 4 つの型とチャットの骨格、一覧・絞り込み・ページ送りなど共有部品の使い方の UX 契約 | 画面のレイアウト・一覧・絞り込み・詳細の出し方を作る・直す前 |
| [ux-contracts/run-history.md](./ux-contracts/run-history.md) | 3 製品の実行履歴の一覧・詳細、処理の経過（trace の投影）と軌跡の調査の表示の規約 | 実行履歴・処理の経過・軌跡の画面や記録の出し方を変える前 |
| [ux-contracts/workspace-state.md](./ux-contracts/workspace-state.md) | ページ遷移・再読込のときに残す作業状態と、未保存の変更の離脱ガードの 3 製品共通の原則 | 画面の状態の保持・下書き・離脱の確認を変える前 |

## 記録（1 回きりの調査・比較・移行の記録。今の仕様ではない）

| 文書 | 何の文書か | いつ読むか |
|---|---|---|
| [process-description-coverage.md](./process-description-coverage.md) | 処理の経過の工程名とモデルの用途の表示を、実装とテストへ対応づけた表（1 回の変更の記録） | 処理の経過の工程名・モデルの用途の表示を変える前 |
