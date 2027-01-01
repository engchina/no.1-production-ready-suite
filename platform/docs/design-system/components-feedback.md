---
title: "共有 UI の部品の参照: 通知・エラー・読み込み中"
version: 1.3.0
status: approved
owner: platform
created: 2026-12-07
updated: 2027-01-01
---

# 共有 UI の部品の参照: 通知・エラー・読み込み中

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## Toaster / toast / Banner — 変更（#351 / #411 / #1728）

一時通知（`<Toaster/>` + `toast`）の表示時間と一時停止、Banner の閉じるボタンを UX 契約 messaging §3.1 にそろえました。製品で表示時間を補ったり、`toast.error` のラッパーを作ったりしないでください。

| 決めたこと | 理由 |
|---|---|
| 既定の表示時間は success / info / warning が 4 秒、danger（`toast.error`）が 8 秒。ホバー・フォーカス中は止まる。`duration` を渡せば上書きできる | messaging §3.1。#351 で danger を閉じるまで残したが、画面を移っても古いエラーが残り続けたため 8 秒に戻した（#2470）。対処が続く失敗は固定の面に出す |
| `action` 付きの通知もトーンの既定時間で消える（#5046） | 操作ボタンだけで通知を永久表示にしない。操作中は hover / focus の一時停止を使う |
| いずれかの通知にポインタが乗っている間、または通知の中にフォーカスがある間は、**すべての**通知の自動消滅を止め、離れたら残り時間から再開する | 読んでいる・押そうとしている途中で消さない（WCAG 2.2.1 の考え方、Radix / Sonner の通例）。通知ごとに止めると、下の通知が消えて読んでいる通知の位置がずれる |
| 残り時間は store（`useToastStore`）が持つ。`pause()` / `resume()` と `paused` を公開する | 表示の部品を作り直しても残り時間が失われない。単体テストでタイマーを検証できる |
| ホバー・フォーカス中の通知が閉じられて DOM から外れたときは、その通知の一時停止を解除する | 外れた要素からは `pointerleave` / `blur` が届かず、止まったままになるのを防ぐ |
| Banner の閉じる × は Toast と同じ共有 `Button`（`ghost`・`iconOnly`・`touchTarget`・`X` 16px）。色はトーンの文字色（`text-current`）、ホバーは `fg` の薄い重ね | 手書きのボタンをやめ、フォーカスリング・当たり判定（44px）・強制カラーの輪郭を共有部品にそろえる |
| Banner の `progress` は `action` の直下（同じ Banner の中）に出す、その操作で始めた処理の進行（`ProcessingIndicator` など。#2031） | 案内の中のボタン（「DB 構造を再取得」など）で始めた処理の経過時間を、押したボタンから離れたページの先頭・末尾に出さない（messaging §10.1「起点の直下」）。ボタンは送信の間だけ `loading`、durable job の間は `disabled` にし、スピナーは進行の表示が 1 つだけ出す（§3.7） |

```tsx
// 製品のアプリの最上位で一度だけ
<Toaster dismissLabel={t("common.close")} regionLabel={t("common.notifications")} />

toast.success(t("profiles.message.saved"));                       // 4 秒
toast.error(error instanceof ApiError ? error.message : t("…"));  // 8 秒で消える
toast.success(t("…deleted"), { action: { label: t("common.undo"), onClick: undo } }); // 自動では消えない
```

### 置き場所（#1728。#411 を置き換え）

`<Toaster/>` は画面幅ごとに決まった 1 か所に通知を出し、ページの内容では動かしません。製品・画面で位置を変えないでください（`placement` プロップは無い）。規則の正本は UX 契約 messaging §3.1、見た目の決定は README §4「Toaster」。

| 決めたこと | 理由 |
|---|---|
| md 以上は画面の右下（右端から 1rem、下端から `--toast-offset-bottom` = 8rem）。新しい通知は下に足し、古い通知が上へ押し上げられる。幅は内容に合わせて `--toast-width-min` 22rem〜`--toast-width-max` 32rem（#899） | 位置を 1 か所に固定する（Sonner・Fluent 2 の既定と同じ）。以前は `PageHeader` の操作の位置で見出しの中ほどか右端かが変わった。8rem は下端に固定された主操作の上（md 以上のページの末尾の操作は、通知の表示中だけ `PageBody` が空ける通知の領域の高さの上に来る。#5354・#5388）。下端に固定されたチャットの入力欄（3.5 行で下端から約 10rem）がある画面は、`ChatLayout` が測った入力欄の上端から 1rem 上（`--toast-clear-bottom`。#2103） |
| md 未満は上端の全幅。上端のバーに重ねて上端から 0.5rem、左はメニューのボタンの後ろ（`calc(1rem + var(--control-height-touch))`） | 375px の下端には全幅の末尾の操作・チャットの入力欄・ソフトウェアキーボードが来る。上端のバーにはメニューのボタンのほかに操作が無い |
| 位置は画面幅（`useNavDrawerMode`）だけで決め、`PageHeader` の位置・スクロールは読まない（`resolveToastPlacement({ narrow })`） | 画面ごとの位置の計算をやめる（#1728） |
| 通知の領域に `data-toast-placement`（`bottom-right` / `top-bar`） | E2E と目視で、どの規則で置いたかを確かめられる |
| 下端の通知は下から、上端の通知は上から現れる（`toast-in` の向きは領域の `--toast-enter-y`） | 置き場所の側から現れる |
| 下端からの距離は共通の定数 `--toast-offset-bottom` だけで決め、画面ごとの余白・位置の上書きをしない | 主操作と重なる画面が出たら、定数か画面の作りを直す（製品で通知の位置を変えない） |
| md 以上で通知が出ている間、スクロールしきったときに通知の範囲に入る操作があるときだけ、`PageBody` がページの末尾（下の余白）をその操作が通知の上端 + 1rem より上に出る高さまで広げる（`<Toaster/>` の `useToastBottomReserve` が通知の領域と操作の位置を測って `--toast-reserve-bottom` に書く。覆う操作が無いとき・通知が無いときは 1.5rem。フォーカスのための枠は操作に数えず、表の中で隠れている行の操作は表の枠の下端で測る。#6108・#7459）。md 未満と、下端に固定された入力欄（`ChatLayout`。埋め込みを除く）を持つ本文は 1.5rem のまま（#5354・#5388） | スクロールしきったとき、通知（積んだ通知を含む）の範囲の下に内容（表の最後の行の行メニュー・末尾のボタン）が来ない。通知が無い画面の末尾に空白を残さない（#5354 の常時の 14rem をやめた）。ページは自動でスクロールしない。表の行メニュー（`RowActionMenu`）も通知で覆ってはならない主操作。余白は `PageBody` だけが持ち、画面ごとに足さない。`DataTable` の `growToViewport`・`ListDetailLayout` は通常の 1.5rem で測る |

