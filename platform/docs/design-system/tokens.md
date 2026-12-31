---
title: "デザインシステムのトークン（README §2・§3・§5・§6: 色の 3 層・タイプスケール・トークン名の対応表・新規トークン）"
version: 1.3.0
status: approved
owner: platform
created: 2026-12-07
updated: 2026-12-31
---

# デザインシステムのトークン（README §2・§3・§5・§6）

> [デザインシステムの正本（README.md）](./README.md) から分けた文書（#6157）。**節の番号と見出しは分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「README §2 / §3 / §5 / §6「…」」は、この文書の同じ名前の節を指す。規則の文は移しただけで変えていない。
> 値の正は実ソース `platform/packages/ui/src/styles/tokens/`。部品ごとの決定は README §4（[decisions-layout.md](./decisions-layout.md)・[decisions-controls.md](./decisions-controls.md)・[decisions-lists-chat.md](./decisions-lists-chat.md)）、意図的な見た目の変更は README §7（[visual-changes.md](./visual-changes.md)）。

## 2. 柱 A — 色トークンの3層化

移行の前の構成の問題（12 件。1 層のトークン・`.dark` の全値の手書きの複製・コントラストの不足など）は [保管した記録](../archive/design-system-token-migration.md) にある。下は今の構成。

### アーキテクチャ

```
TIER 1   tokens/palette.css         原色。--neutral-0…1000 / --blue-* / --green-* / --amber-* / --red-*
                                    ★ コンポーネントから参照禁止。ランプ上の位置だけが意味を持つ
TIER 2   tokens/colors.css          --color-surface / --color-fg-muted / --color-border-control …
                                    ★ アプリとコンポーネントが参照してよいのはここだけ
TIER 2.5 [data-surface="inverted"]  常に暗い面（サイドバー・狭い画面の上端のバー・ツールチップ。#6239）
         [data-surface="code"]      常に暗い面（SQL / ログ）
         [data-surface-tint="accent|info|success|warning|danger|neutral"]
                                    淡い色の面の上の文字だけを深くする（DataTable の選択行・StatusBadge・Banner など）
TIER 3   packages/ui の部品         hover / focus / disabled の状態のみ。Tailwind のユーティリティで TIER 2 のみ参照
         tokens/a11y.css            forced-colors / prefers-contrast の応答層（最後に @import）
```

**命名規約:** `--color-<category>-<role>[-<state>]`
`category` = `canvas | surface | fg | border | accent | success | warning | danger | info | focus`

### テーマ切替は `color-scheme` 一本

各トークンは CSS の `light-dark()` で **1宣言＝両テーマ**を解決します。`.dark` に全値を複製する運用は廃止。

```html
<html>                     <!-- ライト（既定） -->
<html class="light">       <!-- ライト（明示。旧 API。既存3アプリ互換） -->
<html data-theme="dark">   <!-- ダーク -->
<html class="dark">        <!-- ダーク（旧 API。既存3アプリ互換） -->
<html data-theme="auto">   <!-- OS 設定に追従（新機能） -->
```

```css
:root                        { color-scheme: light; }
[data-theme="light"], .light { color-scheme: light; }
[data-theme="dark"],  .dark  { color-scheme: dark;  }
[data-theme="auto"]          { color-scheme: light dark; }
```

**ブラウザ要件:** `light-dark()` は Chrome 123+ / Safari 17.5+ / Firefox 120+。**社内の対応ブラウザ下限がこれを下回る場合は [README](./README.md) §8-B のフォールバックを使ってください。**

### 面スコープ（最重要の再利用ポイント）

```jsx
<div data-surface="inverted">
  <Button variant="secondary">最新情報を取得</Button>   {/* 追加コード0行で暗い面用の見た目になる */}
</div>
```

スコープは `color-scheme: dark` ごと差し替えるため、**明示的に上書きしていないトークンも自動的にダーク値になります**。これが `#ffffff` 直書きを全廃できた理由です。

---

## 3. 柱 B — タイプスケールと単位の境界

### 規約（新設）

> **文字サイズとコントロール高さは px（ルート非依存）。余白とレイアウト寸法は rem（14px ルート）。**

文字も rem だった旧構成では、`html { font-size: 14px }` のため本文 0.875rem = **12.25px**、表・メタ 0.75rem = **10.5px** になっていました。業界下限（本文 14px・補助 12px）を割っており、**日本語は同 px でもラテン文字より小さく見える**（字面率が高く画数が多い）ため、実際の可読性が最も低い箇所でした。

**ルート 14px は維持します**（3アプリが Tailwind の rem ユーティリティを直接使っているため）。したがって**余白は一切動きません**。

