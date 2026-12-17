---
title: "共有 UI の部品の参照: ボタンと操作の部品"
version: 1.2.0
status: approved
owner: platform
created: 2026-12-07
updated: 2026-12-17
---

# 共有 UI の部品の参照: ボタンと操作の部品

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## Button / ButtonLink — 変更

### Button の props

```ts
import * as React from "react";
import type { LucideIcon } from "lucide-react";

/** variant="danger"（赤塗り）と tone="danger"（赤文字）の同時指定は禁止（赤地に赤文字になる）。 */
// tone="accent" は variant="ghost" で参照先を開くボタンの文字を強調するときに使う。
export type ButtonVariantToneProps =
  | { variant: "danger"; tone?: "default" }
  | { variant?: "primary" | "secondary" | "ghost"; tone?: "default" | "danger" | "accent" };

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & ButtonVariantToneProps & {
  size?: "sm" | "md" | "lg";
  /** 先頭アイコン（lucide-react のコンポーネント。例: icon={Upload}）。子要素にアイコンを直接書かない。 */
  icon?: LucideIcon;
  /** 方向・開閉・外部リンクのみ（ChevronRight / ChevronDown / ExternalLink）。 */
  trailingIcon?: LucideIcon;
  /** アイコンだけのボタン。aria-label 必須。既定で aria-label と同じ文言の Tooltip を出す（#372）。 */
  iconOnly?: boolean;
  /** ホバーとキーボードのフォーカスで出す説明。iconOnly の既定は aria-label、false で出さない。出すときは title を無視する。 */
  tooltip?: string | false;
  tooltipPlacement?: "top" | "bottom";
  /** マウス環境でも 44px にする。製品では使わない（adherence の lint が検出する。#613）。packages/ui の閉じる・メニューのボタンだけ。 */
  touchTarget?: boolean;
  /**
   * "option" は説明文付きの選択カード用。高さを 64px 以上にして、左上にそろえて複数行を表示する。
   * true は長いラベルを切らずに、置いた枠の幅で折り返す（#6054）。高さは内容に合わせて伸び、1 行のときは size の高さのまま。左寄せ。
   * 押すと移る先の名前（文書・条の名前など）のように、切ると残りを読む手段が無いラベルに使う。操作の名前には使わない。
   */
  wrap?: boolean | "option";
  /** true で先頭アイコンがスピナーに置き換わる。ラベルは変えない。aria-disabled でフォーカスを保つ。 */
  loading?: boolean;
  pressed?: boolean;
};

/** @dsComponent */
export declare function Button(props: ButtonProps): JSX.Element;
```

### ButtonLink（#800）

画面を移るだけの操作を、`Button` と同じ見た目のリンクで出す（README §4「Button」の「画面を移るだけの操作は `ButtonLink`」）。

```ts
/** react-router の Link をそのまま渡せる（packages/ui はルーターに依存しない）。 */
export type ButtonLinkComponent = React.ComponentType<{
  to: string;
  className?: string;
  children: React.ReactNode;
  "aria-label"?: string;
  "data-testid"?: string;
}>;

export type ButtonLinkProps = ButtonVariantToneProps & {
  to: string;
  /** 省略すると <a href>。 */
  linkComponent?: ButtonLinkComponent;
  size?: "sm" | "md" | "lg";
  icon?: LucideIcon;
  trailingIcon?: LucideIcon;
  children: React.ReactNode;
  className?: string;
  "aria-label"?: string;
  testId?: string;
};

/** 既定の variant は secondary。loading / disabled は持たない。 */
export declare function ButtonLink(props: ButtonLinkProps): JSX.Element;
```

```tsx
<ButtonLink to={`/settings/security/permissions?role=${id}`} linkComponent={Link} size="sm" icon={LockKeyhole}>
  権限管理で設定
</ButtonLink>
```

---

## ToggleChip / Switch — 変更（#364）

タッチ端末（`pointer: coarse`）でだけ、当たり判定を 44px（`--control-height-touch`）以上に広げました。見た目の大きさ・props・aria は変えていません。仕様は README §4「タッチ端末の当たり判定」。

