---
title: "共有 UI の部品の参照: 一覧"
version: 1.6.0
status: approved
owner: platform
created: 2026-12-07
updated: 2027-01-02
---

# 共有 UI の部品の参照: 一覧

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## Pagination — 変更（#265 / #1891）

> **packages/ui の追加（#265）。** 最初の参照実装（保管した）の props に足したもの。`usePagination(items, pageSize?, options?)` の `options` に
> `page` / `onPageChange`（制御式。ページ番号を作業状態に保持する。再取得で items が変わってもページを戻さない）と
> `resetKey`（この値が変わったときだけ 1 ページ目へ戻す）を足した。省略時は従来どおり items が変わると 1 ページ目へ戻る。
> サーバー側のページング（offset / limit / total）は `offsetPagination({ offset, limit, total, count })` で
> `page` / `totalPages` / `range` に直し、ページの移動は `offsetForPage(page, limit)` で offset に戻す。既定は `DEFAULT_PAGE_SIZE`（100。#7208 で 25 から変えた）。

> **packages/ui の変更（#1891。advanced pagination）。** 最初の参照実装（前へ・「N / M ページ」・次へ。保管した）は、次の形に置き換えた。
> 既存の props の `summary` / `prevLabel` / `nextLabel` / `pageIndicator`（翻訳済みの文字列）は**削除**し、文言は `labels`
> （`Partial<PaginationLabels>`。製品は渡さず既定を使う。#7513）と `range` だけで渡す。
>
> ```text
> [1–100 / 123 件] [表示件数 100 件▾]            [«] [‹ 前へ] [ 1 ] / 2 ページ [次へ ›] [»]
>                                                      1〜5 のページ番号を入力してください（範囲の外のときだけ）
> ```
>
> ```ts
> <Pagination
>   page totalPages onPageChange          // 1-based
>   range?                                 // 左の「1–100 / 123 件」（区切りは en dash、桁区切り）
>   pageSize? pageSizeOptions? onPageSizeChange?  // 渡したときだけ表示件数の選択（選択肢 10 / 25 / 50 / 100・既定 100）
>   mode?: "advanced" | "cursor"           // 既定 advanced。cursor は前へ・「N / M ページ」か「N ページ目」・次へ
>   disabled? labels? ariaLabel? testId? className? />
> <OffsetPagination offset limit total count onPageChange onPageSizeChange? pageSizeOptions? disabled? … />
> <CursorPagination depth limit? total? count nextCursor onPrevious onNext disabled? … />  // total を省くと「N ページ目」
> <PagedDataTable … pageSize? pageSizeOptions? onPageSizeChange? />  // 表示件数を変えると 1 ページ目へ
> ```
>
> - `PaginationLabels` に `pageCount`（「/ N ページ」）・`cursorPage`（「N ページ目」）・`pageInput`（「ページ番号」）・
>   `pageOutOfRange`・`first`（「最初のページ」）・`last`（「最後のページ」）・`pageSize`（「表示件数」）・`pageSizeOption`
>   を足した。`pageIndicator`（「N / M ページ」）と `ariaLabel` は必須になった（既定は `DEFAULT_PAGINATION_LABELS`）。
> - ページ番号の入力: `inputMode="numeric"`（全角の数字も受け付ける。`parsePageInput`）。Enter か欄を離れたときに移る。
>   範囲の外・数でない値は直前のページに戻し、理由を入力欄の下に出す（`aria-describedby`）。Escape は入力を戻す。
>   IME の変換を確定する Enter では移らない。
> - 読み上げ: `nav`（`aria-label`）。今のページ（「2 / 5 ページ」）と範囲の外の理由は、1 つの `role="status"` で読む。
> - 置き場所の幅（container query）が 28rem 未満では最初へ・最後へを隠す（375px・会話の履歴のパネル）。
> - 20rem 未満（`ListDetailLayout` の一覧の列の下端）では前へ・次への文字を `sr-only` にしてアイコンだけで出す（#2282）。
> - 1 件以上なら 1 ページでも出し、0 件では出さない（#7513）。表示件数の選択は件数が最も少ない段より多いときだけ出す
>   （`shouldShowPageSize`）。件数そのものは `ListToolbar` の `count`（`ListCount`）が出す。
> - `PAGE_SIZE_OPTIONS` は 10 / 25 / 50 / 100（以前は 10 / 50 / 100）。既定の表示件数 `DEFAULT_PAGE_SIZE` は 100（#7208）。`PageSizeSelect` の既定のラベルは「表示件数」、
>   幅は `xs`（以前は「1 ページの件数」・`sm`）。

---

## DataTable — 変更（一覧用の props。platform #56）

