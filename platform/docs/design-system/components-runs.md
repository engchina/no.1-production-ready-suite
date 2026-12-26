---
title: "共有 UI の部品の参照: 実行履歴・処理の経過"
version: 1.0.0
status: approved
owner: platform
created: 2026-12-07
updated: 2026-12-07
---

# 共有 UI の部品の参照: 実行履歴・処理の経過

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## OpenConversationAction — **新規**（#2343）

実行の詳細の概要の見出しの右に置く「会話を開く」（UX 契約 run-history.md「詳細」）。3 製品で同じ部品・同じ文言にする。

```tsx
<OpenConversationAction
  href={conversationHref}            // 無ければ描かない（チャットでない実行・会話を見られない人）
  linkComponent={Link}
  labels={{ label: t("…openChat"), ariaLabel: t("…openChatLabel") }}
  testId="…-open-chat"
/>
```

- 見た目は `ButtonLink`（secondary）+ `MessagesSquare`。既定の文言は「会話を開く」と読み上げ名「会話を開く（この実行のチャット）」。製品が渡す読み上げ名も見えている文言で始める（「見える文言（補足）」の形。WCAG 2.5.3 Label in Name。#4558）。
- 出すかどうか（URL）は製品が決める: RAG `RunHistoryClient`・NL2SQL `historyConversationHref`・Agent `runConversationHref`。
- 単体テストは `packages/ui/tests/open-conversation-action.test.tsx`。

---

## OpenRunInputAction — **新規**（#3309）

実行の詳細の概要の見出しの右に置く「〜で開く」（UX 契約 run-history.md「詳細」）。会話の無い 1 回ごとの実行（RAG 検索・
NL2SQL の SQL 生成）を、元の画面に質問と条件を入れて開く。開いた画面は実行しない。

```tsx
<OpenRunInputAction
  href={inputHref}                   // 無ければ描かない（本人の実行でない・画面の権限が無い）
  linkComponent={Link}
  labels={{ label: t("…openSearch"), ariaLabel: t("…openSearchLabel") }}  // 文言は製品が渡す（必須）
  testId="…-open-search"
/>
```

- 見た目は `ButtonLink`（secondary）+ `SquarePen`。`OpenConversationAction` と同じ位置・同じ寸法で、1 つの実行にはどちらか 1 つだけを出す。
- 読み上げ名は見えている文言で始める（「RAG 検索で開く（この実行の質問と条件を入れる）」。WCAG 2.5.3。#4558）。
- 出すかどうか（URL）は製品が決める: RAG `runSearchHref`（`run-history-view.ts`）・NL2SQL `historySqlGenerationHref`（`historyManagementState.ts`）。URL の初期値は RAG `search-prefill.ts`・NL2SQL `queryPrefillState.ts`。
- 単体テストは `packages/ui/tests/open-run-input-action.test.tsx`。

---

## ChatProgress — **新規**（#1145）

回答カードの上に独立して置く、backend の処理の段階の表示。3 製品（RAG・NL2SQL・Agent）のチャット、検索・SQL 生成と実行履歴で、共有の `RunProgressCard` の枠・配色・余白を使う（#4884）。`ChatAnswer` の `progress` に渡すと、進度と回答は同じ往復の中で上下に並び、枠が入れ子にならない。見出しに状態・ステップ数・経過時間をまとめ、展開した時間線の上の行に、左に見出し「処理の段階」、右に「軌跡を調べる」を置く（軌跡の調査の見出しと「経過に戻る」と同じ形・位置。#5360）、「処理の詳細」は時間線の末尾に置く。ライト・ダークの配色は `Card` の共有トークンに従う。

業務 Agent が書いた手順の一覧（Agent の `TaskSteps`。#7266）は、`ChatAnswer` の `progress` の中で `ChatProgress` の上に、実行の詳細では `RunTimelineSection` の上に置く。枠は `RunProgressCard`、開閉は `Disclosure`、行は `RunStepSummary`（この用途のために export。`spin={false}`・`showBars={false}`）を使い、独自の行・色・アイコンを作らない。開閉の既定は `ChatProgress` と同じ。実行が終わったのに終わっていない手順は「未完了」にする。

### 段階の形（3 製品共通の契約）

AG-UI の `STEP_STARTED` / `STEP_FINISHED` / `TOOL_CALL_*` / `RUN_ERROR` に倣う。backend は製品の既存の配信（polling / SSE）で、この形の一覧を画面へ渡す（画面が backend の値からこの形を作ってもよい。NL2SQL はジョブの `steps` から作る）。