| 決めたこと | 理由 |
|---|---|
| 両部品の class に `pr-touch-target relative` を付け、`structure/touch-target.css` の `@media (pointer: coarse)` の中だけで擬似要素を作る | Button（`--button-height-*`）と同じく、画面幅ではなく入力方式で判定する。マウス環境は変えない（#338 のレビューで見送り） |
| `::before` を `inset: min(0px, (100% - 44px) / 2)` で見た目の中心から広げる（縦は高さ、横は幅に対する %）。44px 以上の辺は広げない | チップ（約 26px）は縦に約 9px ずつ、スイッチ（44 × 24px）は縦に 10px ずつ広がる。「ON」のような短いチップだけ横にも数 px 広がる |
| `::after`（`inset: -1px`・`z-index: 1`）で自分の見た目の範囲を、隣の部品の `::before` より上に置く | 後ろの部品の `::before` が前の部品の見た目を覆うと、見た目の端を押したのに隣が切り替わる。部品自体は重なり順の文脈を作らないので、`::after` はスティッキーな表頭（z-10）やメニュー（`--z-dropdown` 以上）より下にある |
| 擬似要素は背景・枠・影を持たない | 見た目も強制カラーモードも変わらない |

```tsx
// 製品は何も書かない。これまでどおり使えば、タッチ端末で当たり判定が広がる。
<div className="flex flex-wrap gap-1" role="group" aria-label="再ランキング">
  <ToggleChip selected={value === null} onClick={() => onChange(null)}>継承</ToggleChip>
  <ToggleChip selected={value === true} onClick={() => onChange(true)}>ON</ToggleChip>
  <ToggleChip selected={value === false} onClick={() => onChange(false)}>OFF</ToggleChip>
</div>
<Switch checked={enabled} onCheckedChange={setEnabled} aria-labelledby="history-label" />
```

- E2E で当たり判定の実寸を測るときは、`hasTouch` のプロジェクト（Pixel 5 など。Chromium では `(pointer: coarse)` が一致する）で `document.elementFromPoint` を見た目の外側に向けて探るか、`page.touchscreen.tap` で見た目の外側を押します（NL2SQL の `tests/e2e/touch-targets-tabs.spec.ts`）。

---

## Tooltip — **新規**（#372）

アイコンだけのボタンの説明に使う吹き出しです。WAI-ARIA APG の Tooltip パターンに従います（振る舞いの表は README §4「`Tooltip`」）。**`iconOnly` の `Button` は既定で `aria-label` と同じ文言を出す**ので、通常は `Tooltip` を直接書きません。

```tsx
import { Button, Tooltip } from "@production-ready/ui";
import { ChevronLeft, X } from "lucide-react";

// 既定: aria-label と同じ文言を出す（aria-describedby は付けない。二重に読み上げない）
<Button variant="ghost" iconOnly icon={X} aria-label={t("common.dismiss")} />

// 文言を変える: ショートカットキーを添える（aria-label と違うので aria-describedby で説明になる）
<Button variant="ghost" iconOnly icon={ChevronLeft} aria-label={t("preview.viewer.previousPage")}
  tooltip={`${t("preview.viewer.previousPage")} (PageUp)`} />

// 出さない（同じ場所に名前が見えている等）
<Button variant="ghost" iconOnly icon={X} aria-label={t("common.dismiss")} tooltip={false} />

// 見た目を変えずに title を置き換える（iconOnly でない、実質アイコンだけのボタン）
<Button size="sm" variant="ghost" icon={Plus} aria-label={t("graph.zoomIn")} tooltip={t("graph.zoomIn")} />

// Button 以外のフォーカスできる要素 1 つに説明を足す
<Tooltip content={t("legend.toggleHint")}>
  <button type="button" aria-pressed={enabled}>…</button>
</Tooltip>
```

### Tooltip の props