### 間隔の 4 段と余白の 3 種類（#7515）

間隔は、向きではなく並ぶものの関係で選ぶ。値は部品が持ち、画面側は書かない（[D-7515](../../../docs/decisions/D-7515-spacing-owned-by-components.md)）。

| 段（`SpaceStep`） | 値 | 関係 |
|---|---|---|
| `text` | 0.25rem | ひと続きの文字（見出しと補足など） |
| `action` | 0.5rem | ボタンどうし、アイコンと文字 |
| `block` | 1rem | カードの中のまとまりどうし |
| `section` | 1.5rem | カードどうし、ページの節、2 列の入力欄の列の間 |

余白は、カード 1.25rem・カードの中の枠 0.75rem・一覧の行と小さい項目 0.75rem × 0.5rem。

段と余白は Tailwind のクラスの名前にもある（`tokens.css` の `--gap-*`・`--space-*`・`--padding-*`。`--spacing-*` に置くと `inline-block` が幅の指定と重なる）。`gap-action`・`gap-x-section`・`space-y-block` のように書き、余白は `p-card`・`p-frame`・`px-frame py-action` と書く。

### 新しいスケール

| トークン | 値 | 用途 | 旧 |
|---|---|---|---|
| `--text-page-title` | 24px / 600 / 32 | ページタイトル（#6145。旧 20px / 700 / 28） | 17.5px |
| `--text-section-title` | 16px / 600 / 24 | **セクション見出し（実質新設）** | 14px / 700・未使用 |
| `--text-card-title` | 14px / 600 / 20 | カード見出し | 12.25px |
| `--text-body` | 14px / 400 / 20 | 本文 | 12.25px |
| `--text-label` | 14px / 500 / 20 | ラベル・ボタン | 12.25px |
| `--text-meta` | 12px / 400 / 16 | 表・メタ・バッジ・パンくず | **10.5px** |
| `--text-code` | 13px / 400 / 1.6 | SQL・ID・ログ | 13px |

太さは 400 / 500 / 600 の 3 段です。700 以上（`font-bold`）は使いません（#6164。見出しの段より重い太さを混ぜない。lint が検出します）。

**階層が実質2段から4段になりました。** 旧構成はページ副題（12.25px）とカード見出し（12.25px）が同サイズで、「ページ > セクション > カード > 行」の4階層を表現できていませんでした。

### アイコン寸法（4段に統合）

旧構成は 13 / 15 / 16 / 18 / 22 / 24 の6値が JSX にマジックナンバーで散在。**Lucide は 2px ストロークなので奇数 px はサブピクセルでボケます。**

```
--icon-sm: 14px     密なセル、パンくず
--icon-md: 16px     ボタン、トースト、インライン、nav 行
--icon-lg: 20px     カード見出し、アカウント欄
--icon-state: 24px  空/エラー状態の大アイコン
```

### 文字の横のアイコン（新設。#2371）

| 決定 | 理由 |
|---|---|
| 文字に添えるアイコン（開閉の印・処理の経過の段の状態・補足の行の印・バッジのアイコン）は文字の大きさにそろえる: `text-xs` は 12px、`text-sm` は 14px（`TEXT_ICON_SIZE`。`--font-size-xs` / `--font-size-sm`） | 印が文字より大きいと行の中で目立ち、行の高さもずれる |
| 置き場所は `.pr-icon-line`（文字の 1 行目の行の高さ `1lh` の箱の縦の中央）。行は `items-start` にし、折り返した文字・補足のある見出しでも 1 行目に合わせる。1 行の見出しを最小の高さの中央に置くときは、行の高さを引いた残りを上下の余白にする（`Disclosure` の summary） | 固定の `h-5`（ルート 14px で 17.5px）や `mt-0.5` は、行の高さ（`--line-height-sm` 20px・`leading-relaxed`）と合わず、アイコンが文字の中心より上下にずれた。`items-center` は折り返した文字のまとまりの中央に来る |
| 例外: 状態を知らせる `Banner` / `Toast` / `FormStatus` と `Button` のアイコンは 16px（`--icon-md`）のまま、置き場所だけ `.pr-icon-line`。欄の下の案内・警告は `FormStatus size="xs"`（説明と同じ `text-xs`・12px・標準の太さ）にそろえ、`className="text-xs"` で字だけ小さくしない（#6255）。見出しと説明の 2 行のまとまりの横の印の箱（アイコンの入った 32〜40px の箱・グラフの節点・利用者のアイコン）は 2 行の中央に置き、`data-icon-align-skip` を付ける | 状態の印は目立たせる。箱はまとまり全体の印 |
| e2e は `platform/packages/ui/e2e/layout-checks.ts` の `findIconTextMisalignment(page, { root })`（アイコンの縦の中心と、隣の文字の 1 行目の中心のずれが 1px を超えたものを返す）で確かめる | 目で見て気づきにくい 1〜2px のずれを、画面ごとに数値で止める |

