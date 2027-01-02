---
title: "共有 UI の部品の参照: チャットの回答"
version: 1.0.0
status: approved
owner: platform
created: 2027-01-02
updated: 2027-01-02
---

# 共有 UI の部品の参照: チャットの回答

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157。[components-chat.md](./components-chat.md) から #7727 で分けた）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## FeedbackControls — **新規**（#805）

回答への評価（解決した / 解決しなかった）の部品。Agent のチャットの RAG を使わない回答の評価と、管理者の評価（フィードバックの詳細・実行の詳細。#774）が使う（RAG の回答と Agent の RAG を使った回答の評価は、資料を選び直す評価の `AnswerFileReview`。見た目は同じにそろえる。#5969）。保存の API・payload・権限は製品が `onSubmit` で持ち、部品は業務の文言を持たない（`labels`）。

```tsx
import { FeedbackControls, toast } from "@production-ready/ui";

<FeedbackControls<FeedbackReason>
  value={current ? { rating: current.rating, reason: current.reason, comment: current.comment } : null}
  reasons={REASONS.map((value) => ({ value, label: t(`feedback.reason.${value}`) }))}
  labels={{
    question: t("…question"), helpful: t("…helpful"), notHelpful: t("…notHelpful"),
    savedInline: t("…savedInline"), reasonLegend: t("…reasonLegend"),
    commentLabel: t("…commentLabel"), commentPlaceholder: t("…commentPlaceholder"),
    commentCount: (count, max) => t("…commentCount", { count, max }),
    save: t("…save"), cancel: t("common.cancel"), retry: t("common.retry"), saveError: t("…saveError"),
  }}
  getErrorMessage={(error) => (error instanceof ApiError ? error.message : null)}
  onSubmit={async (submission) => {   // { rating, reason, comment, correctedAnswer }（空は null）
    await api.saveFeedback(toPayload(submission));
    toast.success(t("…saved"));        // 成功の Toast は製品が出す
  }}
  correctedAnswer                      // 任意:「修正した回答」の欄（RAG の回答の評価）
  compact                              // 任意: 引用のカードの中の小さな形（アイコンだけのボタン）
  className="border-t border-border pt-block" // 任意: 上の内容と線で区切る場所だけ（部品は区切り線を持たない）
  disabled={loadingCurrent}            // 任意
  readOnly                             // 任意: 保存済みの評価を見せるだけ
  commentId="feedback-comment-answer"  // 任意: 欄の id（e2e で使うとき）
  data-testid="chat-feedback-run-1"
/>
```

### FeedbackControls の props

```ts
export type FeedbackRating = "helpful" | "not_helpful";
export interface FeedbackControlsValue<R extends string = string> {
  rating: FeedbackRating; reason?: R | null; comment?: string | null; correctedAnswer?: string | null;
}
export interface FeedbackControlsSubmission<R extends string = string> {
  rating: FeedbackRating; reason: R | null; comment: string | null; correctedAnswer: string | null;
}
export interface FeedbackControlsProps<R extends string = string> {
  value: FeedbackControlsValue<R> | null | undefined;
  reasons: readonly { value: R; label: string }[];
  onSubmit: (submission: FeedbackControlsSubmission<R>) => Promise<unknown>; // reject で失敗の表示
  labels: FeedbackControlsLabels;               // すべて翻訳済み（既定の日本語は持たない）
  getErrorMessage?: (error: unknown) => string | null | undefined; // 無ければ labels.saveError
  commentMaxLength?: number;                    // 既定 1000
  correctedAnswer?: boolean;                    // 「修正した回答」の欄
  correctedAnswerMaxLength?: number;            // 既定 20000
  compact?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  commentId?: string;
  correctedAnswerId?: string;
  className?: string;
  "data-testid"?: string;
}
export function isSameFeedback(value, submission): boolean; // 空白を除いて比べ、空文字と null を同じとみなす
```

