---
title: "ARCHITECTURE — RAG / NL2SQL / Agent はこのデザインシステムをどう使うか"
version: 1.5.0
status: approved
owner: platform
created: 2026-09-13
updated: 2026-12-31
---

# ARCHITECTURE — RAG / NL2SQL / Agent はこのデザインシステムをどう使うか

3チームが読む**契約書**です。迷ったらこの文書が優先します。

---

## 1. 依存の向き

これが一番大事です。**3アプリはデザインシステムのプロジェクトを直接参照しません。**

```
Claude Design（design system プロジェクト）
    仕様を決める場所。コードは出荷しない。
    トークン・コンポーネント仕様・コピー規約・アクセシビリティ要件の唯一の決定場所。
        │
        │  ハンドオフ → docs/design-system/ にコミット（以降ここが正本）
        ↓
packages/ui  =  @production-ready/ui
    唯一の実装。3アプリが共有する 1 パッケージ。
        │
        │  file:../../platform/packages/ui
        ↓
RAG / NL2SQL / Agent
    業務ロジックとナビゲーションだけを持つ。
```

**逆流させないこと。** アプリ側で見つけた改善は、アプリに実装してから昇格させるのではなく、
デザインシステム側で決めてから `packages/ui` に入れます。以前 NL2SQL が独自の `button.css` と
`.dark` を持っていたのは、この向きが逆になった結果でした（共有の部品へ移して解消済み）。

---

## 2. 各アプリの入り口

### 2-1. スタイルの読み込み

```css
/* frontend/src/globals.css */
@import "tailwindcss";
@import "@production-ready/ui/styles.css";
@source "../node_modules/@production-ready/ui/dist";
```

**`main.tsx` から JS で import しないでください。** `@tailwindcss/postcss` は JS から import した CSS を
別の Tailwind ルートとして処理するため、トークン CSS の `@theme inline` と `@source` が `globals.css` 側に効かず、
`bg-primary` 等の共有ユーティリティが生成されません（RAG で実測）。

**そして各アプリの `globals.css` からトークン定義ブロックを削除します。**
`:root { --primary: … }` や `.dark { … }` がアプリ側に残っていると二重管理になり、
必ず片方だけ更新される事故が起きます。

アプリの `globals.css` に残してよいのは、そのアプリ固有のレイアウト（業務画面特有の
グリッドなど）だけです。**色・型・余白・角丸・影を書いてはいけません。**

### 2-2. テーマ切替

`<html>` の属性だけで切り替わります。CSS の `color-scheme` が全トークンを解決します。

```ts
document.documentElement.dataset.theme = "dark";   // "light" | "dark" | "auto"
```

| 指定 | 挙動 |
|---|---|
| 属性なし | ライト（既定） |
| `data-theme="light"` | ライト |
| `data-theme="dark"` | ダーク |
| `data-theme="auto"` | **OS 設定に追従** |
| `class="light"` / `class="dark"` | 旧 API。既存3アプリの実装のまま動く |

新規コードは `data-theme` を使ってください。`.light` / `.dark` は移行期間のための互換です。

### 2-3. アイコン

アイコンは `lucide-react` のコンポーネントを props に渡します（`icon={Upload}`。型は `LucideIcon`）。
`currentColor` で描かれ、寸法は `packages/ui` が 14 / 16 / 20 / 24px に固定します。アプリ側で `lucide-react` を
依存に持ち、バージョンを `packages/ui` と揃えてください（今は 3 製品と `packages/ui` の `package.json` とも `^1.80.0`）。**絵文字と手描き SVG は禁止です**
（`Spinner` が唯一の自作グリフ）。

---

## 3. 1画面の書き方（これが全画面の型）

