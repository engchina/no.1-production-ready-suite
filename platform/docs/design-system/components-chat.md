---
title: "共有 UI の部品の参照: チャット"
version: 3.5.0
status: approved
owner: platform
created: 2026-12-07
updated: 2027-01-02
---

# 共有 UI の部品の参照: チャット

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。
>
> 回答の中身の部品（`FeedbackControls`・`ResultTable`・`MarkdownText` / `AnswerBody`・`ClarificationCard`・`ChatSqlBlock`）は [components-chat-answer.md](./components-chat-answer.md)。

## ChatUserMessage / createOptimisticChatMessage — **新規**（#907）

チャットの利用者のメッセージ（右寄せの吹き出し）と、送った質問を楽観的に出すための仮のメッセージの形。振る舞いの規則は UX 契約 messaging.md §11「チャットの送信」。送信・置き換えの API は製品ごとに違う（RAG は SSE、NL2SQL はジョブ、Agent は Run）ので、部品は形と状態だけを持つ。

```tsx
import {
  ChatUserMessage,
  createOptimisticChatMessage,
  withOptimisticChatStatus,
  type OptimisticChatMessage,
} from "@production-ready/ui";

const [pending, setPending] = useState<OptimisticChatMessage | null>(null);

function submit() {
  setPending(createOptimisticChatMessage(draft.trim()));   // status: "sending"、localId は画面の中だけの ID
  setDraft("");
  send.mutate(draft.trim(), {
    onSuccess: (created) => { putIntoConversationCache(created); setPending(null); },   // 確定したものに置き換える
    onError: () => setPending((p) => (p ? withOptimisticChatStatus(p, "failed") : p)),  // 残して再送信を出す
  });
}

{pending ? (
  <>
    <ChatUserMessage status={pending.status} failedLabel={t("chat.sendFailed")} testId="chat-pending">
      {pending.content}
    </ChatUserMessage>
    {pending.status === "failed" ? (
      <Banner severity="danger" action={<Button variant="secondary" size="sm" icon={RotateCcw} onClick={resend}>{t("chat.resend")}</Button>}>
        {reason}
      </Banner>
    ) : (
      <ProcessingIndicator active operationKey={pending.localId} startedAt={pending.sentAtMs} label={t("chat.answering")} />
    )}
  </>
) : null}
```

| 決めたこと | 理由 |
|---|---|
| 送信中（`sending`）も吹き出しの見た目は送信後と同じ（薄くしない・スピナーを付けない） | ChatGPT・Claude・Gemini と同じ。待ちの表示は回答の場所の 1 つだけにする（messaging.md §3.7 の単一スピナー） |
| 失敗（`failed`）は吹き出しの下に `failedLabel` を `AlertCircle` 付きで出す。原因と「再送信」は製品が Banner で出す | 質問の状態（送れていない）と原因・対処を分ける（messaging.md §9 P1 / P2）。色だけに頼らない |
| 状態は `data-status`（`sending` / `sent` / `failed` / `blocked` / `stopped`）に出す | e2e で状態を確かめる |
| 安全チェックが止めた質問（`blocked`。#5191）は吹き出しの下に `blockedLabel`（「安全チェックで停止しました」）を `ShieldAlert` 付きの `text-warning-fg` で出し、`failedLabel` は出さない | 送信の失敗ではない（送り直しても同じ結果）ことを、文とアイコンで分ける |
| 仮の ID は `crypto.randomUUID` を使わず時刻と連番で作る | http の IP 直打ちなど安全でない文脈で `randomUUID` が無い |
| `withOptimisticChatStatus(m, "sending")` は送信の時刻を数え直す。失敗・停止は送信の時刻を保つ | 再送信の経過時間を 0 から出す |
| 会話の持ち主以外（#3244 より前の system_admin。#1928）が送った質問は `senderLabel`（`ChatTurn` は `questionSender`）に「〈名前〉 が送信」を渡し、吹き出しの上に `UserRound`（14px）付きの `text-xs text-fg-muted` の文で出す（`data-chat-sender`）。持ち主が送った質問には渡さない | 同じ会話に別の人の質問が混ざることを、色ではなく文で分かるようにする。持ち主だけの会話は今までと同じ見た目 |

- 単体テストは `packages/ui/tests/chat-message.test.tsx`。
- 実ブラウザは Agent `e2e/chat.spec.ts` の「#907」のテスト（応答を遅らせて、送信の直後に質問と作成中の表示が出ること、新しい会話・続きの会話、失敗 → 再送信、停止。desktop / 375px、ライト / ダーク）。
- 使う所: 共通のチャットの `system-settings/src/agent-chat/ChatPage.tsx`（保存済みの質問の吹き出しも同じ部品）。

---

## ChatLayout / useChatHistoryPanel — **新規**（#1161）