| 決めたこと | 理由 |
|---|---|
| 「解決した」はすぐ保存、「解決しなかった」は理由（必須。`FieldLegend required`）・コメント（任意）・修正した回答（任意）をその場で開く | 良い評価は 1 回の操作で済ませ、悪い評価は改善に使える理由を必ず残す |
| ボタンは `secondary`・`sm` のアイコン（👍 / 👎）+ 文字（`labels.helpful` / `labels.notHelpful`）。評価済みは `aria-pressed`（accent の枠と地）で示す（#5969） | `AnswerFileReview` の評価のボタンと同じ見た目にし、評価の語を画面に文字で出す。色だけに頼らず押された状態を `aria-pressed` と枠で示す |
| 保存済みと同じ内容は送り直さず閉じる | 二重の保存・Toast を出さない |
| 保存中は押したボタンだけ `loading`（ほかは `disabled`） | 動くスピナーは操作 1 つに 1 つ（messaging §3.7） |
| 失敗は部品の下に `role="alert"` の文言と「再試行」（同じ内容を送り直す）。次の保存まで残す | 結果は起点の操作の直下に出す（messaging §10）。成功は Toast（製品） |
| 問いを 1 行、その下にボタン、保存済みの表示はボタンの後ろ（#5969）。上の区切り線は部品が持たない（区切る場所では製品が `className` で付ける） | `AnswerFileReview` と同じ並び。回答の末尾（`AnswerFooter`）では前の内容との間隔だけで区切る |
| `compact` は問いを読み上げだけにし、ボタンは `iconOnly`（`ghost` / 評価済みは `secondary`。Tooltip は `aria-label` と同じ文言。評価済みの 👍 は `text-success-fg`、👎 は `text-danger-fg`）、右寄せ・保存済みの表示なし | 引用のカードの中に収める（今は使っている製品が無い） |

- 単体テストは `packages/ui/tests/feedback-controls.test.tsx`（文字つきのボタン・すぐ保存・理由の必須・コメントの整形・修正した回答・同じ評価・失敗と再試行・保存中・`compact`・`readOnly`）。
- 実ブラウザは Agent `e2e/feedback.spec.ts`（チャットの回答の評価・管理者の評価）。
- 製品の置き換え: Agent のチャットの `system-settings/src/agent-chat/AnswerFeedback.tsx` は、API と文言をつなぐ薄いラッパー（管理者の評価だけ `className` で上の区切り線を付ける）。RAG の `rag-screens/feedback/FeedbackControls.tsx` は同じ名前の別の部品で、`AnswerFileReview` のラッパー。

---

## ResultTable — **新規**（#1154 / #1178。旧名 ChatResultTable）

データの結果（読み取りだけの行と列）を出す部品です（3 製品で共通）。チャットの回答の吹き出しの中の SQL・ツールの実行の結果と、画面のクエリの結果・テーブルのデータの表示・取り込みのサンプル行に使います（#1178。合う画面の基準は UX 契約 `page-archetypes.md`「データの結果の型」）。振る舞いの表は README §4「`ResultTable`」。旧名 `ChatResultTable` などは別名として残しています（非推奨）。製品は列・取得した行・打ち切りの有無を渡すだけで、要約・プレビュー・打ち切りの明示・すべての行・CSV・NULL・数値の右寄せは部品が持ちます。実行中（`ProcessingIndicator`）・失敗（danger の `Banner`）・実行の操作（`Button`）は製品が部品の外に置きます。

```tsx
import { ResultTable, toast } from "@production-ready/ui";

<ResultTable
  columns={[{ name: "CATEGORY" }, { name: "AMOUNT", type: "number" }]}
  rows={[["家電", 1200], ["食品", null]]}      // 列の順の値の配列。NULL は null
  truncated={result.has_more}                  // 取得の上限で打ち切った
  rowLimit={1000}                              // 打ち切りの案内に出す上限
  elapsedMs={800}
  csvFilename="nl2sql-db-admin-result-20261005-140312.csv"
  onCsvDownloaded={() => toast.success(t("common.action.downloaded"))}
  fullResult={{                                 // 上限を超える全件の導線（製品の画面）
    href: "/direct-sql",
    label: "SELECT SQL を実行で開く",
    linkComponent: DirectSqlLink,               // react-router の Link（state で SQL を渡す等）
    hint: "すべての行が必要なときは、…で実行してください。",
  }}
  testId="db-admin-chat-result"
/>
```

### ResultTable の props