```ts
export interface TooltipProps {
  /** 翻訳済みの短い文。操作できる要素や書式は入れない。 */
  content: string;
  /** トリガー（フォーカスできる要素 1 つ）。ref とイベントを受け取れること。 */
  children: React.ReactElement;
  /** 空きがあれば出す側（既定は上）。入らなければ反転する。 */
  placement?: "top" | "bottom";
  /** true で出さず、aria-describedby の結び付けも外す。 */
  disabled?: boolean;
  /** false で説明として結び付けない（吹き出しは aria-hidden）。読み上げ名に同じ内容が既に入っているとき（#421 の RowTitleButton）。 */
  describe?: boolean;
}
```

| 決めたこと | 理由 |
|---|---|
| 吹き出しは `role="tooltip"`。文言がトリガーの `aria-label` と違うときだけ `aria-describedby` で結び付け、閉じている間も `hidden` で置いておく。同じときは結び付けず `aria-hidden` | APG は説明（description）として結び付ける。名前と同じ文言を説明にすると二重に読み上げる。フォーカスした時点で説明が読めるように、説明の要素は先に置く |
| 開閉は `createTooltipController`（タイマーだけを使う状態機械）、位置は `computeTooltipLayout`（純粋関数）に分ける | 遅延・Escape・hoverable・タッチ端末・反転を DOM なしの単体テストで確かめる |
| Portal の描く先は `SelectField` と同じ（モーダルの中ならモーダル、それ以外は body）。重なり順は `resolveFloatingLayerZIndex(trigger, "--z-popover")`（操作メニューと共有） | `<dialog>` の top layer・`aria-modal` の外に出さない。固定ヘッダー・モーダルの中で隠れない |
| 開いている間の Escape は `window` の capture で受けて握りつぶす | 1 回目の Escape で囲むモーダル（`ConfirmDialog` は document で Escape を受ける）まで閉じない |
| ボタンを押したら閉じ、ポインタが離れるまで出さない。フォーカスで開いた吹き出しは `pointer-events: none` | 押した結果（メニュー・ダイアログ）を隠さない。キーボードで開いた吹き出しが、隣の要素のマウス操作を塞がない |

- E2E で吹き出しを引くときは、`page.locator('[role="tooltip"]:not([hidden])')` で引きます（説明用の吹き出しは閉じている間も `hidden` で body にあり、名前と同じ文言の吹き出しは `aria-hidden` なので `getByRole("tooltip")` では引けません）。説明は `toHaveAccessibleDescription` で確かめます。
- 単体テストは `packages/ui/tests/tooltip.test.tsx`、実ブラウザは NL2SQL の `tests/e2e/tooltip.spec.ts`（desktop のホバー・キーボード・Escape・反転、mobile-375 のタッチ端末）。

---

## InfoTip — **新規**（#901）

操作・欄の補足の説明を常設せず、ラベル（または操作）の横の info アイコン（lucide `Info`、16px）から吹き出しで出します。振る舞いの表・業界の指針・常設の hint との使い分けは README §4「`InfoTip`」。作業に欠かせない情報（入力の条件・押せない理由・エラー・結果）には使いません。

```tsx
import { InfoTip, SelectField } from "@production-ready/ui";

// ラベルの横に置く（ラベルとアイコンは inline-flex でまとめ、行が折り返しても離さない）
<span className="inline-flex items-center gap-0.5">
  <span className="text-xs font-medium text-fg-muted">{t("chat.compare.label")}</span>
  <InfoTip
    label={t("chat.compare.infoLabel")}          // 「回答するモデルの説明」
    content={t("chat.compare.default")}
    contentTestId="chat-default-model"
  />
</span>

// 選択欄にも同じ説明を結び付ける（選んだ値ごとに説明が変わるとき）
const descriptionId = useId();
<InfoTip label={t("chat.engine.infoLabel")} content={engineOption.description} contentId={descriptionId} />
<SelectField id="sql-chat-engine" label={t("chat.engine")} labelHidden describedBy={descriptionId} … />
```

### InfoTip の props