> **packages/ui の追加 props（一覧用、platform #56）。** 最初の参照実装（保管した）に無い、業務一覧の手書き `<table>` を置き換えるための props です。すべて optional で、渡さなければ出力は変わりません。
>
> | prop | 役割 |
> |---|---|
> | `stickyHeader` | `thead` をスクロール領域の上端に固定する。罫線は th の内側（inset shadow）に持たせ、スクロールしても消えない |
> | `visibleRows` / `fillVisibleRows` | `number` か `{ base, md }`（md = 48rem 以上）。表頭 + 先頭 N 行の**実測高さ**でスクロール領域の `max-height`（fill では `height`）を決める。2 行セルで行高が変わっても N 行ちょうどが見える |
> | `growToViewport` | 広い画面で、`visibleRows` の高さを下限に画面の下端（ページ送りの場所を残す）まで `max-height` を広げる。**主な一覧の表には必ず渡す**（[page-archetypes.md](../ux-contracts/page-archetypes.md)「主な一覧の表の高さ」。#7055）。`SideSheet` の中では画面ではなくシートの本文の下端（footer の直上）が基準になり、表の後ろの内容の高さを残す（#7430）。`visibleRows` の無い表（`viewport="bounded"`）は、共通の一覧の高さの上限を下限にする（#7462）。行が少なければ中身の高さのまま。高さの決め方は `data-table-height`（`rows` / `viewport`）に出る |
> | `scrollAriaLabel` / `scrollTestId` | スクロール領域を `role="region"` + `tabIndex=0` + フォーカスリングにする（WCAG 2.1.1 キーボードでスクロール） |
> | `selectedRowKey` | master-detail で表示中の行。`aria-current="true"` + `bg-accent-subtle` + 先頭セルの左バー（0.25rem、`--color-accent-fg`。選択を色の差だけで示さない = WCAG 1.4.1）+ `data-surface-tint="accent"`（行内の `fg-muted` / `accent-fg` を淡青面用に深くする = 4.5:1）。全行に `data-selected` |
> | `isRowSelected` | チェックボックスの複数選択。背景・左バー・`data-surface-tint` だけ付け、状態はチェックボックスが伝える |
> | `onRowClick` | マウス操作の補助。行内の button / a / input / label 等のクリックでは発火しない。キーボード用に行内の button も置く |
> | `rowProps` | 行の `className` / `aria-label` / `data-testid` |
> | `renderRowDetail` | 行の直後に全幅の補足行（分析結果など）。`visibleRows` の計測では直前の行に含める |
> | `columns[].rowHeader` | `<th scope="row">` で描画する |
> | `columns[].narrow` / `wideFrom` / `renderSummary` / `summaryLabel` | 狭い画面の見せ方（#6297）。`narrow: "summary"` は `wideFrom`（既定 `md`。`lg` / `xl` / `3xl` = 104rem）未満で列を隠し、値（`renderSummary` があればそれ）を主な列の下の補足に「·」で区切って出す。`summaryLabel` で見出しを添える。`narrow: "hidden"` は隠すだけ。列と補足は今の幅で片方だけを描く（隠した側は DOM に無い）。並べ替えできる列を畳んだ幅では、補足の基準の項目に向きの印を付ける。規則は decisions-lists-chat.md「一覧の表の狭い画面の見せ方」 |
> | `horizontalScroll` | 列を見比べる表（結果の表・プレビュー・比較）。狭い画面でも列を畳まず横にスクロールさせる（`data-narrow-layout="scroll"`） |
> | `tableClassName` / `loadingRows` | `table-fixed` や `min-w-*`、スケルトン行数 |
>
> 並べ替えヘッダーは折り返さず（`white-space: nowrap`）、当たり判定の高さは `--button-height-sm`（タッチ端末では 44px）です。
>
> **セルの余白は部品の既定に任せる（#7515）**: `columns[].className` に `py-*` / `px-*` を足さない。列の上下の位置と行の高さが、ほかの列・ほかの一覧とずれる。1 行目でそろえるときは、すべての列に `align-top` を付ける。例外は、折り返す長い値（SQL・判定の理由・列の説明）が並ぶ明細の表で、すべての列に `py-frame align-top` か `py-frame` を付ける（ER 図の詳細の列、NL2SQL の品質評価の「ケース別結果」）。
>
> **列見出しの並べ替え（#7461）**: 管理と履歴の一覧は、列見出しで並べ替える。並び順の選択欄は、狭い画面にも置かない。狭い画面で並べ替えられるのは、見出しが見えている列だけ（畳んだ列は広い画面で並べ替える）。
>
> - **列**: 名前・質問、状態・評価・種類、数値、日時に `sortable` を付ける。文章の列（コメント・説明・理由）、複数の値を並べた列、操作の列には付けない。件数が増え続ける実行履歴と監査ログは、日時と所要時間だけ。
> - **対象外**: 順番に意味がある表（指標・設定の固定の表・取り込み前のプレビュー・比較・SQL の結果・版の履歴）と、文書ごとの状態の一覧（D-5481）。
> - **クライアント側の一覧**: 列に `sortValue` を付けて `PagedDataTable` に渡す（`DataTable` + `usePagination` の一覧は `sortTableRows`）。全件を並べてからページに分ける。`rows` の元の並びは `defaultSort` で見出しに出す。
> - **サーバー側でページングする一覧**: 読み込んだページだけを並べない。API の `sort` / `order` に渡し、ページングの前に全件を並べる（[backend-standard.md](../backend-standard.md)）。既定の並びのときは送らない。
> - 値の無い行は、どちらの向きでも末尾に置く。並べ替えたら 1 ページ目へ戻し、ページ番号を作業状態に残す一覧は並べ替えも残す（`isDataTableSort` で確かめ、使えない値は既定に戻す）。

---

## RowTitleButton — **新規**（#421）

一覧の行の先頭セル（または 375px のカード）に置く対象名のボタンです。仕様と判断の理由は README §4「`RowTitleButton`」。

```tsx
import { DataTable, RowTitleButton } from "@production-ready/ui";

<DataTable<Feedback>
  columns={[
    {
      key: "question",
      header: t("feedback.table.question"),
      rowHeader: true,
      render: (item) => (
        <RowTitleButton
          title={item.question}
          subtitle={<QuestionMeta item={item} />}
          current={item.id === selectedId}
          aria-label={t("feedback.list.selectNamed", { name: item.question })}
          onClick={() => onSelect(item.id)}
        />
      ),
    },
    // …
  ]}
  rows={items}
  getRowKey={(item) => item.id}
  selectedRowKey={selectedId}
  onRowClick={(item) => onSelect(item.id)}
/>

// 長い内容は行数で切り詰め、切り詰めたときだけ全文の Tooltip を出す
<RowTitleButton title={entry.content} maxLines={2} current={entry.id === selectedId} onClick={() => select(entry.id)} />

// 識別子の表示部品を題名に渡す（色は部品の既定の --color-fg にそろえる）
<RowTitleButton title={<DbObjectName value={name} size="xs" />} subtitle={<DbObjectCommentText id={commentId} comment={comment} />}
  aria-describedby={commentId} current={name === selectedName} onClick={() => onSelect(name)} />
```

### RowTitleButton の props

```ts
export interface RowTitleButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "title" | "children" | "type" | "aria-current"> {
  /** 対象名。文字列のほか、製品の表示部品も渡せる。 */
  title: React.ReactNode;
  /** 対象名の下の補足（12px、--color-fg-muted）。 */
  subtitle?: React.ReactNode;
  /** 補足の内容を別の列で出し始める幅。この幅から補足を余白ごと出さない（#7673）。 */
  wideFrom?: DataTableBreakpoint;
  /** 対象名の大きさ。既定 sm は 14px、inherit は置き場所に合わせる（日時など、名前ではない値の列だけ。#7673）。 */
  titleSize?: "sm" | "inherit";
  /** 詳細に表示中の対象か。aria-current="true" を付ける。 */
  current?: boolean;
  /** 切り詰める最大行数（1〜3）。既定は切り詰めずに折り返す。 */
  maxLines?: 1 | 2 | 3;
  /** 切り詰めたときの Tooltip の全文。title が文字列なら省略できる。 */
  fullTitle?: string;
  ref?: React.Ref<HTMLButtonElement>;
}
```

| 決めたこと | 理由 |
|---|---|
| `type="button"` の文字だけのボタン（共有 `Button` は使わない）。`aria-label`・`aria-describedby`・`data-*`・`disabled`・`ref` はそのまま渡す | 情報一覧の構造コントロールで、アクションボタンの枠・高さを持たせない。詳細を閉じたときのフォーカスの戻り先を `data-*` や `ref` で探せる |
| 選択の状態は `aria-current="true"` だけ。見た目は行（`DataTable` の `selectedRowKey`）やカードが持つ | 行とボタンの両方が同じ意味の「現在の項目」を持つ（行は背景と左バー、ボタンは Tab で届いたときの読み上げ）。`DataTable` は行の中のボタンのクリックで `onRowClick` を重ねて呼ばない |
| `maxLines` の切り詰めは `ResizeObserver` で `scrollHeight > clientHeight` を測り、切り詰めているときだけ `Tooltip`（`describe={false}`）を有効にする。文言は `rowTitleTooltipText`（先頭 120 文字 + 「…」） | 切り詰めていない題名に同じ文言の吹き出しを出さない。読み上げ名は全文なので説明として二重に結び付けない。長い全文の吹き出しで一覧を覆わない |
| 広い幅で列に出す補足は `wideFrom` で隠す。`subtitle` の全体に `lg:hidden` を書かない（#7673） | 中身だけを隠すと補足の上の余白が残り、題名が同じ行のほかの列より上にずれる |
| class は `pr-touch-target relative`（タッチ端末の当たり判定）と、題名の `group-hover/row-title:underline` | Button の `--button-height-*` と同じく入力方式で判定し、見た目は変えない |

