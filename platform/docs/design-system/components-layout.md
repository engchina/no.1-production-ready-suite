---
title: "共有 UI の部品の参照: ページの骨格"
version: 1.6.0
status: approved
owner: platform
created: 2026-12-07
updated: 2027-01-02
---

# 共有 UI の部品の参照: ページの骨格

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## AppShell — md 未満のナビのドロワー（#367。案 A に決定）

最初の参照実装（保管した）は md 以上の形です。`packages/ui` の `AppShell` は、md 未満（`NAV_DRAWER_QUERY` = `(max-width: 767px)`）で次の形に切り替えます。製品のコードは変えません（`sidebar` スロットの `Sidebar` をそのまま渡す）。

```tsx
<div data-nav-mode="drawer" className="flex h-screen flex-col">          {/* md 未満だけ縦並び */}
  <a className="pr-skip-link" href="#pr-main" inert={open}>本文へスキップ</a>
  <div data-testid="nav-drawer-bar" data-surface="inverted"> {/* 本文のスクロールの外。landmark にしない。サイドバーと同じ暗い面 */}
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

## PageHeader の「その他の操作」メニュー — 変更（#363）

`lg` 未満で主操作以外をまとめる「その他の操作」メニューを、ヘッダーの中の `absolute right-0` から **`FloatingActionMenu`（body へ Portal・`position: fixed`）** に変えました。375px では操作がタイトルの下に折り返して「その他の操作」が左端に来るため、右端揃えのままだとメニューが画面の左外に切れていました。props・`data-testid="page-actions-more"`・aria（`aria-haspopup` / `aria-expanded` / `aria-controls` / `role="menu"` / `aria-label`）は変えていません。

| 決めたこと | 理由 |
|---|---|
| 左右はボタンの右端にそろえる（従来の位置）。右端揃えで画面（左右 8px の余白の内側）に入らず、左端揃えなら入るときは左端にそろえる。どちらも入らなければ画面の内側にずらす。そろえた端は `data-floating-menu-align`（`start` / `end`） | ボタンがどこにあっても全項目が見えて押せる。E2E が向きを確かめられる |
| 上下は `SelectField` と同じ（下に入らなければ上に反転、どちらも入らなければ広い側で内部スクロール） | 位置の計算は `computeFloatingMenuLayout` 1 か所にまとめる |
| 左右の反転は `FloatingActionMenu` を使うすべてのメニュー（`RowActionMenu`・`ObjectActionBar`・`ActionMenuButton`・`FormActionBar`）に効く。`SelectField`（`stretch`）は反転せず、画面に入らなければ左へずらす | 同じ問題を同じ仕組みで直す。一覧の左端はトリガーにそろえ、広い一覧だけを画面の内側へ寄せる |
| 外側クリックの判定は、ボタン側とメニューの両方を内側とみなす | メニューは DOM 上ヘッダーの外にある |
| Tab はメニューを閉じてボタンの次の要素へ、Shift+Tab はボタンへ戻す。開く・矢印 / Home / End・Escape（ボタンへ戻る）は従来どおり | メニューは body の末尾にあるため、既定の Tab では文書の末尾へ抜けてしまう |

- E2E でメニューを引くときは、ヘッダーの中ではなく `page.getByRole("menu", { name: "その他の操作" })` で引きます（メニューは body の直下にあります）。

---

## Tabs — 変更（#364）

入りきらずに横へスクロールするとき、スクロールできる方向の端だけをフェードし、選んだタブをフェードの外まで見せるようにしました。props・id・aria・キー操作は変えていません。

| 決めたこと | 理由 |
|---|---|
| タブの列に `pr-tabs-scroll`（`structure/tabs.css`）を付け、続きがある側に `data-scroll-start` / `data-scroll-end` を付ける。付いているときだけ `mask-image` の線形グラデーションで端の `--tab-fade-width`（2rem）を透かす | 色を重ねる方式は、ヘッダー・カード・面スコープごとに背景色を合わせ直す必要がある。mask はどの背景でも同じに見える。入りきるときは何も付けない（見た目は変わらない） |
| 出し分けはスクロールのイベント・`ResizeObserver`（タブの列と各タブ）・`items` の変更で判定する（純粋関数 `tabsScrollEdges`、1px 未満の誤差は無視） | 画面の resize・サイドバーの開閉・件数バッジの変化でも正しい側だけにフェードが出る |
| 選択中のタブ（キーボード・クリック・呼び出し側の変更、初回の表示）は、タブの列の `scrollLeft` だけを動かしてフェードの外まで見せる（純粋関数 `revealTabScrollLeft`。余白は `scroll-padding-inline` = フェードの幅）。キーボードでは `focus({ preventScroll: true })` にする | ブラウザの既定のスクロールでは、タブがフェードの下に残ったり、ページ全体まで動いたりする |
| スクロールバーを隠す指定を utility から `pr-tabs-scroll` に移した。強制カラーモードでは mask を外し、`scrollbar-width: thin` でスクロールバーを出す | 強制カラーモードで文字を透かさない。utilities レイヤーの `[scrollbar-width:none]` は components レイヤーの上書きに勝つため |
| 動き（transition / animation）を持たない | 出し分けは即時。`prefers-reduced-motion` でも同じ |

- タブの列は `relative` になりました（`offsetLeft` をスクロールの内容の左端からの距離にするため）。
- 純粋関数 `tabsScrollEdges` / `revealTabScrollLeft` は `packages/ui/tests/touch-target-tabs.test.tsx` が確かめます。パッケージのルートからは export しません。

---

## Tabs — 変更（#374）

強制カラーモードで、選ばれていないタブの下線を `Canvas`（`forced-colors:border-b-[Canvas]`）、選んだタブの下線を `Highlight`（`forced-colors:aria-selected:border-b-[Highlight]`）にしました。props・id・aria・キー操作は変えていません。

- 強制カラーモードでは `border-color: transparent` も `CanvasText` に置き換わります（Chromium で確認）。system color を明示すればそのまま使われます。
- 単体テストは `packages/ui/tests/text-field-slots.test.tsx`（class）、実ブラウザは RAG の `e2e/feedback.spec.ts`（`page.emulateMedia({ forcedColors: "active" })`）。

---

## Tabs — 変更（#396）: ペインの中の見方の切り替え

ページより小さい単位（ペイン・カードの中）で同じ対象の見方を切り替えるときも `Tabs` + `TabPanel` を使います。枠の中にボタンを並べたセグメントコントロールは作りません（理由は README §4「`Tabs`」）。`TabItem` に `disabledReason` を足しました。ほかの props・id・aria・キー操作は変えていません。

```tsx
<div className="flex min-h-0 flex-col gap-action"> {/* 見出し・タブ・中身の間隔は親が持つ */}
<div className="flex flex-wrap items-center justify-between gap-action">
  <h3 className="text-sm font-semibold text-fg">{t("flow.preview")}</h3>
  {/* 選んだ見方に効く操作（ダウンロード等）は見出しの行に置く */}
