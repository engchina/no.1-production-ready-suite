---
title: "デザインシステムの最初の参照実装（引き渡しのときの jsx。2026-09）"
version: 1.0.0
status: archived
archived: 2026-12-07
reason: "引き渡しのときの参照実装（React + インラインスタイルの jsx と props の宣言）。今の部品は .tsx + Tailwind で、アイコンの渡し方（<Icon name=…> ではなく LucideIcon）と props が違う"
owner: platform
created: 2026-09-13
updated: 2026-12-07
---

# デザインシステムの最初の参照実装（引き渡しのときの jsx。2026-09）

> `platform/docs/design-system/components-reference.md` の先頭（`Tabs.jsx` 〜 `AppShell.jsx`）を、切り出した時点のまま移したもの（#6157）。**今の仕様ではない。** 今の部品は `platform/packages/ui/src` の型と実装、決定と理由は [デザインシステムの正本](../design-system/README.md) §4、今の参照は [共有 UI の部品の参照](../design-system/components-reference.md) を読む。
> jsx の中の `<Icon name="…" />`・インラインスタイル・一部の props（`style`・`onNavigate` など）は今の `packages/ui` に無い。`Button` の props・`ButtonLink`・`Pagination` / `DataTable` の追加の props・`AppShell` のナビのドロワーの節は、今の参照にも残してある。

**そのまま出荷しないでください。** これは Claude Design で作成した参照実装（React + インラインスタイル）です。
`packages/ui` の既存の作法（`.tsx` + Tailwind v4）に合わせて**書き直してください**。
写すべきは「構造・寸法・トークン名・状態の扱い・ARIA」であって、インラインスタイルの書き方ではありません。

対応する仕様は `README.md` の §4（柱 C）を参照。

> **アイコンの読み替え（packages/ui の決定）:** 下の JSX は Lucide 名の文字列と `<Icon name="…" />` で書かれていますが、`packages/ui` ではアイコン props を **`LucideIcon`（`lucide-react` のコンポーネントそのもの）** で受けます。`icon="Upload"` → `icon={Upload}`、`<Icon name="Upload" size={16} />` → `<Upload size={16} aria-hidden />` と読み替えてください。文字列から引く方式は全アイコンをバンドルに含めるため採用しません（RAG 実測で JS +38%）。サイズは 14 / 16 / 20 / 24 の4値のみで、Sidebar の `size={18}` は `20` と読み替えます。

---

## Tabs.jsx — **新規**

```jsx
import React from "react";
import { Icon } from "../core/Icon.jsx";

/**
 * ビュー切替。**同じ対象の別の見方**に切り替えるときだけ使います。
 * データを絞り込むだけなら ToggleChip、別の画面に移るなら Sidebar です。
 *
 * 下線スタイル固定（管理コンソールの標準）。PageHeader の `tabs` に渡すと
 * ヘッダー下端に吸い付き、単体でもカード内で使えます。
 *
 * items: [{ id, label, icon?, count?, disabled? }]
 * キーボード: ← → で移動、Home / End で端へ（WAI-ARIA Tabs パターン）。
 */
export function Tabs({ items = [], value, onChange, ariaLabel = "ビュー切替", style }) {
  const refs = React.useRef({});
  const enabled = items.filter((item) => !item.disabled);

  const move = (delta) => {
    if (enabled.length === 0) return;
    const current = enabled.findIndex((item) => item.id === value);
    const next = enabled[(current + delta + enabled.length) % enabled.length];
    if (!next) return;
    onChange && onChange(next.id);
    const node = refs.current[next.id];
    if (node) node.focus();
  };

  const jump = (index) => {
    const target = enabled[index];
    if (!target) return;
    onChange && onChange(target.id);
    const node = refs.current[target.id];
    if (node) node.focus();
  };

  const onKeyDown = (event) => {
    if (event.key === "ArrowRight") { event.preventDefault(); move(1); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); move(-1); }
    else if (event.key === "Home") { event.preventDefault(); jump(0); }
    else if (event.key === "End") { event.preventDefault(); jump(enabled.length - 1); }
  };

  return (
    <div role="tablist" aria-label={ariaLabel} className="pr-tablist" onKeyDown={onKeyDown} style={style}>
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            ref={(node) => { refs.current[item.id] = node; }}
            type="button"
            role="tab"
            id={`pr-tab-${item.id}`}
            className="pr-tab"
            aria-selected={selected}
            aria-controls={`pr-tabpanel-${item.id}`}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onChange && onChange(item.id)}
          >
            {item.icon ? <Icon name={item.icon} size={16} /> : null}
            <span>{item.label}</span>
            {item.count == null ? null : <span className="pr-tab-count">{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 対応する中身。`id` は Tabs の item.id と一致させます。 */
export function TabPanel({ id, value, children, style }) {
  if (id !== value) return null;
  return (
    <div role="tabpanel" id={`pr-tabpanel-${id}`} aria-labelledby={`pr-tab-${id}`} tabIndex={0} style={{ minWidth: 0, ...style }}>
      {children}
    </div>
  );
}
```

### Tabs の props

```ts
import * as React from "react";
import type { LucideIcon } from "lucide-react";

export interface TabsProps {
  items: { id: string; label: string; icon?: LucideIcon; count?: number; disabled?: boolean }[];
  value: string;
  onChange?: (id: string) => void;
  ariaLabel?: string;
  style?: React.CSSProperties;
}

/** @dsComponent */
export declare function Tabs(props: TabsProps): JSX.Element;

export interface TabPanelProps {
  id: string; value: string; children?: React.ReactNode; style?: React.CSSProperties;
}

/** @dsComponent */
export declare function TabPanel(props: TabPanelProps): JSX.Element;
```