E2E は 3 製品の同じ内容の helper（RAG `e2e/_toast-placement.ts`・Agent `e2e/fixtures/toast-placement.ts`・NL2SQL `tests/e2e/_helpers/toast.ts`）で確かめます。`expectToastPlacement` は規則どおりの位置（desktop は右下、375px は上端のバー）を、`expectMainActionsClearOfToast` は通知が無いときにページの末尾に通知の分の余白が無い（`PageBody` の下の余白が 1.5rem 以下。`expectNoToastReserveWithoutToast`）ことと、通知の領域に最も広く高い通知 1 件（幅 32rem・高さ 6rem）の大きさの箱を出してから、その範囲が主操作（`PageHeader` の操作・`FormActionBar`・`ObjectActionBar`・チャットの入力欄と送信・ページの末尾の操作・スクロールしきった後に画面の下半分にある表の行メニュー（`RowActionMenu` の起動のボタンの `data-row-action-menu`。#5354））と重ならないことを確かめます（3 製品の `a11y.nightly.spec.ts` がサイドナビの全項目で実行）。通知を閉じてから押す回避（`dismissToasts`）は要りません。

メッセージの部品（`Toast`・`Banner`・`FormStatus`・`ProcessingIndicator`・`BlockedPageNotice` の面と `MessageText`）は、共有の CSS の `.pr-message-text`（`word-break: auto-phrase`・`overflow-wrap: anywhere`・`text-wrap: pretty`）で日本語を文節で折り返します（#899。README §4「メッセージの本文の折り返し」）。製品でメッセージに `word-break` などを書かないでください。語の途中で折り返さないことは NL2SQL の `tests/e2e/message-wrapping.spec.ts`（文字ごとの描画位置から折り返しの位置を求め、`Intl.Segmenter` の語の境界と比べる）で確かめます。

### toast の API

```ts
export interface ToastOptions {
  description?: string;
  action?: { label: string; onClick: () => void };
  /** 自動消滅までの ms。0 で自動消滅しない。未指定はトーンの既定（danger は 8000、他は 4000。action の有無は問わない）。 */
  duration?: number;
}

export declare const toast: {
  success(message: string, options?: ToastOptions): string;
  info(message: string, options?: ToastOptions): string;
  warning(message: string, options?: ToastOptions): string;
  error(message: string, options?: ToastOptions): string; // danger
  dismiss(id: string): void;
};

// useToastStore.getState(): { toasts, paused, push, dismiss, clear, pause, resume }
```

---

## CombinedBanner — **新規**（#5183）

1 つの区画（カード・フォーム・1 つの回答）の案内を **1 つの枠**にまとめる Banner。UX 契約 messaging.md §3.4.3 の実装。同じ区画に `Banner` を積まず、事柄を `items` に渡す。

```tsx
<CombinedBanner
  testId="system-tables-notice"
  items={[
    failed && { id: "failure", severity: "danger", title: t("…previousFailure"), children: <p>{t("…detail")}</p> },
    destructive.length > 0 && {
      id: "schema",
      severity: "warning",
      title: t("…destructive.title"),        // 見出しの StatusBadge の文字を繰り返さない
      children: <>{plan}{details}{confirmHint}</>,
      testId: "system-tables-destructive-migrations",
    },
    !canManage && { id: "read-only", severity: "info", children: t("…readOnly") },
  ]}
/>
```

```ts
interface CombinedBannerItem {
  id: string;                 // 枠の中で一意
  severity: FeedbackTone;     // 枠の色・アイコン・role は最も重い項目のもの
  title?: string;             // 何が起きているか（最も重い項目の見出しが枠の先頭）
  children?: ReactNode;       // 原因と対処（1 回だけ）
  action?: ReactNode;         // この項目の操作（導線・再試行）
  progress?: ReactNode;       // action で始めた処理の進行（Banner の progress と同じ）
  testId?: string;
  elementId?: string;         // 項目の要素の DOM の id（aria-describedby の先）
}

interface CombinedBannerProps {
  items: ReadonlyArray<CombinedBannerItem | null | false | undefined>; // 偽の値は出さない
  className?: string;
  testId?: string;
}

// 出す項目を重い順に並べる（空の項目を捨てる）。枠を描くかの判定に使える。
declare function combinedBannerItems(items: CombinedBannerProps["items"]): CombinedBannerItem[];
```

| 決めたこと | 理由 |
|---|---|
| 色・アイコン・role は最も重い項目（danger > warning > info > success）。role は外側の枠の 1 か所だけ | 色だけでなくアイコンと読み上げも 1 つにそろえ、項目ごとに読み上げを重ねない（messaging §2） |
| 項目は重い順、同じ重さは渡した順。最も重い項目の見出しが枠の先頭 | 最も重大で対処できる事柄を上に（messaging §9 P3） |
| 項目が 1 つなら `Banner` と同じ形。2 つ以上なら `<ul>` の項目を、枠の色の区切り線（`divide-<tone>-border`）で並べる。項目ごとに見出し・本文・操作・進行 | 1 つの枠のまま、事柄の切れ目と数が見え、読み上げでも項目の数が分かる |
| 見出しも本文も無い項目と偽の値は出さず、出す項目が無ければ何も描かない | 空の面を描かない（messaging §9 P4）。`cond && { … }` で渡せる |
| 項目に role を持つ部品（`Banner`・`ProcessFailureNotice`・`PreconditionBanner`・`DatabaseUnavailableNotice` の banner）を入れない。共有の案内は項目の形で入れる: 処理の失敗のカードは `processFailureBannerItem`、操作の前提の案内は `preconditionBannerItem`（#5226）、DB の縮退の案内は `useDatabaseUnavailableBannerItem`（`@production-ready/system-settings`） | 枠の中に live region を重ねない。項目の形は単独の部品と同じ関数が内容を作るので、製品で部品を書き直さない |
| `elementId` は項目の要素（1 つなら `div`、2 つ以上なら `li`）の DOM の `id` | 押せなくした操作の `aria-describedby` を、枠の中の前提の項目に結ぶ |