```tsx
import {
  AppShell, Sidebar, PageHeader, PageBody, Section,
  Tabs, TabPanel, DataTable, Pagination, Button, StatusBadge,
} from "@production-ready/ui";
import { RefreshCw, Upload } from "lucide-react";

export function DocumentIndexScreen() {
  const [view, setView] = useState("all");
  const [sort, setSort] = useState({ key: "updated", direction: "desc" });

  return (
    <AppShell sidebar={<Sidebar product="RAG" sections={navConfig} currentPath={path} account={me} />}>
      <PageHeader
        breadcrumbs={[{ label: "ナレッジ構築" }, { label: "文書インデックス" }]}
        title="文書インデックス"
        subtitle="アップロード済み文書の解析・索引状態を確認します。"
        actions={[
          { id: "upload", kind: "primary",   label: "文書アップロード", icon: Upload },
          { id: "refresh", kind: "utility",   label: "最新情報を取得", icon: RefreshCw, loading: refreshing },
        ]}
        tabs={
          <Tabs value={view} onChange={setView} items={[
            { id: "all",     label: "すべて",   count: 124 },
            { id: "indexed", label: "索引済み", count: 118 },
            { id: "failed",  label: "失敗",     count: 6 },
          ]} />
        }
      />
      <PageBody>
        <TabPanel id="all" value={view}>
          <Section title="文書一覧">
            <DataTable columns={columns} rows={rows} sort={sort} onSortChange={setSort} />
            <Pagination page={page} totalPages={total} onPageChange={setPage} range={{ start: 1, end: 25, total: 124 }} />
          </Section>
        </TabPanel>
      </PageBody>
    </AppShell>
  );
}
```

**構成は必ず `AppShell` → `Sidebar` + (`PageHeader` → `PageBody` → `Section`) の順です。**
この順序を外れた画面はレビューで差し戻してください。

`PageHeader` と `PageBody` は**常に画面幅いっぱい**で、左端がそろいます。幅を画面ごとに選ぶ引数はありません（#7507）。

フォームの欄の並びは `FormGrid` に置きます（欄の並びは最大 60rem・置き場所 57.5rem 以上で 2 列。#1891）。
欄の補足（`helper`）・エラーの文は、欄の幅ではなく置いた枠の幅で折り返します（#2063）。

- **同じ行に 2 つ並ぶ欄**は 2 列のまま、補足はセルの幅で折り返します。
- **行に 1 つしか無い欄**（2 列の並びの奇数番目の最後の項目・唯一の項目・`col-span-full` の項目）は行の全体に
  またがり、補足は**置き場所（カード）の行の幅**で折り返します。60rem で止めず、同じカードの切り替えの行の説明と
  同じ幅にそろえます（#5817）。入力欄・選択欄そのものは広げません（値の種類の段の幅。`full` は 60rem）。
- 行に 1 つの欄のために、製品で `col-span-full` や補足の幅を足しません。`FormGrid` と欄の部品が決めます
  （`packages/ui/src/styles/structure/form-grid.css`）。

---

## 4. 責任の境界

| `packages/ui` が持つ | 3アプリが持つ |
|---|---|
| 色・型・余白・角丸・影・モーションの全トークン | `nav-config.ts` — ナビ構造 |
| すべてのコンポーネントと状態（hover / focus / active / disabled） | `i18n.ts` — 業務コピー |
| ARIA・キーボード操作・スキップリンク・強制カラーモード | データ取得・状態管理・権限 |
| テーマ（light / dark / auto）と面スコープ | ドメイン enum → `StatusBadge` variant の対応表 |
| 日本語の行組版（禁則処理） | 画面固有の業務レイアウト |

### ドメイン enum のマッピングはアプリの責任

`packages/ui` は業務語彙を知りません。アプリが対応表を持ちます。

```ts
// RAG
const FILE_STATUS: Record<FileStatus, StatusBadgeProps["variant"]> = {
  INDEXED: "success",
  PARSING: "warning",
  FAILED:  "danger",
  QUEUED:  "neutral",
};

<StatusBadge variant={FILE_STATUS[file.status]} label={t(`fileStatus.${file.status}`)} />
```

ラベルは必ず翻訳済みの文字列を渡します。`packages/ui` 側に日本語を足さないこと。

---

## 5. アプリがやってはいけないこと