---

## PageBody.jsx — **新規**

`PageBody` の本文は 1 枚の面です。直下の `Card` は箱ではなく、線と見出しで示します（`variant="plain"` が既定。`CardDepthContext`。README §4「`PageBody` / `Section`」。#6158）。下の見本は余白と幅だけを示します。

```jsx
import React from "react";

/**
 * PageHeader の直後に置く本文コンテナ。readme が規定していた
 * 「2rem の左右ガター / セクション間 1.5rem」の唯一の実装です。
 * これが無かったため 3 アプリがそれぞれ手書きしていました。
 *
 * `--content-max-width` (1440px) で計測幅を止めます。<main> が無制限に伸びると
 * 10 列の表が 2400px に広がり、目が行を追えません（視線移動限界は約 1000〜1200px）。
 * 表を画面幅いっぱいに出したい画面だけ `wide` を使います。
 */
export function PageBody({ wide = false, children, style }) {
  return (
    <div
      style={{
        display: "grid",
        gap: "var(--gap-stack)",
        alignContent: "start",
        width: "100%",
        maxWidth: wide ? "none" : "var(--content-max-width)",
        marginInline: wide ? 0 : "auto",
        boxSizing: "border-box",
        padding: "var(--page-gutter-y) var(--page-gutter-x)",
        minWidth: 0,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/**
 * 見出し付きのひとまとまり。カードを複数含む領域や、カードに入れるほどでもない
 * 領域に使います。見出しは --text-section-title（16px / 600）で、
 * ページタイトル 24px とカード見出し 14px の間の段を埋めます。
 */
export function Section({ title, description, actions, children, style }) {
  return (
    <section style={{ display: "grid", gap: "var(--space-3)", minWidth: 0, ...style }}>
      {title || actions ? (
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-4)", minWidth: 0 }}>
          <div style={{ minWidth: 0 }}>
            {title ? <h2 style={{ margin: 0, font: "var(--text-section-title)", color: "var(--color-fg)" }}>{title}</h2> : null}
            {description ? <p style={{ margin: "var(--space-1) 0 0", font: "var(--text-body)", color: "var(--color-fg-muted)" }}>{description}</p> : null}
          </div>
          {actions ? <div style={{ display: "flex", flexShrink: 0, alignItems: "center", gap: "var(--gap-action)" }}>{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}
```

### PageBody の props

```ts
import * as React from "react";

export interface PageBodyProps {
  /** 表を画面幅いっぱいに出す画面だけ true。既定は --content-max-width で止める。 */
  wide?: boolean;
  children?: React.ReactNode;
  style?: React.CSSProperties;
}

/** @dsComponent */
export declare function PageBody(props: PageBodyProps): JSX.Element;

export interface SectionProps {
  title?: string; description?: string; actions?: React.ReactNode;
  /** 見出しの id。節の aria-labelledby の既定にもなり、節を見出しの名前の region にする（#4558）。 */
  titleId?: string;
  children?: React.ReactNode; style?: React.CSSProperties;
}

/** @dsComponent */
export declare function Section(props: SectionProps): JSX.Element;
```

---

## PageHeader.jsx — 変更