- 製品の置き換え（#421）: RAG（フィードバック・検索・回答プロファイルの管理・検索・回答プロファイルの用語 / ルール）、Agent（エージェント・承認・ツール・メモリ・MCP サーバー・Skill・Plugin・マーケットプレイス・Run）、NL2SQL（プロファイル・DB 管理のオブジェクト一覧・データ管理の対象の選択・フィードバック管理のエントリ）、system-settings（ユーザー・ロール・ロール権限。`SecurityIdentityRowTitleButton`）。
- 置き換えないもの: 一覧から別ページへ移るリンク（RAG のナレッジベース・ファイル一覧）、カード全体が 1 つのボタンの履歴（NL2SQL のフィードバック履歴）、listbox の選択肢（NL2SQL の DeepSec の対象）、チェックボックスのラベル。
- 単体テストは `packages/ui/tests/row-title-button.test.tsx`。実ブラウザは RAG `e2e/feedback.spec.ts`・Agent `e2e/entity-archetypes.spec.ts`・NL2SQL `tests/e2e/profile-archive-reset.spec.ts`（desktop / 375px、Tab・Enter・Space・`aria-current`・タッチ端末の当たり判定・切り詰めの Tooltip）。

---

## IdentifierText / IdentifierList — **新規**（#6299）

等幅の識別子（ID・ツール名・モデルの ID・DB のオブジェクト名・migration の名前など）の表示です。どの見せ方をどこで使うかと理由は README §4「識別子の見せ方」。

```tsx
import { DataTable, IdentifierList, IdentifierText } from "@production-ready/ui";

<DataTable<AuditRecord>
  columns={[
    {
      key: "tool_name",
      header: t("audit.toolName"),
      // 折る名前の列: 代表的な長さの幅と、1〜2 区間が 1 行に入る下限
      className: "w-80 min-w-40",
      render: (record) => <IdentifierText value={record.tool_name} className="block font-medium text-fg" />,
    },
    {
      key: "trace_id",
      header: t("run.auditTrace"),
      // 省略する ID の列: 列の幅は列の定義が決める（識別子は列を広げない）
      className: "w-44 min-w-32",
      render: (record) => (
        <IdentifierText
          value={record.trace_id}
          truncate
          copy={identifierCopyLabels(t("run.auditTrace"))} // 文言は製品の i18n（{ label, copiedMessage, failedMessage }）
        />
      ),
    },
    // …
  ]}
  rows={records}
  getRowKey={(record) => record.id}
/>

// 識別子の並び。識別子の間で先に折り、長い識別子だけ区切りの位置で折る
<IdentifierList values={result.tool_calls} className="text-xs text-fg-muted" />
```

```ts
export const IDENTIFIER_WRAP_DELIMITERS = "._$#-/:";
/** 区切りの並びの直後で分ける（連結すると元の値に戻る）。 */
export function identifierWrapSegments(value: string): string[];

export interface IdentifierCopyLabels {
  label: string;
  copiedMessage: string;
  failedMessage: string;
}

export interface IdentifierTextProps {
  /** 識別子の全体。コピー・検索・読み上げの文字は、どの見せ方でもこの値のまま。 */
  value: string;
  /** 1 行に収め、収まらない分を末尾の「…」で省略する（全体は title）。既定は区切りの位置でだけ折る。 */
  truncate?: boolean;
  /** 渡すと、値をコピーするボタン（行内・アイコンだけ）を後ろに置く。 */
  copy?: IdentifierCopyLabels;
  /** 名前を持つ要素（ボタン・リンク）の中に置き、読み上げ名に中の文字が入るときに渡す（#6353）。 */
  inAccessibleName?: boolean;
  /** 文字の追加 class（大きさ・色・太さ）。既定は等幅で、大きさと色は置き場所から受け継ぐ。 */
  className?: string;
  "data-testid"?: string;
}

export interface IdentifierListProps {
  values: readonly string[];
  /** IdentifierText の inAccessibleName と同じ。元の値は「, 」でつないで 1 つの文で残す。 */
  inAccessibleName?: boolean;
  className?: string;
  "data-testid"?: string;
}
```

| 決めたこと | 理由 |
|---|---|
| 既定は `<span data-identifier="wrap">` に、区切り（`IDENTIFIER_WRAP_DELIMITERS`）の直後の `<wbr>` と `overflow-wrap: break-word` | 区切りの位置でだけ折る。`break-word` は中身の最小の幅を縮めないので、表の列が最も長い区間より狭くならない（`anywhere` は列を 1 文字の幅まで縮める） |
| `truncate` は `<span data-identifier="truncate" title={value}>` に `block w-0 min-w-full truncate`（`copy` つきは flex の行の中の `w-0 min-w-0 flex-1 truncate`）。`<wbr>` は挟まない | 自分の幅を 0 として数えさせ、置き場所の幅いっぱいに出す。折らない長い値が表の列を広げない。**置き場所に幅が要る**（表の列は `w-*`。幅が中身で決まる入れ物に置くと幅が 0 になる） |
| `copy` は共有の `CopyButton`（`inline`・`iconOnly`・`variant="ghost"`）。文言は製品の i18n から渡す | 読み取り専用の識別子の行内コピーの形（「CopyButton」）。ポインターでは 24px、タッチ端末では 44px |
| `IdentifierList` は `flex flex-wrap` で、識別子ごとの入れ物（`min-w-0`）に「,」まで入れる | 識別子の間で先に折り、1 つの識別子が置き場所より長いときだけその中の区切りで折る。「,」が行頭に来ない |
| `inAccessibleName` は、見た目の識別子（`<wbr>` 入り）を `aria-hidden` にし、元の値を `<span class="sr-only select-none" data-identifier-label>` で残す（textContent・ページ内検索には値が 2 回入る。範囲選択のコピーは `select-none` で 1 回）。識別子の要素は `relative`（`IdentifierList` は並びの入れ物）。`truncate` には効かない | Chromium は `<wbr>` の位置ごとに読み上げ名へ空白を入れる（`OWNER. TABLE_ NAME`）。要素全体の `aria-label` は中のほかの本文を読み上げ名から消すので、本文のあるボタン（NL2SQL の DeepSec の規則・RAG の文書の詳細のカード）にはこちらを使う。`relative` は `sr-only`（absolute）の包含ブロックを識別子にし、スクロールする一覧の外へ置かない。`findIdentifierWrapViolations` は `data-identifier-label` の文字を見た目の文字に数えない |
| `className` は文字の要素に付く（`tailwind-merge` で既定を上書きできる。`font-sans` など） | 大きさ・色・太さは置き場所で違う。識別子だけの行は `block` を渡して、行そのものを等幅にする |