| 禁止 | 代わりに |
|---|---|
| 色トークンを自前で定義する | `packages/ui` の `--color-*` を使う |
| 生の hex / 生の px を書く | トークンを `var()` で参照 |
| `TextField` / `PageHeader` / ボタンを再実装する | 共有コンポーネントを使う |
| `<table>` を手書きする | `DataTable` |
| `<div style={{ padding: "1.5rem 2rem" }}>` を書く | `PageBody` |
| `ToggleChip` をタブ代わりに使う | `Tabs`（タブ＝ビュー切替 / チップ＝絞り込み） |
| `loading` 中にラベルを「実行中…」に差し替える | ラベルは変えない。アイコンがスピナーに置き換わる |
| **製品ごとのアクセント色を作る** | 製品は wordmark とナビと内容で区別する |
| コンポーネント内部への直 import | パッケージのルート、または公開の `@production-ready/ui/graph` 入口から import |
| 絵文字・手描き SVG | `lucide-react` のアイコン |

### lint で機械的に守る

`docs/design-system/adherence.oxlintrc.json` を3アプリの lint 設定から参照すると、`src/**/*.{ts,tsx}` の以下がエラーになります。
ESLint での取り込み方は、`platform/AGENTS.md`「lint」節を参照してください。
共通の値の規則（`design-system/ui-tokens`）は、部品を実装する `packages/ui` 自身にも掛かります（`packages/ui/eslint.config.mjs`。ほかの規則は部品を使う側の規則なので掛けない。#5522）。