```ts
export interface ResultTableColumn { name: string; type?: string }   // type が number 等なら右寄せ、DATE・TIMESTAMP… なら日付の形にする
export interface ResultTableProps {
  renderCell?: (value: unknown, rowIndex: number, columnIndex: number) => React.ReactNode | undefined;  // undefined は既定のセル
  columns: readonly ResultTableColumn[];
  rows: readonly (readonly unknown[])[];       // 取得した行（列の順）。NULL は null
  truncated?: boolean;                         // 上限（行数・応答の大きさ）で打ち切った
  totalRowCount?: number | null;               // 総件数が分かるときだけ（「全 N 行」）
  rowLimit?: number | null;                    // 1 回の取得の上限（案内に出す）
  cellsTruncated?: boolean;                    // セルの文字数の上限で値を切った
  maxCellChars?: number | null;
  elapsedMs?: number | null;
  previewRows?: number;                        // プレビューに描く行（既定 50 = RESULT_PREVIEW_ROWS）
  pageSizeOptions?: readonly number[];         // すべての行の 1 ページの行数（既定 25 / 50 / 100）
  csvFilename?: string;                        // 既定 result.csv
  onDownloadCsv?: (csv: string, filename: string) => void;  // 省略時は部品がダウンロード
  onCsvDownloaded?: () => void;
  fullResult?: { href?: string; label?: string; linkComponent?: ButtonLinkComponent; hint?: string };
  actions?: React.ReactNode;                   // 要約の行の右に足す製品の操作
  meta?: React.ReactNode;                      // 要約の文の右の画面固有の補足（取得上限・接続の StatusBadge。#1178）
  labels?: Partial<ResultTableLabels>;     // 既定は DEFAULT_RESULT_TABLE_LABELS（日本語）
  className?: string;
  testId?: string;  // <testId>-summary / -table / -scroll / -preview-note / -truncated / -cells-truncated / -view-all / -csv / -sheet / -all-csv / -all-table / -all-scroll / -all-pagination
}
```

- あわせて export: `ResultCell`（セルの表示。結果の画面の表も同じ表示にする）、`isNumericResultColumn`、`isNullResultValue`、`resultValueText`、`readableResultDates`（日付・日時の列の値）、`resultRowsToCsv`（BOM・CRLF・RFC 4180・式の無害化）、`resultSummaryText`、`RESULT_PREVIEW_ROWS`、`RESULT_PAGE_SIZES`、`DEFAULT_RESULT_TABLE_LABELS`。
- 日付・日時の列（D-7694）: `type` が `DATE`・`TIMESTAMP`（`WITH TIME ZONE` など）の列は、ISO 8601 の値を `2026-11-05`・`2026-11-05 13:45:00` にして、表と CSV に出す。全部の値が 0 時の列は日付だけ、秒未満は値があるときだけ、時差（`+09:00`）は残す。時間帯は変換しない。製品で整形しない。
- 画面での使い方（#1178）: NL2SQL は API の形（列名をキーにした行）を 共通の画面の `system-settings/src/sql-screens/queryResultTable.ts` の `toResultTableData` で変換し、`components/QueryResultTable.tsx`（表の名前・取得上限と接続の `meta`・CSV のファイル名を渡す薄いラッパー）から出す。製品で `DataTable` + `Pagination` の結果の表を書かない。
- 単体テストは `packages/ui/tests/result-table.test.tsx`、実ブラウザは NL2SQL の `tests/e2e/db-admin-chat.spec.ts`（DB 管理チャット。desktop / 375px、プレビューの表の中の縦横のスクロール、打ち切り、シートのページ送り、CSV）と `tests/e2e/nl2sql-workflows.spec.ts`（SQL 生成・SELECT SQL・管理 SQL・データの表示）。

### 表の形の判定（`toTabularData` / `splitMarkdownTables`。#1158）

ツールの結果・成果物の JSON と、回答の本文の Markdown の表を `ResultTable` の列と行にします。製品に依存しない規則なので、製品で判定を書かず、この関数を通します（使う所: Agent のチャットと実行履歴の詳細）。