- 製品の置き換え（#6299）: Agent（品質評価のケース別結果・評価の比較のツールの列、業務 Agent の一覧のモデルの列、監査ログの実行 ID・ツール名・エラーコード・トレース ID）、system-settings（システムテーブルのカードの migration の名前・索引名・不足している列・外部キー・オブジェクト名）、NL2SQL（製品の `components/IdentifierText.tsx` と `identifierWrapSegments` を消して共有の部品へ。`DbObjectName` は表示の形（`OWNER.OBJECT`・大きさ・色）を持つ製品の部品のまま、折り返しに共有の部品を使う）、`ExecutionConfirmationField` の確認語。
- 単体テストは `packages/ui/tests/identifier-text.test.tsx`。実ブラウザは Agent `e2e/identifier-columns.spec.ts`・3 製品の `system-tables.spec.ts`（desktop 1440px / 375px。共有の `e2e/identifier-checks.ts` の `findIdentifierWrapViolations`）。`inAccessibleName` を使う所は NL2SQL の DeepSec の規則のボタンと RAG の文書の詳細のカードのボタン（構造化要素の要素 ID・Chunk の要素 ID の並び）で、読み上げ名は NL2SQL `tests/e2e/security-rbac.spec.ts`・RAG `e2e/document-workspace-file-processing.spec.ts`（同じファイルの `chromiumAccessibleNames`）が確かめる。

---

## SearchField — **新規**（#535）