```ts
export interface InfoTipProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "content" | "aria-label" | "type"> {
  /** 説明の文（翻訳済み。1〜3 文。リンク・ボタンなど操作できる要素は入れない）。 */
  content: string;
  /** アイコンのボタンの読み上げ名（翻訳済み）。「<ラベル>の説明」など、何の説明か分かる名前。 */
  label: string;
  /** 空きがあれば出す側（既定は上）。入らなければ反転する。 */
  placement?: "top" | "bottom";
  /** 吹き出しの id。説明の対象の欄の aria-describedby（SelectField の describedBy）からも結び付けるときに渡す。 */
  contentId?: string;
  /** 吹き出しの data-testid（E2E 用）。ボタンの data-testid はそのまま渡す。 */
  contentTestId?: string;
}
```

| 決めたこと | 理由 |
|---|---|
| 開閉は `Tooltip` と同じ `createTooltipController` に `press`（押して開いたまま固定。固定中はもう一度で閉じる）と `dismiss`（外側を押した）を足して使う。開いたきっかけは `data-tooltip-reason="press"` | 遅延・hoverable・Escape・「画面に 1 つだけ」（#655）を `Tooltip` と共有し、DOM なしの単体テストで確かめる |
| 吹き出しの描画（Portal・位置・重なり順・Escape）は `Tooltip` と同じ `TooltipBubble`。`InfoTip` は幅（20rem）・余白・太さ（400）・行間だけを足す | 見た目と位置の規則を 1 か所に保つ |
| 押して開いている間だけ、`document` の `pointerdown`（capture）で外側を押したら閉じる | クリックでフォーカスが移らないブラウザ（Safari）とタッチ端末でも閉じる |
| ボタンの `data-state` は `open` / `closed`（見た目のホバーの色に使う）。`aria-expanded` は付けない | 説明は `aria-describedby` で閉じていても読めるので、開閉は目で見るためのもの |

- E2E: 閉じている間は `toBeHidden()`、説明は `toHaveAccessibleDescription`、開いた吹き出しは `contentTestId`。タッチ端末の project ではホバーの代わりに `tap()`（ホバー・フォーカスでは開かない）。info アイコンの名前は「<ラベル>の説明」なので、同じ行のボタンは `exact: true` で引く。
- 単体テストは `packages/ui/tests/info-tip.test.tsx`（`press` / `dismiss`・タッチ端末・Escape・外側・読み上げの結び付け）。実ブラウザは RAG `e2e/search-answers.spec.ts`・NL2SQL `tests/e2e/sql-chat.spec.ts` / `nl2sql-ontology.spec.ts`・Agent `e2e/agent-versions.spec.ts` / `run-stream-auth.spec.ts`（desktop / 375px のタップ・キーボード・Escape）。

---

## Disclosure — **新規** / DisclosureChevron — 変更（#397）

開閉できる領域の標準形です。ネイティブの `<details>` / `<summary>` を包み、見出しの行全体を押せる領域にし、開閉の状態を右端（`plain` は見出しの直後）の `DisclosureChevron` で示します。**製品で `<details>` / `<summary>` を手書きしないでください**（adherence の lint が JSX の `<details>` を検出します）。見た目と振る舞いの決定は README §4「`Disclosure`」。

```
┌───────────────────────────────────────────────┐  card（既定）
│ [icon] 見出し                    [meta]  ›    │  ← summary（行全体を押せる。hover で地が付く）
├───────────────────────────────────────────────┤  ← 開いているときだけ区切り線
│ 内容（p-3）                                    │
└───────────────────────────────────────────────┘
見出し ›                                             plain（枠なし。Chevron は見出しの直後）
```

