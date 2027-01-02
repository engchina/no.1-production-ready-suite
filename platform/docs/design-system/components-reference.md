---
title: "共有 UI の部品の参照（props の型・使い方・製品の分担）"
version: 1.3.0
status: approved
owner: platform
created: 2026-09-13
updated: 2026-12-31
---

# 共有 UI の部品の参照（props の型・使い方・製品の分担）

`@production-ready/ui`（`platform/packages/ui`）の部品ごとの props の型・使い方・製品の分担・単体テストの場所の参照。
**正は `platform/packages/ui/src` の型と実装**で、食い違うときはコードを正とする。対応する決定と理由は `README.md` の §4（柱 C）を参照。

最初の参照実装（引き渡しのときの React + インラインスタイルの jsx。`Tabs` / `PageBody` / `PageHeader` / `Button` / `StatusBadge` / `Pagination` / `DataTable` / `Sidebar` / `AppShell`）は、今の部品（`.tsx` + Tailwind。アイコンは `LucideIcon`）と合わないので [保管した記録](../archive/design-system-initial-reference-implementation.md) へ移した（#6157）。一緒に保管した props の宣言のうち、今の型と合わないものは、次のコードの型を読む。

| 部品 | props の正 |
|---|---|
| `Tabs` / `TabPanel` | `platform/packages/ui/src/components/ui/tabs.tsx`（`TabItem` / `TabsProps`）。後の変更は [components-layout.md](./components-layout.md) の「Tabs — 変更」の節 |
| `PageBody` / `Section` | `platform/packages/ui/src/components/app-shell/PageBody.tsx` |
| `PageHeader` / `Breadcrumbs` | `platform/packages/ui/src/components/app-shell/PageHeader.tsx`（`PageHeaderAction` / `PageHeaderBack`）・`Breadcrumbs.tsx` |
| `StatusBadge` | `platform/packages/ui/src/components/data/status-badge.tsx`（`StatusVariant`） |
| `Sidebar` | `platform/packages/ui/src/components/app-shell/Sidebar.tsx` |

## 部品の群ごとの文書

本文は、部品の群ごとの文書にある（#6157 で分けた。1 つの文書を 1,200 行以下にするため）。「components-reference「…」」のような参照は、下の表で節のある文書を引く。

| 文書 | 群 |
|---|---|
| [components-layout.md](./components-layout.md) | ページの骨格 |
| [components-fields.md](./components-fields.md) | 入力欄 |
| [components-fields-select.md](./components-fields-select.md) | 選択欄 |
| [components-controls.md](./components-controls.md) | ボタンと操作の部品 |
| [components-feedback.md](./components-feedback.md) | 通知・エラー・読み込み中 |
| [components-lists.md](./components-lists.md) | 一覧 |
| [components-chat.md](./components-chat.md) | チャット |
| [components-chat-answer.md](./components-chat-answer.md) | チャットの回答 |
| [components-runs.md](./components-runs.md) | 実行履歴・処理の経過 |
| [components-evidence.md](./components-evidence.md) | 根拠・原文のプレビュー |

節の見出し（分ける前の順）と、その節がある文書:

| 節 | 文書 |
|---|---|
| Button / ButtonLink — 変更 | [components-controls.md](./components-controls.md) |
| Pagination — 変更（#265 / #1891） | [components-lists.md](./components-lists.md) |
| DataTable — 変更（一覧用の props。platform #56） | [components-lists.md](./components-lists.md) |
| AppShell — md 未満のナビのドロワー（#367。案 A に決定） | [components-layout.md](./components-layout.md) |
| SecretField — **新規**（#296） | [components-fields.md](./components-fields.md) |
| Toaster / toast / Banner — 変更（#351 / #411 / #1728） | [components-feedback.md](./components-feedback.md) |
| CombinedBanner — **新規**（#5183） | [components-feedback.md](./components-feedback.md) |
| BlockedPageNotice — **新規**（#325） | [components-feedback.md](./components-feedback.md) |
| SelectField — 変更（#352） | [components-fields-select.md](./components-fields-select.md) |
| PageHeader の「その他の操作」メニュー — 変更（#363） | [components-layout.md](./components-layout.md) |
| ToggleChip / Switch — 変更（#364） | [components-controls.md](./components-controls.md) |
| Tabs — 変更（#364） | [components-layout.md](./components-layout.md) |
| Tooltip — **新規**（#372） | [components-controls.md](./components-controls.md) |
| InfoTip — **新規**（#901） | [components-controls.md](./components-controls.md) |
| 読み込み中と一覧の表示密度 — **新規**（#265） | [components-feedback.md](./components-feedback.md) |
| ExecutionConfirmationField — **新規**（#379） | [components-fields.md](./components-fields.md) |
| TextField — 変更（#384） | [components-fields.md](./components-fields.md) |
| TextField — 候補（`suggestions`、#547） | [components-fields.md](./components-fields.md) |
| TextareaField — 新規（#584） | [components-fields.md](./components-fields.md) |
| Tabs — 変更（#374） | [components-layout.md](./components-layout.md) |
| Tabs — 変更（#396）: ペインの中の見方の切り替え | [components-layout.md](./components-layout.md) |
| Tabs — 変更（#542）: エラーのあるタブ | [components-layout.md](./components-layout.md) |
| Disclosure — **新規** / DisclosureChevron — 変更（#397） | [components-controls.md](./components-controls.md) |
| RowTitleButton — **新規**（#421） | [components-lists.md](./components-lists.md) |
| ClampedText — **新規**（#6320） | [components-lists.md](./components-lists.md) |
| 必須の表示: RequiredBadge — 変更 / FieldLabel・FieldLegend・Fieldset — **新規**（#531） | [components-fields.md](./components-fields.md) |
| IdentifierText / IdentifierList — **新規**（#6299） | [components-lists.md](./components-lists.md) |
| SearchField — **新規**（#535） | [components-lists.md](./components-lists.md) |
| SearchableSelectField / SearchableMultiSelect — **新規**（#578） | [components-fields-select.md](./components-fields-select.md) |
| TargetSelectField / targetOptions — **新規**（#7501） | [components-fields-select.md](./components-fields-select.md) |
| DataLoadFailureState / StaleDataNotice / dataLoadView（#4217） | [components-feedback.md](./components-feedback.md) |
| ApiErrorBanner / ApiErrorState / presentApiError — **新規**（#900 / #906） | [components-feedback.md](./components-feedback.md) |
| OpenConversationAction — **新規**（#2343） | [components-runs.md](./components-runs.md) |
| OpenRunInputAction — **新規**（#3309） | [components-runs.md](./components-runs.md) |
| ProcessFailureNotice / processFailureDetails / processFailureFacts / failedStepName — **新規**（#2342） | [components-feedback.md](./components-feedback.md) |
| PreconditionBanner — **新規**（#1688） | [components-feedback.md](./components-feedback.md) |
| FormActionBar の確定の行 — 変更（#1786。#2715 で `sticky` を削除） | [components-layout.md](./components-layout.md) |
| CopyButton / copyTextToClipboard — **新規**（#2099。RAG の `CopyTextButton`（#2086）・NL2SQL と system-settings の `copyTextToClipboard` を移した） | [components-controls.md](./components-controls.md) |
| OneTimeSecret — **新規**（#1805。Agent の #790 から共有へ移した） | [components-fields.md](./components-fields.md) |
| SaveErrorBanner — **新規**（#585。#1786 で置き場所を変更） | [components-feedback.md](./components-feedback.md) |
| ListToolbar / ListPicker / LoadMoreFooter — **新規**（#600） | [components-lists.md](./components-lists.md) |
| ColumnBrowser — **新規**（#2141） | [components-lists.md](./components-lists.md) |
| 一覧の絞り込み: FilterSelect / FilterChipGroup / ListToolbar の条件のクリアとシート — **新規**（#1933） | [components-lists.md](./components-lists.md) |
| 操作部品の高さと幅: `size` / `width` / `FieldActionRow` / `fieldControlClassName` — **新規**（#613） | [components-fields.md](./components-fields.md) |
| SideSheet — **新規**（#664） | [components-layout.md](./components-layout.md) |
| ListDetailLayout / useUrlSelection / ListDetailPager — **新規**（#2281） | [components-layout.md](./components-layout.md) |
| 間隔を持つ部品と Stack / Row — **新規**（#7515） | [components-layout.md](./components-layout.md) |
| CodeBlock — **新規**（#7509） | [components-layout.md](./components-layout.md) |
| RunStopButton — **新規**（#805。#413 で RAG に作った部品を移した） | [components-controls.md](./components-controls.md) |
| FeedbackControls — **新規**（#805） | [components-chat-answer.md](./components-chat-answer.md) |
| useActionPending — **新規**（#819） | [components-controls.md](./components-controls.md) |
| ChatUserMessage / createOptimisticChatMessage — **新規**（#907） | [components-chat.md](./components-chat.md) |
| ChatProgress — **新規**（#1145） | [components-runs.md](./components-runs.md) |
| ResultTable — **新規**（#1154 / #1178。旧名 ChatResultTable） | [components-chat-answer.md](./components-chat-answer.md) |
| ChatLayout / useChatHistoryPanel — **新規**（#1161） | [components-chat.md](./components-chat.md) |
| ChatComposer / ChatComposerOption — **新規**（#1161） | [components-chat.md](./components-chat.md) |
| useChatComposerAttachments / ChatAttachmentProvider / chatAttachmentNoticeItem — **新規**（#2517・#7123） | [components-chat.md](./components-chat.md) |
| ChatReadOnlyNotice — **新規**（#3244） | [components-chat.md](./components-chat.md) |
| ChatHistoryList — **新規**（#1161） | [components-chat.md](./components-chat.md) |
| useChatHistoryActions — **新規**（#1817） | [components-chat.md](./components-chat.md) |
| useChatAutoScroll — **新規**（#1161） | [components-chat.md](./components-chat.md) |
| ChatTurn / ChatAnswer / ChatPendingTurn — **新規**（#1161） | [components-chat.md](./components-chat.md) |
| ChatQuestionActions / useChatQuestionRetry — **新規**（#7236） | [components-chat.md](./components-chat.md) |
| ChatGuardrailNotice / isGuardrailBlockedError — **新規**（#5191） | [components-chat.md](./components-chat.md) |
| MarkdownText — **新規**（#1808） | [components-chat-answer.md](./components-chat-answer.md) |
| ClarificationCard / ClarificationRecord — **新規**（#1839） | [components-chat-answer.md](./components-chat-answer.md) |
| RadioOptionGroup — **新規**（#5340） | [components-fields-select.md](./components-fields-select.md) |
| RunHistoryTable / RunHistoryToolbar / RunStatusBadge / RunSummary / RunTimeline / RunDetailLayout — **新規**（#1955） | [components-runs.md](./components-runs.md) |
| RunEventLog — **新規**（#2386） | [components-runs.md](./components-runs.md) |
| 回答の根拠と本文の節: AnswerEvidence / EvidenceList / EvidenceCard / AnswerSections — **新規**（#2328。RAG の `AnswerCitations` / `CitationCard` / `AnswerText` から移した） | [components-evidence.md](./components-evidence.md) |
| 原文のプレビュー: DocumentPreview / PreviewViewer / evidencePreviewFocus — **新規**（#2389。RAG の `DocumentPreview` / `PreviewViewer` / `lib/bbox.ts` / `lib/preview-viewer.ts` から移した） | [components-evidence.md](./components-evidence.md) |
| 回答の中の SQL: ChatSqlBlock / SqlSafetyBadge — **新規**（#2346。NL2SQL の `ChatScaffold` の `ChatSqlBlock` から移した） | [components-chat-answer.md](./components-chat-answer.md) |
| 内容の言語: resolveContentLang / detectContentLang / normalizeContentLang — **新規**（#3335） | [components-evidence.md](./components-evidence.md) |
| 構造化した原文の共通表示（#4888） | [components-evidence.md](./components-evidence.md) |