チャットの骨格（3 製品共通）。会話の履歴（lg 以上は本文の横の `<aside>`、未満はモーダルの `SideSheet`）と、会話の領域（上端の行・`role="log"` の会話の欄・入力欄の領域）を 1 つの部品で描く。画面の型は UX 契約 [page-archetypes.md §6](../ux-contracts/page-archetypes.md#6-チャット会話の画面1161)。製品は履歴の中身・往復の表示・入力欄・文言を渡す。

```tsx
import { ChatLayout, useChatHistoryPanel } from "@production-ready/ui";

// lg 以上のインラインの開閉は製品の作業状態に残す（lg 未満のシートは残さない）。
const [historyOpen, setHistoryOpen] = useWorkspaceState("chat.historyOpen", false);
const history = useChatHistoryPanel({ inlineOpen: historyOpen, onInlineOpenChange: setHistoryOpen });

<ChatLayout
  history={history}
  historyTitle={t("chat.history")}            // 「会話の履歴」
  historyCloseLabel={t("chat.closeHistory")}  // 「会話の履歴を閉じる」
  historyContent={<ConversationList onSelect={(id) => { history.closeSheet(); open(id); }} />}
  label={t("chat.title")}
  conversationTitle={conversation?.title}
  conversationTitleLoading={Boolean(conversationId) && conversationQuery.isPending}
  newConversation={{ label: t("chat.new"), onClick: startNew }}
  logLabel={t("chat.messages")}               // 「会話」
  logRef={logRef}                             // 自動スクロールはこの要素の scrollTo
  composer={<FieldActionRow actions={<RunStopButton … />}><TextareaField … /></FieldActionRow>}
  testIdPrefix="chat"
>
  {turns}
</ChatLayout>
```

### ChatLayout の props

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `history` | `ChatHistoryPanel` | — | `useChatHistoryPanel` の戻り値 |
| `historyTitle` / `historyCloseLabel` | `string` | — | 履歴の見出し・名前（開閉ボタンの名前にも使う）と、シートを閉じるボタンの名前 |
| `historyCaption` | `string \| null` | — | 一覧を絞った期間の補足（「最近 90 日」。lg 以上は見出しの行の右端、lg 未満はシートの本文の先頭。パネルの `aria-describedby`）。一覧の応答の `history_days` から `chatHistoryWindowLabels(days)?.caption` で作り、0 件の文は同じ関数の `empty`（#2340） |
| `historyContent` | `ReactNode` | — | 履歴の中身（一覧・読み込み中・失敗・空・ページング） |
| `label` | `string` | — | 会話の領域（`<section>`）の名前 |
| `conversationTitle` / `conversationTitleLoading` | `string \| null` / `boolean` | — / `false` | 上端の行の会話の名前。名前が無く読み込み中なら `Skeleton`、どちらでもなければ何も出さない |
| `newConversation` | `{ label, onClick, disabled?, result? }` | — | 上端の行の右端の「新しい会話」（`MessageSquarePlus`）。`result` は操作の結果（会話を作れなかったときの `ApiErrorBanner` など）で、上端の行の直下に全幅で出す（messaging.md §10.1。#6207） |
| `share` | `ChatLayoutAction \| null` | — | 「ダウンロード」の左に置く `useChatShare` の戻り値（#7303）。`{ button, action, panel? }` で、lg 以上は `button`、lg 未満は「会話の操作」の項目 `action`、`panel` は幅に関係なく描く（#7676）。「チャットの共有」の権限が無い人・閲覧だけの会話・業務 Agent の「試す」では渡さない |
| `download` | `{ onDownload, disabled? } \| null` | — | 会話全体の書き出し（#7302）。lg 以上は「新しい会話」の左の `ChatDownloadMenu`、lg 未満は「会話の操作」の「会話 Word / Excel をダウンロード」（#7676）。閲覧だけの会話では渡さない。業務 Agent が削除された・使えない自分の会話には渡す（D-7699） |
| `remove` | `ChatLayoutAction \| null` | — | 「ダウンロード」の右に置く会話の「削除」（D-7699）。業務 Agent が削除された・使えない自分の会話だけで渡す（会話の履歴に並ばないため）。`button` は履歴の行と同じ `useChatHistoryActions` の `renderActions`、`action` は `deleteAction` |
| `historyToggleDisabled` | `boolean` | `false` | 履歴の開閉を押せない間（対象の一覧の読み込み中など。#1153） |
| `logLabel` / `logRef` | `string` / `Ref<HTMLDivElement>` | — | 会話の欄（`role="log"`）の名前と要素 |
| `children` | `ReactNode` | — | 会話の欄の中身 |
| `composer` | `ReactNode` | — | 入力欄の領域の中身（設定の行・入力欄と送信・通知） |
| `embedded` | `boolean` | `false` | スクロールするページの中に置く（業務 Agent の編集画面の「試す」。#2515）。lg 以上も全体の高さを 70dvh（最小 28rem）に固定し、残りの高さに伸ばさない（lg 未満は、会話の欄の下限を保つために伸びる） |
| `testIdPrefix` / `testIds` | `string` / `ChatLayoutTestIds` | `"chat"` | testid。既定は `<prefix>-history`・`-history-toggle`・`-panel`・`-conversation-title`・`-conversation`・`-composer-region`。シートの scrim は `<history>-scrim` |

### useChatHistoryPanel

`useChatHistoryPanel({ inlineOpen, onInlineOpenChange, id? })` → `{ inline, open, inlineOpen, sheetOpen, toggle, closeSheet, id, toggleRef }`。幅の判定は `useMediaQuery(CHAT_HISTORY_INLINE_QUERY)`（`(min-width: 1024px)`）。

| 決めたこと | 理由 |
|---|---|
| 履歴は既定で閉じ、lg 以上は開くと 20rem の列で会話の左に並べる。閉じている間も `<aside hidden>` を描く | 多くの利用者は履歴を使わないので会話に面積を渡す（#664）。開閉ボタンの `aria-controls` の先を常に保つ |
| lg 未満はモーダルの `SideSheet`。開閉は作業状態に残さず、幅が lg を越えたら閉じる | 戻ったとき・再読込でモーダルが画面を塞がない（workspace-state.md）。広げたときにモーダルが残らない |
| 会話の領域は画面の残りの高さ（lg 未満は最小 28rem、lg 以上は最小 30rem。対象の選択欄の補足の 1 行の分を含む。#7715）。会話の欄だけがスクロールする | 長い会話でページを伸ばさず、入力欄を常に会話の領域の下に置く（README §4「AppShell」）。画面の割合で高さを決めると、下に空きが残る（#7676） |
| lg 未満は、会話の欄に画面の高さの 4 割以上（`40dvh`）を残す。案内・添付・開いた「設定」で足りないときと、高さ 480px 未満の横向きの画面では、領域を伸ばしてページ全体でスクロールする（#7676） | 見出しと入力欄に機能を足しても、回答を読む高さが削られない。端末ごとの例外は作らない |
| 上端の行は履歴の開閉（左端）・会話の名前と、右端に対象の選択欄・「共有」・「ダウンロード」・「新しい会話」を置く | 会話名が無くても対象の選択欄を「新しい会話」の側に右寄せする。「共有」と「ダウンロード」は行が 48rem、「新しい会話」は「共有」と並ぶとき 48rem・「ダウンロード」だけと並ぶとき 28rem より狭いとアイコンだけにし（名前は Tooltip）、選択欄の幅を残す（#7302・#7303）。狭い幅では選択欄を縮め、横にはみ出さない。「新しい会話」は 1 か所（#889・#3964） |
| lg 未満の上端の行は 1 段にし、共有・ダウンロード・削除を右端の「…」（`RowActionMenu`。名前は「会話の操作」、testid は `<prefix>-menu`）にまとめる。できる操作が無ければ出さない（#7676） | 段が増えるたびに、回答を読む高さが減る |
| 文言は翻訳済みを受け、往復の表示・入力欄・履歴の中身は持たない | 業務の語彙と API（SSE・ジョブ・Run）は製品ごとに違う（page-archetypes.md §6.2） |

- 単体テストは `packages/ui/tests/chat-layout.test.tsx`。
- 実ブラウザは NL2SQL `tests/e2e/db-admin-chat.spec.ts`、Agent `e2e/chat.spec.ts`（履歴の開閉・375px のシート）。狭い画面の読む高さ・下の空き・はみ出し・横向きは、3 製品のチャットと DB 管理チャットの「#7676」（共通の `packages/ui/e2e/chat-narrow-scenario.ts`）。
- 使う所: 共通のチャット `system-settings/src/agent-chat/ChatPage.tsx`。

---

## ChatComposer / ChatComposerOption — **新規**（#1161）

チャットの入力欄の領域（3 製品共通）。`ChatLayout` の `composer` に渡す。入力欄（`TextareaField`、3.5 行から入力の量に合わせて伸びる。#2008・#7299。lg 未満は 1 行から。#7676）と送信 / 停止（`RunStopButton`、lg）を `FieldActionRow`（`inline`）で並べ、上に設定（`settings`）、下に通知を置く。

```tsx
import { ChatComposer, ChatComposerOption } from "@production-ready/ui";

<ChatComposer
  id="chat-composer"
  textareaRef={composerRef}
  value={draft}                       // 下書きは製品の作業状態
  onValueChange={setDraft}
  onSubmit={submit}
  onStop={stop}
  running={sending}                   // 送信の要求中・回答の作成中（同じボタンが「停止」）
  submitBlocked={!target || waitingChoice || conversationLoading}
  disabled={targetsLoading}            // 対象の一覧の読み込み中は書けない（#1153。書いた文字は残す）。
                                      // 会話の内容の読み込み中は書けて、送信だけ止める（submitBlocked。#1188）
  label={t("chat.composer.label")}    // 「質問」（読み上げだけ）
  placeholder={t("chat.composer.placeholder")}  // 「質問を入力（Enter で送信、Shift+Enter で改行）」
  narrowPlaceholder={t("chat.composer.narrowPlaceholder")}  // 「質問を入力」（lg 未満の 1 行の欄）
  sendLabel={t("chat.send")}
  stopLabel={t("chat.stop")}
  sendTestId="chat-send"
  settings={{                          // lg 以上は行のまま、lg 未満は「設定」1 つに畳む（#7676）。無ければ null
    content: <><QuestionTemplatePicker … /><ChatModelSelect … /></>,
    summary: chatModelSummary(modelSelection, defaultModelName),  // 畳んだ行に出す今のモデルの名前
    attention: modelSelection.unavailable,                        // true になったら開いて理由を見せる
  }}
  options={<SelectedFiles … />}        // 送る前に分かる必要があるもの。畳まない
  notices={credentialBlocked ? <SelectAiCredentialPrecondition … /> : null}  // 送信の前の案内（入力欄の上）
  footer={stopError ? <ApiErrorBanner error={stopError} fallback={t("chat.stopFailed")} /> : null}
/>
```

| 決めたこと | 理由 |
|---|---|
| Enter で送信、Shift+Enter で改行、IME の変換を確定する Enter では送らない（`isSubmitEnter`） | 日本語の入力で変換の確定が送信にならない（#459） |
| 実行中・送れない間（入力が空・`submitBlocked`）の Enter は何もしない。停止はボタンだけ | Enter の押し間違いで回答を止めない（buttons.md §3.1） |
| 入力欄は回答の作成中も書ける。書けないのは前提（対象の一覧・会話の内容）の読み込み中（`disabled`）だけ。送れない間の送信のボタンは `aria-disabled`（フォーカスを受ける） | 次の質問を書ける（messaging.md §11.1）。送信の後に入力欄が空になってもフォーカスが外れない（#355） |
| 入力欄は 3.5 行（lg 未満は 1 行。#7676）から入力の量に合わせて伸びる（`TextareaField` の `autoGrow`）。上限は 10 行と、画面の高さから決めた値（lg 以上は 1/4、lg 未満は 60dvh − 23rem。2.5 行は下回らない）の小さい方で、超えたら欄の中でスクロールする（#7299） | 会話の欄は残りの高さなので、低い画面・375px・拡大では伸びを抑えて会話を読めるように残す |
| 入力欄の名前は「質問」に 3 製品でそろえ、画面には出さない（placeholder で目的を示す） | 製品ごとに「メッセージを入力…」「クエリ」「質問」と違っていた。目的は会話の領域から分かる |
| 設定の行は「名前・info アイコン・選択」。説明は常設しない | 入力欄の上を説明の文で埋めない（#901） |
| lg 未満は、質問テンプレート・回答するモデル・個人用の資料を「設定」1 つに畳み（`ChatComposerSettings`。共通の `Disclosure`）、今のモデルの名前を横に出す。会話の業務 Agent を変えられない間（D-7715）は、業務 Agent もこの中に置く（#7676） | 設定は質問のたびには変えないので、回答を読む高さに場所を譲る。その場で開くのは、質問テンプレートが自分の `SideSheet` を開くため |
| 送信・停止は、幅に関係なく入力欄の右に置く（`FieldActionRow` の `inline`。#7676） | 下に全幅で積むと、1 行の入力欄より送信の段のほうが高い |
| 送信の前の案内（送ると失敗しうる・送れない条件。Agent の削除されたスキル、DB 管理チャットの事前条件）は `notices`（入力欄の領域の先頭）に出す（#5412） | 案内は起点の操作の前・原因の近くに読ませる。入力欄・送信のボタンの下に出すと、送った後に気づく（NN/g のエラー表示の指針、Carbon の inline notification。チャットの送信の欄の直上は Slack・Teams・ChatGPT と同じ） |
| 停止の失敗などの操作の後の通知は `footer`（入力欄の下）に出す | 起点の操作（送信 / 停止のボタン）の直下（messaging.md §10） |
| 閲覧だけの会話（system_admin が開いた他の利用者の会話）では、この部品を置かず `ChatReadOnlyNotice` を置く（#3244。#1954 の送る前の案内 `notice` は外した） | 他の利用者の会話には送れない（backend も 403）。送れない入力欄を無効にして残さない |

- 単体テストは `packages/ui/tests/chat-composer.test.tsx`。伸び縮みの実ブラウザは 3 製品の `composer-auto-grow.spec.ts`（操作は共通の `packages/ui/e2e/composer-auto-grow-scenario.ts`）。
- 使う所: 3 製品で共通のチャットと、NL2SQL の DB 管理チャット。「回答するモデル」は 3 製品とも `ChatModelSelect`（選べるモデルが 1 つ以上のときだけ出す。「既定」で使うモデルの名前を `defaultModelName` で渡す。状態は `useChatModelSelection`。D-7234）。「質問テンプレート」は 3 製品とも `packages/system-settings` の `QuestionTemplatePicker` を `settings` の先頭に置く（lg 未満で「設定」の中に業務 Agent があるときは、その次）（質問を書き始める入口なので、送り方の設定の前。順は「質問テンプレート → 回答するモデル」。D-7273。選んだ本文は `onInsert` で入力欄に入るだけで送らない。入力中の文があれば部品が確かめる。固定のテンプレートは `builtIns`）。

---

## useChatComposerAttachments / ChatAttachmentProvider / chatAttachmentNoticeItem — **新規**（#2517・#7123）

会話の添付の画面（3 製品共通）。製品が渡すのは API の呼び方・文言・開いている会話だけで、一覧・プレビュー・外す・知らせは部品が持つ。

```tsx
// api と texts は毎回同じ参照を渡す。composer は ChatComposer の attachments に渡す（無効の製品は undefined）
const attachments = useChatComposerAttachments(api, texts, {
  id: conversationId,
  attachments: turns.flatMap((turn) => turn.attachments ?? []),  // 送った質問の添付
  readOnly: conversation?.owned === false,
});

<ChatAttachmentProvider attachments={attachments.conversation}>
  <ChatLayout … />
</ChatAttachmentProvider>

// 回答の案内は 1 つの枠（CombinedBanner）にまとめる
<CombinedBanner items={[…, chatAttachmentNoticeItem(answer.attachment_notices)]} />
```

| 決めたこと | 理由 |
|---|---|
| ファイル名を押すと、右の `SideSheet`（wide）にプレビューを開く。閉じるとファイル名へフォーカスが戻る | 会話の位置を失わずに、渡した資料を確かめる |
| PDF・画像・テキストは原本、Excel・CSV は読み取った表、Word・PowerPoint は読み取った文を出す | AI が使う内容と同じものを見せる。書式の再現はしない |
| 会話に残った質問の添付も「外す」で外せる（自分の会話だけ・確認の後）。発話の下の名前は「利用できません」を付けて残す | 次の質問から使わない。過去の回答がどのファイルを使ったかは残す |
| 送信中・確認中・送れなかった質問の添付には「外す」を出さない | 送り直す要求がその添付を使うので、外すと必ず失敗する |
| 期限で消えた添付も「利用できません」にする（会話の質問に添付があるときだけ一覧を読む） | 開けない・使われないことが、押す前に分かる |
| 知らせの文は code から作り、ファイルごとに 1 行にまとめる | 3 製品で同じ文。同じ回答に案内の枠を増やさない |

- 単体テストは `packages/ui/tests/chat-attachments.test.tsx`・`chat-attachment-preview.test.tsx`。

## ChatReadOnlyNotice — **新規**（#3244）

閲覧だけの会話の、入力欄の代わりの案内（3 製品共通）。system_admin が他の利用者の会話を開いたとき、`ChatLayout` の `composer` に `ChatComposer` の代わりに渡す。

```tsx
import { ChatReadOnlyNotice } from "@production-ready/ui";

composer={
  readOnly ? (
    <ChatReadOnlyNotice
      onStop={running ? stop : undefined}   // 回答の作成中・処理中・承認待ちだけ「停止」を出す
      stopping={cancel.isPending}
      footer={cancel.error ? <ApiErrorBanner error={cancel.error} fallback={t("chat.stopFailed")} /> : null}
      testIdPrefix="chat-read-only"          // 既定。案内は `-notice`、停止は `-stop`（DB 管理チャットは `db-admin-chat-read-only`）
    />
  ) : (
    <ChatComposer … />
  )
}
```

| 決めたこと | 理由 |
|---|---|
| info の `Banner` に見出し「他の利用者の会話です（閲覧のみ）」と本文（`OTHERS_CONTENT_FORBIDDEN_MESSAGE` と同じ文。`DEFAULT_CHAT_READ_ONLY_NOTICE_LABELS`）。3 製品は既定の文を使う（`labels` で上書きできる） | 3 製品で同じ機能の文と見た目をそろえる。画面の案内と API の 403 の文を同じ意味にする |
| 入力欄・送信を無効にして残さず、案内に置き換える | 読み取り専用を無効の入力欄で表さない（送れそうに見える・読み上げが「無効」になる） |
| 停止は運用の操作なので、作成中の回答・処理中の実行があるときだけ案内の中に `secondary`・sm の「停止」（`Square`。要求中は `loading`）を置く。停止の失敗は `footer` | 起点の操作の直下に結果を出す（messaging.md §10）。停止できる物が無いのにボタンを出さない |
| 削除・承認の判断は案内に置かない（会話の履歴の行・往復の中のまま） | 運用の操作は今の場所で行う。名前の変更は `useChatHistoryActions` の `canRename` で行ごとに隠す |

- 単体テストは `packages/ui/tests/chat-read-only-notice.test.tsx`。e2e は NL2SQL `tests/e2e/db-admin-chat.spec.ts`・Agent `e2e/ai-use-visibility.spec.ts`（desktop と 375px）。

---

## ChatHistoryList — **新規**（#1161）

チャットの会話の履歴の一覧（3 製品共通）。`ChatLayout` の `historyContent` に渡す。製品は会話・スレッドの型を `ChatHistoryItem`（`{ id, title, meta?, badge?, match? }`）に写す。

```tsx
<ChatHistoryList
  items={conversations.map((c) => ({ id: c.id, title: c.title, meta: formatMeta(c), badge: statusBadge(c) }))}
  currentId={conversationId}
  onSelect={(item) => { history.closeSheet(); open(item.id); }}
  waiting={targetsLoading}                 // 対象の一覧の読み込み中は形だけ（経過時間は対象のカード。#1153）
  loading={query.isLoading}
  error={query.isError ? query.error : null}
  onRetry={() => void query.refetch()}
  search={{ value: search.query, onSearch: setQuery }}       // 一覧の上の検索欄（#7301）
  stale={query.isPlaceholderData}
  labels={{ list: "会話の履歴", loading: "会話を読み込んでいます", error: "会話の履歴を読み込めませんでした。", retry: "再試行", empty: "まだ会話がありません" }}
  renderActions={historyActions.renderActions}   // 名前の変更・削除（useChatHistoryActions。3 製品。#1817）
  renderEditor={historyActions.renderEditor}
  footer={<Pagination … />}                                  // offset の API は Pagination、カーソルは「さらに読み込む」
/>
```

| 決めたこと | 理由 |
|---|---|
| 行は名前（1 行で省略し `title` で全文）・補足・状態のバッジ。高さは `INFORMATION_LIST_ROW_CLASS`（3.5rem 以上）。開いている会話は `bg-accent-subtle` と `aria-current="true"` | 3 製品で行の形・選択の示し方が違っていた（RAG は 1 行の名前と補足、NL2SQL は ghost のボタン、Agent は 2 行の名前） |
| 操作のある行は、1 行目が名前と操作、2 行目から下（補足・状態・一致した前後の文）は幅いっぱい（#7510） | 操作の列を行の高さ全体に取ると、普段は見えない操作のために日時と往復の数が折り返した |
| 行の操作（名前の変更・削除）は sm 以上ではホバー・フォーカスの間と開いている会話で出し、sm 未満とホバーの無い端末は常に出す。見えない間は押せず、その幅は会話名に使う。行の高さは変えない（#7677） | 一覧を読みやすくし、タッチ端末ではホバーが無い。見えない操作の幅を空けると、会話名が約 8 文字で切れて似た会話を区別できない |
| 読み込み中は `TimedLoadingState` + 行の形の `ListSkeleton`、失敗は `ApiErrorState`（要約は `labels.error`。「再試行」と閉じた「詳細」。#5937）、0 件は短い文 | 読めていない一覧を 0 件と出さない（messaging.md §3.6）。失敗の詳細は「詳細」に畳み、利用者が開く（§10.3） |
| 「新しい会話」は一覧に置かない | 会話の領域の上端の行の 1 か所（#889） |
| 検索は `search` で渡し、文言（`CHAT_HISTORY_SEARCH_LABELS`）・結果なし・一致した前後の文（`match`）の出し方は部品が持つ。検索欄は一覧の状態に関わらず外さない（#7301） | 2 つのチャットで同じにする。読み込み中に外すと、入力の途中でフォーカスと変換を失う |
| 語・ページを変えて取り直す間（`stale`）は、前の一覧を薄くして残す。前の一覧が空なら読み込み中にする | `ListPicker` と同じ。結果が分かる前に「一致する会話がありません」と出さない |
| ページングは `footer` で製品が選ぶ | API に合わせる（page-archetypes.md「一覧の型と、基準から外す例外」） |

- 単体テストは `packages/ui/tests/chat-history-list.test.tsx`。
- 使う所: チャット（状態のバッジも出す）・NL2SQL の DB 管理チャット。補足はどちらも「最後の更新の日時・N 往復」（#7510）。

---

## useChatHistoryActions — **新規**（#1817）

会話の履歴の行の「名前の変更」「削除」（3 製品共通）。返す `renderActions` / `renderEditor` を `ChatHistoryList` に渡す。製品は API の呼び出しと、削除の前後の画面の後始末だけを書く。

```tsx
const historyActions = useChatHistoryActions({
  onRename: (id, title) => api.renameConversation(id, title),   // 前後の空白を除いた 1〜80 文字
  onDelete: (id) => api.deleteConversation(id),
  onBeforeDelete: (item) => { if (item.id === activeId) stopSendingAndClearSelection(); }, // RAG（送信中でも消せる）
  onDeleted: (item) => { if (item.id === activeId) startNewConversation(); },             // Agent・NL2SQL（作成中は 409）
  disabled: busy,
  canRename: (item) => !othersIds.has(item.id),   // 他の利用者の会話（system_admin が見る）は名前を変えられない（#3244）
});
```

| 決めたこと | 理由 |
|---|---|
| `canRename` が false の行は「名前の変更」を出さず（欄も開かない）、「削除」だけを出す。3 製品とも、他の利用者の会話（`owned=false`）の行で false を返す（#3244） | 名前の変更は持ち主だけ（backend も 403）。削除は運用の操作として system_admin もできる |
| 名前の変更は行をその場の `TextField`（`maxLength` 80・`required`・ラベルは隠す）にし、Enter で保存・Esc で取り消し。空の名前は保存せず欄の下に「会話名を入力してください。」、保存の失敗も欄の下に API の文を出して欄へフォーカスを戻す | 一覧の位置を保ったまま直せる。入力の誤りは欄の直下（messaging.md §10） |
| 削除は確認のダイアログ（danger・scrim では閉じない）を通し、結果は Toast。失敗は API の文を Toast | 取り消せない操作（buttons.md §5.1）。会話の一覧は残るので Toast で足りる |
| 文言は `DEFAULT_CHAT_HISTORY_ACTION_LABELS`（RAG の文を正本にした）。確認の説明は「「{title}」を会話の履歴から削除します。元に戻せませんが、管理者が見る記録には残ります。」 | 3 製品で同じ機能の文をそろえる（AGENTS.md「言語」）。2 つのチャットとも記録は DB に残るので（D-7300）、残ることを書き、「メッセージをすべて削除」とは書かない |
| 削除の失敗の文は既定で共通の `apiErrorMessage`（RAG は `ApiError.messages` を「 / 」でつなぐ `errorMessage` を渡す） | 製品の `ApiError` の形に合わせる |

- 単体テストは `packages/ui/tests/chat-history-actions.test.tsx`。e2e は Agent `e2e/chat-history-actions.spec.ts`・NL2SQL `tests/e2e/db-admin-chat.spec.ts`（desktop と 375px）。

---

## useChatAutoScroll — **新規**（#1161）

チャットの会話の欄の自動スクロールと「最新へ」（3 製品共通）。`ChatLayout` の `logRef` と `latest` につなぐ。

```tsx
const autoScroll = useChatAutoScroll({
  contentKey: `${turns.length}:${lastStatus}:${pending?.localId ?? ""}`,  // 内容が変わったことを表す値
  resetKey: `${targetId}:${conversationId}`,                              // 会話が変わったら末尾から
  enabled: active,                                                         // keep-alive で隠れている間は止める
  empty: turns.length === 0 && !pending,                                   // 空の状態の間は先頭を見せる（#5397）
});

function submit() {
  setPending(createOptimisticChatMessage(draft));
  autoScroll.scrollToLatest();          // 送信の瞬間は、上を読んでいても末尾へ（messaging.md §11.1）
}

<ChatLayout
  logRef={autoScroll.logRef}
  latest={{ visible: autoScroll.showLatest, label: t("chat.latest"), onClick: () => autoScroll.scrollToLatest("smooth") }}
  …
/>
```

| 決めたこと | 理由 |
|---|---|
| 末尾（48px 以内）を見ている間だけ、新しい内容に合わせて末尾へ追う | 3 製品とも内容が変わるたびに末尾へ動かしていて、回答の受信中・処理の段階の更新で、上の回答を読んでいる利用者が引き戻されていた |
| 上を読んでいる間に新しい内容が届いたら、会話の欄の下端の中央に「最新のメッセージへ」（`ArrowDown`、secondary・sm）を重ねる。末尾まで戻ると消す | ChatGPT・Claude・Slack と同じ。新しい内容に気付けて、読む位置は利用者が決める |
| ボタンは `role="log"` の外に置く | 会話の読み上げにボタンの文言を混ぜない |
| 会話を開いた・変えた（`resetKey`）・画面に戻ったときと送信の瞬間は、上を読んでいても末尾へ | 新しい会話は最新から読む。送った質問がすぐ見える（messaging.md §11.1） |
| 動かすのは会話の欄の `scrollTo` だけ | 祖先（ページ）を動かさない（README §4「AppShell」） |
| 入力欄が伸びて会話の欄が低くなったときは、縮む前に末尾が見えていれば、会話の欄を操作した後でも末尾を見せる。上を読んでいれば動かさない（#7299） | 長い質問を書いている間に、直前の回答の終わりが入力欄の下に隠れない |
| 会話が無く空の状態を出している間（`empty`）は末尾へ送らず先頭を見せ、高さが変わっても追わない。会話が始まったら末尾から（#5397） | 狭い画面で入力欄の下の通知が会話の欄を低くすると、空の状態の方が高くなり、末尾へ送ると上端（アイコン・見出し）が隠れていた |

- 単体テストは `packages/ui/tests/chat-auto-scroll.test.tsx`。実ブラウザは NL2SQL `tests/e2e/db-admin-chat.spec.ts`。
- 会話の欄の中の特定の位置へ動かすとき（RAG の `#message-{id}` の回答へ移る）は、`logElementRef` の `scrollTo` を使う。

---

## ChatTurn / ChatAnswer / ChatPendingTurn — **新規**（#1161）

チャットの 1 往復の入れ物（3 製品共通）。質問の吹き出し（`ChatUserMessage`）と回答の枠を `<article>` にまとめる。進度は `ChatAnswer.progress`、回答の中身（本文・引用・SQL・ツール・承認・評価）は子要素で渡す。進度と回答は独立した枠で上下に並ぶ（#4884）。

```tsx
import { ChatAnswer, ChatPendingTurn, ChatTurn } from "@production-ready/ui";

// 確定した往復
<ChatTurn question={turn.question} testId="db-admin-chat-turn">
  <ChatAnswer live progress={<ChatProgress … />}> {/* 回答が後から届く製品は live（polite） */}
    <AnswerBody … />
  </ChatAnswer>
</ChatTurn>

// 送った質問（サーバーの応答の前・送れなかったとき。messaging.md §11）
<ChatPendingTurn
  message={pending}                       // createOptimisticChatMessage の仮のメッセージ
  failedLabel={t("chat.sendFailed")}      // 「送信できませんでした」
  progress={<ChatProgress steps={chatSubmitProgressSteps(pending.sentAtMs)} … />}
  failure={<ApiErrorBanner error={sendError} fallback={…} action={<Button icon={RotateCcw}>再送信</Button>} />}
  testId="chat-pending-turn"
/>
```

| 決めたこと | 理由 |
|---|---|
| 1 往復は `<article>`（質問と回答の間 0.5rem）。往復の間は会話の欄（`ChatLayout`）が 1.25rem を空ける | 3 製品で `div` / `article` と間隔が違っていた。往復のまとまりを読み上げでも区切る |
| 回答の枠は `rounded-md`・`border`・`bg-surface`・`p-frame`、中は縦に 0.75rem 間隔（`ChatAnswer`） | NL2SQL は `Card`（影・角丸 lg）、RAG・Agent は枠線の箱で、余白も違っていた。会話の欄の中で影を重ねない |
| 送信中は独立した進度カードだけを出し、空の回答カードは出さない。送れなかったら原因と「再送信」を出す（`ChatPendingTurn`） | 送れなかった質問を残し、入力欄に戻さない（messaging.md §11.3）。動くスピナーは回答の場所の 1 つだけ |
| 複数モデルの比較（RAG）は `ChatAnswer` を列にして並べる（`className` で `h-full`） | 比較の列も同じ枠にする |

- 単体テストは `packages/ui/tests/chat-turn.test.tsx`。
- 使う所: 共通のチャットの `RunChatTurn` / `PendingTurn`。
- 安全チェック（OCI Guardrails）が止めた質問（API の error code が `GUARDRAIL_BLOCKED`。`isGuardrailBlockedError`）は、仮のメッセージを `withOptimisticChatStatus(m, "blocked")` にし、`failure` ではなく `blocked` に `ChatGuardrailNotice` を渡す（下の節。#5191）。

---

## ChatQuestionActions / useChatQuestionRetry — **新規**（#7236）

質問の吹き出しの下の「編集してやり直す」と、分かれた質問の切り替え（3 製品共通。D-7236）。文言は部品が持つ。

```tsx
const retry = useChatQuestionRetry({
  edit, setEdit,                       // 作業状態に置く（isChatQuestionEdit で確かめて読む）
  conversationId, draft, setDraft, modelChoice, setModelChoice,
  attachments: chatAttachments.sent,   // useChatComposerAttachments の戻り値
  composerRef,
  onCancel,                            // 製品だけの入力の設定を戻す
});

<ChatTurn
  question={turn.question}
  questionActions={
    <ChatQuestionActions
      turnId={turn.id}
      onEdit={readOnly ? undefined : () => retry.start({ turnId: turn.id, parentId: previousTurn?.id ?? null, question: turn.question })}
      previousId={turn.previousBranchId}
      nextId={turn.nextBranchId}
      onSwitch={switchBranch}
    />
  }
/>
<ChatComposer notices={<CombinedBanner items={[retry.notice]} />} … />
```

| 決めたこと | 理由 |
|---|---|
| 編集は吹き出しの中ではなく入力欄で行う | 添付・モデル・設定の行をそのまま使え、375px でも幅が足りる |
| 編集の前に書いていた質問と添付は、編集の間は外しておき、送った後・やめた後に入力欄へ戻す | 書きかけの質問と添付を失わず、やり直す質問に混ぜない |
| 送るときは `retry.edit.parentId` に新しい質問を付け、`turnsBeforeRetry` で編集した質問とその後を画面から外す | 送信中・失敗のときも、文脈に入る往復だけを見せる |
| 送ったら `sent()`、受け付けられなかったら `resume()`（会話を移った後は編集に戻さず、空の入力欄に質問だけを戻す）、同じ会話で編集を終えて別の送信をするときは `close()`（編集の前の下書き・モデル・製品の設定に戻す）、同じ会話の別の分岐に移るときは `leave()`。会話を移ったときは、hook が `conversationId` の変化で 1 回だけ終える（入口ごとに書かない）。下書きを会話ごとに持つ製品は、`setDraft` の 2 つ目の引数の会話の下書きに戻す | 編集していた質問を、別の会話の質問として送らず、書きかけの質問を失わない |
| 切り替えは前後の矢印だけ（端は無効）。番号は出さない。切り替えた後は、切り替えた先の質問の同じボタン（端なら反対）にフォーカスを戻す（`focusChatBranchSwitch`） | 分岐の数を追う必要は無い。切り替える前のボタンは画面から消える |

- 単体テストは `packages/ui/tests/chat-question-retry.test.tsx`。会話の API の mock は `packages/ui/e2e/chat-branch-scenario.ts`。

---

## ChatGuardrailNotice / isGuardrailBlockedError — **新規**（#5191）

安全チェック（OCI Guardrails）が止めた質問の、回答の場所の案内（3 製品共通）。振る舞いの規則は messaging.md §11.3。

```tsx
import { ChatGuardrailNotice, ChatPendingTurn, isGuardrailBlockedError, withOptimisticChatStatus } from "@production-ready/ui";

onError: (error) => {
  if (isGuardrailBlockedError(error)) {                      // error code だけで判定（説明の文は見ない）
    setPending((p) => (p ? withOptimisticChatStatus(p, "blocked") : p));
    if (!draft.trim()) setDraft(sentQuestion);              // 書き換えられるよう、空の入力欄に質問を戻す
    return;
  }
  setPending((p) => (p ? withOptimisticChatStatus(p, "failed") : p));
};

<ChatPendingTurn
  message={pending}
  failedLabel={t("chat.sendFailed")}
  blocked={<ChatGuardrailNotice message={sendError?.message} testId="chat-guardrail-notice" />}
  …
/>
```

| 決めたこと | 理由 |
|---|---|
| warning の `Banner` 1 つに、理由（backend の文。無ければ既定の文）と書き換えの案内を出す。個人情報だけの質問には、伏せた後に質問が残らないことを伝える。ボタンは置かない | 送信の失敗ではない。再送信・確認の省略は必ず同じ停止になるので出さない（messaging.md §11.3）。RAG の回答の安全チェックの警告と同じ warning |
| 文言は `DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS`（状態の文・既定の理由・案内）。3 製品は既定の文を使う | 3 製品で同じ機能の文をそろえる（shared-features.md） |
| 判定は `errorCode === GUARDRAIL_BLOCKED_CODE`（backend は `pr_system_settings.guardrails.GUARDRAIL_BLOCKED_CODE`） | 3 製品の `ApiError` はどれも `errorCode` を持つ。説明の文を解析しない（messaging.md §4.3） |
| 回答前の確認への答え（自由入力）を止めたときは `subject="answer"`（`answerGuidance`「答えを書き換えてください」）で確認のカードの `error` に置く。チャットではない画面（NL2SQL の SQL 生成）は `labels.guidance` を画面の操作に合わせて上書きする（#5205） | 止めた入力（質問・答え）と、書き換える場所を取り違えない |

- 単体テストは `packages/ui/tests/chat-turn.test.tsx`。e2e は Agent `e2e/chat.spec.ts` の「#5191」（desktop と 375px）。
- 回答の本文は `ChatAnswerBody`（#3433）で包み、本文の前に見出し「回答」（既定 h3。`labels.heading`・`headingLevel` で変えられる）を出す。見出しは本文の中の節の見出しと同じ部品 `AnswerHeading`（`text-sm font-semibold text-fg`。`AnswerSections` の節の見出しも同じ）。回答の本文を描くときだけ使い、処理の経過だけの間・失敗・停止だけの枠・回答前の確認のカードには使わない。実行の詳細は `Section` の見出し「回答」を持つので使わない。`actions` は見出しと同じ行の右端に置く操作（1 つの回答の `ChatDownloadMenu`。#7302）。使う所: 共通のチャットの `RunChatTurn`、NL2SQL `DbAdminChatPage`（SQL・説明・結果のまとまりを包む。#7302）。単体テストは `packages/ui/tests/answer-heading.test.tsx`。
- 利用者の側が質問の文ではない往復（回答前の確認のカードで答えた往復。#1839）は、`userContent` に `ClarificationRecord`（`variant="bubble"`）を渡す。質問の吹き出しの代わりに出る。

---

## ChatDownloadMenu — **新規**（#7302）

会話全体か 1 つの回答を、Word か Excel で保存する「ダウンロード」。ファイルは backend の `pr_system_settings.chat_export` が作る。

```tsx
<ChatDownloadMenu scope="conversation" disabled={answering} onDownload={(format) => api.exportConversation(id, format, lastId)} />
```

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `scope` | `"conversation" \| "answer"` | — | 読み上げの名前（「ダウンロード（会話全体）」「ダウンロード（この回答）」）と testid（`chat-download-<scope>`）を分ける |
| `onDownload` | `(format: "docx" \| "xlsx") => Promise<{ blob, fileName }>` | — | ファイルを取る。保存と、結果の Toast は部品が行う |
| `disabled` | `boolean` | `false` | 会話が空・送信中・回答の作成中・分岐の切り替え中 |
| `labels` | `Partial<ChatDownloadLabels>` | 日本語の文 | 文言 |

| 決めたこと | 理由 |
|---|---|
| `ActionMenuButton`（secondary・sm・`Download`）を使い、項目は Word・Excel の 2 つ | 質問テンプレートなどの書き出しと同じ形にする |
| メニューは画面全体の空きで置く（`boundary="viewport"`） | スマートフォンでは会話の欄が低く、欄の内側に収めると項目が切れる |
| 会話全体は `ChatLayout` の `download`（lg 未満は「会話の操作」の項目 2 つ。同じ `useChatDownload` で保存する。#7676）、1 つの回答は `ChatAnswerBody` の `actions` に置く。完了した回答にだけ出す | 保存する範囲を置き場所で示す。失敗・停止・作成中の回答は、単独で保存する中身が無い（会話全体には理由が入る） |
| 閲覧だけの会話・業務 Agent の「試す」には出さない。業務 Agent が削除された・使えない自分の会話には出す（D-7699） | 他の利用者の会話は API も 404（D-3244） |

- 単体テストは `packages/ui/tests/chat-download-menu.test.tsx`。e2e は Agent `e2e/chat-branches.spec.ts`・NL2SQL `tests/e2e/db-admin-chat.spec.ts` の「#7302」（desktop と 375px）。

---

## useChatShare / ChatHistoryTabs / SharedChatContent — **新規**（#7303）

会話を選んだ人に閲覧専用で見せる「共有」と、共有された会話の一覧・閲覧（[D-7303](../../../docs/decisions/D-7303-share-chat-with-selected-people.md)）。API を呼ぶので `@production-ready/system-settings` に置く。

```tsx
const share = useChatShare({ api: chatSharingApi, conversationId: id, turnId: lastTurnId, disabled: answering });
<ChatLayout
  share={canShare ? share : null}
  historyContent={
    <ChatHistoryTabs
      api={chatSharingApi}
      sharedChat={sharedChat}
      onSelect={setSharedChat}
      onReceivedShownChange={setReceivedShown}
    >
      <ChatHistoryList … />
    </ChatHistoryTabs>
  }
  {...(sharedChat ? sharedChatLayoutProps(sharedChat) : {})}
>
  {sharedChat ? (
    <SharedChatContent<Conversation> api={chatSharingApi} chat={sharedChat}>
      {(conversation) => <SharedTurns conversation={conversation} />}
    </SharedChatContent>
  ) : …}
</ChatLayout>
```

| 決めたこと | 理由 |
|---|---|
| 相手を選ぶのは右の `SideSheet`（`md`。スマートフォンでは全画面）の `SearchableMultiSelect`。2 文字以上で探す | 会話を見ながら選べる。全員の一覧は出さない |
| 「共有する」と「共有を更新」は `useConfirm` で確かめる。「取り消す」は確かめない | 見せた内容は戻せないが、取り消しはもう一度共有すれば戻る |
| `turnId` には、画面に出している分岐の最後の往復を渡す | 見せる範囲は、持ち主が画面で見ているものと同じにする |
| 上端の行が狭いときはアイコンだけにする（`ChatDownloadMenu` と同じ）。lg 未満は「会話の操作」の項目にし、閉じた後のフォーカスは「…」へ戻す（#7676） | 対象の選択欄の幅を変えない |
| 会話の検索・絞り込みは「自分の会話」の中（`children`）に置く | 共有された会話を検索に混ぜない |
| 検索中の期間の表示（「全期間」）は、「自分の会話」を見ている間だけ出す（`onReceivedShownChange`） | 共有された会話の一覧は、期間で絞ったままのため |
| 回答の表・グラフの「ダウンロード」を出さない。`SharedChatContent` が `WithoutDownloads` で包み、`ResultTable`・Agent の `AnswerChart` が `useDownloadsAllowed()` で判定する | 閲覧だけの約束を、製品ごとに書かない。表・グラフに保存の操作を足すときも、同じ判定を使う |
| 中身は cache に残さない（`gcTime: 0`） | 取り消された後に、前に読んだ中身を出さない |

- 単体テストは `packages/system-settings/tests/chat-sharing.test.tsx`。e2e は Agent `e2e/chat-branches.spec.ts` の「#7303」（desktop と 375px）。

---