</div>
<Tabs
  idPrefix="preview"                       // 同じ画面の別の Tabs と分ける
  ariaLabel={t("flow.preview")}
  className="shrink-0"
  value={variant}
  onChange={(id) => setVariant(id === "prepared" ? "prepared" : "original")}
  items={[
    { id: "original", label: t("flow.preview.before") },
    {
      id: "prepared",
      label: t("flow.preview.after"),
      disabled: !hasPrepared,
      disabledReason: hasPrepared ? undefined : t("flow.preview.preparedUnavailable"),
    },
  ]}
/>
<TabPanel id={variant} value={variant} idPrefix="preview" className="flex min-h-0 flex-1 flex-col">
  <DocumentPreview … />
</TabPanel>
</div>
```

| 決めたこと | 理由 |
|---|---|
| 役割は `tablist` / `tab`（`aria-selected`）/ `tabpanel`。`radiogroup` / `aria-pressed` にしない | WAI-ARIA APG に segmented control のパターンは無い。見方の切り替えは Tabs パターン。`radiogroup` はフォームの値の選択、`aria-pressed` はオン / オフのトグルで、中身が入れ替わることを伝えない |
| 表示中のパネルが 1 つでも `TabPanel` で包む（`id` と `value` に選択中の id を渡す） | `aria-controls` の参照先と、パネルの名前（`aria-labelledby` = 選んだタブ）を持たせる。中身の要素は同じ位置のままなので、切り替えで作り直されない |
| `disabledReason` は無効のタブにだけ `title` として付ける | 無効のタブはフォーカスを受けず Tooltip を出せない。ホバーと読み上げ（説明）で理由を伝える。有効なタブには付けない |
| 入れ子（右ペインのタブの中の形式のタブ）でもよい。`idPrefix` を分ける | 入れ子の tablist は、外側の tablist の外（外側の `tabpanel` の中）にあるので、矢印キーが干渉しない |

- E2E: 1 画面に `tabpanel` が複数になる。`page.getByRole("tabpanel")` で引いていたテストは、ペイン（`getByTestId("document-inspector-pane")`）やパネルの名前（`{ name: "抽出エクスポート" }`）で絞る。
- 単体テストは `packages/ui/tests/components.test.tsx`（役割・選択・無効の理由・キー操作）、実ブラウザは RAG の `e2e/document-workspace-file-processing.spec.ts`（「処理前/処理後と抽出エクスポートの形式は共有の Tabs で…」）。

---

## Tabs — 変更（#6716）同じ対象の表示位置を保つ

`TabPanel` は通常、選択を外すと中身を破棄します。図の固定位置や視野など、作り直すと失われる状態を同じ結果の中で保つ場合だけ `keepMounted` を指定します。パネルの `id` は固定し、`value` に選択中のタブを渡します。

- 非選択のパネルは `hidden` で残ります。初回の描画に費用がかかる場合は、初めて開くまで呼び出し側で描画を待ちます。
- 非表示でも購読や副作用は続きます。寸法がゼロの間は視野を更新せず、親の高さや操作欄の表示条件から非表示の図を除きます。
- 検索結果や閲覧範囲が変わったら、前の対象を破棄します。非表示にするだけで閲覧を制限することはできません。

## Tabs — 変更（#542）: エラーのあるタブ

フォームを複数のタブに分けたとき（モデル設定のプライマリ接続 / セカンダリ接続）、選んでいないタブの欄のエラーを見落とさないように、`TabItem` に `invalid` を足しました。ほかの props・id・キー操作は変えていません。

```tsx
<Tabs
  idPrefix="enterprise-connection"
  ariaLabel="OCI Enterprise AI の接続"
  value={tab}
  onChange={setTab}
  items={[
    { id: "primary", label: "プライマリ接続" },
    // 保存で止めたときは、呼び出し側が最初のエラーのタブへ切り替えて、最初のエラーの欄へフォーカスする。
    { id: "secondary", label: "セカンダリ接続", badge: unsaved ? "未保存" : undefined, invalid: hasErrors },
  ]}
