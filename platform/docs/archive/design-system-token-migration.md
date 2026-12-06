---
title: "デザインシステムの引き渡しのときの移行の記録（基盤トークンの再設計。2026-09）"
version: 1.0.0
status: archived
archived: 2026-12-07
reason: "基盤トークンの再設計の引き渡し（2026-09）のときの、移行の前の問題・移植の手順・実装前の確認事項の記録。移行は終わり、互換層 compat.css は削除済みで、今の仕様ではない"
owner: platform
created: 2026-09-13
updated: 2026-12-07
---

# デザインシステムの引き渡しのときの移行の記録（基盤トークンの再設計。2026-09）

> `platform/docs/design-system/README.md`（題は「Handoff: 基盤トークン再設計 + タイプスケール + 新コンポーネント」だった）から、移行の記録の節を切り出したもの（#6157）。**今の仕様ではない。** 今の仕様は [デザインシステムの正本](../design-system/README.md) と `platform/packages/ui/src` を読む。
> 本文は切り出した時点のまま（節の番号も元のまま）。文中の `css/`・`components-reference.md` などの path は、元の場所（`platform/docs/design-system/`）からの相対（`css/` と `reference/buttons-tabs.html` は、そのあと #6176 で消した）。

## 冒頭（引き渡しの対象と種別）

**対象リポジトリ:** `engchina/no.1-production-ready-suite` の `platform/packages/ui` (`@production-ready/ui`)
**影響範囲:** `packages/ui` + 消費側3アプリ（RAG / NL2SQL / Agent）
**種別:** 基盤リファクタリング（見た目の意図的な変更を多数含む）
**忠実度:** **hifi** — 全値が確定済み。ここに書かれた hex・px・トークン名をそのまま実装してください。

## 0. このバンドルは何か（表のうち、書き換えた行）

| ファイル / フォルダ | 何か | 扱い |
|---|---|---|
| `css/` | design system の**実ソース**（プレーン CSS） | `packages/ui/src/styles/` に**ほぼそのまま移植できます** |
| `components-reference.md` | 新規・変更されたコンポーネントの**参照実装**（React + インラインスタイル） | **そのまま出荷しない。** `packages/ui` の既存 `.tsx` / Tailwind の書き方に合わせて書き直す |

## 1. 作業の3本柱

| # | 柱 | 何を解決するか |
|---|---|---|
| **A** | 色トークンの3層化 | `.dark` の全値手書き複製、WCAG 1.4.11 不適合、暗い面の直書き、ダークの段が1つしかない問題 |
| **B** | タイプスケールと単位の境界 | 本文 12.25px / 表 10.5px（業界下限割れ）、px と rem の二重系 |
| **C** | 新コンポーネントと統一基準 | `Tabs` / `PageBody` 不在による3アプリの分岐、ボタンのアイコンと loading の不統一 |

## 2. 柱 A — 色トークンの3層化（「現状の問題」の節）

### 現状の問題

| # | 現状 | 問題 |
|---|---|---|
| 1 | 色トークンが1層。`:root` に hex 直書き、`.dark` に**全40値を手書き複製** | 「なぜダークの `--primary` が `#69adff` なのか」を誰も説明できない。追加時に必ず2箇所編集が必要 |
| 2 | `--control-border: var(--border)` = `#e3e6ea` | 白背景に **1.25:1**。入力欄の枠線が **WCAG 1.4.11（非テキストUI、3:1必須）不適合** |
| 3 | `--button-border: #8893a3`（3.10:1）が別トークン | secondary ボタンだけ枠線が2.5倍濃い。入力欄と並ぶと別の設計言語に見える |
| 4 | サイドバーが `#ffffff` / `rgb(255 255 255 / .1)` 直書き | 暗い「第3の色文脈」が未トークン化。サイドバー内でコンポーネントを再利用できない |
| 5 | `--ring: #1a73c1` をサイドバー（`#11253f`）上でも使用 | **1.9:1**。キーボード操作でフォーカス位置が見えない |
| 6 | ダークで `--card` = `#181c23` の1段のみ、影は `rgb(0 0 0 / .1)` | ダークで影は見えないため、**popover / dialog / toast / card が全部同じ面に見える** |
| 7 | プレースホルダが `--muted` の70%透過 | 実効 3.2:1 前後で AA 不合格 |
| 8 | `--disabled: #9ca3af` | 2.5:1。WCAG 免除だが実用上読めない |
| 9 | `--z-overlay: 1000` の1段、`SelectField` は `zIndex: 50` 直書き | 重なり順の仕様が無い |
| 10 | 情報色 `#1d4ed8` がアクセント青 `#1a73c1` と別の青 | 「違う色」と気づかれない程度に近く、単なるブレに見える |
| 11 | 状態色が色のみ | success `#047857` (L=0.139) と danger `#b91c1c` (L=0.110) の輝度がほぼ同じ。**1型・2型色覚では見分けられない** |
| 12 | `forced-colors` / `prefers-contrast` 未対応 | Windows ハイコントラストは官公庁・金融の調達要件になりがち |

## 5. トークン名の対応表（機械置換可）（冒頭の手順の文。表は今の文書に残した）

`packages/ui` と3アプリの全 `.tsx` / `.css` / `.ts` に対して、**この順で**置換してください（長い名前が先）。

## 8. 実装手順

### A. 素直な移植（推奨）