```tsx
import { Disclosure } from "@production-ready/ui";
import { Wrench } from "lucide-react";

// 受控: 開閉を URL や作業状態に残すとき
<Disclosure
  summary={t("flow.inspector.details")}
  icon={Wrench}
  open={diagnosticsOpen}
  onOpenChange={setDiagnosticsOpen}
  data-testid="document-diagnostics"
  contentClassName="space-y-5" // 子の間は既定で space-y-3（0.75rem）。space-y-N を渡すと置き換わる
>
  <SourceProfilePanel … />
</Disclosure>

// 非受控 + 件数（meta）+ 面の上に重ねる（sunken）
<Disclosure summary="構造化要素" meta={<span className="tnum text-xs text-fg-muted">{count}</span>} surface="sunken">…</Disclosure>

// 状態が変わったら開き直す（失敗したら開く）: key を状態で変え、defaultOpen を渡す
<Disclosure key={failed ? "failed" : "active"} defaultOpen={failed} tone="warning" summary="警告" meta={<span className="tnum text-xs">{n}</span>}>…</Disclosure>

// 閉じたまま現在値を見せるフォームの区画（カードの中）: card + sunken、見出しは固定の名詞、現在値は description
<Disclosure surface="sunken" summary="文書の分類と有効期間" description={classificationSummary(saved)}>…</Disclosure>

// 表のセルの中・回答の補足: plain + sm。summary に data-testid を付けるときは summaryProps
<Disclosure variant="plain" size="sm" summary="分析" summaryProps={{ "data-testid": "analysis-toggle" }}>…</Disclosure>

// ラベルと値の 2 行のように詰めるときは space-y-N で置き換える。grid の gap で空けるときは space-y-0 を足す
<Disclosure variant="plain" size="sm" summary="確かめた質問" contentClassName="space-y-1">…</Disclosure>
<Disclosure summary="エラーの詳細" contentClassName="grid gap-2 space-y-0">…</Disclosure>
```

### Disclosure の props

```ts
export type DisclosureVariant = "card" | "plain";
export type DisclosureSurface = "surface" | "sunken";
export type DisclosureTone = "neutral" | "warning" | "danger";
export type DisclosureSize = "md" | "sm";

export interface DisclosureProps
  extends Omit<DetailsHTMLAttributes<HTMLDetailsElement>, "open" | "onToggle" | "title" | "children"> {
  summary: ReactNode;            // 見出し。操作できる要素（ボタン・リンク）を入れない
  icon?: LucideIcon;             // 先頭のアイコン（md 16px / sm 14px、--color-fg-muted）
  description?: ReactNode;       // 見出しの下の補足（card のみ、12px）
  meta?: ReactNode;              // 見出しと Chevron の間（件数・StatusBadge）
  summaryFooter?: ReactNode;     // 見出しの行の下に、見出しの行の全幅で出す短い補足（押せる見出しの中。開閉にかかわらず見える）。ChatProgress の遅延・再接続の案内（#2426）専用で、製品では使わない（現在値・補足は description。#5480）
  open?: boolean;                // 受控。渡すときは onOpenChange も渡す
  defaultOpen?: boolean;         // 非受控の初期状態
  onOpenChange?: (open: boolean) => void;
  variant?: DisclosureVariant;   // 既定 "card"
  surface?: DisclosureSurface;   // card の地。既定 "surface"
  tone?: DisclosureTone;         // card の状態色。既定 "neutral"。警告の文の一覧・危険な操作だけ（表・一覧には使わない。#5480）
  size?: DisclosureSize;         // 見出しの文字。md 14px / sm 12px
  summaryProps?: HTMLAttributes<HTMLElement>;  // data-testid など
  summaryClassName?: string;     // 見出しの局所的な調整（sticky・余白など）
  contentClassName?: string;     // 内容の領域。card の既定は border-t + p-3、plain は pt-2。子の間は既定で space-y-3（0.75rem。14px ルートで 10.5px）。space-y-N で置き換え、grid / flex の gap で空けるときは space-y-0 を足す（#6265）
  children?: ReactNode;
}
```

- **見出しと面の規則**（README §4「`Disclosure`」。#5480）: `summary` は開閉で変えない固定の名詞（`summary={open ? … : …}` は adherence の lint が検出）。入力欄・図を畳む区画は `card`（カードの中は `surface="sunken"`）で、`plain` は回答の根拠・表のセル・結果の中の小さな「詳細」だけ。`summaryFooter` は製品で使わない（adherence の lint が検出）。`tone` は警告の文の一覧・危険な操作の区画だけで、表・一覧を状態色の面に置かない。
- ルートの `<details>` は `data-state="open" | "closed"`、Chevron は `data-state="expanded" | "collapsed"` を持ちます。E2E は `summary` を押して、`details` の `open` 属性か Chevron の `data-state` で確かめます（Chevron に独自の testid を付けない）。
- 見出しの高さは `--button-height-lg`（card、タッチ端末 44px）/ `--button-height-sm`（plain）。hover の地は `--color-surface-hover`（`tone` のときは文字色の 5%）。フォーカスは outline（card は枠の内側）。
- summary のクリックは部品が状態を切り替えます（ブラウザの切り替えを止める）。`summaryProps.onClick` で `preventDefault()` すると開閉しません。
- 内容は閉じている間もマウントされたままです（ページ内検索で見つかる）。重い内容を開いたときだけ取得するなら、`onOpenChange` で状態を持ち、取得の `enabled` に渡します。