一覧の絞り込み（画面上の一覧・表を名前などで絞る）の検索欄。入力に合わせて絞り込み（debounce 300ms、Enter はすぐ）、IME の変換中は絞り込まず、消去と件数の読み上げを持ちます。検索ボタンは置きません。決めたことの表は README §4「`SearchField`」、どの検索に使うか（重い検索は明示実行）は UX 契約 [page-archetypes.md「一覧の絞り込みの検索」](../ux-contracts/page-archetypes.md#一覧の絞り込みの検索535)。

**見えるラベルは出しません（#6298）。** 一覧の絞り込みの検索欄は「見えるラベルなし・placeholder に絞り込む対象・読み上げの名前あり」で、3 製品のどの一覧でも同じ形にします。

- `label` は読み上げの名前（`<label>` を `sr-only` で置く。`getByRole("searchbox", { name })` / `getByLabel` で引ける）。画面には出ず、`labelHidden` は受け取りません（出すかどうかを呼び出し側・包む部品で選べない）。
- 絞り込む対象は `placeholder` に書きます（「名前・ID・所属・ロールで絞り込み」）。省くと `label` を placeholder に出します。欄の幅（一覧のツールバーは lg 28rem）に収まる長さにします。
- 欄の上に見出しが要る場所（フォームの値として常に見せる `ListPicker` など）は、検索欄のラベルではなく見出し（`ListPicker` の `title`・カードの題名）で出します。
- e2e は `platform/packages/ui/e2e/toolbar-label-fixture.ts` が、すべてのテストの終わりの画面で `findToolbarLabelViolations`（一覧のツールバーの中の見えるラベルの付いた欄・読み上げの名前か placeholder の無い検索欄）を確かめます。

```tsx
import { ClearActionButton, EmptyState, SearchField } from "@production-ready/ui";

// サーバー側で絞り込む一覧（RAG の検索・回答プロファイル）。q は作業状態に保存した適用中の検索語。
const [view, setView] = useWorkspaceState("searchAnswerProfiles.view", INITIAL_VIEW, isView);
const query = useSearchAnswerProfiles({ q: view.q || undefined, limit, offset: view.offset });
// ↑ queryKey に q を入れ、placeholderData: keepPreviousData（古い応答で上書きしない・前の一覧を出したまま）

<SearchField
  id="search-answer-profile-search"
  label={t("searchAnswerProfiles.search.placeholder")}   // 読み上げの名前（画面には出ない）
  value={view.q}
  onSearch={(next) => setView((current) => ({ ...current, q: next, offset: 0 }))} // 変わったら 1 ページ目
  clearLabel={t("common.clearSearch")}
  resultCountLabel={query.data ? t("common.searchResultCount", { count: query.data.total }) : ""}
  placeholder={t("searchAnswerProfiles.search.placeholder")}
  className="w-full sm:w-64"
/>

// 0 件: 空の状態と「検索語をクリア」
{view.q ? (
  <EmptyState
    title={t("searchAnswerProfiles.search.noResultsTitle")}
    hint={t("searchAnswerProfiles.search.noResultsHint")}
    action={<ClearActionButton label={t("common.clearSearch")} onClick={() => applySearch("")} />}
  />
) : null}

// 所有者名のように、入力中も大文字で見せ、確定した値も大文字にする（NL2SQL の DbOwnerPrefixFilterField）
<SearchField id="owner" label="所有者" value={owner} onSearch={setOwner} clearLabel="入力をクリア"
  formatInput={(v) => v.toUpperCase()} normalize={(v) => v.trim().toUpperCase()} />
```

### SearchField の props

```ts
export const SEARCH_FIELD_DEBOUNCE_MS = 300;

export type SearchFieldProps = Omit<
  TextFieldProps,
  "type" | "value" | "defaultValue" | "onChange" | "onValueChange" | "onClear" | "leadingIcon" | "required" | "requiredLabel"
  | "label" | "labelHidden"
> & {
  /** 読み上げの名前（翻訳済み）。画面には出さない（#6298）。絞り込む対象は placeholder に書き、省くと label を placeholder に出す。 */
  label: string;
  /** 適用中の検索語（作業状態・URL に保存している値）。外から変わったときだけ入力欄を合わせる。 */
  value: string;
  /** 確定した検索語（正規化済み）。入力が止まって debounceMs・Enter・消去・入力欄が外れるときに呼ぶ。IME の変換中は呼ばない。前回と同じなら呼ばない。 */
  onSearch: (value: string) => void;
  /** 消去ボタンの読み上げ名と Tooltip（翻訳済み）。 */
  clearLabel: string;
  /** 既定 300。0 なら確定した入力のたびにすぐ呼ぶ。 */
  debounceMs?: number;
  /** onSearch に渡す前の正規化（既定は trim）。 */
  normalize?: (value: string) => string;
  /** 入力中の文字の見せ方（例: 大文字）。IME の変換中は適用しない。 */
  formatInput?: (value: string) => string;
  /** 件数の文言。検索語があるときだけ role="status"（aria-live="polite"、sr-only）で読み上げる。 */
  resultCountLabel?: string;
  /** 入力中の文字（下書き）が変わったとき。絞り込みには onSearch を使う。 */
  onDraftChange?: (draft: string) => void;
};

// IME 対応の Enter の判定（重い検索の明示実行・条件フォーム・追加の入力欄で使う）
export function isImeComposing(event: KeyboardEventLike): boolean; // isComposing または keyCode 229（Safari）
export function isSubmitEnter(event: KeyboardEventLike): boolean;  // key === "Enter" かつ変換中でない
```

| 決めたこと | 理由 |
|---|---|
| 入力中の文字（下書き）は部品が持ち、`value` は適用中の値だけにする。最後に `onSearch` へ渡した値を覚え、`value` がそれと違う値に変わったときだけ外からの変更として入力欄を合わせる | 親が `trim` した値・大文字にした値を返しても、入力中の空白・文字を書き換えない |
| debounce のタイマーは部品の中の 1 つ。親で `useDebouncedValue` などを重ねない（NL2SQL の 5 ページの 250ms を外した） | 反映が 550ms に遅れない。debounce と IME の判定を 1 か所にする |
| `compositionstart` で待っている分を取り消す。`compositionend` で確定した値を予約する（ブラウザにより確定後の `input` が来ないため） | 変換の途中の読みで絞り込まない。確定した値を取りこぼさない |
| Enter は `preventDefault` して囲む form を送信しない。変換を確定する Enter は既定の動作も止めない | 一覧の絞り込みは form の送信ではない。IME の確定を妨げない |
| 見えるラベルを持たない（`labelHidden` を受け取らず、`TextField` へ常に渡す）。`placeholder` を省いたら `label` を出す（#6298） | 出すかどうかを包む部品（system-settings の `SecuritySearchField` など）がそれぞれ決めていて、同じ一覧の型でラベルの有無が分かれ、ラベルのある一覧だけ 1 行ぶん下がっていた。部品が決めれば分かれない。虫眼鏡と placeholder で用途が分かる |
| 入力欄が外れるときは待っている分を確定する。部品の外の状態（作業状態）が同じ画面に残るとき、消した・入力した検索語が戻らない。画面ごと外れる（別のページへ移る）ときは親の状態も消えるので、残したい e2e は Enter で確定してから移る | 一覧 ⇄ 作成の切り替えで、消したはずの検索語が一覧に戻っていた |

- 単体テストは `packages/ui/tests/search-field.test.tsx`（見えるラベルを出さないこと・placeholder の既定・debounce・Enter・trim・正規化・`formatInput`・IME の `compositionstart` 〜 `compositionend` と確定の Enter・消去・外からの変更・外れるときの確定・件数の読み上げ。fake timers）。
- 実ブラウザは RAG `e2e/list-search.spec.ts`（検索・回答プロファイル・ナレッジベース。ボタンなし・入力に合わせた問い合わせ・IME・0 件の「検索語をクリア」、desktop / 375px、ライト / ダーク）、Agent `e2e/list-search.spec.ts`（メモリ）、NL2SQL `tests/e2e/nl2sql-workflows.spec.ts`（アプリ内フィードバック）。IME は `compositionstart` → `isComposing` の `input` → `compositionend` の DOM event を出して確かめる（Playwright の keyboard は IME を通さない）。
- 製品の置き換え: RAG（ナレッジベース・検索・回答プロファイル・文書・フィードバック・ナレッジベース詳細の追加する文書）、NL2SQL（`DbManagementSearchField` / `DbOwnerPrefixFilterField` を使う全一覧・DB 管理のオブジェクト一覧・スキーマ参照・アプリ内フィードバック・学習候補）、Agent（メモリ）、system-settings（`SecuritySearchField`: ユーザー・ロール・権限管理・権限の対象。NL2SQL の Deep Data Security も使う）。

---

## ListToolbar / ListPicker / LoadMoreFooter — **新規**（#600）

一覧の上のツールバー（検索欄の位置）と、数千〜数万件の候補から一覧で複数を選ぶ部品。数十〜数百件を選択欄で選ぶものは `SearchableSelectField` / `SearchableMultiSelect`（#578）。規則は UX 契約 page-archetypes.md「一覧のツールバー」「大量の候補から選ぶ」、見た目の変更は README §7 の 53。

```tsx
import { FormActionBar, FormStatus, ListPicker, ListPickerSheet, ListToolbar, SearchField } from "@production-ready/ui";

// 一覧のツールバー: 左に検索（先頭・lg 28rem）→ 絞り込み、右に件数 → 一覧への操作。検索欄に幅の class を付けない。
<ListToolbar
  search={<SearchField id="kb-docs-search" label="所属文書を検索" value={q} onSearch={setQ} clearLabel="検索語をクリア" />}
  filters={<FilterSelect id="kb-docs-kind" label="種類" … />}   // 絞り込みは FilterSelect / FilterChipGroup（#1933。下の「一覧の絞り込み」）
  count={{ total: 25 }}                  // 「全 25 件」（#1891。以前は summary="25 件"）
  actions={<Button ref={openerRef} variant="secondary" icon={FilePlus2} aria-haspopup="dialog" aria-controls="kb-add-documents" onClick={() => setOpen(true)}>文書を追加</Button>}
/>

// ページの一覧へ追加する操作は、右から出すシートで開く（#5279）。開くボタンは開くだけ（aria-haspopup="dialog"）。
// 見出しは開くボタンと同じ語だけ。検索は placeholder だけ（label は読み上げの名前）で、開いたらフォーカスする。
// 下部に「N 件を追加 / キャンセル」を固定し、結果（一部失敗）は status（FormStatus。Toast にしない）。
<ListPickerSheet
  open={open}
  onClose={() => setOpen(false)}
  id="kb-add-documents"
  title="文書を追加"
  closeLabel="閉じる"
  label="追加する文書の候補"
  items={items}
  selectedKeys={selectedKeys}
  selectedItems={selectedItems}
  onToggle={(item, selected) => …}
  search={{ label: "追加する文書を検索", placeholder: "文書名で検索", value: q, onSearch: setQ }}
  total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore}
  submitLabel={`${selectedKeys.size} 件を追加`}
  submitIcon={FilePlus2}
  onSubmit={submit}                      // 全部成功: 閉じて Toast・一覧を取り直す。一部失敗: 閉じずに status へ
  submitting={isPending}
  cancelLabel="キャンセル"
  actionsLabel="文書の追加"
  status={<FormStatus tone="danger" message={failure} />}
  returnFocusRef={openerRef}             // 閉じたら「文書を追加」へ戻す
  testId="kb-add-documents"              // 一覧は <testId>-list、確定は <testId>-submit / -cancel
/>

// フォームの値として常に見せる選択は、ページの中に ListPicker を置く（NL2SQL の許可する表・ビュー、権限管理の「利用できる対象」）。
// 検索欄は見えるラベルを持たない（SearchField。#6298）。一覧の名前を画面に出すなら title（カードの題名があれば不要）。
// サーバーの検索（q）と追加読み込み（total / hasMore / loadingMore / onLoadMore は #578 の remote と同じ名前）
<ListPicker
  id="profile-allowed-objects"
  title="許可する表・ビュー"
  label="許可する表・ビューの候補"        // listbox の名前
  items={items}                          // { key, label, textValue, description?, meta?, disabled?, disabledReason?, groupKey? }[]
                                         // disabledReason（例:「追加済み」）は meta の左の中立の灰色のバッジ。meta は右端に固定（#5279）
  groups={groups}                        // 任意: { key, label, textValue, countLabel?, onSelectAll?, onClearAll?, … }[]
  selectedKeys={selectedKeys}            // ReadonlySet<string>
  onToggle={(item, selected) => …}
  onSelectMany={(items) => …}            // 任意:「表示中をすべて選択」
  onClearSelection={() => …}             // 任意:「選択をすべて解除」
  selectedItems={selectedItems}          // 任意:「選択中だけ表示（K）」
  search={{ label: "表・ビューを検索", value: q, onSearch: setQ }}
  total={total} hasMore={hasMore} loadingMore={loadingMore} loadMoreError={error} onLoadMore={loadMore}
  loading={isPending} refreshing={isPlaceholderData} stale={isPlaceholderData}  // 条件の変わらない取り直しは refreshing だけ
  disabled={saving}                      // 任意: 保存中は切り替えない（<fieldset disabled> の中も同じ）
  fixedHeight                            // 任意: 並べた 2 つの一覧の高さをそろえる
  labels={…}                             // 翻訳済みの文言（既定は日本語。DEFAULT_LIST_PICKER_LABELS）
  actions={<FormActionBar primaryActions={[{ id: "apply", label: "選択を反映", icon: Check }]} … />}
/>
```

| 決めたこと | 理由 |
|---|---|
| 候補の一覧は listbox（`aria-multiselectable`・`aria-checked`）。Tab で listbox に入り、↑↓ / Home / End / PageUp / PageDown で移り、Space（Enter。IME の変換中は無視）で切り替える。グループの端の ↑↓ で隣のグループの listbox へフォーカスを移す | APG の multi-select listbox。候補の数だけ Tab を押させない。仮想スクロールで外れたグループにも矢印で届く |
| グループは見出し（件数・「すべて選択」「選択をすべて解除」。非同期でよく、実行中は同じピッカーの一括操作を止める）と listbox を分ける | listbox の子は選択肢だけ（ボタンを入れない） |
| 行の読み上げ名は中身から取る（`aria-labelledby` / `aria-describedby` で上書きしない。見えている順は 名前 → 補足 → 選べない理由 → 状態 で、間に空白の文字を置く。#6292） | 見えている文字が読み上げ名に入り、音声操作で補足・状態を言っても行に当たる（WCAG 2.5.3。axe の `label-content-name-mismatch`）。`aria-labelledby` に並べる形は、スクロールの端で補足だけが隠れた行を axe が不一致と判定するので採らない。Playwright は `getByRole("option", { name })` で探す（`getByLabel` は当たらない。補足・状態のある行は名前の完全一致にせず、行の先頭に合わせる正規表現を使う） |
| 100 行を超えたら見えている行と、キーボードの位置の行だけを描く（行の高さは描いた行から測る。`lib/list-window.ts`） | 数千件でも重くならない。スクロールしてもフォーカスが body に落ちない |
| 検索語・「選択中だけ表示」を変えたら一覧の先頭へ戻す。「選択中だけ表示」は `selectedItems` を検索語で画面側で絞る | 読み込みの範囲の外にある選択も確かめられる |
| `LoadMoreFooter` は失敗中は「さらに読み込む」を出さず、Banner の「再試行」だけにする | 同じ処理のスピナー・ボタンを 1 つにする（messaging §3.7） |
| 選べない理由（`disabledReason`）は中立の灰色の `StatusBadge`（`Link` のアイコン）で `meta` の左に置き、`meta` は右端に固定する。行の位置は変えない（#5279） | 理由の有無で状態の列がずれない。名前の順を保つ |
| 一覧の幅が 32rem 未満のときは、名前を行の幅いっぱいにし、理由と `meta` を補足の行の右へ回す（行は grid。`@container/list-picker` の幅で切り替える。行の高さと DOM の順は同じ。#6318） | 縮まないバッジに名前の幅を奪われない（375px で名前が「R…」になっていた） |
| `ListPickerSheet` は `SideSheet`（`side="right"`・`size="md"`・`fullScreenBelowSm`）の中に `ListPicker`（`fill`・枠なし）を置き、`footer` に「N 件を追加 / キャンセル」と `status`、`initialFocusRef` で検索欄へフォーカスする。確定の処理中は閉じない。開くたびに一覧の中の状態を作り直す（選択と検索語は製品が開くときに空にする）（#5279） | 追加の操作をページに差し込まない。確定の操作を常に見せ、結果をモーダルの中に出す |

- 単体テストは `packages/ui/tests/list-picker.test.tsx`（読み上げの属性・↑↓ / Home / End / Space / Enter・IME の確定の Enter・グループ間の移動・3,000 件の仮想スクロール・検索欄の IME と件数の読み上げ・0 件・追加読み込みと再試行・一括選択と「選択中だけ表示」・無効・`list-window` の計算）。
- 実ブラウザは RAG `e2e/knowledge-bases.spec.ts`（モックで 3,000 件から検索して複数を追加、desktop / 375px、ライト / ダーク、キーボード。所属文書の検索とページング）と NL2SQL `tests/e2e/profile-allowed-objects.spec.ts`（許可する表・ビュー）。
- 製品の置き換え: RAG（ナレッジベースの「文書を追加」、所属文書・ナレッジベース・検索・回答プロファイル・文書の一覧のツールバー）、NL2SQL（業務プロファイルの許可する表・ビュー、`DbObjectSelectorFooter`）、system-settings（権限管理の「利用できる対象」。`RolePermissionTargetOption` は削除）。

---

## MetricTile — **新規**（#6319）

集計の指標のタイルです。決めたことと理由は README §4「集計の指標のタイル」（decisions-lists-chat.md）。

```tsx
import { MetricTile } from "@production-ready/ui";

<div className="grid grid-cols-2 gap-block sm:grid-cols-4">
  <MetricTile label={t("feedback.summary.total")} value={formatNumber(summary.total)} detail={countDelta(summary.total, previous.total)} />
  <MetricTile label={t("feedback.summary.retryRate")} value={formatRate(rate)} />
</div>
```

| prop | 型 | 説明 |
|---|---|---|
| `label` | `ReactNode` | 指標の名前。切らずに折り返す（`data-metric-label`） |
| `value` | `ReactNode` | 値（書式は製品が決める） |
| `detail` | `ReactNode?` | 値の下の補足（前回との差・内訳）。無くても 1 行分の高さを取る |
| `secondaryDetail` | `ReactNode?` | 補足の 2 行目 |
| `className` / `testId` | | 置き場所の調整・`data-testid` |

- 製品で同じ形（`border-l-2 border-accent-emphasis pl-frame`）を手書きしない（adherence の lint）。
- 使う画面: RAG の利用者フィードバックの集計、Agent の品質評価の評価結果・利用状況・フィードバック（利用者の評価・確かめるべき実行）。

---

## ClampedText — **新規**（#6320）

一覧の行の説明・コメントなど、**詳細で全文を読める長い文**を行数で省略して出します。決めたことと理由は README §4「一覧の表のセルの文字」（decisions-lists-chat.md）。名前・見出し・ラベルには使わない（切らずに折り返す）。

```tsx
import { ClampedText } from "@production-ready/ui";

<Link to={`/knowledge-bases/${kb.id}`} className="block font-medium text-accent-fg [overflow-wrap:anywhere] hover:underline">
  {kb.name}
</Link>
{kb.description ? <ClampedText text={kb.description} className="text-xs text-fg-muted" /> : null} {/* 名前との間隔は親の space-y-text が持つ */}
```

| prop | 型 | 説明 |
|---|---|---|
| `text` | `string` | 全文 |
| `maxLines` | `1 \| 2 \| 3` | 省略するまでの行数（既定 2） |
| `as` | `"p" \| "span"` | 要素（既定 `p`。ボタン・リンクの中は `span`） |
| `onClampedChange` | `(clamped: boolean) => void` | 省略しているかが変わったとき。詳細の無い一覧で、その場で全文を開く操作（`Disclosure`）を省略しているときだけ出すのに使う（Agent のツールの説明。#7681） |
| `className` ほか | | 文字の大きさ・色・余白と、`data-*` などの属性 |

- 語の途中でも折り返す（`[overflow-wrap:anywhere]`。`break-words` を併せない）。`maxLines` 行を超えたら末尾を「…」で省略する。
- 実際に省略しているときだけ全文を `title` に入れる（幅が変わるたびに測り直す）。キーボード・タッチの利用者は、同じ行の名前のリンク・行の題名のボタンで開く詳細で全文を読む。
- 印は `data-clamped-text`（e2e の `findClippedNameTexts` が、表のセルの省略の手段として数える）。
- 使う画面: RAG のナレッジベースの一覧の説明、利用者フィードバックの一覧の低評価の理由・利用者コメント、NL2SQL の Select AI のフィードバックの SQL、Agent のツール権限と外部接続のツールの説明（全文は同じセルの `Disclosure`）。単体テストは `packages/ui/tests/clamped-text.test.tsx`、実ブラウザは RAG `e2e/table-cell-text.spec.ts`。

---

## ColumnBrowser — **新規**（#2141）

段の決まった階層の一覧を列で見る（Miller columns）。規則と理由は README §4「`ColumnBrowser`」、見た目の変更は README §7 の 136。

```tsx
import { ColumnBrowser, RowActionMenu, Button } from "@production-ready/ui";

<ColumnBrowser
  ariaLabel={t("documentCategories.browser.label")}       // role="group" の名前
  columns={[
    {
      id: "level-1",
      title: "大分類",                                       // 2 段目からは「10_業務A の中分類」のように上の段の名前を入れる
      count: "2 件",
      headerAction: <Button size="sm" variant="secondary" icon={Plus}>大分類を追加</Button>,
      items: nodes.map((node) => ({ id: node.id, label: node.name, meta: "中分類 1 · 文書 2 件", hasChildren: true,
        actions: <RowActionMenu actions={…} ariaLabel={`${node.name} の操作`} /> })),
      selectedId: large?.id ?? null,
      onSelect: (id) => select({ large: id }),               // 選択は製品が URL などに持つ
      before: adding ? <NameForm … /> : undefined,           // 任意: 一覧の上の入力行（追加）
      renderItem: (item) => (renaming === item.id ? <NameForm … /> : undefined), // 任意: 行の代わり（名前の変更）
      empty: <EmptyState title="大分類がまだありません" />,
    },
    { id: "level-2", title: "中分類", items: [], placeholder: "大分類を選ぶと、その下の中分類を表示します。" }, // 上の段が未選択
    …
  ]}
  activeColumnId={narrowLevel ? `level-${narrowLevel}` : undefined} // 任意: 狭い置き場所で出す列（検索中に最初の段からたどらせる。#7065）
  backLabel={(index) => `${levels[index - 1]}に戻る`}          // 狭い置き場所の戻るボタン（index は表示中の列）
  onBack={(index) => clearSelectionFrom(index - 1)}
  growToViewport                                            // 画面の本文の最後に置くとき: md 以上は画面の下端まで（#7065）
/>
```

- 列の中の行の一覧は `INFORMATION_LIST_SCROLL_CLASS`（5 / 10 行）・行は `INFORMATION_LIST_ROW_CLASS`。`growToViewport` は md 以上の上限を画面の下端までの高さに替える（10 行が下限。項目が少なければ中身の高さ）。製品で高さを書かない。
- 選択が変わったとき、見えていた選択中の行が項目の増減で隠れたとき（絞り込みを解いたときなど）は、見える位置まで列の中をスクロールする。利用者がスクロールして離れているときは動かさない（行を押してから製品が `selectedId` に反映するまでの間のスクロールも含む。選択を URL に残すと反映が後の描画に遅れる。#7080）。
- 狭い置き場所（コンテナ 48rem 未満）は `placeholder` の無い一番右の列だけを出す（`data-active="true"`）。`activeColumnId` を渡すとその列を出す（案内の出ている列・知らない ID は使わず、既定に戻る）。列の行を選んだ・戻ったら、製品は `activeColumnId` を次に出す列へ進める。
- 単体テストは `packages/ui/tests/column-browser.test.tsx`（選択・案内・狭い置き場所の列・↑↓ / → / ←・戻る・選択中の行とスクロール）。実ブラウザは RAG `e2e/document-categories.spec.ts`（desktop 3 列 / 375px 1 列ずつ、URL の選択、検索、列の中のスクロール、ダーク）。

---

## 一覧の絞り込み: FilterSelect / FilterChipGroup / ListToolbar の条件のクリアとシート — **新規**（#1933）

一覧のツールバーの絞り込みの部品。規則（揃え・選択とチップの使い分け・条件のクリア・狭い画面・期間・作業状態）は UX 契約 page-archetypes.md「一覧の絞り込みの部品」、見た目の変更は README §7 の 103。

```tsx
import { FilterChipGroup, FilterSelect, isFilterActive, ListToolbar, SearchField } from "@production-ready/ui";

const activeFilterCount = [isFilterActive(kind, "all"), isFilterActive(status, "all")].filter(Boolean).length;

<ListToolbar
  testId="run-history-toolbar"
  search={<SearchField id="run-q" label={t("history.search")} value={q} onSearch={setQ} clearLabel={t("search.clear")} />}
  filters={
    <>
      {/* ボタンの中に「種類: すべて」。上のラベルは出さない。読み上げ名は「種類」 */}
      <FilterSelect id="run-kind" label={t("history.kind")} value={kind} options={kindOptions} onValueChange={setKind} />
      {/* 「すべて」を含めて 5 つまで。件数は任意 */}
      <FilterChipGroup
        label={t("history.statusFilter")}           // group の名前（画面には出さない）
        value={status}
        options={[{ value: "all", label: t("all"), count: total }, { value: "failed", label: t("failed"), count: failed }]}
        onValueChange={setStatus}
      />
    </>
  }
  activeFilterCount={activeFilterCount}            // 既定と違う絞り込みの数（検索語は数えない）
  searchActive={q !== ""}
  onClearFilters={resetView}                       // 検索語・絞り込みを既定に戻し、1 ページ目へ
  filtersLayout="wrap"                             // 絞り込みが 3 つ以上なら "sheet"（28rem 未満で「絞り込み（N）」→ シート）
  count={activeFilterCount || q ? { total, matched } : { total }}
  labels={listToolbarLabels()}                     // 製品の i18n（既定は日本語。DEFAULT_LIST_TOOLBAR_LABELS）
/>
```

### FilterSelect の props

| prop | 型 | 説明 |
|---|---|---|
| `id` / `label` / `value` / `options` / `onValueChange` | `SelectField` と同じ | `label` はボタンの中の「〈label〉: 」と読み上げ名 |
| `defaultValue` | `T` | 絞り込まない値（「すべて」）。既定は `options` の先頭の値。これ以外で `data-filter-active="true"` |
| `width` | `"xs" \| "sm" \| "md" \| "lg"` | 既定 `sm`。「ラベル: 値」の長さで選ぶ（`full` は無い） |
| `size` / `disabled` / `data-testid` / `className` | | `SelectField` と同じ |
| `searchable` / `searchLabels` | `boolean` / `Partial<SearchableSelectLabels>` | 選択肢がデータから来る絞り込み（プロファイル・業務 Agent など）を検索して選ぶ（#5266）。`SearchableSelectField` の `labelPlacement="inline"` で同じ「ラベル: 値」・強調・幅にする。`searchLabels` は製品の i18n の `searchableSelectLabels()`。選択肢の `disabled` と `data-testid` は使えない（ボタンは `id` で引く） |

- 数百件から選ぶ対象は `SearchableSelectField` に `labelPlacement="inline"` と `active={isFilterActive(value, "ALL")}` を渡す（「ナレッジベース: すべて」。選んだ名前は 1 行で切り、全文は `title`。`data-filter-select-label` / `data-filter-select-value` は `FilterSelect` と同じ。#1933 段 2）。

### FilterChipGroup の props

| prop | 型 | 説明 |
|---|---|---|
| `label` | `string` | `role="group"` の `aria-label`（例「状態で絞り込み」） |
| `value` / `onValueChange` | `T` / `(value: T) => void` | 1 つを選ぶ。選んでいるチップを押しても呼ばない |
| `options` | `{ value, label, count? }[]` | 5 つまで（`FILTER_CHIP_MAX_OPTIONS`）。`count` は桁区切りの等幅数字で、読み上げは説明（`aria-describedby`） |
| `size` | `ControlSize` | 既定 md（検索欄と同じ） |
| `disabled` / `data-testid` / `className` | | |

### DateRangeFilter（#7231）

期間の `FilterSelect` で「期間を指定」を選んだときだけ、その右に出す開始日と終了日（ネイティブの `type="date"`）。決まった日付を調べる一覧（監査ログ）だけで使う。

| prop | 型 | 説明 |
|---|---|---|
| `idPrefix` / `fromLabel` / `toLabel` | `string` | 欄の `id`（`<idPrefix>-from` / `-to`）と読み上げ名 |
| `from` / `to` | `YYYY-MM-DD` | 出したときの最初の値。空は端を限らない |
| `onChange` | `({ from?, to? }) => void` | 日付が決まったら呼ぶ（年を入力している途中では呼ばない）。前後の逆転は呼び出し側が確かめる |

### ListToolbar の追加の props（#1933）

| prop | 型 | 説明 |
|---|---|---|
| `activeFilterCount` | `number` | 既定と違う絞り込みの数。「絞り込み（N）」と「条件をクリア」を出す条件 |
| `searchActive` | `boolean` | 検索語がある（「条件をクリア」を出す条件） |
| `onClearFilters` | `() => void` | 渡すと、条件があるあいだ絞り込みの後ろに「条件をクリア」（`data-list-toolbar-clear`） |
| `filtersLayout` | `"wrap" \| "sheet"` | 既定 `wrap`。`sheet` はツールバーが 28rem（`LIST_TOOLBAR_NARROW_REM`）未満のとき、絞り込みを `SideSheet` に入れる（`data-list-toolbar-filters-layout="sheet"`、シートの `data-testid` は `${testId}-filters-sheet`） |
| `labels` | `Partial<ListToolbarLabels>` | `clearFilters` / `filtersButton(n)` / `filtersSheetTitle` / `filtersSheetClose` / `showResults(matched)` |

- 単体テストは `packages/ui/tests/list-filters.test.tsx`（inline のラベルと読み上げ名・絞り込み中の強調・`defaultValue`・上のラベルの目印・チップの `aria-pressed` と高さと件数の説明・条件のクリアの出し分けと位置・狭い置き場所のシートと「N 件を表示」・文言の上書き）。
- ツールバーの中の欄の幅の段は container（ツールバーの幅 28rem）で切り替わる（`ListToolbar` が `FieldWidthScopeProvider scope="container"` で包む）。container query で並べ方を決める自前の区画で同じことをするときは `<FieldWidthScopeProvider scope="container">` で包み、ネイティブの欄は `fieldControlClassName({ width, scope: useFieldWidthScope() })`。
- e2e は `findToolbarFieldWidthMismatch(page)`（縦に積んだツールバーで、検索欄と幅のそろわない欄）も使う。
- e2e は `findToolbarLabelViolations(page)`（ツールバーの中の見えるラベルの付いた欄と、読み上げの名前・placeholder の無い検索欄。#6298）を、3 製品の `test` の fixture（`platform/packages/ui/e2e/toolbar-label-fixture.ts`）がすべてのテストの終わりの画面で確かめる。
- e2e は `platform/packages/ui/e2e/layout-checks.ts` の `findToolbarMisalignment(page)`（ツールバーの同じ行の部品の高さと縦の中心のずれ。`expect(await findToolbarMisalignment(page)).toEqual([])`）。移行前の画面（上のラベルの欄・`ToggleChip`）では、ずれた行が返る。
- 製品の置き換え（#1933 の段 2〜4）: `SelectField`（上のラベル）→ `FilterSelect`、`role="group"` の `ToggleChip` の並び（Agent の局所の `FilterChipGroup` を含む）→ 共通の `FilterChipGroup`、空の状態だけにあった条件のクリア → `onClearFilters`、`summary` の件数 → `count`。3 製品に適用済みで、`adherence.oxlintrc.json` の lint が `ListToolbar` の `filters` の中の `SelectField`・`ToggleChip`・`labelPlacement="inline"` の無い `SearchableSelectField` を検出する。