```jsx
import React from "react";
import { Button } from "../core/Button.jsx";
import { Icon } from "../core/Icon.jsx";

/* アクションの並び順。右寄せグループなので、右端（＝最も押しやすい位置）に primary が来ます。
   旧構成は primary が左端で danger が右端＝最も破壊的な操作が最も押しやすい位置でした。
   danger は本来オーバーフローメニューに入れるべきものです（DropdownMenu 実装後に移行）。 */
const ORDER = { danger: 0, utility: 1, secondary: 2, primary: 3 };
const VARIANT = { primary: "primary", secondary: "secondary", utility: "secondary", danger: "danger" };
/** 操作のグループ。境界に区切り線を置く（buttons.md §5）。 */
const GROUP = { danger: "danger", utility: "utility", secondary: "work", primary: "work" };

/** Location trail for 3+ level flows. The last item is the current page. */
export function Breadcrumbs({ items = [], onNavigate }) {
  if (items.length === 0) return null;
  return (
    <nav aria-label="パンくず" style={{ display: "flex", alignItems: "center", font: "var(--text-meta)", color: "var(--color-fg-muted)" }}>
      <ol style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-1)", margin: 0, padding: 0, listStyle: "none" }}>
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <React.Fragment key={`${item.label}-${index}`}>
              <li>
                {item.href && !last ? (
                  <a href={item.href} onClick={onNavigate ? (event) => { event.preventDefault(); onNavigate(item.href); } : undefined} style={{ color: "inherit", textDecoration: "none" }}>{item.label}</a>
                ) : (
                  <span aria-current={last ? "page" : undefined} style={last ? { fontWeight: 500, color: "var(--color-fg)" } : undefined}>{item.label}</span>
                )}
              </li>
              {last ? null : <li aria-hidden="true" style={{ display: "flex", color: "var(--color-fg-subtle)" }}><Icon name="ChevronRight" size={14} /></li>}
            </React.Fragment>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * Every screen opens with this header (px-8 py-5 on --color-surface over a hairline).
 * 長い表でもタイトルと主要操作に手が届くよう `position: sticky` で上端に貼り付きます。
 * `tabs` に <Tabs> を渡すとヘッダー下端に吸い付きます（ビュー切替の唯一の置き場所）。
 * actions: [{ id, kind: "primary"|"secondary"|"utility"|"danger", label, icon?, onClick?, loading?, disabled? }]
 * 並びは danger → utility → secondary → primary（右端が primary）。
 * グループ（danger / utility / secondary + primary）の境界に区切り線を置く（buttons.md §5）。
 */
export function PageHeader({ title, subtitle, status, breadcrumbs, actions = [], tabs, wide = false, onNavigate }) {
  const ordered = actions.map((action, index) => ({ action, index })).sort((a, b) => ORDER[a.action.kind] - ORDER[b.action.kind] || a.index - b.index).map(({ action }) => action);
  /* ※ <header> は full-bleed（背景と罫線を画面幅いっぴいに伸ばす）、
     中身は PageBody と同じ計測コンテナに入れる。
     これがないと 1920px モニタでタイトルとカードの左端が 240px ずれます。
     wide は PageBody の wide と必ず揃えること。 */
  const measure = {
    width: "100%",
    maxWidth: wide ? "none" : "var(--content-max-width)",
    marginInline: wide ? 0 : "auto",
    boxSizing: "border-box",
    paddingInline: "var(--page-gutter-x)",
    minWidth: 0,
  };
  return (
    <header
      style={{
        position: "sticky",
        top: 0,
        zIndex: "var(--z-sticky)",
        display: "flex",
        flexDirection: "column",
        gap: tabs ? "var(--space-4)" : 0,
        padding: tabs ? "var(--space-6) 0 0" : "var(--space-6) 0 var(--space-3)",
        // タブの無い見出しの線は、本文をスクロールしたとき（data-scrolled）だけ出す（#6145）。
        borderBottom: tabs ? "1px solid var(--color-border)" : "1px solid transparent",
        background: "var(--color-surface)",
      }}
    >
      <div style={{ ...measure, display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-4)" }}>
        <div style={{ minWidth: 0, flex: "1 1 auto" }}>
          {breadcrumbs && breadcrumbs.length ? <div style={{ marginBottom: "var(--space-1-5)" }}><Breadcrumbs items={breadcrumbs} onNavigate={onNavigate} /></div> : null}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2-5)" }}>
            <h1 style={{ margin: 0, font: "var(--text-page-title)", color: "var(--color-fg)" }}>{title}</h1>
            {status || null}
          </div>
          {subtitle ? <p style={{ margin: "var(--space-1) 0 0", font: "var(--text-body)", color: "var(--color-fg-muted)" }}>{subtitle}</p> : null}
        </div>
        {ordered.length ? (
          <div role="group" aria-label="ページ操作" style={{ display: "flex", flexShrink: 0, alignItems: "center", gap: "var(--gap-action)" }}>
            {ordered.map((action, index) => (
              <React.Fragment key={action.id}>
              {index > 0 && GROUP[ordered[index - 1].kind] !== GROUP[action.kind] ? (
                <span aria-hidden className="pr-page-header__separator" />
              ) : null}
              <Button
                variant={VARIANT[action.kind]}
                icon={action.icon}
                loading={action.loading}
                disabled={action.disabled}
                onClick={action.onClick}
                iconOnly={!action.label}
                aria-label={action.label ? undefined : action.ariaLabel}
              >
                {action.label ? <span>{action.label}</span> : null}
              </Button>
              </React.Fragment>
            ))}
          </div>
        ) : null}
      </div>
      {tabs ? <div style={measure}>{tabs}</div> : null}
    </header>
  );
}
```

### PageHeader の props

```ts
import * as React from "react";
import type { LucideIcon } from "lucide-react";

export interface PageHeaderProps {
  title: string; subtitle?: string; status?: React.ReactNode;
  breadcrumbs?: { label: string; href?: string }[];
  /**
   * 詳細・作成・編集の画面の「一覧へ戻る」（#618）。タイトルの上の左端に ghost の sm ボタン（ArrowLeft）で出す。
   * actions に id: "back" の操作を入れない。2 階層のパンくずの代わり（3 階層以上だけ breadcrumbs）。
   */
  back?: { label: string; onClick: () => void; ariaLabel?: string; disabled?: boolean; testId?: string };
  /** 並びは danger → utility → secondary → primary（右端が primary）。詳細・作成・編集の画面は 変更を破棄（secondary）→ 保存（primary）。 */
  actions?: { id: string; kind: "primary" | "secondary" | "utility" | "danger"; label?: string; ariaLabel?: string; icon?: LucideIcon; onClick?: () => void; loading?: boolean; disabled?: boolean }[];
  /** <Tabs> を渡すとヘッダー下端に吸い付く。ビュー切替の唯一の置き場所。 */
  tabs?: React.ReactNode;
  /** PageBody の wide と必ず同じ値にする。ずらすと本文と左端が揃わない。 */
  wide?: boolean;
  onNavigate?: (href: string) => void;
}

/** @dsComponent */
export declare function PageHeader(props: PageHeaderProps): JSX.Element;

export interface BreadcrumbsProps {
  items: { label: string; href?: string }[]; onNavigate?: (href: string) => void;
}

/** @dsComponent */
export declare function Breadcrumbs(props: BreadcrumbsProps): JSX.Element;
```

---

## Button.jsx — 変更