```ts
import type { ChatProgressStep } from "@production-ready/ui";

type ChatProgressStep = {
  id: string;                 // 段階の識別子（例: "classify" / "schema" / "generate_sql" / "execute" / "summarize" / "tool:<name>"）
  label: string;              // 利用者向けの日本語（翻訳済み。例:「SQL を生成しています」）
  status: "pending" | "running" | "done" | "failed" | "skipped";
  startedAt?: string;         // ISO 8601
  finishedAt?: string;        // ISO 8601
  detail?: string;            // 任意の短い補足（対象の表・ツール名・件数）。SQL 全文・ORA コード等の技術的な詳細は入れない
  durationMs?: number | null; // 所要時間（時刻を持たない記録。渡すと startedAt / finishedAt より優先。#2096）
  meta?: string;              // 短い計測値（例:「LLM 1 回」。#2096）。一覧では名前の後ろの括弧に detail と並べる（#2265）
  level?: number;             // 入れ子の深さ（0 が最上位。1 段 1rem。深さを丸めず、深い一覧は内部で横スクロール。#3790）
};
```

- `label` は状態に合わせて製品が言い換えてよい（実行中「〜しています」、完了「〜しました」、失敗「〜できませんでした」、未実行は名詞）。
- 失敗の原因・対処は段階に入れず、回答の場所の danger の `Banner`（`ApiErrorBanner`）で出す（messaging.md §9 / §10）。

### 使い方

```tsx
import { ChatProgress } from "@production-ready/ui";

<Card>
  <CardContent className="space-y-3">
    <ChatProgress
      steps={steps}                 // ChatProgressStep[]
      active={inFlight}             // 省略時は段階から決める（running がある / 失敗が無く pending が残る）
      elapsedMs={totalMs}           // 完了後の全体の所要時間。省略時は段階の最初の開始から最後の終了まで
      startedAt={job.created_at}    // 実行中の経過時間の起点（処理全体の開始）。省略時は段階の最初の開始
      labels={{ status: { ...DEFAULT_CHAT_PROGRESS_LABELS.status, skipped: "未実行" } }}
      testId="chat-progress"
    />
    {answer}
  </CardContent>
</Card>
```

### ChatProgress の props

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `steps` | `ChatProgressStep[]` | — | 段階の一覧（表示の順）。空なら何も出さない |
| `active` | `boolean` | 段階から決める | 処理中か。回答の本文の受信中など、段階の外で処理が続くときは明示する |
| `terminalStatus` | `"done" \| "failed" \| "cancelled" \| null` | 未指定 | 実行記録の確定終端を子の試行より優先する。成功は閉じ、失敗は開く。個別の失敗履歴は維持し、終端のない旧記録は推測で成功にしない |
| `elapsedMs` | `number \| null` | 段階の時刻から | 完了後の全体の所要時間（時刻の無い記録は最上位の段階の `durationMs` の和） |
| `startedAt` | `string \| number \| null` | 段階の最初の開始 | 実行中の経過時間の起点（処理全体の開始。#1176）。どちらも無いときは表示が処理中になった時刻から数える |
| `slowAfterMs` | `number` | `10000` | 今の段階がこの時間を超えたら、実行中の見出し「処理中（N ステップ完了）」の直下に遅延の案内（`labels.slow`「通常より時間がかかっています。」。段階の名前は添えない）を出す（全体の経過時間では判断しない。#1176）。一度出たら処理が終わる（`progressKey` が変わる）まで消さない（#2426）。有限でない値（承認待ちの `Number.POSITIVE_INFINITY`）の間は出さず、出ていた案内も忘れる |
| `reconnecting` | `boolean` | `false` | 更新が途絶え、状態を取り直している（#1160）。見出しの直下の予約した行に、遅延の案内の代わりに「接続を確認しています。」を出す（#2426）。`useChatProgressStream` の `progressProps` で渡す |
| `labels` | `Partial<ChatProgressLabels>` | `DEFAULT_CHAT_PROGRESS_LABELS` | 文言（`running(completed, current)` / `summary(count, duration)` / `steps` / `elapsed` / `slow` / `working` / `reconnecting` / `status` / `formatDuration(ms)`） |
| `footer` | `ReactNode` | — | 開いた中身の末尾（タイムラインの後ろ。実行中は今の段階の行の後ろ）に出す内容（#2325）。一覧と一緒に開閉し、閉じているときは出ない。段階が 0 件のときは出さない（製品が単独で出す）。処理の経過に属する技術的な詳細（RAG の「処理の詳細」）に使う |
| `testId` | `string` | — | 根に `data-testid`。`-current`（今の段階。`data-step-id`（段階の外で処理が続くときは空）/ `data-slow` / `data-reconnecting`）・`-timer`（見出しの右の全体の経過時間）・`-notice`（見出しの直下の案内の行。`Disclosure` の `summaryFooter` で見出しの行の全幅に置き、左端を見出しの文字にそろえる。実行中は常にあり、高さを予約する。`data-slow` / `data-reconnecting`）・`-slow`・`-reconnecting`（`-notice` の中の案内の文言）・`-running`（実行中の見出し）・`-summary`（完了後の 1 行）・`-timeline`（一覧の `RunTimeline`。`data-run-timeline-bars`）・`-step-<id>`（一覧の行。`data-status` / `data-level`）を付ける・`-step-<id>-toggle`（詳細のある段の開閉のボタン）・`-step-<id>-details`（開いた詳細。#2294） |