---

## 5. トークン名の対応表（機械置換可）

旧名のトークンと旧名のユーティリティ（`bg-card` など）は削除済みで、互換層 `compat.css` も無い（platform #44。`platform/packages/ui/tests/tokens-css.test.ts` が、互換層が無いことを確かめる）。旧名は adherence の lint が検出する。検出されたら、この表で新名に直す（長い名前を先に当てる）。

| 旧 | 新 |
|---|---|
| `--primary-fill-foreground` | `--color-fg-on-accent` |
| `--primary-foreground` | `--color-fg-on-accent` |
| `--primary-fill` | `--color-accent-emphasis` |
| `--primary` | `--color-accent-fg` ※文脈判断 |
| `--sidebar-foreground` | （スコープが供給）`--color-fg-muted` |
| `--sidebar-active` | `--color-accent-emphasis` |
| `--sidebar` | `--color-sidebar` |
| `--success-fill` | `--color-success-emphasis` |
| `--success-bg` | `--color-success-subtle` |
| `--success` | `--color-success-fg` |
| `--warning-bg` | `--color-warning-subtle` |
| `--warning` | `--color-warning-fg` |
| `--danger-fill` | `--color-danger-emphasis` |
| `--danger-bg` | `--color-danger-subtle` |
| `--danger` | `--color-danger-fg` |
| `--info-bg` | `--color-info-subtle` |
| `--info` | `--color-info-fg` |
| `--control-border` | `--color-border-control` |
| `--button-border` | `--color-border-control` |
| `--border` | `--color-border` |
| `--card` | `--color-surface` |
| `--background` | `--color-canvas` ※文脈判断 |
| `--foreground` | `--color-fg` |
| `--muted` | `--color-fg-muted` |
| `--ring` | `--color-focus-ring` |
| `--disabled-bg` | `--color-surface-disabled` |
| `--disabled` | `--color-fg-disabled` |
| `--code-fg` | （スコープが供給）`--color-fg` |
| `--code` | `--color-code-canvas` |
| `--graph-*` | `--color-graph-*` |
| （新設。#7267） | `--color-chart-1`〜`--color-chart-8`（数値のグラフの系列・円の区分。この順に使い、模様・印・番号を併せる） |
| `--z-overlay` | `--z-dialog` / `--z-toast` / `--z-dropdown`（用途で振り分け） |

### 機械置換できない3件 — 必ず目視

**`--primary`** — 文字色と塗り背景の両方に使われていました。
- 文字・アイコン・リンク → `--color-accent-fg`（淡青面に載せるなら `--color-accent-fg-strong`）
- 背景の塗り（ボタン、アクティブな nav 行、選択中のチップ） → `--color-accent-emphasis`

**`--background`** — ページ地と hover 面の両方に使われていました。
- ページ / シェルの地 → `--color-canvas`
- 表頭、入力の窪み、処理中の枠 → `--color-surface-sunken`（表頭は #6239）
- 行 hover、メニュー行 hover → `--color-surface-hover`

**`--z-overlay`** — 用途で7段に分かれました（下記）。

---

## 6. 新規トークン（旧構成に対応物なし）

### 面と段 (elevation)

**ライトは影で、ダークは面の明度で段を作ります。** ダークで影がほぼ見えないのは物理的事実です。**この順序を崩さないこと。**

地（canvas）は面（surface）より 1 段沈めた灰色で、本文の区画（`Card`）・表・一覧の列は白い箱として地の上に載せます（#6241。ライトは `--neutral-50` と白、ダークは `--neutral-950` と `--neutral-900`）。ページの見出し（`PageHeader`）は面と同じ色の帯で、本文とは下の線で区切ります。箱の中の区切りは余白と細い線（`--color-border`）で示し、箱の中に箱を重ねません（[decisions-layout.md](./decisions-layout.md)「灰色の地（`bg-surface-sunken`）の使い分け」）。