```jsx
import React from "react";
import { Spinner } from "./Spinner.jsx";
import { Icon } from "./Icon.jsx";

/**
 * RAG / NL2SQL / Agent 共通の唯一のボタン。4 バリアント × 3 サイズ（32 / 36 / 40px）。
 *
 * ── アイコンの規約 ────────────────────────────────────────────────────────
 * `icon` に Lucide 名を渡します（子要素に <Icon> を直接書かない）。
 * 先頭スロットは常に 16px。`trailingIcon` は方向・開閉・外部リンクのみ
 * （chevron / ExternalLink）。アイコンを 2 つ持たせないこと。
 *
 * ── ローディングの規約 ──────────────────────────────────────────────────
 * `loading` 中は **先頭アイコンがスピナーに置き換わります**。
 *   - ラベルは変えません（「実行中…」に差し替えない）
 *   - したがって幅が変わらず、レイアウトが跳ねません
 *   - `aria-busy="true"` と `aria-disabled="true"` が自動で付きます。ネイティブの `disabled` は付けません
 *     （フォーカス中のボタンに disabled を付けるとフォーカスが body へ外れるため。#355）。
 *     クリック・Enter / Space・form の submit（暗黙の送信を含む）は止め、見た目は disabled と同じにします
 *   - `disabled` prop はネイティブの `disabled` のまま（loading と重なったら disabled を優先）
 * ★ 非同期の操作を起こすボタンは必ず `icon` を持たせてください（adherence の lint が検出します）。
 *   アイコンが無いとスピナーの分だけ幅が広がります。
 * ★ `variant="danger"` と `tone="danger"` は同時に指定できません（型で禁止。赤地に赤文字になる）。
 * 1 秒を超えて領域全体が待ちになる処理は、ボタンではなく領域側で
 * LoadingState を出します。
 */
export function Button({
  variant = "primary",
  size = "md",
  icon,
  trailingIcon,
  iconOnly = false,
  touchTarget = false,
  tone = "default",
  loading = false,
  disabled = false,
  pressed,
  type = "button",
  className = "",
  children,
  onClick,
  ...rest
}) {
  // disabled が優先。loading だけのときはフォーカスを保つため aria-disabled にしてクリックを止める。
  const busy = loading && !disabled;
  const classes = [
    "pr-button",
    `pr-button--${variant}`,
    size !== "md" && `pr-button--${size}`,
    iconOnly && "pr-button--icon",
    touchTarget && "pr-button--touch",
    tone === "danger" && "pr-button--danger-tone",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  // 先頭スロット: loading 中はスピナーがアイコンを置き換える（幅不変）。
  // icon が無いまま loading にするとスピナーの分だけ幅が広がる（規約違反）。
  // 寸法は sm / md / lg とも 16px。スピナーは fg-muted（disabled の地の上で 3:1 以上。README §4「Spinner」、#395）。
  const leading = loading ? <Spinner size={16} className="text-fg-muted" /> : icon ? <Icon name={icon} size={16} /> : null;

  return (
    <button
      type={type}
      className={classes}
      aria-busy={loading || undefined}
      aria-pressed={pressed}
      {...rest}
      disabled={disabled || undefined}
      aria-disabled={busy || undefined}
      onClick={busy ? (event) => { event.preventDefault(); event.stopPropagation(); } : onClick}
    >
      {leading}
      {children}
      {trailingIcon && !loading ? <Icon name={trailingIcon} size={16} /> : null}
    </button>
  );
}
```

### Button の props

```ts
import * as React from "react";
import type { LucideIcon } from "lucide-react";

/** variant="danger"（赤塗り）と tone="danger"（赤文字）の同時指定は禁止（赤地に赤文字になる）。 */
export type ButtonVariantToneProps =
  | { variant: "danger"; tone?: "default" }
  | { variant?: "primary" | "secondary" | "ghost"; tone?: "default" | "danger" };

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
   * 長いラベルを切らずに、置いた枠の幅で折り返す（#6054）。高さは内容に合わせて伸び、1 行のときは size の高さのまま。左寄せ。
   * 押すと移る先の名前（文書・条の名前など）のように、切ると残りを読む手段が無いラベルに使う。操作の名前には使わない。
   */
  wrap?: boolean;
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

## StatusBadge.jsx — 変更

```jsx
import React from "react";
import { Icon } from "./Icon.jsx";

const VARIANTS = {
  // 枠線は持たない（#6150）。先頭の値は強制カラーモードの枠線の色としてだけ残す。
  neutral: ["transparent", "var(--color-surface-hover)",   "var(--color-fg-muted)"],
  info:    ["transparent", "var(--color-info-subtle)",    "var(--color-info-fg)"],
  success: ["transparent", "var(--color-success-subtle)", "var(--color-success-fg)"],
  warning: ["transparent", "var(--color-warning-subtle)", "var(--color-warning-fg)"],
  danger:  ["transparent", "var(--color-danger-subtle)",  "var(--color-danger-fg)"],
};
/** @deprecated 旧 pending は warning と完全同値だった。warning を使うこと。 */
VARIANTS.pending = VARIANTS.warning;

/* 状態は色だけで表しません。success #047857 と danger #b91c1c は輝度がほぼ同じ
   （L=0.139 / 0.110）で、1型・2型色覚では見分けられないため、形（アイコン）で
   冗長に符号化します。強制カラーモードでも意味が残ります。 */
const VARIANT_ICON = {
  neutral: "Minus",
  info: "Info",
  success: "CircleCheck",
  warning: "TriangleAlert",
  danger: "CircleAlert",
};
VARIANT_ICON.pending = "History";

/**
 * State pill. Token tint without a border (#6150), so it follows the dark theme.
 * Apps map their domain enum (FileStatus, RunStatus, …) to a variant and pass a translated label.
 */
export function StatusBadge({ variant = "neutral", label, icon = true, style }) {
  const [, bg, fg] = VARIANTS[variant] || VARIANTS.neutral;
  const glyph = icon === true ? VARIANT_ICON[variant] || VARIANT_ICON.neutral : icon || null;
  return (
    <span
      data-status-variant={variant}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        whiteSpace: "nowrap",
        borderRadius: "var(--radius-pill)",
        background: bg,
        color: fg,
        gap: "var(--space-1)",
        padding: "var(--space-0-5) var(--space-2)",
        font: "var(--font-weight-medium) var(--font-size-xs) / var(--line-height-xs) var(--font-sans)",
        ...style,
      }}
    >
      {glyph ? <Icon name={glyph} size={14} aria-hidden="true" /> : null}
      {label}
    </span>
  );
}
```

### StatusBadge の props

```ts
import * as React from "react";
import type { LucideIcon } from "lucide-react";