```tsx
import { MessageText, ResultTable, splitMarkdownTables, toTabularData } from "@production-ready/ui";

// JSON: 表の形なら列と行、そうでなければ null（今の JSON の表示のまま）。
const table = toTabularData(step.tool_result.output);
{table ? (
  <ResultTable
    columns={table.columns}
    rows={table.rows}
    truncated={table.truncated}        // truncated / has_more
    totalRowCount={table.totalRowCount} // total / total_row_count / row_count
    elapsedMs={table.elapsedMs}         // elapsed_ms
  />
) : (
  <JsonPreview value={step.tool_result.output} />
)}

// 回答の本文: 表とそれ以外の文に分ける（コードブロックの中の表は表にしない）。
splitMarkdownTables(answer).map((segment) =>
  segment.kind === "table" ? <ResultTable {...segment.data} /> : <MessageText text={segment.text} />
);
```

- 表とみなす形: `{ columns, rows }`（`columns` は列名の文字列か `{ name, label?, type? }`、`rows` はオブジェクトか配列の配列。列の指定があれば 0 行も表）、`{ rows }`（オブジェクトの配列。1 行以上）、オブジェクトの配列（1 行以上。key の和集合を列にする）。行に無い値は `null`。
- セルは文字列・数値・真偽値・null だけ。入れ子のオブジェクト・配列を持つ値、列の分からない 0 行、`columns: []` の 0 行（実行中のジョブ）は表にしない（`null`）。
- Markdown の表は GFM の表頭・区切りの行・本文の行。セルの足りない行は空の文字列、`\|` は `|`、`**` と `` ` `` は除く。値がすべて数（桁区切り・小数・%）の列は `type: "number"`（右寄せ）。
- 単体テストは `packages/ui/tests/tabular-data.test.ts`、実ブラウザは Agent の `e2e/run-result-tables.spec.ts`（チャットと実行履歴の詳細、desktop / 375px、light / dark、60 行・0 行・打ち切り・表でない JSON）。

---

## MarkdownText — **新規**（#1808）

LLM の回答など Markdown の本文を、記号のまま出さずに要素で描く。決めたことと理由は README §4「`MarkdownText`」。

```tsx
import { MarkdownText, ResultTable, splitMarkdownTables } from "@production-ready/ui";

// 表は先に取り出して共通の結果の表で出し、残りを MarkdownText で描く（共有の AnswerBody。下の節。#4734）。
{splitMarkdownTables(answer).map((segment, index) =>
  segment.kind === "text" ? (
    <MarkdownText key={index} text={segment.text} headingLevel={3} />
  ) : (
    <ResultTable key={index} columns={segment.data.columns} rows={segment.data.rows} … />
  ),
)}
```

### MarkdownText の props

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `text` | `string` | — | Markdown の本文。空なら何も描かない |
| `headingLevel` | `2 \| 3 \| 4 \| 5 \| 6` | `3` | 本文の最上位の見出しの HTML の段。置く場所の見出しの下の段を渡す（カードの h2 の下なら 3、h1 だけの画面なら 2） |
| `labels` | `Partial<MarkdownTextLabels>` | `{ newTab: "（新しいタブで開きます）" }` | 新しいタブで開くリンクの読み上げの補足 |
| `lang` | `string \| null` | 本文から判定 | 外側の `div` の `lang`（#3335。[components-evidence.md](./components-evidence.md) の「内容の言語」。リンクの読み上げの補足は画面の言語。#3349） |
| `className` / `testId` | `string` | — | 外側の `div`（`data-markdown-text`）に付ける |

- 描くもの: 見出し（`#`〜`######`）・段落（中の改行は `<br>`）・`-` / `*` / `+` / `1.` の箇条書き（字下げで入れ子）・` ``` ` / `~~~` のコードブロック（`data-language`）・`>` の引用・`---` の区切り線、行の中の `` `code` ``・`**強調**`・`*斜体*`・`[文字](https://…)`・`<https://…>`・裸の URL、`\*` の取り消し。
- 描かないもの: 生の HTML（文字のまま）・表（段落の文字のまま。`splitMarkdownTables` で先に取り出す）・画像・`_斜体_`（識別子の `_` を斜体にしない）・`http(s)` / `mailto` 以外のリンク。

### AnswerBody（#4734。Agent の `AnswerBody` を移した）