- 単体テストは `packages/ui/tests/combined-banner.test.tsx`。
- 使う画面: 3 製品のシステムテーブルのカード（`SystemTablesCard`。状態・削除の migration・参照先のない行・前回 / 今回の失敗・再起動・閲覧専用・製品の案内（Agent の保存先））、Agent の Run の詳細の概要（失敗・通知の途切れ・待ち・結果の不明な書き込み）、NL2SQL の品質評価（LLM Judge の案内と Select AI Credential の前提）、チャットの 1 つの回答（失敗・保存の失敗・回答の案内・安全チェックの注意）など。

---

## BlockedPageNotice — **新規**（#325）

ページ全体が使えない（ブロック状態）ときに、業務画面の代わりに主領域の中央へ出す案内カードです。RAG と NL2SQL の DB ゲートが別々に手書きしていた見た目を `packages/ui` にまとめました（3製品の DB ゲートは `@production-ready/system-settings` の `DatabaseGate` がこれを使います）。製品で全画面の案内カードを再実装しないでください。

| 決めたこと | 理由 |
|---|---|
| カードは `section` + `aria-labelledby`（見出しの `h1` の id）。見出しの id は呼び出し側が固定値で渡す | 支援技術がカードを見出しの名前で読み上げる。E2E が `aria-labelledby` でカードを引く |
| 見出しの上に 24px のアイコンを丸（トーンの `*-subtle` の面 + `*-fg` の色）で出し、`aria-hidden` にする。既定のトーンは `warning` | 色だけで意味を伝えない（状況は見出しと本文で書く）。エラー画面（danger）にせず、落ち着いた案内にする |
| 本文 → 補足（診断コードなど）→ 操作 → 区切り線の下の補足の順。渡したものだけを描く | 原因 + 次の行動を上に置く（UX 契約 messaging §0 / §9）。空の面を描かない |
| 操作の行は中央ぞろえで折り返す。主操作（設定を開くリンク等）を先頭に置く | 375px でも横にはみ出さない。Tab 順が見た目の順と同じ |
| 文言はすべて翻訳済みの文字列で渡す | `packages/ui` は i18n を持たない |

```tsx
<BlockedPageNotice
  title="データベースに接続できません"
  titleId="database-unavailable-title"
  icon={Unplug}
  message="データベースが停止しているか、ネットワーク経由で到達できません。データベース設定で起動状態と接続情報を確認してから、再試行してください。"
  details={<p role="status">診断コード: wallet_not_found</p>}
  actions={
    <>
      <ButtonLink to="/settings/database#adb-management" linkComponent={Link} variant="primary" icon={Settings} trailingIcon={ArrowRight}>データベース設定を開く</ButtonLink>
      <Button variant="secondary" icon={RefreshCw} onClick={retry}>再試行</Button>
    </>
  }
  footer="設定のページ（OCI 認証・モデル・データベースなど）は引き続き使えます。"
/>
```

### BlockedPageNotice の props

```ts
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export interface BlockedPageNoticeProps {
  title: string;
  titleId: string;
  icon: LucideIcon;
  /** 既定は "warning"。 */
  tone?: "success" | "info" | "warning" | "danger";
  message?: ReactNode;
  details?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  testId?: string;
  className?: string;
}

/** @dsComponent */
export declare function BlockedPageNotice(props: BlockedPageNoticeProps): JSX.Element;
```

---

## 読み込み中と一覧の表示密度 — **新規**（#265）

3 製品の一覧・読み込み中の表示を NL2SQL の基準にそろえるための定数と形のある Skeleton です。値は製品で書かず、ここから import します。

```ts
// packages/ui/src/lib/list-density.ts（NL2SQL の src/lib/list-density.ts から移した。値は同じ）
INFORMATION_TABLE_VISIBLE_ROWS       // { base: 5, md: 10 } — DataTable の visibleRows
INFORMATION_TABLE_FIXED_VISIBLE_ROWS // 5 — 幅によらず 5 行の一覧
INFORMATION_TABLE_ROW_CLASS          // "h-[var(--table-row-height)]"（40px。#6150）— DataTable の rowProps の className（行の最小高さ）
INFORMATION_LIST_ROW_CLASS           // "min-h-[3.5rem]" — 表ではない行リストの行
INFORMATION_LIST_SCROLL_CLASS        // "max-h-[17.5rem] overflow-auto md:max-h-[min(35rem,70dvh)]" — 表ではない行リストの 5 / 10 行
INFORMATION_CARD_LIST_SCROLL_CLASS   // 長い本文の一覧（md 未満26.25rem・md 以上42rem）
INFORMATION_COMPACT_LIST_FIVE_ROW_SCROLL_CLASS // "h-56 max-h-56 overflow-auto"
INFORMATION_TABLE_FOCUS_CLASS        // Tab で到達できるスクロール領域のフォーカスの表示（outline）
```

一覧の高さは内容に合わせて使い分けます。短い行は `INFORMATION_LIST_SCROLL_CLASS`（md 未満 17.5rem・md 以上 35rem。低い画面では画面の高さの 70% で止める）、原本プレビュー・本文テキスト・章節ナビゲーション・構造化要素・Chunk の閲覧領域は `INFORMATION_CARD_LIST_SCROLL_CLASS`（md 未満26.25rem・md 以上42rem）を使用します。後者は共有 CSS `information-card-list-scroll` に高さを集約し、通常の一覧より高い上限とし、画面の高さでは縮めず、短い内容の高さは固定しません。親のペインに収まらない内容は親のスクロールで閲覧します。カードごとには縦の上限を重ねず、一覧全体を 1 つのスクロール領域にします。領域に `tabIndex={0}`・内容を表す `aria-label` と `INFORMATION_TABLE_FOCUS_CLASS` を付け、キーボードでも末尾まで読めるようにします。