- 生の hex（`#1a73c1` など。`color-mix(…, #000)` の混ぜる色も）→ 色トークンを使う（暗くするなら `--color-*-emphasis-hover` 等の専用のトークン）
- 余白（`gap` / `space` / `p` / `m`）の任意の px（`gap-[8px]`）→ 段の名前（`gap-action`・`p-frame` など。[tokens.md](./tokens.md)「間隔の 4 段と余白の 3 種類」）
- 間隔・余白の数値（`gap-2`・`p-3`）と外側の余白（`mt-1`）→ 段の名前と、親の間隔（`design-system/spacing`。直し終わった package から有効。D-7515）
- `focus-visible:outline-*` の無い `outline-none` → 外してグローバルの `:focus-visible` に任せる（同じ className か `cn` の引数に `focus-visible:outline-*` を書くか、`tabIndex={-1}` のプログラムでだけフォーカスを移す容器なら許す）
- `text-lg`（型のスケールの外）→ `text-sm` / `text-base` / `text-xl`
- 接尾辞なしの `rounded`（Tailwind の固定値でトークンを通らない）と `font-bold` 以上（太さ 700 以上）→ `rounded-sm` / `-md` / `-lg` / `-xl`、`font-normal` / `font-medium` / `font-semibold`（#6164）
- 製品での `<pre>` の手書き（`CodeBlock` を使う。#7509）
- スクロールする `<pre>`（`overflow-auto` / `-x-auto` / `-y-auto` / `-scroll`）で `tabIndex`・`role="region"`・`aria-label`（または `aria-labelledby`）のどれかが無い → 3 つを付ける。名前は中身を表す語にし、外側の region と同じにしない（WCAG 2.1.1。#6293）
- inline style の生の px → 余白・寸法トークンか Tailwind のユーティリティを使う（Tailwind のレイアウト寸法 `min-w-[640px]` 等は画面固有のレイアウトとして許容）
- デザインシステムに無い書体 → `var(--font-sans)` / `var(--font-mono)`
- 文字サイズ・行間・字間・角丸の任意値（`text-[10px]` / `rounded-[3px]`）→ `text-xs` / `rounded-md` 等のトークン
- `grid-cols-[…]` の任意値で `minmax(0,…)` に包まない `fr`（`grid-cols-[max-content_1fr]` / `grid-cols-[1fr_auto]`）→ `minmax(0,1fr)`。`1fr` の最小は中身の最小の幅で、長い値で列が広がり横にあふれる。意図した最小の幅は `minmax(8rem,1fr)`（#4803）
- 旧トークン名（`bg-card` / `var(--primary)` 等。§5 の表の左列）→ 新名
- `@production-ready/ui/dist/**` など内部パスへの直 import → パッケージのルート、または公開の `@production-ready/ui/graph` 入口から import する
- `@production-ready/ui/graph-explorer` は Cytoscape.js（fcose）の探索の画布 `GraphExplorer` を提供する（#5922）。Wiki の図（Wiki 検索・ナレッジベース詳細）と NL2SQL の概念図の「全体」のように、ノードを辿って広げる図はこれで描く。操作は Neo4j Browser / Bloom を基準にそろえる: 力の配置と、展開しても既存のノードを動かさない差分の配置・クリックで選択して詳細を画布の外に出す・ダブルクリックと Enter で隣接を展開（1 回の件数は製品が決め、残りは「さらに展開」の点。NL2SQL の概念図は最初から全部を出し、共通の設定の数を超えるときだけツールバーの「さらに展開（残り n 件）」で足す。#7178）・種類ごとの塗りと大きさと件数つきの凡例（画布の外の上。押すとその種類を選ぶ）・関係の種類の絞り込み（画布の外の上。数の多い関係は実線で文字なし、ほかは点線で種類の文字）・ドラッグ（辺が追従）・Shift＋ドラッグの範囲選択と Shift / Ctrl のクリックの複数選択（その代わりに、操作の行の先頭の「複数選択」をオンにすると、押す・Space のたびに選択に加える・外す。#6317）・右クリック（ContextMenu・Shift＋F10。タッチの端末では 2 本指のタップなので、操作の行の「選択したノードの操作」でも同じメニューを開く。#6331）のメニュー・hover で隣接以外を薄くする・全体表示。**初期表示・自動配置に戻すは、図の全体（名前を含む）を、節点の名前を読める縮尺（0.65。名前が画面上で 8px 強）以上で画布に収める**。その縮尺で収まらない図は、図の中央をその縮尺で表示する。操作部を除いた範囲に節点の中心が一つも入らない場合だけ、最寄りの節点を中央に置く（#6795）。残りは図を動かして見る（開いた直後に、名前の無い丸だけの図にしない。#5973）。**ボタンやホイールで手動で縮める下限は 0.1（`GRAPH_OVERVIEW_MIN_ZOOM`）。「図全体を収める」を押したときは、必要に応じて 0.1 より小さい縮尺で全体を表示する**（#5953、#6717）。この総覧では名前が隠れるため、ノードを種類ごとの枠の色で直径 3px 以上の点にし、選択中は選択色で直径 5px 以上にする。点は画面だけの目印で、PNG には加えない。拡大や選択への移動で通常の縮尺に戻ると、手動の下限も 0.1 に戻す。「前の表示に戻る」で総覧に戻した場合は、その縮尺と点を復元する。利用者が動かすまでは、画布の大きさが変わったとき・ノードを足したときに同じ合わせ方で合わせ直す。選択を中心に表示・ノードへ移る表示は読める縮尺（`GRAPH_READABLE_MIN_ZOOM`）以上、展開で足したノードへ合わせるときは今の縮尺より拡大しない。React Flow の図（`graph`）の読める縮尺の規則とは別。名前は円の下に 2 行まで（語の切れ目で折り返し、超える分は「…」。完全な名前は hover と詳細）。辺の種類の文字は水平で、画布の背景色の下地を持つ。同じノードの組に文字つきの辺が複数あるときだけ、その辺の文字をそれぞれの曲線に沿って回す（水平のままだと、縦に近い辺で重なる。#5959）。縮んで画面上で 7px を切る文字（辺の文字は縮尺 0.64 未満、名前は 0.54 未満）は隠す（Cytoscape の `min-zoomed-font-size` は 2 の冪の段と画素密度で丸めるので使わない）。**文字つきの辺が画面に多い図（`GRAPH_EDGE_LABELS_ALWAYS_MAX` 本を超える）は、何も選んでいない間は辺を薄くして文字を出さず、選んだ・ホバーしたノードにつながる辺だけ文字を出してほかを薄くする**（Bloom の選択の強調。少ない図はすべての辺に文字を出す。切り替えは画面上の文字つきの辺の数だけで決め、図の内容・関係の種類に合わせない）。配置は、辺の数が節点の数を超える図でばねを弱め（`graphEdgeElasticity`）、つながっていないまとまりを中心へ寄せて（fcose の `gravityRange`）、名前を含むノードが重ならない間隔で全体を小さくまとめる。色は `--color-graph-*`（塗り）と `--color-graph-*-line`（同じ系統の枠）をテーマごとに解き、選択は太い枠、検索の一致は外側の輪で示す（色だけにしない）。canvas は読み上げに出ないので、画布に `aria-label`・操作の説明・選択の読み上げとキーボード操作（Tab で入る・矢印で選択を移す（「複数選択」のオンの間は選択を変えずに移り、いまのノードを破線の外枠で示し、Space で加える・外す）・Enter で展開・メニューのキー）を付け、製品は同じ内容の「一覧」の表示（`Tabs`）を残す。Cytoscape は任意の peer dependency とし、React Flow の入口（`graph`）と分ける。
- `@production-ready/ui/graph` は React Flow（`@xyflow/react` の 13 系）を使う NL2SQL の共通画布・図の操作・ノードの面を提供する（RAG の図は `graph-explorer` へ移り、React Flow を使わない。#6075）。表のカードと線で読む図（NL2SQL の物理 ER と SQL の接地の経路）に使い、辿って広げる探索の図には使わない。React Flow は任意の peer dependency とし、図を使わない製品の root 入口には混ぜない。ノードは `GraphNodeCard`、辺は `graphEdgeStyle`・`GRAPH_EDGE_LABEL_PROPS`・`GRAPH_EDGE_MARKER`・`selectGraphEdgeHandles`・`GraphParallelEdge`、凡例の色は `GraphLegendSwatch` を使い、製品に描画を置かない。レイアウト・種類と色の対応・詳細のデータは各製品が渡す。階層のパスを名前に持つノードは `graphPathLabel` で末尾の段を主な表示にし、完全な名前は `title` と選択の詳細に出す。範囲を合わせる表示（初期表示・全体表示・選択や関係に合わせる・展開後の合わせ直し）は `useGraphReadableFit` / `graphReadableViewport`（縮尺の下限 `GRAPH_READABLE_MIN_ZOOM`。下限で収まらない分は端をそろえて動かして見る）で文字を読める大きさに保ち、`fitView({ minZoom: 0 })` などで下限を外さない。例外は NL2SQL のオントロジー図で利用者が「図全体を収める」を押したときだけ。構築画面と SQL 生成結果では操作部と凡例を避け、総覧の下限まで縮めてよい。初期表示・配置のリセット・選択時には適用しない（#6635）。手で縮める下限は総覧の `GRAPH_OVERVIEW_MIN_ZOOM`（#5908）。操作の文言（`GraphCanvasControls` の `labels`。選択を中心に表示・前の表示に戻るを含む）は製品の i18n から渡し、共有部品に日本語を固定しない。項目が多く狭い画面で画布を覆う凡例は `GraphLegend` の `placement="inline"` で画布の外に置く（#5520）。共通スタイルは `packages/ui` に置き、帰属表示を保持する。利用する製品は Vite の `resolve.dedupe` に `@xyflow/react` を含め、正式 build でも provider と hook を1つの context に集約する。
- `loading` 中に `Button` のラベルを差し替える → ラベルは固定する
- アイコン付きの入力欄（検索欄）の手書き（アイコンの分の `pl-*` を持つ `<input>`）→ `TextField` の `leadingIcon` / `trailing` / `onClear`
- 検索して選ぶ選択欄（`SearchableSelectField`）の `leadingIcon` に虫眼鏡（`Search` 系）を渡す → 渡さない。閉じたボタンは選んだ値と開閉の印だけで、虫眼鏡は開いたパネルの中の検索欄だけ（README §4「`SearchableSelectField` の閉じたボタン」、#1771）
- 開閉できる領域の手書き（JSX の `<details>`）→ `Disclosure`（開閉の状態は `DisclosureChevron`。#397）
- エラーの表示の `role="alert"` の手書き（JSX の `role` の値の `"alert"`。式・三項式の中も）→ 欄・群の検証は `FieldError`（`TextField` / `Fieldset` などの `error`）、ボタンの操作の結果は `FormStatus`、処理・操作の失敗は `ApiErrorBanner` / `Banner`、領域の読み取りの失敗は `ApiErrorState` / `DataLoadFailureState`（UX 契約 messaging.md §7。#6183）
- `<table>` の手書き → `DataTable`（例外は元の文書の表を再現して編集するグリッドだけ。理由を添えて局所的に除外する。#129 / #800）
- `PageHeader` の `actions` に JSX（`<Button>` 等）を渡す → `{ id, kind, label, icon, onClick }` の配列（#800）
- 詳細・作成・編集の画面の確定（`id: "save"` / `"discard"`、`back` のある `PageHeader` の `id: "create"`）を `PageHeader` の `actions` に入れる → フォームの末尾の `FormActionBar`（画面の下端に貼り付けない。README §4「詳細・作成・編集の画面の操作」、#1786 / #2715）
- `rgba()` / `rgb()` / `hsl()` / `oklch()` などの生の色 → 色トークン（透過は `/15` の修飾か `color-mix`。#800）
- 文字サイズ・行間・字間の数値（`fontSize: 11`）と、inline style の余白・角丸の数値（`marginTop: 2`）→ `var(--font-size-*)` / `var(--space-*)` / `var(--radius-*)` か Tailwind のユーティリティ（#800）
- `TextareaField` の高さを `textareaClassName` の `h-*` / `min-h-*` で決める → `rows`（#613 / #800）
- 淡い色の面（`bg-accent-subtle` / `-muted`・`bg-<状態色>-subtle`）と灰色の地（`bg-surface-hover`。値は `neutral`）を className に持つ要素に `data-surface-tint` が無い → 同じ要素に `data-surface-tint="<系統>"`（内側の副次テキストを 4.5:1 にする。対応表で組み立てる class は `surfaceTintFor(className)`。README §6「淡い色の面の上の文字」、#1671）