回答の本文の中の表を共通の結果の表で出す部品。`text` を `splitMarkdownTables` で分け、表は `ResultTable`、表以外は `MarkdownText`（`renderText` を渡せば製品の描き方）で描く。3 製品で表の切り出しと名前の付け方を 1 つにするため、製品で `splitMarkdownTables` と `ResultTable` を組み合わせて書かない（Agent は文言だけを渡す、RAG は節に分けない本文・段落・項目・結論の説明で使う）。

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `text` | `string` | — | 表を含みうる本文 |
| `headingLevel` | `2 \| 3 \| 4 \| 5 \| 6` | `MarkdownText` の既定 | `renderText` を渡さないときの本文の見出しの段 |
| `renderText` | `(text: string) => ReactNode` | `MarkdownText` | 表以外の部分の描き方 |
| `splitOptions` | `SplitMarkdownTablesOptions` | — | `{ headerlessRows: true }` で区切りの行の無い `\| A \| B \|` の行の並び（2 行以上）も表にする。文書の表から切り出した本文用で、列の名前は番号（RAG） |
| `labels` | `AnswerBodyLabels` | `DEFAULT_ANSWER_BODY_LABELS` | `tableName(number)`（表が 1 つなら `number` は null）・`table(name)`（その表の `ResultTable` の文言） |
| `renderTableCell` | `(cell: AnswerBodyTableCell) => ReactNode \| undefined` | — | 表のセルの描き方（`value`・`rowIndex`・`columnIndex`・`table.number`・`table.columns`）。RAG は出典の列の `[1][2]` を `AnswerSourceMarks` にする |
| `className` / `testId` | `string` | — | 外側の `div`。表は `{testId}-table-{番号}` |

回答の表の出典の列（#4812）: `AnswerSourceMarks`（`marks`: `key`・`label`（「[1]」）・`targetId`・`ariaLabel`）は印ごとのリンクで、押すと `targetId` の根拠の行の原文を開く（行がボタンのとき。#4822。表のプレビューでもすべての行のシートでも同じ。行が押せないときは、その行へ移ってフォーカスする）。当たり判定 24px、タッチ端末 44px。対応する行は `AnswerSections` の根拠の行で、`AnswerCitationRef` の `marker`（行の前の「[1]」）と `anchorId`（押せる行はボタン、押せない行は文字の要素の id）で付ける。

---

## ClarificationCard / ClarificationRecord — **新規**（#1839）

回答前の確認のカードと、利用者の答えを会話に残す表示（3 製品共通）。決めたことと理由は README §4「`ClarificationCard` / `ClarificationRecord`」、振る舞い（いつ聞くか・操作の結果・往復の上限・履歴）は UX 契約 [confirm-before-answer.md](../ux-contracts/confirm-before-answer.md)。

```tsx
import {
  ApiErrorBanner,
  ChatAnswer,
  ClarificationCard,
  ClarificationRecord,
  clarificationLabels,
} from "@production-ready/ui";

// NL2SQL は名詞だけを渡す（RAG・Agent は既定の「回答」のまま labels を渡さない）。
const labels = clarificationLabels({ stage: "SQL の生成", action: "SQL を生成" });

<ChatAnswer>
  <ClarificationCard
    variant="plain"                                   // 回答の枠の中なら枠を重ねない
    labels={labels}
    items={[{
      id: item.id,
      prompt: item.question_ja,                       // 確認事項
      reason: item.reason_ja,                         // 確認する理由
      selection: item.answer_kind === "multi_select" ? "multiple" : "single",
      meta: <StatusBadge icon={false} variant="neutral" label="FROM" />,
      options: item.candidates.map((c) => ({
        id: c.id,
        label: c.label_ja,
        description: c.description_ja,
        detail: <span className="break-all font-mono">{c.refs_ja}</span>,   // 製品固有の中身
      })),
    }]}
    progress={{ current: answered + 1, total: answered + unresolved }}   // 1 件ずつ聞くとき
    round={{ current: reviewRound, max: maxReviewRounds }}
    busyAction={busy}                                  // "confirm"（フォームを記録と経過の行に置き換え）| "skip" | null
    error={error ? <ApiErrorBanner error={error} fallback={t("…")} /> : null}
    onConfirm={(answers) => submit(answers)}           // [{ itemId, optionIds, otherText }]
    onSkip={() => skipAndAnswerWithAssumptions()}      // 確認を終える唯一の操作（「確認をやめる」は置かない）
    onSkipWhileConfirming={() => skipWithoutWaiting()} // 任意: 確定の後の経過の行に出す
  >
    <RequirementItemsList controller={controller} />  {/* 製品の中身（任意） */}
  </ClarificationCard>
</ChatAnswer>

// 確定・スキップの後は会話の利用者の側に残す
<ClarificationRecord
  entries={[{ id: "period", prompt: "どの期間の売上を見ますか？", selected: ["今月"], otherText: "" }]}
  outcome="answered"                                   // スキップは "skipped"
  labels={labels}
/>
```