根の要素は `data-chat-progress-state`（`running` / `done` / `failed`）と `aria-busy` を持つ。

| 決めたこと | 理由 |
|---|---|
| 実行中は見出しの行に全体の状態（「処理中（N ステップ完了）」と処理全体の経過時間。閉じているときは今の段階の名前も）だけを出し、開いた中身は 1 本のタイムライン（始まった段階を開始順に並べ、今の段階をその位置に出す。既定で開く。#2096 / #2309 / #2840）にする | 何をしたか・どこで時間がかかったかを最初から見せる（ユーザーの指示。Perplexity の検索の過程・GitHub Actions の steps と同じく、終わった工程が順に積み上がる）。閉じれば今の 1 行だけになる |
| 入れ子の段階は `level` で字下げし、最後に始まった実行中の末端の段階（子の段階を持たない段階）を今の段階にする。子の段階を持つ実行中の段階（親の工程）は回さず、子が途切れた間は親の 1 段下に「処理を続けています」を出す（#3436）。`meta`（LLM の回数など）は `detail` と並べて名前の後ろの括弧、右の列は失敗とスキップの文字・所要時間（#2096 / #2265） | RAG の回答フローの工程は入れ子（根拠の検索と回答の作成の中の文書の検索など）。計測値の置き場所を実行の詳細（`RunTimeline`）にそろえ、右の列を所要時間の 1 列にして時間の線と並べる |
| 実行中の経過時間は**処理全体**（`startedAt`、省略時は最初の段階の開始）から数え、実行中の見出しの行の右の 1 か所に出し続ける。今の段階の行の右には今の段階の経過時間（秒の単位）を出す。段階が変わっても 0 に戻さない。段階ごとの所要時間は完了した段階の行に出す（#1176） | 段階ごとに 0 から数え直すと、利用者には待った時間がリセットされたように見える（#1176 の指摘）。待った時間は全体の 1 つ、段階の内訳は一覧、と役割を分ける |
| 遅延の案内は**今の段階**の経過時間（`slowAfterMs`、既定 10 秒）で判断し、実行中の見出し「処理中（N ステップ完了）」の直下（`-running` の中の `-notice`）に「通常より時間がかかっています。」とだけ出す（段階の名前は添えない）。一度出たら処理が終わるまで消さない（`useLatchedSlow`）。取り直している間は同じ場所に「接続を確認しています。」（遅延の案内より優先）。今の段階の行（`-current`）には判断の結果（`data-slow` / `data-reconnecting`）だけを残す（#1176 / #2426） | LLM を使う処理は全体が 10 秒を超えるのが普通で、全体で判断すると毎回出て意味を失う。案内は見出し（全体の状態）に属する情報で、一覧を閉じていても見える見出しの中に置く。段階で判断したまま消すと、段階が変わるたびに出たり消えたりする（#2426 のユーザーの指示）。どの段階かは一覧の最後の行（今の段階と経過時間）で分かる |
| 終端でない（`active`）のに実行中・待機中の段階が無いときも、今の行（スピナー・「処理を続けています」・全体の経過時間）を出す（#1176） | 「N ステップ完了」だけが出て、止まったのか続いているのか分からない状態を作らない。製品は backend の段階を写し漏らさない（NL2SQL はジョブの全段階を写す）。これは写し漏れの最後の備え |
| 遅延の案内の行（見出しの直下）は実行中の最初から高さを予約する（`ProcessingIndicator` の #902 と同じ） | 10 秒後に行が足されて見出し・一覧・スピナーの行が動かない |
| 実行中の段階はタイムラインの最後の行に置き、段階が終わると同じ位置で完了の行に変わる（#2309。今の段階を一覧の外の先頭に置く形をやめた） | 時間の順に上から下へ読める（ChatGPT / Claude の思考とツールの経過・Perplexity の検索の過程・GitHub Actions の steps と同じ形）。先頭に置くと新しい段が上・古い段が下の逆順になり、段が終わるたびに上の行から下の一覧へ跳んでいた |
| 段階は始まった時点で開始順の位置に出し、その場で状態だけを変える。今の段階（最後に始まった実行中の末端の段階）の行はその位置に置き、今の段階を包む実行中の親の工程も開始順の位置に回さない実行中の印（`RunTimeline` の `spinRunning={false}`）で出す（#2840） | 終わった段階と今の段階だけを出すと、入れ子の工程で親の行が出ないまま子だけが出て、親が終わったときに子の上へ差し込まれ、一覧が入れ替わって見えた。一度出た行は消さず、動かさない（GitHub Actions の steps・AG-UI の STEP_STARTED / STEP_FINISHED と同じ）。動くスピナーは今の段階の 1 つだけ（messaging.md §3.7） |
| 実行中は開き、完了したら「処理の経過（N ステップ・M 秒）」の 1 行に閉じる（会話の履歴から開いた往復も閉じる。#2118 / #2121 / #2265）。製品は開閉を選べない（`collapseWhenDone` / `defaultOpen` は削除） | 実行中は何をしているかを見せ、回答ができた後は回答の本文を主にする（16〜17 行の工程の一覧が回答の上を占めない。ユーザーの指示）。失敗はどこで止まったかを見せるため開いたまま。置き場所は 3 製品とも回答の上（作成中の「N ステップ完了」の場所のまま。#2115）。開閉を prop にすると製品ごとにずれる（NL2SQL だけ開いたままだった） |
| 一覧は実行の詳細と同じ `RunTimeline`（`chatProgressTimelineStep` で写す）で描く。完了後は時間の線つき（置き場所が 36rem 以上）、実行中の完了した段の一覧は線なし。一覧の中に「N ステップ・合計 M 秒」の行は出さない（#2265） | 同じ工程をチャットと実行の詳細で 1 つの形にする（3 製品で同じ部品）。実行中は全体の長さが伸び続け、線が毎回伸び縮みするので出さない。件数と合計は開閉の見出しが持つ |
| 段階の詳細（`ChatProgressStep.details`。backend の段のイベントの `details` を `labelChatProgressSteps` がそのまま写す）は、一覧の行を開いて見る。詳細のある段階だけに開閉のボタンを付け、既定で閉じる（一覧の開閉とは別。#2294） | Agent の実行の詳細と同じく段ごとに何をしたか確かめられ、回答を読む妨げにならない。3 製品で 1 つの形（`RunStepDetails`） |
| 状態はアイコン（`CheckCircle2` / `XCircle` / `MinusCircle` / `Circle` / `Spinner`）と文字（失敗・スキップは見える文字、完了は読み上げの文字）で示す | 色だけに頼らない |
| 段階の切り替わりだけを `role="status"` で読み上げる。経過時間は `role="timer"` + `aria-live="off"` | 毎秒の更新を読み上げない。完了後は読み上げの文を空にする（回答は会話の欄の `role="log"` が知らせる） |
| 動くスピナーは今の段階の 1 つだけ。スピナーは reduced-motion でも回す（#440） | 同じ処理のスピナーは 1 つ（messaging.md §3.7）。開閉の Chevron は `Disclosure` が reduced-motion で回転を止める |
| 所要時間の表記は「0.4 秒」（10 秒未満は 0.1 秒単位。0.1 秒に満たなければ「0.1 秒未満」）・「12 秒」・「1 分 5 秒」（`formatChatProgressDuration`） | 1 秒未満の段階が多く、「0 秒」「0.0 秒」と出すと情報が無い。ms と秒を混ぜない |
| 処理の経過に属する技術的な詳細（回答の記録の詳細など）は `footer` で開いた中身の末尾に置き、処理の経過の外（回答の本文との間）に独立して置かない（#2325） | 処理の経過と回答の本文の間に別の開閉を置くと、回答の補足と読み違える（ユーザーの指摘）。処理の経過を閉じれば一緒に隠れ、回答の本文を主にする |
| `ProcessingIndicator` / `WorkflowProgressStrip` を拡張せず、新しい部品にした | `ProcessingIndicator` は 1 つの処理の 1 行（段階を持たない）で、設定・一覧の読み込みなど多くの所で使う。`WorkflowProgressStrip` は NL2SQL の SQL 生成の画面だけの工程の帯（工程ごとの説明・結果の中身・中止を持つ）。チャットの段階は両者の間の密度で、3 製品が使うため `packages/ui` に置く。経過時間の計算は `useOperationTiming`、開閉は `Disclosure`、スピナーは `Spinner` を使い回す |