/>
```

```ts
export interface TabItem {
  // …
  /** タブの中に入力のエラーがある。ラベルの後ろに danger 色の CircleAlert、読み上げは invalidLabel。 */
  invalid?: boolean;
  /** invalid のときの読み上げの説明（翻訳済み）。既定 DEFAULT_TAB_INVALID_LABEL（「入力にエラーがあります」）。 */
  invalidLabel?: string;
}
export declare const DEFAULT_TAB_INVALID_LABEL: string;
```

| 決めたこと | 理由 |
|---|---|
| 印はラベル（とバッジ）の後ろの `CircleAlert`（14px、`text-danger-fg`、`aria-hidden`） | エラーは利用者の対応が要る状態なので状態色を使う。アイコンの形でも伝え、色だけに頼らない（WCAG 1.4.1）。選択中のタブの下線・文字色は変えない |
| 読み上げは `sr-only` の説明を `aria-describedby` で結ぶ（タブの名前は変えない） | タブの名前（「セカンダリ接続」）を保ったまま、フォーカスしたときに「入力にエラーがあります」と伝える。件数バッジと同じ結び方 |
| `data-invalid` を付ける | E2E・単体テストで状態を引ける（見た目の class に依存しない） |
| タブの切り替えとフォーカスは呼び出し側が行う | どの欄が最初のエラーかは画面が知っている。Tabs は表示と読み上げだけを持つ |

- 単体テストは `packages/ui/tests/components.test.tsx`（「Tabs のエラーの表示（#542）」）。実ブラウザは RAG の `e2e/model-settings-switch.spec.ts`（「接続はプライマリ接続とセカンダリ接続のタブで切り替え…」）。

---

## FormActionBar の確定の行 — 変更（#1786。#2715 で `sticky` を削除）

詳細・作成・編集の画面の確定（作成・保存と変更を破棄）の行。フォームの末尾に置き、画面の下端に貼り付けない（内容と一緒にスクロールする）。規則は README §4「詳細・作成・編集の画面の操作」。

```tsx
<form ref={formRef} onSubmit={handleSubmit} noValidate className="grid gap-block">
  {/* 欄 … */}
  <SaveErrorBanner message={saveError} attemptKey={mutation.submittedAt} testId="…-save-error" />
  <FormActionBar
    ariaLabel={t("editor.actions.formLabel")}   // 「確定の操作」
    primaryActions={[{ id: "save", label: initial ? t("…save") : t("…create"), icon: Save, type: "submit", loading: pending }]}
    secondaryActions={[{ id: "discard", label: t("editor.actions.discard"), icon: RotateCcw, disabled: !dirty || pending, onClick: discard }]}
  />
</form>
```

フォーム全体を既定に戻す操作は `restoreDefaultsAction` に渡す（#5458）。並びは部品が決め、保存（primary）→ 変更を破棄（secondary）→ 既定に戻す（secondary の見た目で、sm 以上は左に・sm 未満は上に 0.5rem 離す）になる。既定に戻すは既定値をフォームに入れるだけで、保存で確定する。規則は README §4「フォームの操作の並び」。

```tsx
<FormActionBar
  ariaLabel={t("…actions.label")}
  primaryActions={[{ id: "save", label: t("…save"), icon: Save, disabled: !dirty, onClick: submit }]}
  secondaryActions={[{ id: "discard", label: t("…discard"), icon: RotateCcw, disabled: !dirty, onClick: discard }]}
  restoreDefaultsAction={{ id: "restore-defaults", label: t("…restoreDefaults"), icon: History, disabled: isDefault, onClick: fillDefaults }}
/>
```

| 決めたこと | 理由 |
|---|---|
| 1 枚のカードのフォームはカードの中のフォームの**最後の子**、複数のカードを 1 つの保存で確定する画面（Agent のエディタなど）は保存の対象の節を包む `div` の最後の子（最後のカードの下）。設定のカードの末尾の行（RAG の言語資源など）と同じ形 | 行が保存の対象のフォームの末尾にだけあり、節ごとに保存する下の節（検索・回答プロファイルの「プロファイルの知識」など）の近くにページの保存が出ない |
| `position` も重なり順（z-index）も持たない（#2715 で `sticky` を削除） | #1786 の `sticky bottom-0`（`--z-sticky`）は貼り付く範囲が親のカードの中だけで、カードの末尾を過ぎると行が上へ流れ、lg 以上の `PageHeader`（同じ `--z-sticky`）の上に DOM の順で描かれた。今は `PageHeader` の下へ隠れる |
| sm 未満は primary と変更を破棄を全幅で縦に積み、sm 以上は横に並べる | フォームの末尾のほかの行（設定のカード）と同じ |
| 直置きのボタンは mousedown でフォーカスを動かさず、click でボタンへフォーカスを移してから操作する | 押した瞬間の入力欄の blur の検証でエラーが出て行が動き、クリックが外れるのを防ぐ。キーボード・押した後のフォーカス（loading の間もボタンに残る。#835）は変わらない |
| 直置きのボタンがフォーカスを持ったまま押せなくなったら（保存の成功・変更を破棄で `disabled: !dirty` になったときなど）、ネイティブの `disabled` にせず `aria-disabled` で止めてフォーカスを残す。フォーカスが離れたら `disabled` に戻す（#6313） | 押したボタンのフォーカスが `body` へ外れると、キーボードの利用者が位置を失う（buttons.md §8。#355）。離れた後は Tab の順から外す |
| `status`（状態・失敗の文）は 20rem の幅を基準にし、操作の横に残る幅が足りなければ、操作の下の行へ全幅で回す。「その他の操作」がある行では、いつも下の行に出す（#7663） | 置き場所の幅で決まるので、2 段組みの狭い欄でも文が 1 語ずつ折り返さない。メニューは行の右端から動かない。3 製品のすべてのテストの終わりに `form-action-status-fixture.ts` が確かめる |
| 行の目印は `data-form-action-bar` | e2e の `findFloatingFormActionBars`（`packages/ui/e2e/layout-checks.ts`）が、本文を上から下までスクロールして行が画面に貼り付かず、`PageHeader` の上に描かれないことを確かめる |

- 単体テストは `packages/ui/tests/action-components.test.tsx`（sticky / fixed / z を持たない・区切り線・並び・既定に戻すの位置）。
- E2E: RAG `security-management.spec.ts`（ユーザー・ロールの作成と編集の確定の位置・順・左端と、貼り付き・重なりが無いこと）、RAG `search-answer-profiles.spec.ts`（長いフォームの末尾に置き、「プロファイルの知識」まで進んでも貼り付かず `PageHeader` に重ならない）、Agent `entity-archetypes.spec.ts`（最後のカードの下の行と失敗の Banner の位置）。

---

## SideSheet — **新規**（#664）

画面の中の補助的な一覧・詳細（チャットの会話の履歴など）を、狭い画面で本文の上に重ねて出すモーダルの side sheet です。振る舞いの表は README §4「`SideSheet`」。広い画面では製品が同じ中身を本文の横にインラインで置き、狭い画面だけ `SideSheet` で開きます（どちらか一方だけを描く）。

```tsx
import { Button, SideSheet } from "@production-ready/ui";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