### DisclosureChevron の props（変更）

```ts
export interface DisclosureChevronProps extends Omit<LucideProps, "aria-hidden"> {
  /** boolean（推奨）か、`group/disclosure` を付けた <details> に CSS で追従する "group"（入れ子に弱いので新規コードでは使わない）。 */
  expanded: boolean | "group";
}
```

- 折りたたみ = `-rotate-90`（右向き）、展開 = `rotate-0`（下向き）。`transition-transform duration-200 ease-out`、`motion-reduce:transition-none`。`aria-hidden` / `focusable="false"` で読み上げない（状態は `<details>` か `aria-expanded` が伝える）。
- **button + region の開閉**（`Disclosure` で表せないもの）: `aria-expanded` と `aria-controls` を付けたボタンの中に `<DisclosureChevron expanded={open} size={16} />` を置きます（`Button` なら子の末尾。`icon` / `trailingIcon` は回らないので使わない）。共有 `Sidebar` のセクション、`FormActionBar` / `ObjectActionBar` の「その他の操作」も同じ部品です。

---

## CopyButton / copyTextToClipboard — **新規**（#2099。RAG の `CopyTextButton`（#2086）・NL2SQL と system-settings の `copyTextToClipboard` を移した）

文字をクリップボードへコピーするボタン（SQL・DDL・ID・URL・ログ・コマンド・本文・一時パスワード）。3 製品と共有の画面のコピーのボタンはすべてこの部品で、製品で `navigator.clipboard` を呼ばない（adherence の lint が検出する）。

```tsx
<ContentActionBar ariaLabel={t("history.detail.sqlActions")}>
  <CopyButton
    size="sm"
    text={sql}
    label={t("history.action.copySql")}          // 「SQL をコピー」
    copiedMessage={t("history.copied")}           // 「SQL をコピーしました。」（読み上げ）
    failedMessage={t("history.copyFailed")}       // 「SQL をコピーできませんでした。」（Toast）
  />
</ContentActionBar>

// 押してから取得する内容（取得の間 loading）。失敗は行の直下に出す
<CopyButton
  size="sm"
  text={() => api.exportExtraction(id, format).then((result) => result.content)}
  label="コピー"
  aria-label={`${label} をコピー`}
  copiedMessage={`${label} をコピーしました`}
  failedMessage={`${label} をコピーできませんでした。もう一度お試しください。`}
  onCopied={() => setFailed(null)}
  onCopyError={() => setFailed(format)}
/>
```