| トークン | light | dark | 用途 |
|---|---|---|---|
| `--color-canvas` | `#f7f8fa` | `#101318` | ページ / シェルの地（面より 1 段沈める。#6241） |
| `--color-surface` | `#ffffff` | `#181c23` | カード・パネル |
| `--color-surface-raised` | `#ffffff` | `#20252e` | popover, dropdown, toast |
| `--color-surface-overlay` | `#ffffff` | `#272d38` | dialog, command palette |
| `--color-surface-sunken` | `#f7f8fa` | `#101318` | 窪み、処理中の枠 |
| `--color-surface-hover` | `#f2f4f7` | `#20252e` | 行 hover |
| `--color-surface-disabled` | `#f2f4f7` | `#252b34` | 無効コントロールの地 |

影も両テーマで値が変わります（`tokens/elevation.css`）。ダークでは `rgb(0 0 0 / .45〜.70)` まで濃くしたうえで、**必ず `-raised` / `-overlay` と併用**してください。影だけでは段になりません。

### 文字 (4段)

| トークン | light | dark | コントラスト(light) | 用途 |
|---|---|---|---|---|
| `--color-fg` | `#1c1e21` | `#f2f4f7` | 15.3:1 | 本文・見出し |
| `--color-fg-muted` | `#6b7280` | `#b2bac5` | 4.61:1 | 副次テキスト、**プレースホルダ** |
| `--color-fg-subtle` | `#9aa4b2` | `#747f8e` | 2.6:1 | **装飾グリフ専用**（パンくずの `›`）。文章に使わない |
| `--color-fg-disabled` | `#8893a3` | `#747f8e` | 3.10:1 | 無効テキスト |
| `--color-fg-on-accent` | `#ffffff` | `#ffffff` | — | アクセント塗りの上 |
| `--color-fg-on-emphasis` | `#ffffff` | `#ffffff` | — | 状態色塗りの上 |

### 罫線 (3段) — ★本移行の中核

| トークン | light | dark | コントラスト | 要件 | 使う場所 |
|---|---|---|---|---|---|
| `--color-border` | `#e3e6ea` | `#343b46` | 1.25:1 | **なし（装飾）** | カード縁、表の罫線、ヘッダー下線、区切り |
| `--color-border-strong` | `#cfd5dd` | `#4a5260` | 1.6:1 | なし | 読ませたい区切り、入れ子の境界 |
| `--color-border-control` | `#8893a3` | `#5d6878` | **3.10 / 3.04:1** | **WCAG 1.4.11 で 3:1 必須** | 入力欄、セレクト、secondary ボタン、チップ = **「押せる／入力できる」ものの輪郭** |

**ボタンの枠線の方針（明文化）**
- `primary` / `danger`（塗り）→ `border: 1px solid transparent`。**透明な枠線を必ず残す**（secondary と並べた時の 1px ズレ防止）
- `secondary`（白地）→ `border-color: var(--color-border-control)`。**枠線は残す。** 白カード上でゴーストだけにすると「押せる」affordance が失われます
- `ghost` → 枠線なし
- **入力欄と secondary ボタンは同一トークン。** これで「隣り合う操作要素の枠線が2.5倍違う」問題が消えます

### アクセントと情報色 — ★青を1色相に統合

| トークン | light | dark |
|---|---|---|
| `--color-accent-fg` | `#1a73c1` (4.94:1) | `#69adff` (7.4:1) |
| `--color-accent-fg-strong` | `#155a97` (7.15:1) | `#7cbbff` |
| `--color-accent-emphasis` | `#1a73c1` | `#286abd` |
| `--color-accent-emphasis-hover` | 88% mix with `#000` | 同 |
| `--color-accent-emphasis-active` | 76% mix with `#000` | 同 |
| `--color-danger-emphasis-hover` | `--color-danger-emphasis` の 88% mix with `#000`（`Button` danger の hover） | 同 |
| `--color-danger-emphasis-active` | 同 76% mix with `#000`（押下） | 同 |
| `--color-accent-muted` | emphasis 12% on surface | **22%** |
| `--color-accent-subtle` | emphasis 8% on surface | **16%** |

情報色 `#1d4ed8`（紫寄りの別の青）を**廃止**し、`--color-info-fg` をアクセントと**同一色相**の `--blue-650 #155a97` にしました（淡青面上 5.84:1、白上 7.15:1）。**色相は1つ、明度で役割を分ける**のが標準解です。

暗い面ではトーンが沈むため、`-muted` / `-subtle` の混合率をダークで上げています。塗りの上の文字は常に `--color-fg-on-accent`（白・両テーマ 4.9:1 以上）。**製品ごとのアクセント色は作らない。**