### ClarificationCard の props

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `items` | `ClarificationItem[]` | — | 確認事項（ふつうは 1 件）。`{ id, prompt, reason?, selection?: "single" \| "multiple", options: ClarificationOption[], meta?, optional? }`。`optional` は答えなくても確定できる確認事項（NL2SQL の確認のカードの表の選び直し・直しの自由入力） |
| `items[].options[]` | `ClarificationOption` | — | `{ id, label, description?, detail?, disabled? }`。`detail` は製品固有の中身（根拠・章節）。NL2SQL の「使う表」の物理名は `description` に出す（#7696）。1 回 8 個までを目安にする |
| `onConfirm` | `(answers: ClarificationAnswer[]) => void` | — | 「この内容で〈回答〉」。`{ itemId, optionIds, otherText }`（自由入力は前後の空白を除く）。すべての確認事項に答えるまで押せない |
| `onSkip` | `() => void` | — | 「確認せずに〈回答〉」。確認を終える唯一の操作で、質問は取り消さない（質問を取り消すのは入力欄の「停止」。#2311）。渡さなければ出さない（3 製品とも渡す） |
| `onSkipWhileConfirming` | `() => void` | — | 確定の後の経過の行に出す「確認せずに〈回答〉」（待たずに進める）。送った答えの処理を取りやめられる製品（NL2SQL の AI の再検査）だけが渡す |
| `dismissAction` | `{ label, onClick }` | — | 入力の取りやめ（NL2SQL の「直すのをやめる」「追加をやめる」。前の確認事項に戻るだけで、質問・確認は取り消さない）。操作の行の右端の ghost。「確認をやめる」には使わない |
| `progress` | `{ current, total }` | — | 1 件ずつ聞くときの位置「確認事項 1 / 3」。無くて 2 件以上なら「確認事項 2 件」 |
| `round` | `{ current, max }` | — | 「確認 1 回目（上限 2 回）」。`current >= max` で「これが最後の確認です。…」を添える |
| `busyAction` | `"confirm" \| "skip" \| null` | `null` | `confirm` はフォーム（選択肢・自由入力・操作の行・押せない理由・`children`）を、答えた内容の記録（`-answered-entry`）と経過の行 1 つ（`ProcessingIndicator`。`-progress`、文言は `labels.confirming`）に置き換える（確定のボタンは `loading` にしない）。`null` に戻すとフォームと入力が戻る。`skip` は押したボタンだけ `loading`、ほかの操作と入力は `disabled` |
| `disabled` | `boolean` | `false` | カード全体を操作できない（古い会話の確認） |
| `value` / `onValueChange` | `ClarificationDraft` | — | 受控の答え（作業状態に残すとき）。`Record<itemId, { optionIds, otherText }>` |
| `defaultValue` | `ClarificationDraft` | `{}` | 非受控の初期の答え。確認事項（`items` の ID）が変わると空に戻る |
| `blockedReason` | `string \| null` | `null` | 製品が決める押せない理由（NL2SQL の未送信の直し）。文があれば確定を押せず、確定の `aria-describedby` にする |
| `children` | `ReactNode` | — | 確認事項の下・操作の行の上に置く製品の中身 |
| `error` | `ReactNode` | — | 操作の失敗（`ApiErrorBanner`）。操作の行の直上 |
| `actions` | `ReactNode` | — | 確定の右に置く製品の操作（NL2SQL の「直しを伝える」。同じ `size` の `Button`）。多用しない |
| `labels` | `Partial<ClarificationLabels>` | `DEFAULT_CLARIFICATION_LABELS` | 文言。ふつうは `clarificationLabels({ stage, action })` を渡す。`skipHint` を空にすると補足を出さない。`confirming` は確定の後の経過の行の文（既定「答えを反映しています」） |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | ボタンの高さ（チャットの回答の中は md、画面のパネルは lg） |
| `headingLevel` | `2 \| 3 \| 4` | `3` | 題の見出しの段（確認事項の文はその 1 段下） |
| `autoFocus` | `boolean` | `false` | 最初に出たときに最初の確認事項の文（題の 1 段下の見出し）へフォーカスを移す（確認事項が変わったときは常に移す） |
| `variant` | `"card" \| "plain"` | `"card"` | `plain` は枠なし（回答の枠の中） |
| `idPrefix` / `className` / `testId` | `string` | `testId="clarification-card"` | `testId` から `-confirm` / `-skip` / `-dismiss` / `-confirming` / `-answered-entry`（`data-entry-id`）/ `-progress` / `-blocked` / `-meta` / `-last-round` / `-item`（`data-item-id`）/ `-option`（`data-option-id`）/ `-other` を作る |