| 決めたこと | 理由 |
|---|---|
| アイコンは `Copy`。コピーできたら `COPY_FEEDBACK_MS`（2 秒）の間 `Check` にし、`copiedMessage` を `role="status"`（`aria-live="polite"`）で読み上げる。ラベルは変えない | ラベルを「コピーしました」に変えると幅が変わり、同じ行の操作が動く。成功を色だけでなく形（アイコン）と読み上げで伝える |
| 読み上げの文（`role="status"`）は `sr-only` を `fixed` にして画面の左上に置く | absolute のままだと行の右端のボタンの後ろで本文に横スクロールを作り、左上に寄せると表・一覧のスクロール領域から抜け出す（#2064 と同じ型。e2e の `findEscapedAbsoluteElements`） |
| 成功の Toast は出さない | コピーは押した場所で結果が分かる局所の操作。Toast は離れた場所に出て、続けて押すと積み上がる（messaging.md §4.2） |
| 失敗は既定で Toast（error）。固定面・秘密の欄（`OneTimeSecret`・一時パスワード・設定のプレビュー・抽出エクスポート）は `onCopyError` を渡して同じ場所の `FormStatus` に出し、`onCopied` で消す | 失敗は見落とさせない。秘密の欄は文字を選んで手でコピーできるように欄の近くに出す |
| `text` に関数を渡すと押したときに求める。Promise を返すと取得の間 `loading` にし、`ClipboardItem` が使えるときは取得を待つ前に Promise のまま渡す | Safari はクリックの処理の中で clipboard を呼ばないと書き込みを拒否する（#561） |
| secure context でない（http の配備）・Clipboard API が無いときは隠した textarea と `execCommand("copy")` で書き、フォーカスを戻す（`copyTextToClipboard`） | 自作の CA を入れる前の http の確認でもコピーできる |
| 見た目は共有の `Button`（既定 `variant="secondary"`、文字のすぐ横の小さな操作は `ghost`）。`size` は同じ行の部品と同じ値を渡す（内容のコピーは `sm`、`FieldActionRow` の中は欄と同じ `md`） | README §4「操作部品の高さと幅」。`type="button"` 固定でフォームを送信しない |

- 読み取り専用の識別子の行内コピーは `inline` と `iconOnly`・`variant="ghost"` を組み合わせる。ポインターでは `--control-height-inline`（24px）、タッチ端末では既定の44pxにする。フォームの欄や主要操作の高さは変更しない（#4246）。
- props: `text`（`string` / `() => string | Promise<string>`）・`label`・`copiedMessage`・`failedMessage`・`onCopyError?(message)`・`onCopied?`・`testId?`・`variant?`（`secondary` / `ghost`）・`inline?` と `Button` の `size` / `iconOnly` / `disabled` / `aria-label` / `className` など（`icon` / `loading` / `onClick` / `children` は部品が持つ）。
- 状態は `data-copy-state="idle" | "copied"` でも見える（e2e はこれと `role="status"` の文言で確かめる）。
- 単体テスト: `platform/packages/ui/tests/copy-button.test.tsx`・`tests/clipboard.test.ts`。

---

## RunStopButton — **新規**（#805。#413 で RAG に作った部品を移した）

その場で結果を待つ操作（検索・チャットの送信・検索テスト）の「実行」と「停止」を 1 つのボタンで出す部品。規則は UX 契約 buttons.md §3.1「その場の実行と停止」。

```tsx
import { FieldActionRow, RunStopButton, TextareaField, isSubmitEnter } from "@production-ready/ui";
import { SendHorizontal } from "lucide-react";

<FieldActionRow
  actions={
    <RunStopButton
      running={sending}                 // true の間は同じボタンが「停止」
      onRun={send}
      onStop={stop}                     // RAG: AbortController で止める / Agent: Run の中止の API
      runLabel={t("chat.send")}         // 翻訳済み
      stopLabel={t("chat.stop")}
      runIcon={SendHorizontal}
      runDisabled={!draft.trim()}       // aria-disabled（フォーカスを受ける）。停止には効かない
      size="lg"                         // 並べる入力欄と同じ size（既定 lg）
      testId="chat-send"
    />
  }
>
  <TextareaField
    id="chat-composer" label={t("chat.composer.label")} labelHidden rows={3.5} value={draft}
    onKeyDown={(event) => {
      // 入力欄の Enter は送信だけ（実行中の Enter で停止しない）。IME の確定の Enter では送らない。
      if (isSubmitEnter(event) && !event.shiftKey) { event.preventDefault(); send(); }
    }}
    …
  />
</FieldActionRow>
```

### RunStopButton の props

```ts
export interface RunStopButtonProps {
  running: boolean;
  onRun: () => void;
  onStop: () => void;
  runLabel: string;            // 翻訳済み
  stopLabel: string;           // 翻訳済み
  runIcon: LucideIcon;         // 停止のアイコンは Square に固定
  runDisabled?: boolean;       // 実行できない間。aria-disabled（ネイティブの disabled にしない）
  size?: "sm" | "md" | "lg";   // 既定 lg
  className?: string;
  testId?: string;             // data-testid。data-state は "idle" / "running"
}

// DOM に依存しない判定（単体テスト用にも export）
export function runStopClickAction(options: { running: boolean; runDisabled?: boolean; clickCount: number }): "run" | "stop" | "ignore";
export function isRepeatedActivationKey(event: { key: string; repeat?: boolean }): boolean;
```