- 単体テストは `packages/ui/tests/chat-progress.test.tsx`。
- 実ブラウザは NL2SQL `tests/e2e/sql-chat.spec.ts` の「#1145」のテスト（応答を遅らせて、送信・開始待ち・実行中・完了・失敗の段階を desktop / 375px・light / dark で確かめる）。
- 使う所: NL2SQL の `features/nl2sql/SqlChatPage.tsx`、RAG の `components/chat/ChatClient.tsx`、Agent の `pages/ChatPage.tsx`。段階は 3 製品とも `useChatProgressStream`（下の節）で backend の段階のイベントから作り、名前は製品の段階の定義（NL2SQL `features/nl2sql/chatProgress.ts`・RAG `lib/chat-progress.ts`・Agent `lib/chat-progress.ts`）で付ける（#1359）。

### useChatProgressTracker — 処理の経過の状態を追う（#1160）

3 製品のチャットが「処理の経過」の状態を追う処理を 1 つにした hook。表示は `ChatProgress`、終端の判定と、配信が途絶えたときの取り直しはこの hook が持つ。製品は自分の配信を hook の入力に合わせる薄いアダプタだけを持つ。

```tsx
import { ChatProgress, useChatProgressTracker } from "@production-ready/ui";

const progress = useChatProgressTracker({
  key: job.id,                      // 追う対象（ジョブ ID・Run ID・保存した質問の ID）。変わったら数え直す
  steps,                            // 今の段階（ChatProgressStep[]）
  active: inFlight(job),            // 省略時は段階から（isChatProgressActive）。false で取り直しをやめる
  elapsedMs,                        // 完了後の全体の所要時間
  receivedAt: query.dataUpdatedAt, // polling: 最後に取得できた時刻。push の配信は progress.touch() を呼ぶ
  refresh: () => query.refetch({ cancelRefetch: true, throwOnError: false }),
  staleAfterMs: 10_000,             // 既定 15 秒
});

<ChatProgress {...progress.progressProps} labels={labels} testId="chat-progress" />;
```