export interface StatusBadgeProps {
  variant: "neutral" | "info" | "success" | "warning" | "danger" | /** @deprecated warning と同値 */ "pending";
  label: string;
  /** 既定 true（バリアント既定のアイコン）。LucideIcon で上書き、false で非表示。 */
  icon?: boolean | LucideIcon;
  style?: React.CSSProperties;
}

/** @dsComponent */
export declare function StatusBadge(props: StatusBadgeProps): JSX.Element;
```

---

## Pagination.jsx — 変更

```jsx
import React from "react";
import { Button } from "../core/Button.jsx";

/** Paging under a DataTable. Hidden when there is a single page. Default page size 10. */
export function Pagination({ page = 1, totalPages = 1, onPageChange, summary, pageIndicator, prevLabel = "前へ", nextLabel = "次へ" }) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label={pageIndicator || summary} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "var(--space-2)", font: "var(--text-meta)", color: "var(--color-fg-muted)" }}>
      <span className="tnum">{summary}</span>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--gap-action)" }}>
        <Button variant="ghost" size="sm" icon="ChevronLeft" disabled={page <= 1} onClick={() => onPageChange && onPageChange(page - 1)}>
          <span>{prevLabel}</span>
        </Button>
        {pageIndicator ? (
          <span className="tnum" style={{ display: "inline-flex", alignItems: "center", minHeight: 32, padding: "0 var(--space-1)", color: "var(--color-fg)" }}>{pageIndicator}</span>
        ) : null}
        <Button variant="ghost" size="sm" trailingIcon="ChevronRight" disabled={page >= totalPages} onClick={() => onPageChange && onPageChange(page + 1)}>
          <span>{nextLabel}</span>
        </Button>
      </div>
    </nav>
  );
}
```

---

> **packages/ui の追加（#265）。** 上の参照実装の props はそのまま。`usePagination(items, pageSize?, options?)` の `options` に
> `page` / `onPageChange`（制御式。ページ番号を作業状態に保持する。再取得で items が変わってもページを戻さない）と
> `resetKey`（この値が変わったときだけ 1 ページ目へ戻す）を足した。省略時は従来どおり items が変わると 1 ページ目へ戻る。
> サーバー側のページング（offset / limit / total）は `offsetPagination({ offset, limit, total, count })` で
> `page` / `totalPages` / `range` に直し、ページの移動は `offsetForPage(page, limit)` で offset に戻す。既定は `DEFAULT_PAGE_SIZE`（25。#1952 で 10 から変えた）。

> **packages/ui の変更（#1891。advanced pagination）。** 上の参照実装（前へ・「N / M ページ」・次へ）は、次の形に置き換えた。
> 既存の props の `summary` / `prevLabel` / `nextLabel` / `pageIndicator`（翻訳済みの文字列）は**削除**し、文言は `labels`
> （`Partial<PaginationLabels>`。製品は `paginationLabels()`）と `range` だけで渡す。
>
> ```text
> [1–25 / 123 件] [表示件数 25 件▾]            [«] [‹ 前へ] [ 1 ] / 5 ページ [次へ ›] [»]
>                                                      1〜5 のページ番号を入力してください（範囲の外のときだけ）
> ```
>
> ```ts
> <Pagination
>   page totalPages onPageChange          // 1-based
>   range?                                 // 左の「1–25 / 123 件」（区切りは en dash、桁区切り）
>   pageSize? pageSizeOptions? onPageSizeChange?  // 渡したときだけ表示件数の選択（選択肢 10 / 25 / 50 / 100・既定 25）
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
> - 1 ページ以下はページ送りを出さない。表示件数の選択があり、件数が最も少ない段より多いときだけ範囲と選択を出す
>   （`shouldShowPageSize`）。件数そのものは `ListToolbar` の `count`（`ListCount`）が出す。
> - `PAGE_SIZE_OPTIONS` は 10 / 25 / 50 / 100（以前は 10 / 50 / 100）。既定の表示件数 `DEFAULT_PAGE_SIZE` は 25（#1952）。`PageSizeSelect` の既定のラベルは「表示件数」、
>   幅は `xs`（以前は「1 ページの件数」・`sm`）。

---

## DataTable.jsx — 変更