**淡い色の面の上の文字（`[data-surface-tint]`、platform #64 / #1671）。** 淡い色の面（`--color-accent-subtle` / `-muted` と、状態色の `--color-<s>-subtle`）の上では、ライトの `--color-fg-muted`（#6b7280）が accent 4.36 / info 3.96 / success 4.26 / warning 4.34 / danger 3.96:1、`--color-accent-fg` が 4.03〜4.43:1 に下がり AA を満たしません。他の系統の淡い面に載せた success / warning の文字（info の面の上の warning 4.12:1 など）も同じです。淡い面を塗る要素に `data-surface-tint="<系統>"` を付けると、内側の文字が次の値に替わります（ダークはすべて据え置きで 5.5:1 以上）。

| 内側の文字 | ライトの値 | 淡い面の上のコントラスト（ライト） |
|---|---|---|
| `--color-fg-muted` | `--neutral-650`（#5d6878） | 4.63〜5.09:1（ダーク 6.58〜7.58:1） |
| `--color-accent-fg` | `--color-accent-fg-strong`（`--blue-650`） | 5.84〜6.43:1 |
| `--color-success-fg` | `--color-success-fg-strong`（`--green-800` #065f46）。success の面の上は `-fg` のまま（4.84:1） | 6.29〜6.92:1 |
| `--color-warning-fg` | `--color-warning-fg-strong`（`--amber-800` #92400e）。warning の面の上は `-fg` のまま（4.51:1） | 5.80〜6.39:1 |

灰色の面を常に塗る要素（`bg-surface-hover` のチップ・事実の欄・グループの見出し。ライトの `fg-muted` は 4.39:1）にも同じ仕組みを `data-surface-tint="neutral"` で使います（5.13:1。#1671 の axe の nightly で検出）。`info-fg`（5.84:1 以上）・`danger-fg`（5.30:1 以上）・`fg` は深くしなくても満たします。値は系統によらず同じで、系統は「どの面か」と自分の系統の文字を元の色に保つためだけに使います。`[data-surface]` と違って面のトークン一式は宣言し直さないので、`prefers-contrast: more` の強い値は残ります（a11y.css もこのセレクタを対象にしています）。トークンの単体テスト（`packages/ui/tests/tokens-css.test.ts`）が、5 つの淡い面と accent-muted の上の `fg` / `fg-muted` / `accent-fg` / 状態色の `fg` を両テーマで計算して 4.5:1 以上を確かめます。

- **部品は自分で付けます**: `DataTable` の選択行、`StatusBadge`、`Banner`、`ConfirmDialog` のアイコン、`Disclosure` の tone、`BlockedPageNotice`、`ExecutionConfirmationField` の状態、`SelectField` / `SearchableOptions` / `ListPicker` の選んだ・強調した行、`Tabs` の件数、`ErrorState` など。
- **製品が `bg-*-subtle`・`bg-surface-hover` を className に書くときは、同じ要素に `data-surface-tint` を付けます**（条件で塗るなら同じ条件の式）。adherence の lint（`design-system/restricted-syntax`）が付け忘れを検出します。対応表・関数で class を組み立てる箇所は lint が追えないので、`data-surface-tint={surfaceTintFor(className)}`（`@production-ready/ui`）で付けます。
- 対象は、変種なしと、持続する状態の変種（`has-[:checked]:` / `aria-*:` / `data-*:`）・画面幅の変種で塗る面です。`hover:` / `focus:` だけで一時的に塗る面は対象外です。

### 状態色 — 4系統 × 4役割

`success` / `warning` / `danger` / `info` のすべてが同じ4役割を持ちます（旧構成は系統ごとに役割が欠けていました）。

| 役割 | 用途 |
|---|---|
| `--color-<s>-fg` | 文字・アイコン |
| `--color-<s>-emphasis` | 塗り背景（上の文字は `--color-fg-on-emphasis`） |
| `--color-<s>-subtle` | 淡い面（Banner / StatusBadge の地） |
| `--color-<s>-border` | 輪郭（= `-fg` の30%混合。従来 `color-mix` を各所に直書き） |

実測コントラスト（`-fg` on `-subtle`）: light は success 4.89 / warning 4.54 / danger 5.36 / info 5.84、dark は success 7.25 / warning 8.36 / danger 5.87 / info 6.27。**全て AA 合格。**

### z-index (7段)

```
--z-popover:  200    ツールチップ、日付ピッカー
--z-sticky:   300    PageHeader、スキップリンク
--z-toast:    800    ToastRegion（モーダルの下）
--z-dropdown: 850    SelectField のリスト、コンボボックス、操作メニュー（通知の上）
--z-scrim:    900    モーダルの暗幕
--z-dialog:  1000    ConfirmDialog
--z-palette: 1200    コマンドパレット
```