```tsx
/** 見た目は 1 つ: 地は --color-surface-hover、prefers-reduced-motion では点滅しない。 */
export const SKELETON_CLASS = "animate-pulse rounded-md bg-surface-hover motion-reduce:animate-none";
export function Skeleton({ className, testId }: { className?: string; testId?: string });

/** 表の形。DataTable と同じ形（外枠と角丸を持つ白い箱。#6241）・表頭（`--button-height-sm`）・行（`--table-row-height`）に列ごとの棒（#6150）。
 *  rows の既定は { base: 5, md: 10 }。md 以上だけの行は CSS（hidden md:flex）で出し分け、最初の描画で高さが決まる。 */
export function TableSkeleton({ rows, columns = 4, className, testId }: TableSkeletonProps);

/** 表ではない行リスト（カードの行・履歴）の形。角丸の塊を gap-action で並べる。 */
export function ListSkeleton({ rows, rowClassName = "h-[3.5rem]", className, testId }: ListSkeletonProps);

/** 設定カード・エディタの形。見出し → ラベル + 入力欄（--button-height-md）× fields → 右寄せの操作行。 */
export function FormSkeleton({ fields = 4, title = true, actions = true, className, testId }: FormSkeletonProps);

/** 1 つの欄の形（ラベル + 入力欄 + 案内。#4654）。欄の候補を読み込んでいる間、無効の空の欄の代わりに置く。 */
export function FieldSkeleton({ width = "full", size = "md", rows, fieldLabel, helperText, helperLines, label, className, testId }: FieldSkeletonProps);

/** チャットの会話の形（#1153）。右寄せの質問の吹き出し（h-12・最大 85%）と左の回答の塊（h-32）を turns 組。
 *  チャットの会話の欄で、前提の読み込み中に空の状態の代わりに出す（UX 契約 messaging.md §11.7）。 */
export function ChatSkeleton({ turns = 2, className, testId }: ChatSkeletonProps);
```

- 形のある Skeleton は `aria-hidden` です。**読み込み中の文言と経過時間は `TimedLoadingState` が出す**ので、必ずその子に置きます（UX 契約 messaging.md §3.6 / §3.7）。
- `FieldSkeleton` には読み込み後の欄と同じ `width`・`size` を渡します（複数行の入力欄は `rows`）。外枠と欄の幅は `SelectField` などと同じ規則（`labeledFieldWidthClasses`・`useFieldWidthScope`）で決まり、読み込み後との高さの差は 1px 以内です。経過時間は足しません（`TimedLoadingState` の子か、領域の表示が別にある欄に置きます）。
  - ラベルの文が決まっていれば `fieldLabel` に渡します。省略すると 1 行の棒、`false` はラベルを見せないツールバーの欄です。
  - 案内の文が決まっていれば `helperText`、読み込むまで決まらなければ `helperLines`（1〜3）で行数を渡します。
  - 領域の表示が別に無い単独の欄は `label`（「〜を読み込んでいます」）を渡し、読み上げ名を持たせます（`role="group"`・`aria-busy`）。無ければ `aria-hidden` です。
  - チャットのツールバーの選択欄は `fieldLabel={false}` と `size="sm"` にし、`label` は渡しません（文言は会話の領域の `TimedLoadingState` が読みます）。
  - 選択肢を並べる `Fieldset` の読み込み中は `FieldSkeleton` ではなく、実際の `Fieldset`（legend・helper はそのまま）の中で選択肢を `invisible` にして `SKELETON_CLASS` で覆います（読み込み後と同じ寸法になる。見本は `MyApiKeysPanel`）。
- `DataTable` の `loading` の行・`LoadingState` の棒も同じ `SKELETON_CLASS` を使います。`DataTable` の `loading` は、`loadingRows` を省略すると `visibleRows` の行数（無ければ 3 行）の Skeleton で高さを予約します。
- 同じ取得の経過時間は 1 か所だけに出します。2 つの領域が同じ取得を待つときは、片方は形だけ（`TableSkeleton` を `TimedLoadingState` で包まない）にします。
- 内容を出したまま一部を読み直す短い表示（引用の前後の読み込みなど）と、読み込み後に何も出ない場所の読み込みは、`TimedLoadingState` に子を渡さず 1 行だけにします（#5415・#7341）。読み込み中の表示は本文の出る場所（本文の領域の中）に置き、領域の外に別の枠を重ねません（#5435）。
- **面は灰色の枠で 1 つ**です（#4649）。`TimedLoadingState` は常に灰色の枠（`PROCESSING_FRAME_CLASS` = `rounded-md border border-border bg-surface-sunken`）で全幅を使い、枠を外す指定を持ちません。単独の `ProcessingIndicator`（操作の進行・再読み込みの行を含む）も既定で同じ枠（`surface="framed"`）を持ち、すでに灰色の枠を持つ部品の中に入れるときだけ `surface="plain"` にします。処理の名前と経過時間は 1 行に並べます（#7341）。置かれた領域が狭いとき（`@container/processing`。狭い列・375px）は「経過時間」の文字を省いて時計の印と時間だけにし（読み上げ名には残します）、長い名前は折り返します。取り消しのボタンなどで名前の幅が 10rem を下回るときだけ、右の列を下へ回します。時間がかかっていることの案内は出しません（[D-7341](../../../docs/decisions/D-7341-no-slow-notice.md)）。`LoadingState`・`ListPicker`・`ChatHistoryList`・`LoadMoreFooter` の再読み込みの行も同じ面です。e2e は `platform/packages/ui/e2e/loading-checks.ts` の `findLoadingStandardViolations` で確かめます。
- **位置と幅は全画面で 1 つ**です（#2510）。影響を受ける領域の先頭に、領域と同じ幅の行で出し、その下を内容の形の Skeleton で覆います。画面の中央に浮かせる・内容の幅のカードにする・ページの上に重ねる・見出しの文言を差し替える・右寄せのバッジにする、はしません。
  - ページ全体が使えない初期処理（認証の確認・DB の状態の確認・画面のコードの読み込み）は `PageLoadingState`（全幅の `PageBody` の先頭の行 + 本文の形の Skeleton。画面と同じく常に全幅で、`wide` は渡さない。#3311。`AppShell` の外では `<main className="min-h-screen bg-canvas">` で包む）。
  - 汎用の行の形は `LoadingState`（`label` 必須。行 + 棒の Skeleton）。検索つきの選択欄の取得中は、一覧の先頭に同じ形の行を出します（部品が持つ）。
  - スクロールする表示領域（`PreviewViewer` のページ）は、高さ 0 の `sticky` の中に全幅の行を置き、スクロールしても先頭に残し、内容の位置と高さを動かしません。