| 入力 / 戻り値 | 説明 |
|---|---|
| `refresh(signal)` | 状態を取り直す。配信が `staleAfterMs` 届かなければ呼び、`refreshTimeoutMs`（既定 15 秒）で打ち切る（signal を見ない関数・終わらない promise も打ち切る）。失敗・時間切れは 1 秒・2 秒・4 秒 … `maxBackoffMs`（既定 30 秒）の間隔で続け、終端（`active` が false）か対象が変わるまで止めない |
| `enabled` | false の間は追わない（keep-alive で画面が隠れている・承認待ちなど取り直さない状態） |
| `touch()` | push の配信（SSE の event・heartbeat、WebSocket のメッセージ）を受け取ったときに呼ぶ。取り直している間に届いたときだけ描画する |
| `refreshNow()` | 待たずに取り直す（配信が終端の前に終わった・切れたと分かったとき）。次に配信が届くまで、途絶えの時間に関係なく backoff して取り直し続ける |
| `reconnecting` | 取り直しを始めた後に配信が届いていない。`progressProps.reconnecting` で `ChatProgress` に「接続を確認しています。」を出す |

| 決めたこと | 理由 |
|---|---|
| 「途絶え」は段階が進まないことではなく、配信（取得の成功・SSE のバイト）が届かないこと | 準備・生成が数分かかるのは正常（#1155）。応答が返らない取得・切れた接続だけを取り直す |
| 取り直しは backoff して終端まで続け、あきらめない（あきらめる条件は製品のアダプタが持つ） | NL2SQL のチャットで、応答の返らない取得を待ったまま 12 分更新が止まった（#1160）。終わった結果が画面に出ないまま止まる経路を残さない |
| タブが非表示の間は取り直さず、表示に戻ったら待たずに確かめる | polling もタブが非表示の間は止まる。戻ったときに古い状態を見せ続けない |
| 案内は遅延の案内と同じ予約した行に出す | 案内が出ても今の段階の行・経過時間は動かない |

- 単体テストは `packages/ui/tests/chat-progress-tracker.test.tsx`。
- 実ブラウザは NL2SQL `tests/e2e/sql-chat-progress-refresh.spec.ts`・RAG `e2e/chat-progress-refresh.spec.ts`・Agent `e2e/chat-progress-refresh.spec.ts`。
- 製品はこの hook を直接使わず、配信を含めた `useChatProgressStream`（次の節）を使う（#1359）。

### useChatProgressStream — 処理の段階のイベントを受け取り、段階の一覧にまとめる（#1359）

3 製品のチャットの処理の段階は、段階の一覧の snapshot ではなく**追記型のイベント**で配る（契約の正本は `platform/contracts/chat-progress/chat-progress-events.json`、backend は `pr_backend_core.chat_progress`。[backend-standard.md](../backend-standard.md)「チャットの処理の段階の配信」）。この hook は配信（SSE を優先し polling に縮退）・途絶えの取り直し（中で `useChatProgressTracker` を使う）・イベントの組み立て（`reduceChatProgressEvents`）・名前付け（製品の段階の定義）を 1 つにしたもの。製品は段階の定義（`kind` → i18n の名前）と API の URL だけを渡す。

```tsx
import { ChatProgress, useChatProgressStream, type ChatProgressStepDefinitions } from "@production-ready/ui";

const definitions: ChatProgressStepDefinitions = {
  generate_sql: { label: (status) => t(`chat.progress.generate_sql.${chatProgressLabelState(status)}`) },
  tool: { label: (status, params) => t(`chat.progress.tool.${chatProgressLabelState(status)}`, { tool: String(params.tool) }) },
};

const progress = useChatProgressStream({
  key: job.job_id,                                        // 対象（target_id）。変わったら作り直す
  definitions,
  events: job.progress_events,                            // 保存済みの記録（会話の取得に入っているもの）
  streamUrl: inFlight ? `/api/jobs/${id}/progress/stream` : null, // SSE（hook が since を付ける）
  fetchEvents: (since, signal) => getProgress(id, since, signal), // polling・取り直し（since より後）
  active: inFlight,                                       // 終端のイベントが届いたら関係なく終わり
  onTerminal: () => conversation.refetch(),               // 結果の取り直し
});

<ChatProgress {...progress.progressProps} labels={labels} testId="chat-progress" />;
```