prop の妥当性（`Button` に存在しない prop を渡す等）は lint ではなく TypeScript の型チェックで検出します。

**新規コードにこの lint を通すのが、ドリフトを止める唯一の現実的な手段です。**

---

## 6. アプリ別の作業（済み）

引き渡しのときの製品ごとの移行の作業（NL2SQL の独自実装の削除、RAG / Agent のダークテーマの受け取り、Agent のサイドバーのフッター、3 製品共通の 6 つの置換）は終わっている。作業の一覧は [保管した記録](../archive/design-system-token-migration.md) にある。

今も残る分担は次のとおり。

- **製品に残すもの（ドメイン固有）**: NL2SQL の `WorkflowProgressStrip`、図（オントロジーなど）。図の色は `--color-graph-*` を使う（種別 = 塗り / 状態 = 線）。
- 製品の `globals.css` は `@production-ready/ui/styles.css` を `@import` し、トークンの定義を持たない（§2-1）。

---

## 7. 変更を入れたいときの手順

アプリ開発中に「このコンポーネントにこの prop が欲しい」と思ったときの正しい順序です。

1. **アプリに実装しない。** そこで実装すると、また NL2SQL と同じ状況になります
2. Claude Design のデザインシステムプロジェクトで仕様を決める
   （トークンか、コンポーネントの prop か、新規コンポーネントか）