- **前の内容を出したままの取り直しは Skeleton で覆いません。** 最初の読み込みと同じ領域の先頭に `ProcessingIndicator` を 1 つ出し、`revealDelayMs={REFRESH_REVEAL_DELAY_MS}`（300ms）を渡して、早く終わる取り直しでは何も出しません（点滅させない）。前の結果の案内の枠・空の状態と入れ替えて出すときだけは待たせません（messaging.md §3.4.3。#7059）。条件（検索語・絞り込み・ページ）を変えて前の条件の内容を出している間（`isPlaceholderData`）だけ、内容を `staleContentClass(true)` で薄くし（300ms の後に薄くなり、届いたらすぐ戻る）、`aria-busy` を付けます。条件の変わらない取り直し（定期・invalidate・再試行）は薄くしません。`ListPicker` は `refreshing`（先頭の表示）と `stale`（薄くする）を分けて受けます。

標準の組み合わせ:

```tsx
{query.isPending ? (
  <TimedLoadingState label={t("xxx.loading")} operationKey="xxx-load" testId="xxx-loading">
    <TableSkeleton columns={5} />
  </TimedLoadingState>
) : (
  <div className="grid gap-action">
    <DataTable
      rows={pageItems}
      rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
      stickyHeader
      visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
      scrollAriaLabel={t("xxx.scrollLabel")}
      …
    />
    <Pagination page={page} totalPages={totalPages} range={range} onPageChange={setPage} />
  </div>
)}
```

`PagedDataTable` の `viewport="bounded"` は、長いセルで 1 行が高くなる表を共通のカード一覧の上限（md 未満 17.5rem、md 以上 35rem）で止めます。表頭固定・ページ送り・縦横スクロールは維持します。既定の `list` は実測の 5 / 10 行、`page` は親でスクロールする全高の表です。

クライアント側で全件を持つ一覧は、上の組み合わせを 1 つにした `PagedDataTable` を使います（#265。RAG・Agent が使う）。

```tsx
// packages/ui/src/components/data/pagination.tsx（`PagedDataTable` と `Pagination` の `labels` が受け取る）
export interface PaginationLabels {
  summary: (range: PaginationRange) => string;               // 「1 - 10 / 42 件」
  pageIndicator?: (page: number, totalPages: number) => string; // 「1 / 5 ページ」
  prev: string;
  next: string;
  ariaLabel?: string;
}

<PagedDataTable
  rows={rows}                 // 全件。表示する 100 件（既定）はこの部品が切り出す
  columns={columns}
  getRowKey={(row) => row.id}
  scrollAriaLabel={t("xxx.scrollLabel")}
  resetKey={query}            // 任意。検索語・絞り込みが変わったときだけ 1 ページ目へ戻す
  page={page} onPageChange={setPage} // 任意。ページ番号を作業状態に残すとき
/>
```

- `stickyHeader`・`visibleRows`（`INFORMATION_TABLE_VISIBLE_ROWS`）・行の最小高さ（`INFORMATION_TABLE_ROW_CLASS`。`rowProps` の className と合わせる）はこの部品が付けます。
- `resetKey` を省くと、再取得で行が変わってもページを戻しません（Agent の Run・承認の 5 秒ごとの再取得など）。行が減って範囲外になったら表示だけ末尾のページに寄せます。
- 文言は共通の既定（`DEFAULT_PAGINATION_LABELS`）を使い、製品は写しを持ちません（#7513。`ResultTable` だけは行の呼び方が違うので部品の中で渡す）。
- サーバー側のページング（offset / limit / total）は `ServerPagedDataTable`（#7513。`page`＝`{ items, total, limit, offset }`、`onPageChange`、`onPageSizeChange`、取り直し中は `stale`）。表でない一覧と一覧 + 詳細の列だけ `OffsetPagination` を直接置きます。今のページが 0 件で返ったら（削除・期間の変更・保存していたページが無くなった）最後のページへ寄せて `onPageChange(page, offset)` を呼ぶので、画面で書き写しません（Agent のフィードバック・評価のジョブ・監査、RAG の文書・ナレッジベース・検索・回答プロファイル・チャットの会話一覧、NL2SQL の実行履歴・アプリのフィードバック・質問の学習の候補・品質評価・チャットの会話一覧。#1891）。

```tsx
const [offset, setOffset] = useWorkspaceState(…);       // ページは作業状態に残す（offset でも page でもよい）
<ServerPagedDataTable page={page} onPageChange={(_page, nextOffset) => setOffset(nextOffset)} onPageSizeChange={…}
  columns={columns} getRowKey={(row) => row.id} paginationAriaLabel={…} paginationTestId={…} />
```

- カーソル（`next_cursor`）を返す API を「前へ / 次へ」で送る一覧は、`useCursorPages`（前へ戻るカーソルの履歴。`resetKey` で先頭へ）と `CursorPagination`（`cursorPagination` で `page` / `totalPages` / `range` を作る）を使います（#1266）。総数を返せる一覧は offset 型にし、ページ番号を入れて移れるようにします（#1891。NL2SQL の実行履歴・フィードバック・学習の候補・品質評価はカーソル型から移した）。

```tsx
const pages = useCursorPages({ resetKey: filters });     // pages.cursor を API に送る（最初のページは null）
<CursorPagination depth={pages.depth} total={data.total ?? 0} count={data.items.length} nextCursor={data.next_cursor}
  onPrevious={pages.prev} onNext={pages.next} ariaLabel={…} testId={…} />
```