**SelectField の一覧と操作メニュー（`FloatingActionMenu`。PageHeader の「その他の操作」も含む、#363）は body へ Portal で描きます（#352。モーダルの中ならそのモーダルの中。操作メニューも #7066 から同じ）。** z-index を持つ層（モーダル・固定ヘッダー）の中で開いたときは、その層より 1 段上に出します（`--z-dialog` の中なら 1001）。層の外では `--z-dropdown` のままです。

**開いたメニュー・SelectField の一覧は通知（Toast）の上に置きます（#431）。** md 未満では通知が画面の上端に全幅で積まれるため、通知が 2 つ重なると PageHeader の「その他の操作」のメニュー項目を覆い、押せなくなっていました。いま操作しているメニューを通知が塞がないよう `--z-dropdown`（850）を `--z-toast`（800）より上・`--z-scrim`（900）より下にします（Material Design の elevation でも menu 8dp は snackbar 6dp より上）。

**通知（Toast）はモーダルの下に置きます。** モーダル（`aria-modal`）が開いている間はモーダルの外を操作できないため、
通知を上に重ねても閉じるボタンや action は押せず、狭い画面では確認ダイアログのボタンを覆うだけになります
（NL2SQL #372 で 375px 幅の確認ダイアログのボタンが成功通知に塞がれた）。Material Design の elevation でも
dialog（24dp）は snackbar（6dp）より上です。モーダルが開いている間に出た通知は暗幕の下に表示されます（自動で消えない通知はモーダルを閉じた後も残ります）。

- モーダル内の操作の結果は、モーダルの中（`FormStatus` / `FieldError`）に出す。Toast に頼らない
- Toast はモーダルを閉じた後の結果通知（「削除しました」等）に使う

### レイアウトと日本語組版

```
--tab-height: 2.75rem
```

```css
body { line-break: strict; word-break: normal; overflow-wrap: normal; }
.pr-break-anywhere { overflow-wrap: anywhere; }   /* ID・パス・SQL だけに付ける */
.pr-message-text { word-break: normal; word-break: auto-phrase; overflow-wrap: anywhere; text-wrap: pretty; }
                                                  /* メッセージの部品の本文だけ（§4「メッセージの本文の折り返し」。#899） */
```

旧構成は規定が無く、`DataTable` のセルが `word-break: break-word` だったため **「デー／タベース」のように任意の文字で分断**され、禁則処理も効かず **行頭に 、。ー っ ゃ** が来ていました。Japanese-first を掲げるシステムとしては致命的な欠落でした。

### 書体の並び（#3292）

```
--font-sans: "Noto Sans JP Variable", "Noto Sans JP Fallback", "Noto Sans SC Variable", "Noto Sans TC Variable", "Roboto", "Google Sans Code", system-ui, …, sans-serif
--font-mono: "Google Sans Code", "Google Sans Code Fallback", "Noto Sans JP Variable", "Noto Sans JP Fallback", "Noto Sans SC Variable", "Noto Sans TC Variable", "Roboto", monospace
```

（`lang="ja"`・既定の並び。内容の言語ごとの並びは下の「内容の言語の字形」、`… Fallback` は「寸法を合わせた代わりの書体」。）

- 日本語の字形を優先するため Noto Sans JP を先頭に置き、JP に無い字（簡体字・繁体字・香港の字）だけを Noto Sans SC → Noto Sans TC の順で補う。JP にある字（同じ符号の漢字）は JP の字形のまま。
- 3 書体とも 3 製品が `@fontsource` で自前ホストする（外部の CDN を使わない）。太さは Noto Sans JP と同じ。3 書体とも unicode-range で分けた CSS を読み、画面に出た字を含む分だけを取得する。preload はせず、`font-display` は `@fontsource` の既定（`swap`）のまま。
- Noto Sans JP（主の CSS）も可変書体（`@fontsource-variable/noto-sans-jp` の `wght.css`。書体名は `Noto Sans JP Variable`。#3333）にし、`@font-face` を slice の数（124）に抑える。静的な書体は NL2SQL が slice × 4 太さ（496）、RAG・Agent が slice に分けない subset × 3 太さ（9。1 つの太さの日本語の woff2 が約 1.1 MB で、最初の画面で約 3.4 MB を読んだ）だった。可変書体は 1 つの face が太さ 100〜900 を持つので、tokens の 400 / 500 / 600 / 700 はどれも本物の字形で出る（RAG・Agent の 600 は、静的な書体に無く 700 で出ていた。§7 #163）。
- SC / TC は可変書体（`@fontsource-variable/noto-sans-{sc,tc}` の `wght.css`。1 つの face が太さ 100〜900 を持ち、書体名は `Noto Sans SC Variable` など）にし、`@font-face` を slice の数（2 書体で 209）に抑える。静的な書体の `<weight>.css` は slice × 太さ（4 太さで 836）の `@font-face` になり、Chromium がページの読み込み・離脱のたびに face ごとの処理を main thread に積んで、画面の描画が数秒止まった（#3328）。
- SC / TC の `@font-face`（各書体を約 100 の slice に分割）は主の CSS（描画を止める）に入れず、製品の `src/fonts-cjk.css` を `main.tsx` が共有の `loadStylesAfterFirstRender`（最初の commit の後の次の frame の後）で `import()` し、Vite が別の CSS の chunk にする（#3305）。読み込む前の中国語の字は JP・端末の書体で出て、読み込んだ後に置き換わる。Noto Sans JP・Roboto・Google Sans Code は主の CSS のまま。
- e2e は共通の `platform/packages/ui/e2e/font-checks.ts`（JP に無い合成の字で SC / TC の読み込みと、実際に使われた書体を確かめる。最初の描画の時点の CSS と index.html が読む CSS に SC / TC の `@font-face` が無いことも確かめる）。

