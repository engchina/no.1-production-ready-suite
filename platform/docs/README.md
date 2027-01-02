---
title: "platform の文書の一覧"
version: 1.1.0
status: approved
owner: platform
created: 2026-12-06
updated: 2026-12-07
---

# platform の文書の一覧

> `platform/docs/` の下の文書を、観点ごとに「何の文書か・いつ読むか」で挙げる（観点の定義は [docs/agents/knowledge.md](../../docs/agents/knowledge.md)「7 つの観点と文書の対応」）。どの作業でも守る規則と作業の前に読む文書は [AGENTS.md](../AGENTS.md) の表にある。
> 文書を足す・移す・保管するときは、この一覧も同じ PR で直す（今の仕様は観点の節へ。1 回きりの調査・比較・移行の記録は、`archive/` へ移して [archive/README.md](./archive/README.md) に挙げる）。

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
| [design-system/README.md](./design-system/README.md) | デザインシステムの正本の入口。節の番号（§0〜§11）ごとの概要と子の文書へのリンク、実装の形、検収基準、まだ決まっていないこと | 共有 UI の部品・トークン・画面の見た目に触る前（「README §N」の参照をたどるとき） |
| [design-system/tokens.md](./design-system/tokens.md) | README §2・§3・§5・§6 の本文: 色トークンの 3 層・テーマと面スコープ、タイプスケールとアイコン寸法、旧名 → 新名の対応表、新規トークンの値と理由 | 色・文字・余白・影・z-index のトークンに触る前、lint が旧名を検出したとき |
| [design-system/decisions-layout.md](./design-system/decisions-layout.md) | README §4 の本文（ページの骨格と画面の操作）: `Tabs`・`PageBody`・`PageHeader`・詳細 / 作成 / 編集の画面の操作・`AppShell`・`SideSheet`・`ListDetailLayout` の決定と理由 | ページの骨格・見出しの操作・フォームの確定の行・2 ペインの画面に触る前 |
| [design-system/decisions-controls.md](./design-system/decisions-controls.md) | README §4 の本文（操作部品）: `Button`・`Spinner`・操作部品の高さと幅・`Tooltip` / `InfoTip`・フォーカス・`Disclosure`・必須の表示・入力欄と選択欄の決定と理由 | ボタン・入力欄・選択欄・開閉の領域に触る前 |
| [design-system/decisions-lists-chat.md](./design-system/decisions-lists-chat.md) | README §4 の本文（一覧・実行履歴・チャット・通知）: `DataTable`・`ListToolbar`・一覧の絞り込み・実行履歴・読み込み中と表示密度・`ResultTable`・`MarkdownText`・`ClarificationCard`・`Toaster` の決定と理由 | 一覧・絞り込み・実行履歴・チャットの回答の表示・通知に触る前 |
| [design-system/visual-changes.md](./design-system/visual-changes.md) | README §7 の本文: 意図的な見た目の変更の一覧（番号つき）と `packages/ui` の API の非互換の一覧 | 見た目を変える PR を書くとき（行を足す）、QA・レビューで回帰と区別するとき |
| [design-system/components-reference.md](./design-system/components-reference.md) | 共有 UI の部品の参照の入口（節の名前 → 群ごとの文書の表）。正は `platform/packages/ui/src` | 「components-reference「…」」の参照をたどるとき、部品の props を確かめるとき |
| [design-system/components-layout.md](./design-system/components-layout.md) | 部品の参照（ページの骨格）: `AppShell` のナビのドロワー・`PageHeader` の「その他の操作」・`Tabs` の変更・`FormActionBar`・`SideSheet`・`ListDetailLayout` | ページの骨格の部品を使う・変える前 |
| [design-system/components-fields.md](./design-system/components-fields.md) | 部品の参照（入力欄）: `SecretField`・`TextField`・`TextareaField`・必須の表示・操作部品の高さと幅・`FileDropzone` など | 入力欄を使う・変える前 |
| [design-system/components-fields-select.md](./design-system/components-fields-select.md) | 部品の参照（選択欄）: `SelectField`・`SearchableSelectField`・`TargetSelectField`・`RadioOptionGroup` | 選択欄を使う・変える前 |
| [design-system/components-controls.md](./design-system/components-controls.md) | 部品の参照（ボタンと操作の部品）: `Button` / `ButtonLink`・`ToggleChip` / `Switch`・`Tooltip`・`InfoTip`・`Disclosure`・`CopyButton`・`RunStopButton`・`useActionPending` | ボタン・切り替え・補足の説明・開閉の部品を使う・変える前 |
| [design-system/components-feedback.md](./design-system/components-feedback.md) | 部品の参照（通知・エラー・読み込み中）: `Toaster` / `Banner`・`CombinedBanner`・`BlockedPageNotice`・読み込み中と一覧の表示密度・読み取りと処理の失敗の部品・`PreconditionBanner`・`SaveErrorBanner` | 通知・失敗・読み込み中の表示を使う・変える前 |
| [design-system/components-lists.md](./design-system/components-lists.md) | 部品の参照（一覧）: `Pagination`・`DataTable` の一覧用の props・`RowTitleButton`・`SearchField`・`ListToolbar` / `ListPicker`・`ColumnBrowser`・一覧の絞り込み | 一覧・ページ送り・絞り込みを使う・変える前 |
| [design-system/components-chat.md](./design-system/components-chat.md) | 部品の参照（チャット）: `ChatLayout`・`ChatComposer`・履歴・1 往復の入れ物・ダウンロード・共有 | チャットの画面を使う・変える前 |
| [design-system/components-chat-answer.md](./design-system/components-chat-answer.md) | 部品の参照（チャットの回答）: `FeedbackControls`・`ResultTable`・`MarkdownText`・`ClarificationCard`・回答の中の SQL | 回答の表示を使う・変える前 |
| [design-system/components-runs.md](./design-system/components-runs.md) | 部品の参照（実行履歴・処理の経過）: `ChatProgress`・`RunHistoryTable` などの実行履歴の部品・`RunEventLog`・「会話を開く」「入力を開く」の操作 | 実行履歴・処理の経過の表示を使う・変える前 |
| [design-system/components-evidence.md](./design-system/components-evidence.md) | 部品の参照（根拠・原文のプレビュー）: 回答の根拠と本文の節・`DocumentPreview` / `PreviewViewer`・内容の言語・構造化した原文の共通表示 | 根拠の一覧・原文のプレビュー・内容の言語の扱いを使う・変える前 |
| [logging-standard.md](./logging-standard.md) | 診断ログの共通の契約（項目・時刻・相関 ID・event と level・脱機密化・閲覧の手順） | ログの出力・項目・閲覧の script を変える前 |
| [ux-contracts/buttons.md](./ux-contracts/buttons.md) | ボタンの 3 製品共通の規約（役割・配置・操作の置き場所・命名・loading・実行と停止） | ボタン・操作の行・操作のメニューを足す・直す前 |
| [ux-contracts/confirm-before-answer.md](./ux-contracts/confirm-before-answer.md) | 回答前の確認（曖昧な質問を回答の前に確かめる）の用語・出し方・操作・上限・製品の割り当て | 回答前の確認のカード・文言・設定を変える前 |
| [ux-contracts/cross-cutting.md](./ux-contracts/cross-cutting.md) | 3 製品共通の保守の原則（更新 API の所有範囲・認可の強制・i18n と e2e・ロール / 利用者の表示） | 更新 API・認可・i18n の文言・ロールや利用者の表示を変える前 |
| [ux-contracts/messaging.md](./ux-contracts/messaging.md) | 通知・エラー・確認・読み込み中・処理の失敗・チャットの送信の出し方を決める 3 製品共通の UX 契約 | 通知・エラー・空/読込の表示やチャットの送信を作る・直す前 |
| [ux-contracts/page-archetypes.md](./ux-contracts/page-archetypes.md) | ページの 4 つの型とチャットの骨格、一覧・絞り込み・ページ送りなど共有部品の使い方の UX 契約 | 画面のレイアウト・一覧・絞り込み・詳細の出し方を作る・直す前 |
| [ux-contracts/run-history.md](./ux-contracts/run-history.md) | 3 製品の実行履歴の一覧・詳細、処理の経過（trace の投影）と軌跡の調査の表示の規約 | 実行履歴・処理の経過・軌跡の画面や記録の出し方を変える前 |
| [ux-contracts/workspace-state.md](./ux-contracts/workspace-state.md) | ページ遷移・再読込のときに残す作業状態と、未保存の変更の離脱ガードの 3 製品共通の原則 | 画面の状態の保持・下書き・離脱の確認を変える前 |

## 保管した文書

1 回きりの記録・移行の記録（今の仕様ではない）は [archive/README.md](./archive/README.md) に、何の記録か・保管の理由・保管した日を添えて挙げる。