- 1 ページの件数を選べる一覧は `PageSizeSelect`（`value` / `onValueChange` / `options`（既定 `PAGE_SIZE_OPTIONS` = 10 / 50 / 100）/ `labels`（既定「1 ページの件数」「{n} 件」）。幅は `sm`、`ResultTable` は `xs`）。件数の範囲の文言は `paginationRange(page, pageSize, count, total)`、「さらに読み込む」の失敗の文言は `loadMoreErrorMessage(error, { timeoutMessage, fallback })`。
- 表ではない行リスト（カードの行・選択と連動する一覧）は `INFORMATION_LIST_SCROLL_CLASS` で 5 / 10 行の高さにし、中をスクロールします。行が表より高くても手書きの `max-h-[…]` にしません（NL2SQL の実行履歴、RAG の chunk・抽出セグメント、#403）。
- 基準から外す一覧（選択と連動する一覧・カーソル型の「さらに読み込む」・分析の一覧の件数の切り替え）と理由は、UX 契約 `page-archetypes.md` の「一覧の型と、基準から外す例外」にあります。

---

## DataLoadFailureState / StaleDataNotice / dataLoadView（#4217）

データ領域の読み取りの失敗（振る舞いの正本は [messaging.md §3.6.1](../ux-contracts/messaging.md)）。

```tsx
const load = dataLoadView(query, { isEmpty: page?.total === 0 });
// load.phase: "loading" | "failed" | "stale" | "ready"。load.blockCreate は「新規作成」の disabled に渡す。
{load.phase === "stale" ? <StaleDataNotice error={query.error} updatedAt={formatted} labels={labels} onRetry={retry} retrying={query.isFetching} /> : null}
{load.phase === "failed" ? <DataLoadFailureState error={query.error} fallback={t("…loadError")} labels={labels} onRetry={retry} databaseAction={canManage ? <DatabaseSettingsLink routes={routes} /> : undefined} /> : …}
```

- 原因は `dataLoadFailureKind(error)`（製品の `ApiError` の `errorCode` を読む）。文言（`DataLoadFailureLabels`）は製品の i18n を渡す。
- `databaseAction` は接続の失敗のときだけ再試行の前に出る。開ける利用者のときだけ渡す。データベース設定へのリンクは `@production-ready/system-settings` の `DatabaseSettingsLink`。
- `QueryClient` の既定に `retryDataLoad` / `dataLoadRetryDelay` を渡す。
- `ErrorState` の `focusRetry`（再試行へフォーカス）と `action`（再試行の前の導線）はこの部品が使う。
- 選択欄の候補・欄の値など、画面の一部の欄を支える読み取りの失敗は `layout="field"`（#4222・#4817）。欄の直下の 1 行で出す: danger のアイコンと `fallback`（**欄ごとの文**。何を読めなかったか）・「詳細」（button + region。畳んで出す）・`databaseAction`（条件は `region` と同じ）・再試行。原因の文（backend の文・`labels.timeout`・`labels.unavailable`）と技術的な情報は「詳細」の中。danger の面・枠で囲まず、フォーカスは動かさない。`region`（既定）の見出しと形は変えない。

```tsx
// 欄の直下（FormGrid の中では col-span-full の箱に入れる）。fallback は欄ごとの i18n の文（common.* は lint が止める）。
{query.isError && query.data === undefined ? (
  <DataLoadFailureState error={query.error} fallback={t("…candidatesLoadError")} labels={labels} onRetry={() => void query.refetch()} databaseAction={…} layout="field" testId="…-load-failed" />
) : null}
```

- 製品は `components/DataLoadStates.tsx` の `DataLoadFailure`（文言と `databaseAction` を束ねたラッパー。RAG・Agent・NL2SQL）から使う。製品で `Banner`・警告の文・`helper` / `error` の文・手書きの枠で欄の読み取りの失敗を出さない。共有の部品に欄を持つとき（`MyApiKeysPanel` の `agentScopeFailure` など）は、製品がこの表示を渡す口を付ける。
- 単体テストは `packages/ui/tests/data-load.test.tsx`、実ブラウザの検査は `packages/ui/e2e/field-load-failure.ts`（`findFieldLoadFailureViolations`）。

---

## ApiErrorBanner / ApiErrorState / presentApiError — **新規**（#900 / #906）

API の失敗を、**利用者向けの要約（何が起きたか）・次の操作・「詳細」（技術的な情報）**に分けて出す部品と関数（UX 契約 messaging.md §10.3.1）。NL2SQL の #900 の仕組みを platform に移し、3 製品で使う。

```tsx
// 処理・操作の失敗の面（Banner）。要約・次の操作・開いた「詳細」（要求・待ち時間の上限・エラー種別・元の文・HTTP ステータス・request ID）
<ApiErrorBanner error={mutation.error} fallback={t("…failed")} testId="…-error" />

// 領域の取得の失敗（ErrorState + 閉じた「詳細」。再試行付き。左揃えの帯）
<ApiErrorState error={query.error} fallback={t("…loadError")} onRetry={() => void query.refetch()} retrying={query.isFetching} retryLabel={t("common.retry")} testId="…-error" />

// 画面全体の失敗（AppShell の外で、画面にその失敗しか無いとき。中央寄せの大きい形）
<ApiErrorState error={auth.error} fallback={t("…sessionCheckError")} onRetry={retry} layout="page" />

// 1 つの文しか出せない所（Toast・FormStatus・SaveErrorBanner）
toast.error(apiErrorMessage(error, t("…failed")));
```

| 関数・型 | 役割 |
|---|---|
| `ApiTransportError` / `toApiTransportError(cause, request)` | fetch・本文の読み取りが投げた timeout（`TimeoutError`）・通信断（`TypeError`）を、日本語の要約 + 次の操作の例外にする。英語の元の文は `causeMessage`。`AbortError` は `null`（変換しない） |
| `transportErrorOf(error)` | `ApiTransportError` か、製品の `ApiError` が `cause` に包んだものを取り出す（RAG） |
| `ApiErrorPresentable` / `httpApiErrorPresentation` | 製品の `ApiError` が `toApiErrorPresentation()` を実装し、backend の文を要約に、HTTP ステータス・エラーコード・request ID を詳細に分ける |
| `presentApiError(error, fallback)` | 要約・次の操作・詳細を返す。組み込みの例外（英語の文）は既定の文にし、元の文は詳細へ |
| `apiErrorMessage(error, fallback)` | 1 つの文。timeout・通信断は要約 + 次の操作、組み込みの例外は既定の文、それ以外は `message` のまま |