3. ハンドオフを受けて `packages/ui` に実装し、マイナーバージョンを上げる
4. 3アプリが `file:` リンク越しに受け取る

**例外はドメイン固有のものだけ**です。`WorkflowProgressStrip` やオントロジーグラフのように
1製品しか使わないものはアプリ側に置いて構いません。判断基準は
**「他の2製品がこれを欲しがるか」** — 欲しがるなら `packages/ui` です。

---

## 8. バージョン運用

3アプリは monorepo `no.1-production-ready-suite` の中で、`file:../../platform/packages/ui` の相対リンクで
ソースを直接参照しています（2026-09-25 に4 repo を統合）。

この構成では **`packages/ui` を壊すと3アプリが同時に壊れます。** そのため:

- `platform/` を変更した PR では、統合 CI が3アプリすべての job を実行します。必須 check `CI OK` が通るまで merge しません
- 見た目に関わる変更は、CI に加えて3アプリをローカルで起動して確認します（light / dark、1280px / 1920px）
- 破壊的変更は、同じ PR で3アプリの利用箇所も直せます。大きな変更で段階移行したい場合だけ、旧名 → 新名の
  エイリアス層を用意して `packages/ui` の変更とアプリの変更を別の PR に分けます
- 将来アプリのリリースサイクルが分かれるなら、`file:` からバージョン付きのレジストリ配布に移す判断が必要です