| 入力 / 戻り値 | 説明 |
|---|---|
| `streamUrl` | SSE。`EventSource` で `?since=<cursor>` を付けて開く。切れたらブラウザが `Last-Event-ID` で続きから張り直す。応答が SSE でない（4xx / 5xx・終わった対象の 204）か、続けて 3 回失敗したら `fetchEvents` の polling に縮退する |
| `fetchEvents(since, signal)` | `since` より後のイベント（`ChatProgressPage`）。polling（`pollIntervalMs`、既定 2 秒）・途絶えの取り直し・番号の飛びの穴埋めに使う。応答は `since` の後をすべて含むものとして扱う |
| `events` | 製品が受け取ったイベント（保存済みの記録、RAG の回答の配信の `chat_progress`）。増えるたびに積む（重複は捨てる） |
| `pollEvents` | 既定 `true`（SSE が無いとき `fetchEvents` で polling する）。`false` は製品の自前の配信（RAG の作成中の回答の SSE）が段階を運ぶとき: `fetchEvents` は途絶えの取り直しと番号の飛びの穴埋めにだけ使い、取り直しの成功を配信の再開に数えない |
| `touch()` / `onStalled` | 製品の自前の配信（RAG の回答の SSE）のバイトを受け取ったら `touch()`。途絶えたら `onStalled` で製品の配信を張り直す |
| `transport` | `sse` / `polling` / `push`（`events` だけ）/ `idle`（終わった・追わない） |
| `progressProps` | `ChatProgress` へ渡す。`progressKey` は `<対象>#<試行>`（試行が変わったら作り直す） |

| 決めたこと | 理由 |
|---|---|
| イベントは `seq` の順に、前の番号の次から続けて適用する。古い・重複は捨て、番号が飛んだら取り直しで埋める | 古い snapshot・取り直しの応答・再接続・複数 worker で、新しい表示が古い更新で上書きされない（#1359。snapshot の置き換えでは順序を見分けられなかった） |
| 段階は `step_id` で結び、最初に出た順に並べる。状態は進む方へだけ変える（#1358 の規則をイベントに当てはめたもの）。試行（`attempt`）と対象が変わったら作り直す | 処理中に一度出した段階が消えない・戻らない。引き継いだ実行は段階を初めからにする |
| 名前は契約に入れず、製品の段階の定義（`kind` と `params`）で付ける | 利用者向けの文言は製品の i18n が正本。backend は id・状態・値だけを記録する |
| SSE を優先し、polling に縮退する | 段階はすぐ届き、中継・ブラウザが SSE を通さない環境でも止まらない |

- 製品の対応: RAG（回答のメッセージ。作成中の回は回答の配信の SSE の `chat_progress` が運び、保存済みの作成中の回答は `GET /api/chat/conversations/{id}/messages/{回答の id}/progress[/stream]`）、NL2SQL（ジョブ。`GET /api/nl2sql/jobs/{job_id}/progress[/stream]`）、Agent（Run。`GET /api/runs/{run_id}/progress[/stream]`）。NL2SQL・Agent は終端で `onTerminal` から結果（会話・Run）を取り直す。
- 単体テストは `packages/ui/tests/chat-progress-events.test.ts`（契約との一致・古い / 重複 / 順序の入れ替わり・試行・終端・対象の切り替え）と `tests/chat-progress-stream.test.tsx`（SSE・縮退・途絶えと張り直し・穴埋め・終端）。

---

## RunHistoryTable / RunHistoryToolbar / RunStatusBadge / RunSummary / RunTimeline / RunDetailLayout — **新規**（#1955）

3 製品の「実行履歴」の一覧と詳細。決めたことと理由は README §4「実行履歴」、画面の規則は UX 契約 [run-history.md](../ux-contracts/run-history.md)。製品はデータの取得・行の写し（`toItem`）・状態の写し・i18n・操作の定義と、節の中身（回答・根拠・SQL・ツール）だけを持つ。