### 内容の言語の字形（`lang` と `:lang()`。#3335）

同じ符号の漢字（Han unification。例: 骨・直・角）は、日本・中国（簡体）・台湾・香港で字形が違う。画面の文言は `<html lang="ja">` のまま JP の字形にし、利用者の内容（回答・根拠の抜粋・質問・文書のプレビューの本文）は内容の言語の書体を先頭にする。

```
--font-han（lang="ja"・既定） "Noto Sans JP Variable", "Noto Sans JP Fallback", "Noto Sans SC Variable", "Noto Sans TC Variable"
--font-han（lang="zh-Hans"）  "Noto Sans SC Variable", "Noto Sans JP Variable", "Noto Sans JP Fallback", "Noto Sans TC Variable"
--font-han（lang="zh-Hant"）  "Noto Sans TC Variable", "Noto Sans JP Variable", "Noto Sans JP Fallback", "Noto Sans SC Variable"
--font-han（lang="zh-HK"）    "Noto Sans TC Variable", "Noto Sans JP Variable", "Noto Sans JP Fallback", "Noto Sans SC Variable"
--font-sans = var(--font-han), "Roboto", "Google Sans Code", system-ui, …   --font-mono = "Google Sans Code", "Google Sans Code Fallback", var(--font-han), "Roboto", monospace
```

- 正本は `tokens/fonts.css`。`:where([lang]:lang(…))` が `--font-han` を替え、`:where([lang])` が `--font-sans` / `--font-mono`（と Tailwind の preflight の `--default-font-family` / `--default-mono-font-family`）を `lang` を付けた要素で組み直す（`var()` は宣言した要素で解決されるため）。書体の指定（`font-family: var(--font-sans)`）は Tailwind の `base` の層に置き、`code` / `pre` の等幅と `font-mono` などの utility を上書きしない。入れ子の `lang="ja"` は JP に戻る。
- `lang` は共有の部品が付ける（`AnswerSections` / `AnswerPlainText` / `MarkdownText` / `ExcerptContent` / `EvidenceCard`（`item.lang`）/ `ChatUserMessage`・`ChatTurn`（`questionLang`）/ `DocumentPreview`（`textLang`））。部品の `lang` に値（BCP 47。取込で分かっている言語）を渡せばそれを、`null` なら付けず、渡さなければ本文から `detectContentLang` で決める。`zh-CN` → `zh-Hans`、`zh-TW` → `zh-Hant`、`zh-HK` / `zh-Hant-HK` → `zh-HK` にそろえる（`normalizeContentLang`）。
- 判定（`src/lib/content-lang.ts`。先頭 4000 字）: かなが漢字とかなの 2 割以上なら `ja`。簡体字だけ・繁体字だけの字があれば、多い方が 2 倍以上で `zh-Hans` / `zh-Hant`（かながあって印の字が 1 字だけなら `ja`）。漢字だけで印の字が無い・漢字が無いなら付けない（画面の `ja` のまま）。香港の字形は字だけでは台湾の繁体字と分けられないので判定せず、値で渡されたときだけ `zh-HK`。特定の文書・語に合わせた規則は持たない。
- 簡体字だけ・繁体字だけの字の集合（`src/lib/han-script-sets.ts`。約 1,000 字ずつ）は Unihan（Unicode 17.0.0）の符号化の表から `scripts/generate-han-script-sets.py` で作る。簡体字だけ = GB 2312 第 1 水準にあり Big5 に無く、繁体字の異体が別の字で、日本語の字（JIS X 0208・JIS X 0213・常用漢字・人名用漢字）に無い字。繁体字だけ = Big5 の常用字にあり GB 2312 に無く、簡体字の異体が別の字で、現代の日本語の字（JIS X 0208 第 1 水準・常用漢字・人名用漢字）に無い字。
- 読み上げも内容の言語で読む（WCAG 3.1.2 Language of Parts）。
- **`lang` は利用者の内容だけを包む要素に付け、部品・製品の文言を包む入れ物には付けない**（#3349）。中国語の回答の中の節の見出し・「根拠：」の行・ボタン・段落の印・注意・読み上げの名前は `<html lang>` を継承し、日本語の字形と日本語の読み上げのまま。見出しは製品の決まった見出しのことも回答の見出しのこともあるので、見出しの文字から判定する（判定できなければ画面の言語）。製品の決まった文言を内容として部品に渡すとき（RAG の回答エンジンの決まった文・Agent の「参考情報」の説明）は、段落・項目の `lang: null` で除く。内容の要素の中に置くしかない部品の文言（`MarkdownText` のリンクの読み上げの補足）だけ `uiTextLang()`（`<html lang>` の値）を付ける。