- 既定の文言（`DEFAULT_API_TRANSPORT_MESSAGES` / `DEFAULT_API_ERROR_DETAIL_LABELS`）は日本語。`ApiErrorDetailList` は「詳細」の折りたたみ（`Disclosure`）だけを出す（`defaultOpen` の既定は開く。処理・操作の失敗の面が使う）。`ErrorState` は `details` で同じ折りたたみを回復操作の後に置ける。
- **「詳細」の既定**（messaging.md §10.3）: `ApiErrorBanner` は開く（処理・操作の失敗）。`ApiErrorState` と `DataLoadFailureState` は閉じる（読み取りの失敗。利用者が開く）。同じ場所に処理の結果の失敗を出す `ApiErrorState` だけ `detailsDefaultOpen` を渡す。
- **`ErrorState` / `ApiErrorState` の `layout`**（messaging.md §3.6。#5904・#5929）: `region`（既定）はカード・一覧・パネル・`PageBody` の中の失敗の左揃えの帯（16px のアイコン。本文の隣に回復操作と「詳細」、狭い幅で折り返す）。`page` は画面全体を占める失敗（`AppShell` の外。`RequireAuth` のログインの状態の確認の失敗）の中央寄せの大きい形（24px のアイコン・`p-section`）。並び（本文 → 回復操作 → 「詳細」）・`role="alert"`・`focusRetry` は同じ。根の要素に `data-failure-layout`（`region` / `page`）と `testId` を出す。
- 単体テストは `packages/ui/tests/api-error.test.tsx`。製品の確認は各製品の API のラッパーのテストと e2e（`route.abort` で通信断）。

---

## ProcessFailureNotice / processFailureDetails / processFailureFacts / failedStepName — **新規**（#2342）

処理（チャットの回答・SQL の生成と実行・Run・文の実行）の失敗を、3 製品で同じ形に出す失敗のカード（UX 契約
messaging.md §9.1）。製品は自分の失敗の情報を `ProcessFailure` に写すだけにし、並べ方・「詳細」の項目は部品が持つ。

```tsx
<ProcessFailureNotice
  failure={{
    summary: "「文書の検索」で処理が止まりました。",   // 何が起きたか（止まった段を含む 1 文目）
    cause: "検索処理中にエラーが発生しました。",       // 原因（backend の利用者向けの文・DB の原文）
    explanation: undefined,                            // コードから引ける平易な説明（ORA-00904 → 列名が存在しない）
    nextAction: "もう一度送信してください。続くときは、詳細のトレース ID を添えて管理者に連絡してください。",
    failedStep: "文書の検索",                          // 「詳細」: 止まった段
    errorType: "DatabaseError", errorCode: "ORA-03146", traceId, occurredAt,
    extraDetails: [{ label: "元のメッセージ", value: raw }],
  }}
  labels={processFailureLabels()}                      // 製品の i18n（トレース ID / ジョブ ID / 実行 ID など）
  action={<Button icon={RotateCcw} …>もう一度送信</Button>}
  testId="chat-answer-failure"
/>
```

| 部品・関数 | 役割 |
|---|---|
| `ProcessFailureNotice` | `severity="danger"`（既定。結果が無い失敗。`role="alert"`、「詳細」は開く）/ `"warning"`（結果はあるが一部が欠けた。例: 作った回答を保存できなかった。「詳細」は閉じる）。原因が 1 文目と同じなら重ねない。値の無い「詳細」の項目は並べない |
| `processFailureDetails(failure, labels)` | 「詳細」の並び（止まった段・エラーの種類・エラーコード・トレース ID・時刻・製品の項目） |
| `processFailureFacts(failure, labels)` | 実行の詳細の技術的な詳細（`RunFactList`）に並べる事実。失敗のカードの「詳細」と同じ項目・同じ名前 |
| `processFailureBannerItem(options)` | `ProcessFailureNotice` と同じ内容（見出し・原因・次の操作・「詳細」・操作）を `CombinedBannerItem` で返す。同じ区画にほかの案内があるときは、カードを並べず `CombinedBanner` の項目にする（messaging §3.4.3。#5226）。`ProcessFailureNotice` もこの関数の内容を描く |
| `failedStepName(steps)` | 処理の経過の最後の失敗した段の名前。名前を状態で変える段階（「SQL を生成できませんでした」）は名詞の名前 `ChatProgressStep.name`（「SQL の生成」。`labelChatProgressSteps` が段階の定義の未実行の名前から付ける）を使う |

- 処理の経過（`RunTimeline` / `ChatProgress`）は失敗した段を ✗ と「失敗」、失敗・停止の後に実行しなかった段を「未実行」と文字で出す（`ChatProgressLabels.notRun`）。
- 単体テストは `packages/ui/tests/process-failure.test.tsx`。製品の写し方は RAG `rag-screens/lib/process-failure.ts`・NL2SQL `features/nl2sql/processFailure.ts`・Agent `lib/process-failure.ts`。

---

## PreconditionBanner — **新規**（#1688）

**操作の前提（設定・資源）が足りないので、その操作ができない**ことを、操作の区画の先頭に常設で示す warning の Banner。UX 契約 messaging.md §3.4.2 の実装。ページ全体が使えないときは `BlockedPageNotice`（§3.4）、DB の不通は `DatabaseGate` / `DatabaseUnavailableNotice` を使う。

```tsx
<PreconditionBanner
  id="profile-save-credential-precondition"
  title="Select AI Credential が作成されていません"
  message="業務プロファイルの保存（DBMS_CLOUD_AI Profile への反映）には Select AI Credential（NL2SQL_OCI_CRED）が必要です。作成するまで保存できません。運用設定の「Select AI Credential」で作成してから、再試行してください。"
  settingsLink={canOpen ? { to: "/settings/select-ai-credential", label: "Select AI Credential を開く", icon: FileKey, linkComponent: Link } : undefined}
  onRetry={recheck}
  retrying={rechecking}
/>
<Button disabled={blocked} aria-describedby={blocked ? "profile-save-credential-precondition" : undefined}>保存</Button>
```

### PreconditionBanner の props