const inline = useMediaQuery("(min-width: 1024px)"); // 製品が決める
const [sheetOpen, setSheetOpen] = useState(false);
const toggleRef = useRef<HTMLButtonElement>(null);
const historyId = useId();

<Button ref={toggleRef} variant="ghost" size="sm" iconOnly
  icon={open ? PanelLeftClose : PanelLeftOpen} aria-label={t("chat.sessions.title")}
  aria-expanded={open} aria-controls={historyId} onClick={toggle} />

{inline ? (
  <aside id={historyId} className={open ? "flex" : "hidden"}>{history}</aside>
) : (
  <SideSheet open={sheetOpen} onClose={() => setSheetOpen(false)}
    title={t("chat.sessions.title")} closeLabel={t("chat.sessions.close")}
    id={historyId} returnFocusRef={toggleRef} data-testid="chat-history">
    {history}   {/* 項目を選んだら製品が setSheetOpen(false) */}
  </SideSheet>
)}
```

### SideSheet の props

```ts
export interface SideSheetProps {
  open: boolean;
  /** 閉じる要求（閉じるボタン・Escape・scrim のタップ）。製品が open を false にする。 */
  onClose: () => void;
  /** 見出しとダイアログの名前（翻訳済み）。 */
  title: string;
  /** 閉じるボタンの名前（翻訳済み。Tooltip にも出る）。 */
  closeLabel: string;
  /** 出す側（既定は左）。 */
  side?: "left" | "right";
  /**
   * 幅（#1154 / #2281）。default は 22rem（短い一覧・絞り込み）、md は 40rem（一覧の 1 件の詳細。文章を読む内容）、
   * wide は sm 以上 64rem（表）・sm 未満は全画面。いずれも画面幅 − 3.5rem まで。
   */
  size?: "default" | "md" | "wide";
  /** シートの要素の id（開くボタンの aria-controls に渡す）。 */
  id?: string;
  /** 閉じたときにフォーカスを戻す先。省略時は開く前にフォーカスがあった要素。 */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  /** 見出しの行の右（閉じるボタンの左）に置く操作。 */
  headerActions?: React.ReactNode;
  /** 見出しの行を出さない（#7143。中身が見出しと閉じるボタンを持つ `GraphInspector` だけ）。ダイアログの名前は title のまま。 */
  headerHidden?: boolean;
  /** 見出しの行の「前へ / 次へ」（ListDetailPager の props。#2281）。headerActions の左に置く。 */
  pager?: ListDetailPagerProps;
  /**
   * 開いたときのフォーカスの先（#2360）。first（既定）は先頭の操作（閉じるボタン）、dialog はシートそのもの
   * （読むための内容のシート。キーボードで開いた直後の Escape 1 回で閉じる。最初の Tab で先頭の操作へ）。
   */
  initialFocus?: "first" | "dialog";
  children: React.ReactNode;
  className?: string;
  /** 本文（flex の縦並び・中でスクロール・p-frame）への追加のクラス。 */
  bodyClassName?: string;
  /** シートの data-testid。scrim は `<testId>-scrim`。 */
  "data-testid"?: string;
}
```

- 閉じている間も描いたまま（`inert`・`data-state="closed"`）。開いている間は `data-state="open"`。
- キー操作はナビのドロワーと同じ helper（`focusableIn` / `navDrawerKeyAction`）。閉じるボタンの Tooltip が出ている間の 1 回目の Escape は吹き出しだけを閉じる（README §4「`Tooltip`」）。
- `footer`（本文の下に固定する確定の行。`<testId>-footer`）・`initialFocusRef`（開いたときのフォーカスの先）・`fullScreenBelowSm`（sm 未満で全画面）は一覧から選んで追加するシート（`ListPickerSheet`。#5279）が使う。

```ts
  /** 開いたときにフォーカスする要素（例: 中の検索欄）。描かれていればフォーカスの先は initialFocus より優先。 */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** sm 未満で全画面にする（wide は常に全画面）。 */
  fullScreenBelowSm?: boolean;
  /** 本文の下に固定する確定の操作の行（区切り線と余白は部品が持つ）。 */
  footer?: React.ReactNode;
```

- 単体テストは `packages/ui/tests/side-sheet.test.tsx`・`list-picker-sheet.test.tsx`、実ブラウザは Agent の `e2e/chat.spec.ts`（375px の開閉・Esc・外側・フォーカスの戻り）と RAG の `e2e/knowledge-bases.spec.ts`（「文書を追加」のシート）。

---

## GraphInspector / GraphInspectorHeader — **新規**（#7143）

図の横の詳細の枠と見出し（`@production-ready/ui/graph-explorer`）。広い幅は図の右の `aside`、並べられない幅は下からの `SideSheet`（`narrow`）。

```tsx
<GraphInspector label="詳細" closeLabel="詳細を閉じる" open={open} narrow={narrow} onClose={close} className="pr-graph-inspector border-l border-border">
  <GraphInspectorHeader as="h2" kind="担当者" title="担当者 A" />
  <Tabs className="pr-graph-inspector-tabs" … />
  <div className="pr-graph-inspector-body">…</div>
  <div className="pr-graph-inspector-foot">…操作…</div>