| 決めたこと | 理由 |
|---|---|
| 同じ `<button>` のまま、実行中は `secondary` の「停止」（`Square`）。`loading` は使わない | 要素が替わらないのでフォーカスが残る。処理中のスピナーと経過時間は結果の領域の `ProcessingIndicator` が出す（動くスピナーは 1 つ。messaging §3.7） |
| 2 つのラベルを同じセルに重ね、見えない方は `invisible` | 「検索テスト」→「停止」で幅が縮まず、位置もずれない。見えない方は読み上げの名前に入らない |
| ダブルクリックの 2 回目（`detail >= 2`）と押し続けた Enter / Space の繰り返しは無視する | 実行で「停止」に変わった直後に、続けて停止しない |
| 停止は赤塗り・赤文字にしない | 取り消せる停止で、途中までの内容は残る（buttons.md §3） |

- 単体テストは `packages/ui/tests/run-stop-button.test.tsx`（判定・要素が替わらない・`aria-disabled`・ダブルクリック・Enter の繰り返し）。
- 実ブラウザは RAG `e2e/chat.spec.ts` / `e2e/search-review.spec.ts` / `e2e/knowledge-base-search-test.spec.ts` / `e2e/answer-progress.spec.ts`、Agent `e2e/chat.spec.ts`（実行中の停止 → `POST /api/runs/{id}/cancel` → 送信に戻る。desktop / 375px、ライト / ダーク）。
- 製品の置き換え: RAG の `components/RunStopButton.tsx` と `lib/run-stop.ts` は削除した。Agent のチャットの送信（`loading` / `disabled` の `Button`）を置き換えた。

---

## useActionPending — **新規**（#819）

`Button` の `loading` は押したボタンだけが持つ（UX 契約 buttons.md §8）。押したボタンが始めた処理の間だけ `true` になる状態を作る hook。

```ts
import { useActionPending } from "@production-ready/ui";

export interface ActionPending {
  pending: boolean;                                        // track に渡した処理のどれかが終わっていない間だけ true
  track: <T>(work: () => Promise<T>) => Promise<T>;        // 処理を実行し、結果・例外はそのまま返す
}
export function useActionPending(): ActionPending;

// 「最新情報を取得」: 押した取り直しの間だけ回す
const manualRefresh = useActionPending();
<PageHeader actions={[{ id: "refresh", kind: "utility", label, icon: RefreshCw,
  loading: manualRefresh.pending, onClick: () => void manualRefresh.track(() => query.refetch()) }]} />
```

| 決めたこと | 理由 |
|---|---|
| 再取得のボタンに query の `isFetching` をそのまま渡さず、押した取り直しを `track` で包む | `isFetching` は定期の取り直し（`refetchInterval`）・他の操作の後の invalidate・絞り込みやページの切り替え（`keepPreviousData`）・フォーカスでも true になり、押していないボタンが回るため |
| 重なった `track` はすべて終わるまで `pending`。unmount 後は state を更新しない | 連続で押したとき・画面を離れたときに状態がずれない |
| 1 つの mutation を複数のボタンが使うときは、この hook ではなく `activeOperation` の state・`mutation.variables`（`isPending` のときだけ読む）・行の id で押したボタンを区別する | `mutation.isPending` だけでは押したボタンが分からない |

- 単体テストは `packages/ui/tests/action-pending.test.tsx`。
- 使う所: system-settings の `SystemTablesCard`・RAG のサービスのログ・Agent（Runtime・実行履歴・監査・Snapshot・フィードバック・利用状況）・NL2SQL の一覧の「最新情報を取得」（文言は [buttons.md §7](../ux-contracts/buttons.md#7-命名規則naming)「表示を取り直す操作」）と、Agent の監査の「フィルター適用」など。