```ts
type PreconditionBannerLink = {
  to: string;
  /** 「〇〇を開く」（〇〇はサイドナビの表示名）。 */
  label: string;
  /** 移動先のナビのアイコン。 */
  icon: LucideIcon;
  linkComponent?: ButtonLinkComponent;
  testId?: string;
};

type PreconditionBannerProps = {
  /** 押せなくした操作の aria-describedby に渡す id。 */
  id?: string;
  title: string;
  message: ReactNode;
  /** 前提を満たす画面を開ける利用者のときだけ渡す。 */
  settingsLink?: PreconditionBannerLink;
  onRetry?: () => void;
  /** 既定「再試行」。 */
  retryLabel?: string;
  retrying?: boolean;
  retryTestId?: string;
  testId?: string;
  className?: string;
};
```

| 決めたこと | 理由 |
|---|---|
| warning の `Banner`（`role="status"`・アイコン付き）。閉じる × は付けない | 失敗ではなく状況（messaging §3.4）。前提を満たすまで残す |
| 見出しは何が足りないか、本文は「何に要るか → 作るまで何ができないか → 運用設定の「〇〇」で…してから、再試行してください。」 | DB ゲート（§3.4.1）と同じ文の形。押せない理由を常設で示す（README §4「`disabled` のボタンはフォーカスを受けないので、使えない理由は画面の文言で示す」） |
| 導線は `ButtonLink`（secondary・sm・移動先のナビのアイコン・`ArrowRight`）、続けて「再試行」（secondary・sm・`RefreshCw`） | DB の縮退の Banner と同じ部品と寸法。導線を再試行より前に置く（§3.4.1。Tab 順） |
| 導線は前提を満たす画面を開ける利用者だけに出す。開けない利用者には本文で「システム管理者に連絡して、…を依頼してください。」 | 押しても開けない導線を出さない（§3.4.1） |
| 押せなくした操作は `disabled` にし、`id` を `aria-describedby` で結ぶ | 読み上げでも押せない理由が分かる |
| 「再試行」の `loading` は押したときだけ | 画面のフォーカスでの取り直しで回さない（buttons.md §8） |

- 単体テストは `packages/ui/tests/precondition-banner.test.tsx`。
- 同じ区画にほかの案内があるときは `preconditionBannerItem(props)`（同じ props と項目の key の `itemId`）で `CombinedBanner` の項目にする（messaging §3.4.3。#5226）。`id` は項目の要素に付き、`aria-describedby` はそのまま結べる。`PreconditionBanner` もこの関数の内容を描く。
- 使う画面: NL2SQL の Select AI Credential の事前条件（業務プロファイルの保存・SQL 生成・チャット・合成データ・品質評価。`SelectAiCredentialPrecondition`。項目の形は `selectAiCredentialPreconditionItem`。品質評価は LLM Judge の案内と 1 つの枠）。

---

## SaveErrorBanner — **新規**（#585。#1786 で置き場所を変更）

詳細・作成・編集の画面（全画面のエディタ）で、**欄に結び付かない保存の失敗**を 1 か所に出す部品。UX 契約 messaging.md §3.3.1 の実装で、**確定の行（フォームの末尾の `FormActionBar`）の直上**に置く（#1786。#585 では `PageBody` の最初の子だった）。欄に結び付く失敗は欄の直下（`FieldError`）に出し、この部品にも Toast にも重ねない。

```tsx
<form …>
  {/* 欄 … */}
  <SaveErrorBanner
    message={mutation.isError ? (mutation.error instanceof ApiError ? mutation.error.message : t("…error.save")) : null}
    attemptKey={mutation.submittedAt}
    testId="search-answer-profile-save-error"
  />
  <FormActionBar … />
</form>
```

### SaveErrorBanner の props

```ts
type SaveErrorBannerProps = {
  /** 失敗の文言（原因 + 次の行動）。空・null なら何も描かない。 */
  message?: string | null;
  /** 保存を試みるたびに変わる値（mutation.submittedAt など）。同じ文言の失敗でも画面に入れ直す。 */
  attemptKey?: string | number;
  title?: string;
  testId?: string;
  className?: string;
  /** 競合（error_code が EDIT_CONFLICT_CODE）のときだけ渡す。「最新の内容を読み込む」を出し、確認の後に呼ぶ。 */
  onReloadLatest?: () => Promise<void>;
};
```

| 決めたこと | 理由 |
|---|---|
| 競合のときは「最新の内容を読み込む」を Banner の中に出し、確認してから入力を置き換える。読めなければ入力を残し、同じ Banner で知らせる（[D-7584](../../../docs/decisions/D-7584-refuse-stale-edits.md)） | 利用者が控えを取る前に入力を失わない。次にすることが保存ボタンの近くで分かる |
| 複数の項目をまとめて保存するフォームの入力・基準・版は `useEditableForm({ saved, version })` で持ち、`onReloadLatest` には `reloadOnConflict` を渡す（#7588） | 変更が無い間だけ最新に従う。変更がある間は、取り直しが届いても入力を消さず、版も進めない |
| 見た目は danger の `Banner`（アイコン付き・`role="alert"`）。閉じる × は付けない | 状態を色だけで示さない。次の保存まで残し、失敗を消して保存し直したように見せない |
| 失敗が出たら `scrollIntoView({ block: "center" })` で画面に入れる。フォーカスは動かさない | 長いフォームの途中から（入力欄の Enter などで）保存すると、フォームの末尾の Banner は画面の外にある。中央へ寄せると Banner とその直下の確定の行が並んで見え、上端に貼り付く `PageHeader` にも隠れない |
| Toast・フォームの下の `FormStatus` と併用しない | 同じ失敗が 2 か所に出ていた（検索・回答プロファイルなど） |

- 単体テストは `packages/ui/tests/save-error-banner.test.tsx`（空のときは描かない・`role="alert"`・失敗と再試行のときだけ画面に入れる）。
- 使う画面: system-settings（ユーザー・ロール・権限管理）、RAG（検索・回答プロファイル・ナレッジベースのエディタ）、Agent（Agent・Skill・MCP 接続・評価セット・自動実行・ツール権限・Sandbox）。NL2SQL の業務プロファイルは保存ボタンが確認語の欄と並ぶので、ボタンの直下の `FormStatus`（§3.3）。