</GraphInspector>
```

- **並び**: 見出し（対象の種類と名前。右に前へ / 次へ・閉じる）→ タブ → 本文（ここだけスクロール）→ 操作。操作はどのタブでも見え、図が画面より高いときも表示範囲の下端に残る。
- **見出しは選んだ対象の名前。** 領域の名前（`label`）は `aria-label` に置き、見える見出しにするのは何も選んでいないときだけ（`title` を省く）。同じ名前をタブに付けない。
- **何も選んでいないときは、タブを出さず案内を 1 文だけ出す。**選ばなくても読める中身があるとき（NL2SQL の質問の接地確認の関係一覧・接地パス）はタブを残す。
- **左右の余白は `structure/graph-workspace.css` が 1 か所で持つ**（1rem。図と区切り線の間も同じ）。見出し・タブの枠・本文・操作に `px-*` を足さない。図の側の列には `pr-graph-main` を付ける。
- **初めは閉じる。** 図と、図にあるものの一覧は、選んだものが無い間は閉じて図を広く使い、選ぶと開く。開いた後は、選択を外しても利用者が閉じるまで開いておく。検索結果の一覧の横で読む詳細（Wiki 検索の「検索結果」）は初めから開く。
- **開閉でノードを画面の上で動かさない**（`GraphExplorer` と、NL2SQL の `OntologyGraphCanvas`。#7142・#7143）。選んだノードが詳細に隠れるときだけ、見えるところまで動かす。範囲合わせの動きの途中で開閉したときは、途中の位置ではなく動きの行き先を元にする（#7315）。

---

## ListDetailLayout / useUrlSelection / ListDetailPager — **新規**（#2281）

B 型（マスタ詳細の閲覧）の一覧 + 詳細。規則は UX 契約 [page-archetypes.md §1 B](../ux-contracts/page-archetypes.md)、見た目と振る舞いの表は README §4「`ListDetailLayout`」。

```tsx
import { useSearchParams } from "react-router-dom";
import {
  EmptyState, ListDetailLayout, ListDetailPager, PageHeader, adjacentListItems,
  useListDetailSplit, useUrlSelection,
} from "@production-ready/ui";

const [searchParams, setSearchParams] = useSearchParams();
const split = useListDetailSplit(); // xl（1280px）以上か
const selection = useUrlSelection({ param: "table", searchParams, setSearchParams, singlePane: !split });
const { previous, next } = adjacentListItems(items, selection.selectedId, (item) => item.id);

<PageHeader
  title={t("tables.title")}
  // 1 ペインで詳細を出している間だけ「一覧へ戻る」
  back={!split && selection.selectedId ? { label: t("common.backToList"), onClick: selection.clear } : undefined}
/>
<ListDetailLayout
  id="table-management"                 // 幅・開閉の保存 key と data-testid（list-detail-<id>…）
  storagePrefix="production-ready-nl2sql.listDetail"
  listLabel={t("tables.list")}          // 一覧の列の名前・開閉ボタンの名前
  detailLabel={t("tables.detail")}
  listHeader={<ListToolbar … />}        // スクロールしない
  list={<DataTable className="min-h-0 rounded-none border-0" stickyHeader … />}  // 列の中でスクロール
  listFooter={<LoadMoreFooter … />}
  hasSelection={selection.selectedId !== null}
  detail={<TableDetail id={selection.selectedId} />}
  emptyDetail={<EmptyState title={t("tables.emptyTitle")} hint={t("tables.emptyHint")} />}
  detailToolbar={
    <ListDetailPager
      onPrevious={previous ? () => selection.select(previous.id) : null}
      onNext={next ? () => selection.select(next.id) : null}
    />
  }