```tsx
import {
  OffsetPagination, RunDetailLayout, RunDetailSection, RunHistoryTable, RunHistoryToolbar,
  RunSummary, RunTimeline, SearchField, runPeriodSince,
} from "@production-ready/ui";

// 一覧
<RunHistoryToolbar
  search={<SearchField … />}
  searchActive={query !== ""}
  status={{ value: status, options: ["succeeded", "blocked", "failed"], onChange: setStatus }}
  kind={{ value: kind, options: kindOptions, onChange: setKind }}       // 先頭が「すべて」
  period={{ value: period, onChange: setPeriod }}                         // backend へは runPeriodSince(period)
  executor={canSeeOthers ? { value: executor, onChange: setExecutor } : undefined}
  onClearFilters={clearAll}
  count={{ total, matched }}
/>
<RunHistoryTable rows={rows} toItem={toRunItem} onOpen={openRun} showExecutor={canSeeOthers}
  actionsFor={rowActions} selectedRunId={lastOpenedId} labels={{ columns: { title: t("…") } }} />
<OffsetPagination … />

// 詳細
<RunDetailLayout
  summary={<RunSummary status="failed" question={run.question} startedAt={run.started_at} runId={run.id} … />}
  answer={<RunDetailSection title="回答">…</RunDetailSection>}
  timeline={
    <RunDetailSection title="処理の経過">
      <RunTimeline steps={steps} />
      <RunProcessDetails title="処理の詳細" summaryTestId="…">…</RunProcessDetails>
    </RunDetailSection>
  }
  evidence={<RunDetailSection title="SQL と結果">…</RunDetailSection>}
  technical={<RunDetailSection title="監査ログ" collapsible>…</RunDetailSection>}
/>
```

| 部品 | 主な props | 説明 |
|---|---|---|
| `RunStatusBadge` | `status: RunStatus`・`label?`・`labels?` | 7 つの状態（`RUN_STATUSES`）。`data-run-status`。`isRunActive` は待機中・実行中・応答待ち |
| `RunHistoryTable<T>` | `rows`・`toItem(row) → RunHistoryItem`・`onOpen`・`showKind`（既定 true）・`showExecutor`・`showUsage`・`extraColumns`（2 つまで）・`actionsFor`・`selectedRunId`・`labels`・`loading`・`empty` | `RunHistoryItem` は `id`・`title`・`target?`・`href`・`status`・`statusLabel?`・`kind?`・`executor?`・`startedAt`・`durationMs?`・`usage?`（`tokens`・`note`〔計測の状態の注記。#3466〕・`cost`） |
| `RunHistoryToolbar` | `search`・`searchActive`・`status`（`options` は製品が写せる状態）・`kind`・`period`・`executor`・`onClearFilters`・`count`・`labels`・`idPrefix` | 無い絞り込みは飛ばす。3 つ以上で 375px はシート |
| `RunSummary` | `status`・`question`・`startedAt`・`finishedAt?`・`durationMs?`・`kind?`・`executor?`・`owner?`・`target?`・`model?`・`usage?`・`runId`・`extraFacts?`・`badges?`・`actions?`・`alert?` | 概要のカード（`data-run-summary`） |
| `RunDetailSection` | `title`・`description?`・`meta?`・`actions?`・`collapsible?`・`open?` / `onOpenChange?` | 節のカード。`collapsible` は既定で閉じた `Disclosure`（開いたときだけ中身を読む節は `open` / `onOpenChange` で受控にする。Agent の監査ログ） |
| `RunTimeline` | `steps: RunTimelineStep[]`・`totalDurationMs?`・`defaultExpanded?`・`showSummary?`（既定 true）・`showBars?`（既定 true）・`spinRunning?`（既定 true。false は実行中の段を回さない印 `CirclePlay` で出す。#2840）・`size?`（`sm` / `md`）・`formatDuration?`・`stepTestIdPrefix?` | 段は `id`・`label`・`status`・`startedAt?`・`finishedAt?`・`durationMs?`・`detail?`（名前の後ろの括弧）・`meta?`・`details?`（`RunStepDetails`: `fields`〔見出しと値・`mono`〕・`lines`・`code`〔`label`・`language`（`json` / `sql` / `text`）・`text`〕・`truncated`。`RunStepDetailsView` で描く。#2294）・`children?`（`details` の下に出す自由な中身）・`level?`（0 以上。字下げは 1 段 1rem で実際の深さを保持。6 段より深い木は名前と時間の幅を確保し、一覧内だけで横スクロールする。フォーカス可能な region に一覧名を付け、ページは横にはみ出さない。`parentId?` は記録の親 ID を保持し、親不在でも隣接行から推測しない。#3790）・`product?`（別の製品の境目の行の製品名。名前の後ろの枠つきのタグ。#3272 / #3447）。線の位置は `runTimelineBars`（時刻の無い段は所要時間を積み、入れ子の段は親の段の始まりから積む）。チャットの `ChatProgress` も一覧をこの部品で描く（#2265）。詳細か `children` のある段だけに開閉のボタン（印の `DisclosureChevron` は行の文字の大きさ: `md` 14px / `sm` 12px〔`RUN_TIMELINE_CHEVRON_SIZE`。#2338〕、`stepTestIdPrefix` があれば `<…>-step-<id>-toggle` と `<…>-step-<id>-details`。属性 `data-run-timeline-toggle`）。コードの箱は高さ 16rem で中をスクロールし、focus を受ける |
| `RunProcessDetails` | `title?`（既定「処理の詳細」）・`description?`・`defaultOpen?`・`testId?`（`<details>`）・`summaryTestId?` | 処理の経過に属する技術的な詳細（回答の記録の詳細・識別子・生成した SQL・イベントの記録）を、処理の経過のタイムラインの後ろに既定で閉じて置く `Disclosure` の plain・sm（`data-run-process-details`。#2325）。実行の詳細の「処理の経過」の節と、チャット・RAG 検索の `ChatProgress` の `footer` で同じ部品・名前・位置にする |
| `RunDetailLayout` | `summary`・`answer?`・`timeline?`・`evidence?`・`feedback?`・`technical?` | 節の順を固定（`data-run-detail`）。`technical` は処理の経過に属さない技術的な節（Agent の監査ログ）だけ。読み込み中は `RunDetailSkeleton` |