```jsx
import React from "react";
import { Icon } from "../core/Icon.jsx";

/**
 * Every list and result set. text-xs body, no outer frame, surface header, rows at least --table-row-height
 * (dense: natural height, py-1.5), divide-border/70 rows, one border under the table. Replaces the hand-written <table>s in all three apps.
 * columns: [{ key, header, align?: "left"|"right", mono?, sortable?, render?(row) }]
 */
export function DataTable({ columns = [], rows = [], rowKey = "id", dense = false, sort, onSortChange, onRowClick, emptyText = "データがありません", loading = false, ariaLabel }) {
  const padY = dense ? "var(--space-1-5)" : "var(--space-1)";
  const cell = (column) => ({ height: dense ? undefined : "var(--table-row-height)", padding: `${padY} var(--space-3)`, textAlign: column.align === "right" ? "right" : "left" });
  return (
    <div style={{ overflowX: "auto", background: "var(--color-surface)" }}>
      <table aria-label={ariaLabel} style={{ width: "100%", borderCollapse: "collapse", borderBottom: "1px solid var(--color-border)", font: "var(--text-meta)", color: "var(--color-fg)" }}>
        <thead style={{ background: "var(--color-surface)", color: "var(--color-fg-muted)" }}>
          <tr>
            {columns.map((column) => {
              const active = sort && sort.key === column.key;
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}
                  style={{ ...cell(column), fontWeight: 600, whiteSpace: "nowrap" }}
                >
                  {column.sortable ? (
                    <button
                      type="button"
                      className="pr-sort-header"
                      data-align={column.align === "right" ? "right" : undefined}
                      onClick={() => onSortChange && onSortChange({ key: column.key, direction: active && sort.direction === "asc" ? "desc" : "asc" })}
                      style={{ color: active ? "var(--color-fg)" : "var(--color-fg-muted)" }}
                    >
                      {column.header}
                      <Icon name={active ? (sort.direction === "asc" ? "ArrowUp" : "ArrowDown") : "ArrowUpDown"} size={14} />
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading
            ? [0, 1, 2].map((index) => (
                <tr key={index} style={{ borderTop: "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)" }}>
                  {columns.map((column) => (
                    <td key={column.key} style={cell(column)}>
                      <span className="pr-pulse" style={{ display: "block", height: "1rem", borderRadius: "var(--radius-sm)", background: "color-mix(in srgb, var(--color-fg-muted) 40%, transparent)" }} />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row, index) => (
                <tr
                  key={row[rowKey] ?? index}
                  className={onRowClick ? "pr-row-hover" : undefined}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  style={{ borderTop: "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)", cursor: onRowClick ? "pointer" : undefined }}
                >
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={column.align === "right" ? "tnum" : undefined}
                      style={{ ...cell(column), overflowWrap: "normal", fontFamily: column.mono ? "var(--font-mono)" : undefined }}
                    >
                      {column.render ? column.render(row) : row[column.key]}
                    </td>
                  ))}
                </tr>
              ))}
          {!loading && rows.length === 0 ? (
            <tr>
              <td colSpan={Math.max(columns.length, 1)} style={{ padding: "var(--space-6) var(--space-3)", textAlign: "center", color: "var(--color-fg-muted)" }}>{emptyText}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
```

> **packages/ui の追加 props（一覧用、platform #56）。** 上の参照実装に無い、業務一覧の手書き `<table>` を置き換えるための props です。すべて optional で、渡さなければ出力は変わりません。
>
> | prop | 役割 |
> |---|---|
> | `stickyHeader` | `thead` をスクロール領域の上端に固定する。罫線は th の内側（inset shadow）に持たせ、スクロールしても消えない |
> | `visibleRows` / `fillVisibleRows` | `number` か `{ base, md }`（md = 48rem 以上）。表頭 + 先頭 N 行の**実測高さ**でスクロール領域の `max-height`（fill では `height`）を決める。2 行セルで行高が変わっても N 行ちょうどが見える |
> | `scrollAriaLabel` / `scrollTestId` | スクロール領域を `role="region"` + `tabIndex=0` + フォーカスリングにする（WCAG 2.1.1 キーボードでスクロール） |
> | `selectedRowKey` | master-detail で表示中の行。`aria-current="true"` + `bg-accent-subtle` + 先頭セルの左バー（0.25rem、`--color-accent-fg`。選択を色の差だけで示さない = WCAG 1.4.1）+ `data-surface-tint="accent"`（行内の `fg-muted` / `accent-fg` を淡青面用に深くする = 4.5:1）。全行に `data-selected` |
> | `isRowSelected` | チェックボックスの複数選択。背景・左バー・`data-surface-tint` だけ付け、状態はチェックボックスが伝える |
> | `onRowClick` | マウス操作の補助。行内の button / a / input / label 等のクリックでは発火しない。キーボード用に行内の button も置く |
> | `rowProps` | 行の `className` / `aria-label` / `data-testid` |
> | `renderRowDetail` | 行の直後に全幅の補足行（分析結果など）。`visibleRows` の計測では直前の行に含める |
> | `columns[].rowHeader` | `<th scope="row">` で描画する |
> | `tableClassName` / `loadingRows` | `table-fixed` や `min-w-*`、スケルトン行数 |
>
> 並べ替えヘッダーは折り返さず（`white-space: nowrap`）、当たり判定の高さは `--button-height-sm`（タッチ端末では 44px）です。

---

## Sidebar.jsx — 変更