---

## 9. 迷ったときの参照先

| 知りたいこと | 見る場所 |
|---|---|
| トークン名と値 | 正本は `packages/ui/src/styles/tokens/*.css`。今の値とコントラスト比は `reference/colors-*.html`（正本を直接読む）、旧名との対応は `README.md` §5 / §6 |
| 文字サイズ | `README.md` §3、`reference/type-scale.html` |
| ボタンのアイコンと loading | `README.md` §4「`Button`」 |
| タブとチップの使い分け | `README.md` §4「`Tabs` / `TabPanel`」 |
| 部品の props と使い方 | `components-reference.md`（正は `platform/packages/ui/src`） |
| 意図的な見た目の変更（QA 共有用） | `README.md` §7 |
| 検収基準 | `README.md` §9 |
| まだ決まっていないこと | `README.md` §11 |
| UI 変更時の禁止事項とレビュー観点 | リポジトリ直下の `docs/agents/ui.md`（直下の `AGENTS.md`「作業ごとに読む文書」から参照） |

---

## 10. この文書の位置

この文書はリポジトリの `docs/design-system/ARCHITECTURE.md` にあります。
`AGENTS.md` の「作業ごとに読む文書」の表から参照されており、Claude Code（2.1.277
以降）と Codex は `AGENTS.md` を直接読むため、**UI に触るとき自動でこのルールを
読みます**。zip を配布したりプロンプトを貼る運用は不要です。

デザインシステム側（Claude Design）で決定が変わったときは、`docs/design-system/` の
該当ファイルを差分で更新する PR を出してください。**git の履歴が、誰がいつ何を
変えたかの唯一の記録になります。**


### 大きな本文と引用の閲覧

文書の画面は概要・部分閲覧・完全ダウンロードを分ける。`DocumentPreview.loadTextRange` は
8192文字以下の窓だけを描画し、抽出要素と Chunk は server-side の範囲指定と共通 Pagination を使う。
取得前を空の結果と扱わず、`TimedLoadingState` と Skeleton、失敗時の再試行を表示する。

RAG と Agent のテキストの根拠は共通 `EvidenceReader` を使い、引用を含む原要素から
前後・章節へ広げる。直近3窓を上限とする。前文・後文・章節・目次を明示選択したときは、
取得した本文の先頭へ内側・外側のスクロールとフォーカスを合わせ、現在の読取位置を示す。
引用位置への戻りは元の引用を表示する。受動的な再取得・取得中・失敗では読みかけを動かさない。
追加の参考文脈と引用の元の段落を区別する。完全な原本は明示した別操作で取得する。
引用リーダーの目次は初期状態では折りたたみ、展開時も内容の高さを画面の2割・12rem以内に制限して独立してスクロールする。
章節名は縦に並べて折り返し、選択後は目次を閉じて本文へフォーカスを移す。本文は残りの高さを使い、長い目次に押されて消えない最小の読書領域を持つ。
再索引などで引用の版を表示できない根拠（API の `error_code: "source_stale"`）は障害ではないので、赤いエラーと再試行を出さず、`SourceVersionStaleNotice`（info の `Banner`）だけを出す。500・通信の失敗・本当の 404 はエラーと再試行のままにする。今の版で本文が完全に同じ箇所が 1 件に決まり、それを開いたときは、原文の上に `SourceCarriedOverNotice` を出す（黙って付け替えない。#4169）。
公開の応答と版・権限の条件は [引用読み取り契約](../../contracts/source-reader/README.md) を正本とする。