- helper: `clarificationAnswers(items, draft)`（確定した答えを組む）、`isClarificationEntryAnswered(entry)`。

### ClarificationRecord の props

| prop | 型 | 既定 | 説明 |
|---|---|---|---|
| `entries` | `ClarificationRecordEntry[]` | — | `{ id, prompt, selected: string[], otherText? }`（選んだ選択肢の名前と自由入力） |
| `outcome` | `"answered" \| "skipped"` | `"answered"` | `skipped` は「確認せずに回答しました（前提を示して回答）」と確認事項だけを出す |
| `variant` | `"bubble" \| "disclosure"` | `"bubble"` | `bubble` は会話の利用者の側の吹き出し、`disclosure` は回答の枠の中の折りたたみ |
| `defaultOpen` | `boolean` | `false` | `disclosure` の初期の開閉 |
| `labels` | `Partial<ClarificationLabels>` | `DEFAULT_CLARIFICATION_LABELS` | 題「回答前に確認した内容」・「その他: …」・「（答えなし）」 |
| `className` / `testId` | `string` | `testId="clarification-record"` | 外側に `data-outcome` を付ける。`-entry`（`data-entry-id`）/ `-skipped` |

- helper: `clarificationRecordAnswerText(entry, labels)`（「東日本、西日本、その他: 沖縄」）。
- 単体テストは `packages/ui/tests/clarification-card.test.tsx`。

---

## 回答の中の SQL: ChatSqlBlock / SqlSafetyBadge — **新規**（#2346。NL2SQL の `ChatScaffold` の `ChatSqlBlock` から移した）

チャット・DB 管理チャットと、Agent のチャット・実行の詳細の業務データの照会（NL2SQL の MCP）の結果で、生成した SQL を同じ部品で出す。結果の表は共通の `ResultTable`（旧名 `ChatResultTable`。要約・すべての行・CSV）。並びは SQL の塊 → 結果の表。

| 部品 | 主な props | 説明 |
|---|---|---|
| `ChatSqlBlock` | `sql`・`badges`（左の状態）・`actions?`（コピーの右。吹き出しの中なので secondary の sm）・`labels?`・`onCopied?` / `onCopyError?`・`testId?`（`pre` に付く） | 上の行に状態のバッジ・「SQL をコピー」・操作、下に SQL の本文（枠の中で横スクロール） |
| `SqlSafetyBadge` | `safe`・`executed`・`checked?`・`labels?` | 「安全検査済み・未実行」「安全検査済み・実行済み」（success）・「安全検査でブロック」（danger）。`checked={false}`（Select AI の SQL。#1523）は「安全確認を省略・…」（neutral。#7686）。アイコンつき |
| `sqlBlockLabels(overrides?)` | — | 3 製品で同じ文言（NL2SQL は辞書の値を渡す） |

- Agent: `system-settings/src/agent-chat/run-tables.ts` の `toolResultSql`（`executable_sql` を優先し、無ければ `generated_sql`。`is_safe`・`safety_check`・`status`）。
- 単体テストは `packages/ui/tests/chat-sql-block.test.tsx`。