```jsx
import React from "react";
import { Icon } from "../core/Icon.jsx";

const reveal = (collapsed) => ({ opacity: collapsed ? 0 : 1, transition: "opacity var(--duration-reveal) var(--ease-out)" });

/**
 * Collapsible dark navigation shared by all products. Only `product` (second line of the
 * wordmark), `sections` and the account in the footer differ between RAG / NL2SQL / Agent.
 * sections: [{ key, title, collapsed?, items: [{ href, label, sidebarLabel?, icon }] }]
 * account: { name, roles } — renders SidebarAccountFooter (PROPOSED shared footer).
 */
export function Sidebar({ product, sections = [], currentPath, collapsed = false, onToggleCollapsed, onToggleSection, onNavigate, account, theme = "light", onToggleTheme, onLogout }) {
  const isActive = (href) => currentPath === href || (currentPath || "").startsWith(href + "/");
  return (
    <aside
      aria-label="サイドナビゲーション"
      data-state={collapsed ? "collapsed" : "expanded"}
      style={{ display: "flex", flexDirection: "column", flexShrink: 0, height: "100%", width: collapsed ? "var(--sidebar-width-collapsed)" : "var(--sidebar-width)", overflow: "hidden", background: "var(--color-surface)", color: "var(--color-fg-muted)", fontFamily: "var(--font-sans)", transition: "width var(--duration-enter) var(--ease-out)" }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: collapsed ? "center" : "space-between", height: "var(--sidebar-header-height)", flexShrink: 0, padding: collapsed ? "0 var(--space-2)" : "0 var(--space-3)", borderBottom: "1px solid var(--color-border)" }}>
        {collapsed ? null : (
          <div title={`Production Ready ${product}`} style={{ minWidth: 0, flex: 1, padding: "0 var(--space-2)", color: "var(--color-fg)", ...reveal(collapsed) }}>
            <span style={{ display: "block", whiteSpace: "nowrap", fontSize: "var(--font-size-base)", lineHeight: "1.25rem", fontWeight: 600 }}>Production Ready</span>
            <span style={{ display: "block", whiteSpace: "nowrap", fontSize: "var(--font-size-xs)", lineHeight: "var(--line-height-xs)", fontWeight: 600, color: "var(--color-fg-muted)" }}>{product}</span>
          </div>
        )}
        <button type="button" className="pr-nav-row" onClick={onToggleCollapsed} aria-label={collapsed ? "サイドバーを展開" : "サイドバーを折りたたむ"} aria-expanded={!collapsed} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: "2.75rem", height: "2.75rem", flexShrink: 0, border: 0, borderRadius: "var(--radius-md)", background: "transparent", color: "var(--color-fg-muted)", cursor: "pointer" }}>
          <Icon name={collapsed ? "PanelLeftOpen" : "PanelLeftClose"} size={18} />
        </button>
      </div>

      <nav style={{ flex: 1, minHeight: 0, overflowX: "hidden", overflowY: "auto", padding: collapsed ? "var(--space-3) var(--space-2)" : "var(--space-3)" }}>
        {sections.map((section) => {
          const expanded = collapsed || !section.collapsed;
          const containsActive = section.items.some((item) => isActive(item.href));
          return (
            <div key={section.key} style={{ marginBottom: collapsed ? "var(--space-3)" : "var(--space-4)" }}>
              {collapsed ? null : (
                <button type="button" className="pr-nav-row" aria-expanded={expanded} onClick={() => onToggleSection && onToggleSection(section.key)} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-2)", width: "100%", padding: "var(--space-1) var(--space-3)", border: 0, borderRadius: "var(--radius-md)", background: "transparent", color: "var(--color-fg-subtle)", font: "var(--font-weight-semibold) var(--font-size-xs) / var(--line-height-xs) var(--font-sans)", letterSpacing: "0.025em", cursor: "pointer" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: "var(--space-1-5)", minWidth: 0 }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{section.title}</span>
                    {!expanded && containsActive ? <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: "var(--radius-pill)", background: "var(--color-accent-emphasis)" }} /> : null}
                  </span>
                  <Icon name="ChevronDown" size={14} style={{ transform: expanded ? "none" : "rotate(-90deg)", transition: "transform var(--duration-enter) var(--ease-out)" }} />
                </button>
              )}
              {expanded ? (
                <ul style={{ margin: 0, padding: collapsed ? 0 : "var(--space-1) 0 0", listStyle: "none", display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
                  {section.items.map((item) => {
                    const active = isActive(item.href);
                    return (
                      <li key={item.href}>
                        <a
                          href={item.href}
                          className="pr-nav-row"
                          aria-current={active ? "page" : undefined}
                          aria-label={collapsed ? item.label : undefined}
                          title={item.label}
                          onClick={onNavigate ? (event) => { event.preventDefault(); onNavigate(item.href); } : undefined}
                          style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: collapsed ? "center" : "flex-start", gap: "var(--space-2-5)", height: "var(--nav-item-height)", padding: collapsed ? 0 : "0 var(--space-3)", overflow: "hidden", borderRadius: "var(--radius-md)", color: "inherit", textDecoration: "none", font: "var(--text-body)" }}
                        >
                          {active ? <span aria-hidden="true" style={{ position: "absolute", left: 0, top: "50%", width: "0.25rem", height: "1.25rem", transform: "translateY(-50%)", borderRadius: "0 9999px 9999px 0", background: "var(--color-accent-emphasis)" }} /> : null}
                          <Icon name={item.icon} size={18} />
                          {collapsed ? null : <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.sidebarLabel || item.label}</span>}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          );
        })}
      </nav>

      {account ? <SidebarAccountFooter account={account} collapsed={collapsed} theme={theme} onToggleTheme={onToggleTheme} onLogout={onLogout} /> : null}
    </aside>
  );
}

/** PROPOSED shared footer: user + roles, logout, theme toggle. Replaces three app-specific footers. */
export function SidebarAccountFooter({ account, collapsed = false, theme = "light", onToggleTheme, onLogout }) {
  const row = { display: "flex", alignItems: "center", gap: "var(--space-2-5)", height: "var(--nav-item-height)", border: 0, borderRadius: "var(--radius-md)", background: "transparent", color: "inherit", font: "var(--text-body)", cursor: "pointer" };
  return (
    <div style={{ borderTop: "1px solid var(--color-border)", padding: collapsed ? "var(--space-3) var(--space-2)" : "var(--space-3)" }}>
      {collapsed ? null : (
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2-5)", minHeight: "var(--nav-item-height)", padding: "var(--space-2) var(--space-3)" }}>
          <Icon name="UserRound" size={18} />
          {/* 1 行目はログイン ID（local の DEBUG は表示名。#1696）、2 行目はロールの表示名（code ではない）。各行は 1 行で省略記号で切り、全文は各行の title（#1644）。
              容れ物は flex: 1 + minWidth: 0、外側の grid の列は minmax(0, 1fr)（auto の列は名前の全幅まで広がり、省略記号が出ずに切れる）。 */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div title={account.name} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", font: "var(--text-label)", color: "var(--color-fg)" }}>{account.name}</div>
            {account.roles ? <div title={account.rolesLabel ?? account.roles} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", font: "var(--text-meta)", color: "var(--color-fg-subtle)" }}>{account.roles}</div> : null}
          </div>
        </div>
      )}
      <div style={{ display: "flex", flexDirection: collapsed ? "column" : "row", gap: "var(--space-1)" }}>
        <button type="button" className="pr-nav-row" onClick={onLogout} aria-label="ログアウト" style={{ ...row, flex: 1, justifyContent: collapsed ? "center" : "flex-start", padding: collapsed ? 0 : "0 var(--space-3)" }}>
          <Icon name="LogOut" size={18} />
          {collapsed ? null : <span>ログアウト</span>}
        </button>
        <button type="button" className="pr-nav-row" onClick={onToggleTheme} aria-label={theme === "dark" ? "ライトテーマに切り替え" : "ダークテーマに切り替え"} style={{ ...row, justifyContent: "center", width: collapsed ? "100%" : "var(--nav-item-height)", padding: 0, border: "1px solid var(--color-border)" }}>
          <Icon name={theme === "dark" ? "Sun" : "Moon"} size={18} />
        </button>
      </div>
    </div>
  );
}
```