/>
```

### props

| prop | 型 | 説明 |
|---|---|---|
| `id` | `string` | `<feature>-<view>`。保存 key（`storagePrefix` + `.` + `id`。値は `{ listWidthRem, collapsed }`）と `data-testid`（`list-detail-<id>`・`-list`・`-detail`・`-resizer`・`-toggle`） |
| `listLabel` / `detailLabel` | `string` | 列の読み上げ名（翻訳済み）。`listLabel` は開閉ボタンの名前・Tooltip にも使う |
| `listHeader` / `list` / `listFooter` | `ReactNode` | 一覧の列の上（固定）・本体（列の中でスクロール。`data-list-detail-body`）・下（固定。中身が何も描かない〔0 件の `Pagination` など〕ときは帯を出さない。#2283） |
| `hasSelection` | `boolean` | 選んでいるか。1 ペインでは一覧と詳細のどちらを出すかを決める |
| `detail` / `emptyDetail` | `ReactNode` | 選んだ対象の詳細 / 2 ペインで未選択のときの空の状態 |
| `detailToolbar` | `ReactNode` | 詳細の上端の行の右（`ListDetailPager`）。2 ペインでは行の左に開閉ボタンが出る |
| `itemSelector` | `string` | ↑ / ↓ でフォーカスを移す項目（既定 `[data-row-title-button]` = `RowTitleButton`） |
| `storagePrefix` | `string` | 既定 `production-ready.listDetail`。製品ごとに分ける |
| `labels` | `Partial<ListDetailLayoutLabels>` | 分割線の名前・案内・値の読み上げ（既定は日本語） |

- 状態は `data-list-detail-layout="split" \| "single"`・`data-list-detail-view="both" \| "list" \| "detail"`・`data-list-collapsed`。列の上・下の帯は `data-list-detail-header` / `data-list-detail-footer`。
- **一覧の列の高さ（2 ペイン。#2330）**: 列の高さ = 本文のスクロール領域（`AppShell` の main）の見える高さ − 列の上端（本文の中の位置。スクロールに依らない）− 置き場所の下の余白（祖先の `padding-bottom`・`border-bottom`。`PageBody` の 1.5rem）。最小 `LIST_DETAIL_MIN_LIST_HEIGHT_REM`（20rem）。貼り付く位置は上端に貼り付く `PageHeader`（`[data-page-header]`）の下 + `LIST_DETAIL_STICKY_GAP_REM`（1rem）。最初の描画の前（layout effect）と、祖先・見出し・本文の大きさが変わったとき（`ResizeObserver`・window の resize）に測り、`--list-detail-list-height` / `--list-detail-list-top`（rem）で渡す。本文のスクロールでは測り直さない（詳細が長くても列は伸びない）。計算は純粋関数 `fitListColumn`（`lib/list-detail.ts`）。詳細が短ければ本文に縦のスクロールは出ず、列の下の帯は本文をスクロールせずに見える。**置き場所の末尾に置く**（後ろに兄弟の要素を置くと、その分だけ本文がスクロールする）。1 ペインは `top: 1rem`・高さは画面 − 2rem（md 未満は − 5.5rem）のまま。
- `useUrlSelection({ param, searchParams, setSearchParams, singlePane })` は `{ selectedId, select, clear, replace, removed }`。`select` は 1 ペインで未選択から選ぶときだけ push、それ以外は replace。`clear` はこの画面で push して入ったなら `history.back()`、URL から直接開いたなら検索パラメータを消して replace。`removed(id)` は削除の成功で呼び、消した対象が表示中のときだけ選択を外す（`onSuccess` で `replace(null)` を呼ばない）。`packages/ui` は router に依存しないので、`searchParams` / `setSearchParams` は製品が `useSearchParams()` から渡す。
- 応答を待ってから URL を変える処理（始めた対象を開く・消した対象を閉じる）は、`onSuccess` で直接 `select` / `clear` / `replace` を呼ばず、`useAfterNavigation`（移動の描画が終わってから、その画面にいるときだけ動く）と `useRemovedTarget(selectedId, close)`（削除した対象が表示中のときだけ閉じる）を使う（#7499・#7531）。`useUrlSelection` の画面は、その `removed` を使う（中で `useRemovedTarget` を使っている）。直接使うのは、URL の選択を自分で持つ画面だけ。`onSuccess` は画面を離れた後も動き、その時点の値は URL より古いことがあるので、利用者が移った先の画面を閉じてしまう。
- `ListDetailPager`（`onPrevious` / `onNext` は無ければ `null`、`testId` で `-previous` / `-next`）と `adjacentListItems(items, selectedKey, getKey)` は、詳細の上端の行と `SideSheet` の `pager` で共有する。
- 共通のユーザー・ロール・権限管理（`@production-ready/system-settings`）はこの部品を使わず、全幅の一覧 → 全幅のエディタ（A 型。#4635）。開いている対象は `useSecurityEditorSelection`（`users-roles/shared.tsx`。共有の `useUrlSelection` を 1 ペインで使い、`?user=` / `?role=`、`new` は新規作成。「一覧へ戻る」の履歴の戻りは router の `navigate(-1)`）。
- NL2SQL のテーブル・ビューの管理とデータの表示（`DbObjectListDetail`）は `layout="single"` / `listVariant="table"` の全幅の一覧 → 全幅の詳細（A 型。#4645）。前へ / 次へは詳細の操作の行の右端（640px 未満は操作の上の行の右端。#7529）（`detail` を関数で渡す）。
- 単体テストは `packages/ui/tests/list-detail-layout.test.tsx`・`url-selection.test.tsx`。実ブラウザは、2 ペイン（幅・開閉・↑ / ↓・一覧の列の高さ。1280px / 1920px で本文がスクロールしない・詳細が長いと列の高さが変わらず見出しの下に貼り付く。判定は `tests/e2e/_helpers/list-detail-fit.ts`。#2330）が NL2SQL の `tests/e2e/feedback-management.spec.ts`、`layout="single"` / `listVariant="table"`（全幅の表・戻るとページとフォーカス・前へ / 次へ）が `table-management-list-detail.spec.ts`・`data-management-list-detail.spec.ts`。

## 間隔を持つ部品と Stack / Row — **新規**（#7515）

部品どうしの間隔と、部品の中の余白は、次の部品が持つ。**間隔・余白のクラス（`space-y-*`・`gap-*`・`p*-*`）を渡さない。** 段と値は [tokens.md](./tokens.md)「間隔の 4 段と余白の 3 種類」。

| 部品 | 中身の間隔 | 余白 |
|---|---|---|
| `PageBody` | `section` | 上下 1.5rem、左右は画面の幅で 1 / 1.5 / 2rem |
| `Section` | `block` | — |
| `CardHeader` | `text` | 1.25rem、下 1rem |
| `CardContent` | `block` | 1.25rem。上は、見出しの無いカードだけ |
| `TabPanel` | `section`。`Card` の中では `block` | — |
| `Disclosure` | `block` | card 0.75rem、plain は上 0.5rem |

部品で決められない並びは、縦を `Stack`、横を `Row` でまとめ、段を名前で選ぶ。

```tsx
<Stack gap="text"><h3>…</h3><p>…</p></Stack>
<Row><Button>…</Button><Button>…</Button></Row>
```

`Stack` / `Row` で書けない並び（grid、幅で縦横が変わる並び、`<ul>` など）は、同じ段の名前のクラスで書く。

```tsx
<div className="grid gap-block md:grid-cols-2">…</div>
<ul className="space-y-action">…</ul>
<div className="rounded-md border border-border p-frame">…</div>
```

- 数値（`gap-3`・`p-3`）と、要素の外側の余白（`mt-*`・`mb-*`・`ml-*`）は書かない。外側に付けたくなったら、親に `space-y-text` や `flex gap-action` を持たせる。文字の横のアイコンの縦の位置は `pr-icon-line` でそろえる。
- `Stack` の既定は `block`、`Row` の既定は `action`。`Row` は入りきらないと折り返す。
- 列の並びを持つカードは、`CardContent` の中に grid の `div` を置く（`CardContent` を grid にして `gap` を渡すと、縦の間隔と足し合わさる）。
- 図の中（Graph・Wiki・ER 図の描画領域）とチャットの会話の流れは対象外。図の周りのタブ・絞り込み・横のパネルは 4 段にそろえる。図の `TabPanel` は `gap="none"` で部品の間隔を消し、中身が持つ（`space-y-0` では、カードの中の既定が残る）。
- 確かめ方: U（`packages/ui/tests/spacing.test.tsx`・`disclosure.test.tsx`）。数値と外側の余白は lint（`design-system/spacing`。`scripts/frontend-rules.test.mjs`）が、共通部品と 3 製品の画面で止める。
- 共通部品の中も同じ段で書く。対象外のファイル（チャットの会話の流れ、ボタンと入力欄の内側、表のセル、図の中）は `packages/ui/eslint.config.mjs` に並べる。次の 3 つだけは、理由を書いて 1 行ずつ外す（利用者の承認が要る。D-6852）: 枠の無いボタンの文字を左端にそろえるような位置合わせの負の余白、部品の高さから計算する上下の余白、ページの端。

## CodeBlock — **新規**（#7509）

SQL・DDL・JSON・コマンドなど、書かれたとおりに見せる文字の枠。文字の大きさ・余白・折り返し・スクロールが出る高さを部品が決め、画面ごとに変えない（`className` と高さの引数は無い）。

```tsx
<CodeBlock language="sql" label={t("nl2sql.sql.region")}>{sql}</CodeBlock>
<CodeBlock surface="sunken" language="json" label={t("run.rawJson")}>{json}</CodeBlock>
```

| prop | 型 | 既定 | 使い方 |
|---|---|---|---|
| `children` | `string` | 必須 | 表示する文字。空のときの「-」は呼び出し元が渡す |
| `label` | `string` | 必須 | 領域の読み上げ名（翻訳済み） |
| `surface` | `"code"` / `"sunken"` | `"code"` | `code` は画面の主な内容として読む SQL・DDL・プロンプト・Markdown の原文（両テーマで暗い面・14px）。`sunken` は詳細の中で補助として見る JSON・コマンド・例（灰色の面・12px） |
| `language` | `string` | — | 内容の言語。`data-language` に出す |
| `testId` | `string` | — | e2e 用 |

- 長い行は折り返す。横のスクロールは出さない。
- 高さは内容に合わせ、`min(24rem, 70dvh)` を超えたときだけ縦にスクロールする。
- いつも `tabIndex={0}`・`role="region"`・`aria-label` を持つ（WCAG 2.1.1。#6293）。
- 外側の間隔は、置き場所の部品（`CardContent`・`Disclosure` など）か `Stack` が持つ（#7515）。
- 製品で `<pre>` を手書きすると lint が止める。使わない所: 会話の流れの中のコード（`MarkdownText`・`ChatSqlBlock`）・文書の原文のプレビュー・表のセルの中の短い SQL・見出しと操作を持つ枠の中のログ。製品側の例外は理由を添えて行ごとに除外する。
- 確かめ方: L（lint）・U（`packages/ui/tests/code-block.test.tsx`）。

## 見た目の順と DOM の順 — 規則（WCAG 2.2 の 1.3.2・2.4.3。#6303）

- **DOM を意味の順（読み上げ・Tab の順）に並べ、CSS で見た目の順を変えない。** `order-*`・`flex-row-reverse` / `flex-col-reverse`・`grid-flow-dense`・style の `order` / `*-reverse` は adherence の lint（`design-system/ui-tokens`）が止める。
- 欄の説明は欄の `helper`（欄の直下・`aria-describedby`）に置き、ほかの欄の後ろへ回してから CSS で戻さない（NL2SQL のプロファイルの名称の補足は、この規則で欄の `helper` に直した）。
- 例外は、名前の付いた独立の領域（`section` / `aside` の `aria-label`）どうしを幅で並べ替えるときだけ。領域の中の順は変えず、その行に `eslint-disable-next-line` と理由を書く（NL2SQL の SQL の根拠の図と選択の詳細・オントロジーの問い合わせの図と詳細。狭い幅で詳細を図の上に出す。#1788）。
- grid の位置（`row-start-*`・`col-start-*`・`grid-template-areas`）で置き直すときも同じ基準で、読み上げの順で意味が通る（ラベル → 値 → 操作など）ことを確かめる。重ねて大きさを確保する（`RunStopButton` の 2 つの文言）・装飾の層は対象外。
- 確かめ方: L（上の lint）・A・M（[quality-standards.md](./quality-standards.md)）。

## ドラッグの代わりの操作 — 規則（WCAG 2.2 の 2.5.7。#6303）

ドラッグ（押したまま動かす）でする操作には、ドラッグしない 1 回の押下（クリック・タップ）で同じ結果にする手段を、同じ画面に置く。キーボードの操作だけでは足りない（2.5.7 はポインタで代わりがあること）。

| 部品 | ドラッグでする操作 | 代わりの操作 |
|---|---|---|
| `FixedSplitPane` の divider | 左右の比率を変える | 動かさずに押して離す（クリック）・Enter / Space で 1:1 → 左を広く → 右を広くの段を切り替える。Home で 1:1。押してから `SPLIT_DIVIDER_CLICK_SLOP_PX`（4px）より動かしたらドラッグで、続く click では切り替えない |
| `ListDetailLayout` の分割線 | 一覧の列の幅を変える | クリック・Enter / Space で既定（20rem）→ 最も広い → 最も狭い（16rem）の段を切り替える（`nextListWidthPreset`）。Home で既定。開閉ボタンで一覧を畳む |
| `GraphCanvasControls`（React Flow）・`GraphExplorer`（Cytoscape） | 図の表示の範囲を動かす（パン） | 操作の行の移動のボタン（`GraphPanButtons`。左・上・下・右。1 回で画布の 25%。前の表示に戻るの履歴に残す）・拡大 / 縮小・全体表示・選択を中心に表示 |
| `GraphExplorer`（Cytoscape） | 背景のドラッグの範囲選択（と、修飾キー + クリックの複数選択）で、任意の複数のノードを選ぶ | 操作の行の先頭の「複数選択」（`aria-pressed` の切り替え）。オンの間は、修飾キーなしのクリック・タップでノードを選択に加える・外す（Cytoscape の `selectionType: "additive"`）。凡例の種類は今の選択に加え、右クリックのメニューは押したノードを加えて開く。キーボードは矢印で選択を変えずに移り（いまのノードを破線の外枠で示す）、Space で加える・外す。オフに戻しても今の選択は残す（#6317） |
| 図と詳細（#6498・#7143） | 図と並べて情報を読む | `pr-graph-workspace` の画布（`pr-graph-surface`）で高さを決め、右欄（`pr-graph-inspector`）の下端を揃える。詳細の枠と並びは上の「GraphInspector」に従う（NL2SQL の質問の接地確認と SQL の接地確認も同じ）。Wiki・KB 内 Wiki・Graph 検索・KB Graph・NL2SQL で共用し、各機能の内容と権限は分離する。一覧からの明示的な移動は `revealEdge` に渡し、選択と戻り先を変えない。 |
| 図の全画面（#6500） | 図を広げて探索する | 検索し直しても残る外枠に `useGraphFullscreen` の attributes と accessible name を渡し、右上に action を置く。通常の画布はデスクトップで 720px 以上、スマートフォンの縦向きで 65svh（360px 以上）。全画面では上の操作を除いた残りを使う。ブラウザーが全画面を許可しない場合もページ内で広げる。 |
| `GraphExplorer`（#6492） | 配置の切り替え・位置の固定 | `layouts` 指定時に共通の `SelectField` で力学・階層・放射状・円形を選ぶ。放射状はいつでも選べる。中心のノードが 1 点に決まるまでは今の並びのまま、選択欄のすぐ右の説明（`needsCenter`）で待ち、1 点選ぶと並べる（中心を替えるときは、選んでから「放射状」を選び直す。#7176）。経路順は呼び出し元が渡した順序付きの経路の辺がすべて見える場合だけ。位置を固定する操作と解除はノードのメニューに置く。展開時は既存の位置を保ち、再配置でも固定点を動かさない。保存するのは利用者・製品・画面ごとの配置名だけ。経路と中心の ID は保存しない。 |
| `GraphCanvasControls`・`GraphExplorer` | ノードの位置を動かす | 位置は内容・保存の結果を変えない見え方の調整なので、配置し直す（`relayout` / `reset`）と選択を中心に表示で代える（位置そのものを決める操作は持たない） |
| `FileDropzone`・`ChatComposerAttachmentArea` | ファイルを置く | 領域（またはボタン）を押してファイルの選択を開く |
| 文書のプレビュー（`PreviewViewer`） | 拡大した頁をつかんで動かす | 表示の領域のスクロールバー・ホイール・拡大 / 縮小のボタン |

- 分割線の案内（`hint` / `resizeHint`）は `Tooltip` で出し、説明として結び付ける（クリックで切り替えられることを見える文で知らせる）。
- 新しくドラッグの操作を足すときは、共有の部品に代わりの操作と一緒に入れ、`packages/ui/tests/drag-alternatives.test.tsx` に確認を足す。並べ替えのドラッグ（`draggable`）は 3 製品に無い。足すなら行ごとの「上へ」「下へ」のボタンを一緒に置く。
- 確かめ方: U（`drag-alternatives.test.tsx`・`list-detail-layout.test.tsx`）・M（[quality-standards.md](./quality-standards.md)）。
- **複数の指の操作（2 本指のタップ・ピンチ）にも、1 本のポインタの 1 回の押下の代わりを置く**（WCAG 2.2 の 2.5.1。#6331）。`GraphExplorer` のノードのメニュー（右クリック・ContextMenu・Shift＋F10。タッチの端末では Cytoscape の `cxttap` が 2 本指のタップ）は、操作の行の「選択したノードの操作」（`Ellipsis`。選択が無い間は disabled。メニューの「外す」などで選択が空になっても、フォーカスを持つ間は `aria-disabled` で止めてフォーカスを残す。`aria-haspopup="menu"`・`aria-expanded`）でも開く。複数選択のオンの間は、右クリック・ContextMenu・Shift＋F10 とも、押した・いまのノードを選択に加えてから開く。項目と呼び出しは右クリックと同じで、選んだノードがまとめて対象になる。閉じるとボタンへフォーカスを戻す。ピンチの拡大・縮小は操作の行の拡大 / 縮小のボタンで代える。長押しだけの入口は見つけにくいので主にしない。