### 寸法を合わせた代わりの書体（`Noto Sans JP Fallback` / `Google Sans Code Fallback`。#3335）

Web の書体は `font-display: swap` で、届くまでは端末の書体で描き、届いたら差し替える。差し替えで行の高さ・字幅が変わって配置が動かない（CLS）よう、Web の書体の直後に、端末の書体を `local()` で参照して寸法を合わせた `@font-face` を置く（Next.js の `next/font`・Fontaine と同じ。通信はしない。8 face）。

| face | `local()` | `size-adjust` | `ascent-override` | `descent-override` | `line-gap-override` |
|---|---|---|---|---|---|
| JP Fallback かな・漢字 100–500 / 600–900 | Hiragino Sans W3 / W6・Hiragino Kaku Gothic ProN・Yu Gothic Medium / Bold・Meiryo（/ Bold） | 100% | 116% | 28.8% | 0% |
| JP Fallback ラテン文字 100–400（`U+0000-024F`） | Arial・Liberation Sans | 104.66% | 110.84% | 27.52% | 0% |
| 〃 500 | 〃 | 107.41% | 108% | 26.81% | 0% |
| 〃 600 | Arial Bold・Liberation Sans Bold | 101.42% | 114.38% | 28.4% | 0% |
| 〃 700–900 | 〃 | 103.11% | 112.5% | 27.93% | 0% |
| Google Sans Code Fallback 100–500 / 600–900 | Courier New・Liberation Mono（/ Bold） | 99.98% | 96.62% | 28.6% | 0% |

- 求め方（`platform/packages/ui/scripts/font-fallback-metrics.py`。fontTools で `@fontsource` の woff2 と Liberation Sans / Mono のファイルを読む。Liberation は Arial / Courier New と字幅が同じ）: `size-adjust` = Web の書体の平均の字幅 / 代わりの書体の平均の字幅（capsize の `xWidthAvg` と同じ英文の字の頻度の重み。可変の Noto Sans JP は太さごとの instance で測る）。`*-override` = Web の書体の hhea の値 / units-per-em / `size-adjust`（Noto Sans JP は ascent 1.16・descent 0.288・line-gap 0、Google Sans Code は 0.966・0.286・0）。
- かな・漢字は日本語・中国語の書体のどれも全角（1em）なので `size-adjust` は 100% のまま、縦の寸法だけを合わせる。ラテン文字は `unicode-range` で分けた face（同じ family で後に書いた face が先に当たる）で、太さごとに字幅を合わせる。太字は端末の太字の書体を当てる（合成の太字にしない）。
- Noto Sans CJK JP（Linux・Android）は Noto Sans JP に無い字（簡体字など）も持ち、JP の後ろに置くと SC / TC / HK より先に当たるため入れない。`system-ui` などの総称の書体は `local()` で参照できないので並びの後ろのまま。Safari は `ascent-override` などを無視する（`size-adjust` だけが効く）。

### アクセシビリティモード（`tokens/a11y.css`）

- `@media (forced-colors: active)` — システム色（`Canvas` / `CanvasText` / `Highlight` / `HighlightText` / `GrayText` / `LinkText`）に総入れ替え。**強制カラーモードでは塗りだけの要素が消えるため、境界線を明示的に与えています。** hover 行は `Highlight` と `HighlightText` を**必ず対で**指定（背景だけ変えると文字が読めなくなる）
- `@media (prefers-contrast: more)` — 罫線と副次テキストを強め、フォーカスリングを 3px に