- 書式: `formatRunDateTime(iso, { seconds })`・`formatRunDuration(ms)`・`formatRunTokens(n)`。モデルの利用量（#3419・#3543）: `runUsageView(usage, { fallbackModel, labels, sourceLabel })` が詳細の概要の `model`・`usage`・「モデルの呼び出し」・「未計測の呼び出し」を、`runListUsage(totalTokens, measurement, labels)` が一覧の `RunHistoryItem.usage` を返す（記録なし・計測できない呼び出しだけは「未計測」、一部は「一部計測」、LLM を呼ばなかった実行は実測の 0。形は `RunModelUsageRecord`、文言は `DEFAULT_RUN_USAGE_LABELS`）。期間: `RUN_PERIODS`・`DEFAULT_RUN_PERIOD`（既定の過去 24 時間。初期値・「条件をクリア」・既定と違う条件の判定に使う。#3386）・`runPeriodSince(period)`。期間だけで絞って 0 件でそれより前の実行があるときは `RunHistoryPeriodEmptyState`（`period`・`onShowAll`・`labels`・`testId`）。実行者: `RUN_EXECUTOR_FILTERS`。
- 単体テストは `packages/ui/tests/run-history.test.tsx`。

---

## RunEventLog — **新規**（#2386）

実行のイベントの記録（モデルが呼んだツール・承認の判断・成果物の保存など）を、時間の順に 1 イベント = 1 行で並べる。実行の詳細の「処理の詳細」（`RunProcessDetails`）の中に置く。製品はイベントを `RunEventLogItem` に写すだけで、描き方は部品が持つ。

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `items` | `RunEventLogItem[]` | — | `id`・`title`（要約）・`summary?`（淡い補足）・`at?`（ISO）・`category?`（`{ id, label }`。絞り込み）・`icon?`・`status?`（`{ variant, label }`）・`durationMs?`・`details?`（`RunStepDetails`）・`children?`（警告など）・`defaultOpen?` |
| `labels` | `Partial<RunEventLogLabels>` | 日本語の既定 | `title`（領域・一覧の読み上げ名）・`filter`・`all`・`first`・`latest`・`empty`・`count`（`ListCountLabels`）・`detailsTruncated` |
| `formatDateTime` | `(iso) => string` | `formatRunDateTime(iso, { seconds: true })` | 時刻の `title` の表記 |
| `testId` | `string` | — | 行 `<testId>-event-<id>`・開閉 `…-toggle`・詳細 `…-details`・スクロール領域 `<testId>-scroll`（`data-overflowing`）・件数 `-count`・絞り込み `-filter`・`-first` / `-latest` |

| 決定 | 理由 |
|---|---|
| 行は「開閉の印・種類のアイコン・時刻（時:分:秒）・要約・状態のバッジ・処理時間」だけ。種類のコード・ID・payload・警告は行を開く（`button[aria-expanded][aria-controls]`。Enter / Space） | 監査・イベントのタイムライン（GitHub Actions・Datadog / Sentry・Temporal）と同じく、時刻・種類・状態を縦に読み比べる。開く行は要約を 375px で 2 行・36rem 以上で 1 行に切り詰め、全文は開いた詳細で読む |
| 一覧は `INFORMATION_LIST_SCROLL_CLASS`（md 未満 17.5rem・md 以上 28rem）の `role="region"` の中で縦にスクロールし、あふれたときだけ `tabIndex=0` | 件数でページを伸ばさない（表ではない行リストの標準）。あふれないときに空の Tab 止まりを作らない |
| 種類が 2 つ以上なら件数つきの絞り込み（4 つまで `FilterChipGroup`・それ以上 `FilterSelect`）、件数は `ListCount`（「全 N 件」/「N 件（全 M 件）」。読み上げは止める）、あふれたときだけ「最初へ」「最新へ」（端では無効） | 長い記録の中の目的のイベントにすぐ届く。実行中の追加のたびに件数を読み上げない |
| 末尾を見ている間に増えたイベントは末尾に付いて行き、途中を読んでいる間は動かさない | ログの追尾（tail）。読んでいる位置を奪わない |
| 失敗・警告のイベントは `defaultOpen` で最初から開く | `RunTimeline` の失敗した段と同じ |