1. `css/tokens/palette.css` を `packages/ui/src/styles/palette.css` として新規追加
2. `css/tokens/colors.css` で既存 `src/styles/tokens.css` の色ブロック（`:root` と `.dark`）を**置換**。`.dark` の40値手書きブロックは**削除**
3. `css/tokens/colors-graph.css` を追加（グラフを使わない RAG / Agent では `@import` を外してよい）
4. `css/tokens/{typography,elevation,base,spacing,radius,motion,fonts}.css` を差分適用
5. `css/tokens/a11y.css` を追加し、`styles.css` の**`components.css` より後**に `@import`
6. `css/tokens/compat.css` を追加し、`styles.css` の**最後**に `@import`
7. `css/components/components.css` を `packages/ui` の同等ファイルに適用
8. `components-reference.md` の `Tabs` / `PageBody` を参照に、`packages/ui` の作法（`.tsx` + Tailwind）で新規実装
9. 同ファイルの `Button` / `StatusBadge` / `PageHeader` / `Pagination` / `DataTable` / `AppShell` / `Sidebar` を参照に既存コンポーネントを更新
10. `packages/ui` 内を §5 の表で機械置換 → 文脈判断3件を目視
11. `pnpm build` → 3アプリで `file:` リンクを更新して起動確認
12. 3アプリ側も §5 で機械置換
13. **全アプリの旧名参照が0になったら `compat.css` と その `@import` を削除**

`compat.css` は旧名 → 新名の `@deprecated` エイリアスです。**これがある間は既存コードが無改造で動く**ので、`packages/ui` と3アプリを別 PR に分割できます。

## 9. 検収基準（消した項目）

- [ ] `compat.css` を外してもビルドと画面が壊れない

## 10. ファイル一覧（書き換えた行）

| パス | 内容 |
|---|---|
| `css/tokens/compat.css` | 旧名 → 新名の `@deprecated` エイリアス。**移行完了後に削除** |
| `components-reference.md` | 参照実装 9 件。**新規** `Tabs` / `PageBody`（+`Section`）、**変更** `PageHeader` / `Button` / `StatusBadge` / `DataTable` / `Pagination` / `AppShell` / `Sidebar`。props の型も併記 |

## 11. まだ決まっていないこと / 本移行に含まれないこと

**実装前に確認が必要**

1. **社内の対応ブラウザ下限。** `light-dark()` は Chrome 123+ / Safari 17.5+ / Firefox 120+。下回る場合は §8-B。
2. **Tailwind v4 の `@theme` に載せるか。** 載せる場合 TIER 1 は入れない（§8-C）。
3. **表の行高が増えることの是非。** 文字が 10.5→12px になるため、1画面に収まる行数が減ります。`DataTable` の `dense` を既定にするか検討してください。

**別タスク（このハンドオフの範囲外）**

- **`DropdownMenu`** — 破壊的アクションをヘッダーからオーバーフローに移すために必要。最優先
- ~~**`Tooltip`** — `iconOnly` ボタンが増えたので必須~~ → 実装済み（#372、§4「`Tooltip`」）。`iconOnly` の `Button` は既定で出す
- **`Checkbox`** — 不在のため `DataTable` の一括選択が組めない
- **`CommandPalette`** — 3 製品とも持たないと決めた（#308）。サイドバーの起動ボタンも削除した。`--shadow-palette` / `--z-palette` は未使用のトークンとして残っている
- **`html { font-size: 14px }` の撤去** — ルート上書きは利用者のブラウザ設定を無視します。撤去すると Tailwind の rem ユーティリティ経由で全余白が 14.3% 増えるため、単独のタスクとして計画が必要
- **空状態 / ローディングの使い分け規定** — `DataTable` の `emptyText`（表内1行）と `StateViews` の `EmptyState`（カードごと置換）の2系統、ローディングは4系統あり、どちらを使うかの規定が無い。推奨: 「行が0件 → 表内テキスト」「取得前・権限なし・前提未達 → StateViews」「200ms 未満は何も出さない / 200ms–1s は Skeleton / 1s 超は LoadingState」

---

# `ARCHITECTURE.md` の §6（切り出した時点のまま）

## 6. アプリ別の作業

### NL2SQL — 削除作業が主

3アプリで最も実装が進んでいるため、**独自実装が `packages/ui` に昇格した分を消す**のが仕事です。

| 削除するもの | 理由 |
|---|---|
| `components/ui/button.css` | ボタン仕様が `packages/ui` に昇格（32/36/40px、6px radius） |
| `ui/status-badge.tsx` | `StatusBadge` に昇格（トークン + 1px border + アイコン） |
| 独自 `PageHeader.tsx` | `PageHeader` に昇格（breadcrumbs / status / データ駆動 actions） |
| `globals.css` の `.dark` 上書き | ダークテーマが `packages/ui` に昇格 |
| 独自 `TextField` | `TextField` に昇格 |
| サイドバーフッターの独自実装 | `SidebarAccountFooter` に昇格 |

**残すもの（ドメイン固有）**
- `WorkflowProgressStrip`
- 図（文書構造・オントロジー） → `--color-graph-*` を使う（種別 = 塗り / 状態 = 線）

### RAG / Agent — 受け取るだけ

今ライト専用なので、**ダークテーマが無償で付いてきます**（`data-theme="dark"` を付けるだけ）。

- **Agent** はサイドバーにフッターが無いので `SidebarAccountFooter`（ユーザー・ロール・アカウントとログアウトのメニュー・テーマ切替）が入ります
- **RAG** は `--font-mono` が無かったので、ID とログが Google Sans Code になります

### 3アプリ共通

1. `globals.css` のトークンブロックを削除し、`styles.css` を `globals.css` で `@import`（§2-1）
2. 手書きの padding div を `PageBody` に置換
3. `ToggleChip` のタブ流用を `Tabs` に置換
4. ボタンを `icon` プロップに移行（`icon={Upload}`。子にアイコンを書くのをやめる）
5. `StatusBadge` の `pending` を `warning` に置換
6. `.pr-icon-button` の使用箇所を `<Button variant="ghost" iconOnly>` に置換

これがハンドオフ `README.md` の **PR 5** です。