---

## AppShell.jsx — 変更

```jsx
import React from "react";

/** Full-height shell: Sidebar slot on the left, one scrolling main region. Required in every app. */
export function AppShell({ sidebar, children, style }) {
  return (
    <div style={{ display: "flex", width: "100%", height: "100vh", overflow: "hidden", position: "relative", background: "var(--color-canvas)", color: "var(--color-fg)", fontFamily: "var(--font-sans)", ...style }}>
      <a className="pr-skip-link" href="#pr-main">本文へスキップ</a>
      {sidebar}
      <main id="pr-main" tabIndex={-1} style={{ display: "flex", minWidth: 0, flex: 1, flexDirection: "column", overflowY: "auto" }}>{children}</main>
    </div>
  );
}
```

### md 未満のナビのドロワー（#367。案 A に決定）

上の参照実装は md 以上の形です。`packages/ui` の `AppShell` は、md 未満（`NAV_DRAWER_QUERY` = `(max-width: 767px)`）で次の形に切り替えます。製品のコードは変えません（`sidebar` スロットの `Sidebar` をそのまま渡す）。

```tsx
<div data-nav-mode="drawer" className="flex h-screen flex-col">          {/* md 未満だけ縦並び */}
  <a className="pr-skip-link" href="#pr-main" inert={open}>本文へスキップ</a>
  <div data-testid="nav-drawer-bar">              {/* 本文のスクロールの外。landmark にしない */}
    <Button variant="ghost" iconOnly touchTarget icon={Menu}
      aria-label="メニュー" aria-expanded={open} aria-controls={drawerId} />
    {/* 製品名（Sidebar の title を context で受け取る） */}
  </div>
  <main id="pr-main" tabIndex={-1} inert={open}>{children}</main>
  <div aria-hidden className="fixed inset-0 z-[var(--z-scrim)] bg-[var(--scrim)]" onClick={close} />
  <div id={drawerId} role="dialog" aria-modal="true" aria-label="メニュー" inert={!open}
    className="fixed inset-y-0 left-0 z-[var(--z-dialog)] …">                {/* Escape / Tab の閉じ込め / リンクのクリックで閉じる */}
    {sidebar}                                                             {/* 展開して描き、折りたたみボタンの代わりに「メニューを閉じる」 */}
  </div>
</div>
```

| 振る舞い | 内容 |
|---|---|
| 開く | 「メニュー」ボタン。ドロワーの閉じるボタンへフォーカス |
| 閉じる | 閉じるボタン・Escape・scrim のタップ・ナビのリンクの選択（今のページでも）・`currentPath` の変化。閉じたら「メニュー」ボタンへフォーカスを戻す（画面を移ったときは製品の画面遷移のフォーカスが本文へ移す）。離脱の確認をキャンセルしたときは開いたまま |
| フォーカス | Tab / Shift+Tab はドロワーの中で回る。背面は `inert`（本文へスキップ・上端のバー・`<main>`） |
| スクロール | 開いている間は `<main>` のスクロールを止め、scrim は `touch-action: none`、ドロワーのナビは `overscroll-behavior: contain` |
| モーション | transform 200ms ease-out。`prefers-reduced-motion` では動かさない |
| 状態 | ドロワーの開閉は保持しない（画面を開いた時は閉じている）。ui-store の `sidebarCollapsed`（md 以上の選好）は変えない |

| props / export | 型 | 説明 |
|---|---|---|
| `navDrawerLabels` | `{ menu: string; close: string }` | 既定 `DEFAULT_NAV_DRAWER_LABELS`（「メニュー」「メニューを閉じる」）。翻訳済みの文言で上書きする |
| `useSidebarCollapsed(collapsed)` | `(boolean) => boolean` | サイドバーの `footer` に置く部品が使う。ドロワーの中では `false`（展開）。`SidebarAccountFooter` と `SidebarAccountSection` は対応済み |
| `NAV_DRAWER_QUERY` | `string` | ドロワーにする幅のメディアクエリ |

Playwright では、`data-testid` の `nav-drawer-bar` / `nav-drawer-trigger` / `nav-drawer` / `nav-drawer-close` / `nav-drawer-scrim` か、role（`button` の「メニュー」、`dialog` の「メニュー」）で操作します。md 未満でサイドナビのリンクを押す spec は、先に「メニュー」を開きます（各製品の e2e の `openSidebarNav(page)`。RAG は `e2e/_helpers.ts`、NL2SQL は `tests/e2e/_helpers/sidebar-nav.ts`、Agent は `e2e/fixtures/nav.ts`）。

---
