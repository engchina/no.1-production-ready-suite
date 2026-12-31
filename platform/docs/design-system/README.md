---
title: "デザインシステムの正本（トークン・部品ごとの決定・見た目の変更・検収基準）"
version: 1.4.0
status: approved
owner: platform
created: 2026-09-13
updated: 2026-12-31
---

# デザインシステムの正本（トークン・部品ごとの決定・見た目の変更・検収基準）

> `@production-ready/ui`（`platform/packages/ui`）と、それを使う 3 製品（RAG / NL2SQL / Agent）の画面が従う、トークン・部品ごとの決定と理由・意図的な見た目の変更・検収基準の正本。
> 最初は基盤トークンの再設計の引き渡し（2026-09）として書き、その後は Issue ごとの決定を足している。節の番号（§0〜§11）は、コードのコメント・lint の文・ほかの文書から参照されるので変えない。
> **大きい節（§2〜§7）の本文は子の文書にある**（#6157 で分けた。1 つの文書を 1,200 行以下にするため）。この文書の各節には概要と子の文書へのリンクを残している。「README §4「`Button`」」のような参照は、この文書の §4 の表で子の文書を引く。
> 引き渡しのときの移行の手順・移行の前の問題の一覧は、今の仕様ではないので [保管した記録](../archive/design-system-token-migration.md) へ移した（#6157）。

---

## 0. この文書とフォルダ

このフォルダはリポジトリの **`platform/docs/design-system/`** にあります。UI に触る変更では
ここが正本です（`AGENTS.md` の「作業ごとに読む文書」の表から参照されています）。

| ファイル / フォルダ | 何か | 扱い |
|---|---|---|
| `ARCHITECTURE.md` | **3アプリがこの DS をどう使うかの契約書。3チーム全員が読む** | 最初にこれを読む |
| `adherence.oxlintrc.json` + `design-system-plugin.mjs` | 生の hex / 余白の任意の px / focus-visible の無い outline-none / text-lg / `break-words` と `[overflow-wrap:anywhere]` の併記 / inline style の生の px / 書体 / 型・角丸の任意値 / 旧トークン名 / 内部パス import / loading 中のラベル差し替え / 任意の表示（「(任意)」・placeholder の「任意」）/ 手書きの必須表示 / 淡い色の面の `data-surface-tint` の付け忘れを検出する lint ルール | 各製品の lint 設定から相対パス（`../../platform/…`）で参照する（`platform/AGENTS.md`「lint」節） |
| `components-reference.md` | 部品ごとの props の型・使い方・製品の分担の参照 | 正は `platform/packages/ui/src` の型と実装。最初の参照実装（React + インラインスタイルの jsx）は [保管した記録](../archive/design-system-initial-reference-implementation.md) へ移した |
| `reference/` | **目視確認用の HTML**（色のトークンと文字の見本） | ブラウザで開いて、今の値（ライト / ダーク）とコントラスト比を確かめる。製品コードではない |

**トークンの正本は `packages/ui/src/styles/tokens/*.css`（入口は `packages/ui/src/styles/tokens.css`）で、このフォルダに写しは置きません**（#6176。写しは正本を変えても追従せず、古い値で確かめることになったため）。

`reference/*.html` は正本の入口を相対パスで直接読むので、ファイルをブラウザで開けば（`file://` でよい。build は要らない）、ライト／ダーク並びで今の値が見えます。hex・コントラスト比・文字の大きさは `reference/computed-values.js` がブラウザーの計算値で埋めます（HTML に値を書かない）。見本が参照するトークンが正本に無いときは、値の欄に「未定義」と出ます。書体は端末の書体で描きます（正本の `fonts.css` は書体の並びと端末の書体に合わせた代わりの書体だけを持ち、Web の書体の実体は製品が `@fontsource` で同梱するため）。ボタン・タブなどの部品の実物は、製品の画面と `packages/ui` のテストで確かめます（素の CSS で書き直した模型は持たない）。

---

## 1. 3 本の柱

この文書は 3 本の柱で決定を持つ。

| # | 柱 | 何を決めるか | 節 |
|---|---|---|---|
| **A** | 色トークンの3層化 | 原色（TIER 1）・意味トークン（TIER 2）・状態（TIER 3）の層、テーマ切替、面スコープ | §2・§5・§6 |
| **B** | タイプスケールと単位の境界 | 文字サイズとコントロール高さは px、余白とレイアウト寸法は rem（14px ルート）。アイコン寸法 | §3 |
| **C** | 新コンポーネントと統一基準 | 共有の部品ごとの決定と理由（ページの骨格・ボタン・入力欄・一覧・チャットなど） | §4 |

柱ごとの「移行の前に何が問題だったか」は [保管した記録](../archive/design-system-token-migration.md) にある。

---

## 2. 柱 A — 色トークンの3層化

**本文は [tokens.md](./tokens.md) の §2。**

色トークンは 3 層で持つ: 原色（TIER 1。部品から参照しない）、意味トークン（TIER 2。`--color-*`。アプリと部品が参照してよいのはここだけ）、状態（TIER 3）。テーマは `color-scheme` と `light-dark()` で切り替え、常に暗い面・淡い色の面は `data-surface` / `data-surface-tint` のスコープで切り替える。

この節の見出し: 「アーキテクチャ」 / 「テーマ切替は `color-scheme` 一本」 / 「面スコープ（最重要の再利用ポイント）」。

---

## 3. 柱 B — タイプスケールと単位の境界

**本文は [tokens.md](./tokens.md) の §3。**

文字サイズとコントロール高さは px（ルート非依存）、余白とレイアウト寸法は rem（14px ルート）。タイプスケール、アイコン寸法（4 段）、文字の横のアイコンの大きさと置き場所を決める。

この節の見出し: 「規約（新設）」 / 「新しいスケール」 / 「アイコン寸法（4段に統合）」 / 「文字の横のアイコン（新設。#2371）」。

---

## 4. 柱 C — 新コンポーネントと統一基準

**本文は、部品の群ごとの 3 つの文書にある。** 共有の部品ごとの決定と理由（新規・変更の部品、統一基準）を持つ。props の型と使い方は [components-reference.md](./components-reference.md)。

| 子の文書 | 群 |
|---|---|
| [decisions-layout.md](./decisions-layout.md) | ページの骨格と画面の操作 |
| [decisions-controls.md](./decisions-controls.md) | ボタン・入力欄・選択欄などの操作部品 |
| [decisions-lists-chat.md](./decisions-lists-chat.md) | 一覧・実行履歴・チャット・通知 |

節の見出し（分ける前の順）と、その節がある文書:

| §4 の節 | 文書 |
|---|---|
| `Tabs` / `TabPanel`（新規） | [decisions-layout.md](./decisions-layout.md) |
| `PageBody` / `Section`（新規） | [decisions-layout.md](./decisions-layout.md) |
| wide 画面の 100% 充填（新設）— ★ カードの中身を左に残さない | [decisions-layout.md](./decisions-layout.md) |
| `PageHeader`（変更） | [decisions-layout.md](./decisions-layout.md) |
| 詳細・作成・編集の画面の操作（新設・#1786 / #2715 で変更）— ★ 戻るは左上、確定はフォームの末尾の左（#618 / #1786）。貼り付けない（#2715） | [decisions-layout.md](./decisions-layout.md) |
| 指示の編集欄の既定への復帰（#3753） | [decisions-layout.md](./decisions-layout.md) |
| フォームの操作の並び（#5458） | [decisions-layout.md](./decisions-layout.md) |
| `Button`（変更）— ★ アイコンと loading の統一基準 | [decisions-controls.md](./decisions-controls.md) |
| `Spinner`（変更）— ★ 線の実寸・トラック・reduced-motion（#395）、対称のアーク・固定の箱（#1180） | [decisions-controls.md](./decisions-controls.md) |
| タッチ端末の当たり判定（新設）— ★ 見た目は変えず 44px（#364） | [decisions-controls.md](./decisions-controls.md) |
| 操作部品の高さと幅（新設）— ★ 同じ行は同じ高さ、選択欄は値の長さの幅（#613） | [decisions-controls.md](./decisions-controls.md) |
| `Tooltip`（新規）— ★ アイコンだけのボタンの説明（#372） | [decisions-controls.md](./decisions-controls.md) |
| `InfoTip`（新規）— ★ 補足の説明は常設せず、ラベルの横の info アイコンから出す（#901） | [decisions-controls.md](./decisions-controls.md) |
| フォーカスの表示（新設）— ★ outline に一本化（#355） | [decisions-controls.md](./decisions-controls.md) |
| カード内の操作行（新設）— ★ 主操作と破壊的操作の配置 | [decisions-layout.md](./decisions-layout.md) |
| `ExecutionConfirmationField`（新規）— ★ 確認語欄は 1 つの実装（#379） | [decisions-controls.md](./decisions-controls.md) |
| `Disclosure`（新規）/ `DisclosureChevron`（変更）— ★ 開閉できる領域は 1 つの実装（#397） | [decisions-controls.md](./decisions-controls.md) |
| `StatusBadge`（変更） | [decisions-controls.md](./decisions-controls.md) |
| 必須の表示（変更・#531）— ★ 必須の欄だけに「必須」。必須は「情報」であり「状態」ではない | [decisions-controls.md](./decisions-controls.md) |
| `TextField` の先頭アイコン・後置スロット（変更）— ★ 検索欄を手書きしない（#384） | [decisions-controls.md](./decisions-controls.md) |
| `TextareaField`（新規）— ★ 複数行の入力欄は 1 つの実装（#584） | [decisions-controls.md](./decisions-controls.md) |
| `SearchField`（新規）— ★ 一覧の絞り込みは入力に合わせて、検索ボタンを置かない（#535） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 検索して選ぶ選択欄（変更）— ★ 単一・複数とも「ボタン ＋ 上の層の popover」、検索は popover の中に統一（#1771・#5267） | [decisions-controls.md](./decisions-controls.md) |
| 操作部品の角丸（新設）— `--radius-control`（#384） | [decisions-controls.md](./decisions-controls.md) |
| `DataTable`（変更） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| `RowTitleButton`（新規）— ★ 一覧の行の題名のボタンは 1 つの実装（#421） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 識別子の見せ方: `IdentifierText` / `IdentifierList`（新規）— ★ 等幅の識別子は語の途中で折らない（#6299） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| `ListToolbar` / `ListPicker` / `LoadMoreFooter`（新規）— ★ 検索欄は左、大量の候補は一覧で選ぶ（#600） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 集計の指標のタイル: `MetricTile`（新規）— ★ 指標の名前は切らない（#6319） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 一覧の表のセルの文字: `ClampedText`（新規）— ★ 名前は折り返し、詳細で読める長い文だけを省略する（#6320） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| `ColumnBrowser`（新規）— ★ 階層の一覧は列で見て、ページ全体を伸ばさない（#2141） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 一覧の絞り込み: `FilterSelect` / `FilterChipGroup` / 条件のクリア（新規）— ★ ツールバーの部品は同じ高さで中心をそろえ、欄の上にラベルを置かない（#1933） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 実行履歴: `RunHistoryTable` / `RunHistoryToolbar` / `RunStatusBadge` / `RunSummary` / `RunTimeline`（新規）— ★ 3 製品の実行履歴を同じ列・状態・詳細の順にする（#1955） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 読み込み中と一覧の表示密度（新設、#265）— ★ 3 製品で NL2SQL の基準にそろえる | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| `AppShell`（変更） | [decisions-layout.md](./decisions-layout.md) |
| `SideSheet`（新規）— ★ 画面の中の補助的な一覧を、狭い画面で本文の上に重ねる（#664） | [decisions-layout.md](./decisions-layout.md) |
| `ListDetailLayout`（新規）— ★ 一覧は狭く、詳細は広く。xl 未満は 1 ペイン（#2281） | [decisions-layout.md](./decisions-layout.md) |
| チャットの高さ | [decisions-layout.md](./decisions-layout.md) |
| `ResultTable`（新規。旧名 `ChatResultTable`）— ★ データの結果の表（#1154 / #1178） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| `MarkdownText`（新規）— ★ LLM の回答の Markdown を記号のまま出さない（#1808） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| `ClarificationCard` / `ClarificationRecord`（新規）— ★ 回答前の確認のカードと会話に残す表示（#1839） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| `RadioOptionGroup`（新規）— ★ 名前と説明を持つラジオの群は 1 つの実装（#5340） | [decisions-controls.md](./decisions-controls.md) |
| `Toaster`（変更）— ★ 置き場所は画面幅ごとに決まった 1 か所（#1728。#411 を置き換え） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| メッセージの本文の折り返し（新設）— ★ 日本語を文節で折り返し、語の途中で切らない（#899） | [decisions-lists-chat.md](./decisions-lists-chat.md) |
| 削除 | [decisions-controls.md](./decisions-controls.md) |

---

## 5. トークン名の対応表（機械置換可）

**本文は [tokens.md](./tokens.md) の §5。**

旧名のトークン → 新名の対応表と、機械置換できない 3 件（`--primary` / `--background` / `--z-overlay`）の振り分け。旧名は削除済みで、adherence の lint が旧名を検出したときにこの表で新名を引く。

---

## 6. 新規トークン（旧構成に対応物なし）

**本文は [tokens.md](./tokens.md) の §6。**

旧構成に対応物の無いトークンの値と理由。

この節の見出し: 「面と段 (elevation)」 / 「文字 (4段)」 / 「罫線 (3段) — ★本移行の中核」 / 「アクセントと情報色 — ★青を1色相に統合」 / 「状態色 — 4系統 × 4役割」 / 「z-index (7段)」 / 「レイアウトと日本語組版」 / 「書体の並び（#3292）」 / 「内容の言語の字形（`lang` と `:lang()`。#3335）」 / 「寸法を合わせた代わりの書体（`Noto Sans JP Fallback` / `Google Sans Code Fallback`。#3335）」 / 「アクセシビリティモード（`tokens/a11y.css`）」。

---

## 7. 意図的な見た目の変更（回帰ではありません）

**本文は [visual-changes.md](./visual-changes.md)。**

回帰ではない見た目の変更の一覧（番号つき。変更・旧 → 新・理由）と、`packages/ui` の API の非互換の一覧（「API の非互換」）。QA とレビューで回帰と区別するために引く（意図的な見た目の変更は、PR の `検証結果` にこの節と照合した結果を書く。`.github/PULL_REQUEST_TEMPLATE.md`）。

---

## 8. 実装の形

### A. トークンの正本（移植は済み）

トークンと部品の `packages/ui` への移植は終わっています。移植の元だった素の CSS（このフォルダの `css/`）と、旧名 → 新名のエイリアス（互換層）は消しました（#6176）。

- **トークンの正本は `packages/ui/src/styles/tokens/*.css`**（ファイルごとの内容は §10）。値を変えるときはここだけを変えます。写しを別の場所に作りません。
- 入口は `packages/ui/src/styles/tokens.css`（`tokens/*.css` と構造の CSS を `@import` し、TIER 2 を Tailwind の `@theme inline` に登録する）。製品は `@production-ready/ui/styles.css` だけを読みます（`ARCHITECTURE.md` §2）。
- 部品（TIER 3）は `packages/ui/src/components/` の `.tsx` が Tailwind のユーティリティで TIER 2 を参照します。部品ごとの props の型と使い方の参照は `components-reference.md` です（移植のときの参照実装は [保管した記録](../archive/design-system-initial-reference-implementation.md) へ移した）。
- 変えた後は、`reference/*.html` をブラウザで開いて今の値とコントラスト比を確かめ（§0）、§9 の検収基準で確かめます。

移植の手順（13 段）は [保管した記録](../archive/design-system-token-migration.md) にあります。

### B. `light-dark()` が使えない場合のフォールバック

対応ブラウザ下限が Chrome 123 / Safari 17.5 を下回る場合のみ。`tokens/colors.css` を次の形に展開します。

```css
:root, [data-theme="light"], .light { --color-surface: var(--neutral-0);   /* … */ }
[data-theme="dark"], .dark          { --color-surface: var(--neutral-900); /* … */ }
@media (prefers-color-scheme: dark) {
  [data-theme="auto"]               { --color-surface: var(--neutral-900); /* … */ }
}
```

**この場合もダーク値の記述が2箇所に増えるだけで、TIER 1 / TIER 2 の分離は維持されます**（旧構成との本質的な違いはそこ）。`[data-surface]` スコープは `color-scheme` に依存しているので、フォールバック時はスコープ内で全トークンを明示的に上書きしてください。

`packages/ui` は `light-dark()` をそのまま使っている（このフォールバックは入れていない）。

### C. Tailwind v4 の `@theme` に載せる場合

TIER 2 のトークンを `@theme inline` に登録すると `bg-surface` / `text-fg-muted` / `border-border-control` のようなユーティリティが生えます。**TIER 1 は `@theme` に入れない**こと（ユーティリティとして露出すると原色の直参照が起きます）。

`packages/ui` は載せている（`tokens.css` の `@theme inline`。TIER 1 は登録していない）。

---

## 9. 検収基準

**トークン**
- [ ] `packages/ui` と3アプリに旧トークン名の参照が0件
      （`grep -rn "var(--card)\|var(--muted)\|var(--background)\|var(--control-border)\|var(--button-border)"`）
- [ ] 旧名 → 新名のエイリアス（互換層）のファイルが `packages/ui/src/styles/` に無い（`packages/ui/tests/tokens-css.test.ts`）
- [ ] `.dark` に色値の手書き宣言が1つも残っていない
- [ ] 入力欄・secondary ボタン・チップの枠線コントラストが **3:1 以上**（light / dark 両方）
- [ ] ダークで card / popover / dialog の背景色が**それぞれ異なる**
- [ ] サイドバーとコードブロックに `#ffffff` / `rgb(255 255 255 / …)` の直書きが0件
- [ ] `data-theme="auto"` で OS 設定に追従する
- [ ] `class="light"` / `class="dark"` の旧 API が引き続き動く

**タイポグラフィ**
- [ ] 本文が 14px、表・メタが 12px でレンダリングされる
- [ ] 余白が移行前と同一（ルート 14px を変えていない）
- [ ] 日本語の本文で行頭に `、。ー っ ゃ` が来ない
- [ ] アイコンサイズが 14 / 16 / 20 / 24 の4値のみ

**レイアウトとコンポーネント**
- [ ] **1920px で PageHeader のタイトル左端と本文カードの左端が一致する**（ずれ 0px）
- [ ] 全画面が `PageHeader` → `PageBody` の構成（手書きの padding div が0件）
- [ ] `PageHeader` と `PageBody` の `wide` が常に同値
  （#7507 で `wide` を廃止した。どちらも常に全幅で、部品の単体テストと 3 製品の幅の検査が確かめる）
- [ ] `wide` 画面で、カード内のフォーム・危険な操作区画・検索欄に max-width が無く、1280 / 1920 / 2560px で「左寄せ取り残し」が 0 件（例外: ダイアログ等の本体、長文段落の `max-w-prose`、バッジの truncate）
- [ ] 並べる要素がある検索欄・ファイル選択欄が、1 本で行全体に伸びていない（toolbar は比率で配分）
- [ ] ヘッダーのアクションの右端が primary
- [ ] 同じボタングループ内でアイコンの有無が混在していない
- [ ] `loading` にしてもボタンの幅とラベルが変わらない
- [ ] Enter で押したボタンが `loading` になってもフォーカスがボタンに残り（`aria-disabled` / `aria-busy`）、完了後もボタンのまま。`loading` 中の Enter / Space / クリック / 入力欄の Enter で二重に送信しない
- [ ] `loading` を渡す `Button` がすべて `icon` を持つ（adherence の lint の違反 0 件）
- [ ] 赤塗りの `danger` が破壊的な確定（確認ダイアログの確定・確認語つきの危険な操作）だけに使われている
- [ ] ヘッダーの操作のグループ（危険操作 / ページツール / 作業開始）の境界に区切り線がある
- [ ] 表ヘッダのソートがセル全体で押せる
- [ ] カード内の操作行で、主操作と破壊的操作が隣り合っていない（二者択一は反対の端、影響の大きい操作は危険な操作区画、行内はメニュー）
- [ ] 確認語欄が入力前に danger 色を使っていない

**アクセシビリティ**
- [ ] サイドバー内を Tab 移動してフォーカスリングが視認できる
- [ ] フォーカスの表示が outline 1 つ（ring との二重表示が 0 件。adherence の lint の違反 0 件）
- [ ] Tab キーで最初に「本文へスキップ」に到達する
- [ ] Tab・Shift+Tab でフォーカスした部品が、貼り付いた `PageHeader`・表頭・通知の下に入らない（WCAG 2.2 の 2.4.11。e2e の `findObscuredFocus`。#6303）
- [ ] document の `<title>` が「画面の見出し - 製品の名前」で、画面ごとに違う（2.4.2。e2e の `readDocumentTitle`。#6303）
- [ ] ログイン・パスワードの欄が目的の `autocomplete`（`username` / `current-password` / `new-password`）を持ち、貼り付けと自動入力を止めない（1.3.5・3.3.8。#6303）
- [ ] Windows ハイコントラストモードでボタン・入力・アクティブ nav が消えない
- [ ] `StatusBadge` をグレースケールにしても状態が判別できる
- [ ] ドラッグでする操作（分割線・図のパン・図の範囲選択・ファイルの投入）が、ドラッグしないクリック・ボタンでもできる（WCAG 2.2 の 2.5.7。`packages/ui/tests/drag-alternatives.test.tsx`。components-layout.md「ドラッグの代わりの操作」。#6303）
- [ ] CSS で見た目の順を DOM の順と変えていない（WCAG 1.3.2。adherence の lint の違反 0 件。例外は名前の付いた独立の領域どうしだけ。#6303）
- [ ] 必須表示が状態色（warning / danger）を使わず、テキストで示されている（アプリ独自の `*` や色付きバッジが0件）
- [ ] 必須の欄だけに「必須」のタグがあり、入力（または radiogroup）に `aria-required`、任意の欄と placeholder に「(任意)」が無い（adherence の lint の違反 0 件）
- [ ] タブが ← → / Home / End で操作できる
- [ ] タッチ端末（`pointer: coarse`）で `ToggleChip` / `Switch` の当たり判定が 44px 以上、見た目の大きさとマウス環境の当たり判定は変わらない
- [ ] マウス環境でも、操作部品が 24px 以上か、中心から 24px の円がほかの操作部品と重ならない（WCAG 2.2 の 2.5.8。3 製品の nightly の axe の `target-size` の違反 0 件。#6290）
- [ ] 縦に積んだ（28rem 未満の）一覧のツールバーで、検索欄と絞り込みの欄の幅がそろう（e2e の `findToolbarFieldWidthMismatch`。#1933）
- [ ] 一覧のツールバー（`ListToolbar`）の同じ行の部品の高さと縦の中心のずれが 1px 以内（e2e の `findToolbarMisalignment`）。ツールバーの中に上のラベルの欄・`ToggleChip` が無い（`FilterSelect` / `FilterChipGroup`。#1933）
- [ ] 375px でタブが入りきらないとき、スクロールできる方向の端だけがフェードし、キーボードで選んだタブがフェードに隠れない
- [ ] 強制カラーモードで、選んだタブだけに下線（`Highlight`）が出る
- [ ] 検索欄が `TextField`（手書きの検索欄の adherence の lint の違反 0 件）で、高さが隣の操作部品と同じトークン。クリアボタンに Tab で届き、押すと入力欄にフォーカスが戻る
- [ ] 一覧の絞り込みの検索欄が `SearchField`（`type="search"` の adherence の lint の違反 0 件）で、隣に検索・絞り込みのボタンが無い。入力に合わせて絞り込み、IME の変換中は絞り込まない。0 件に「検索語をクリア」がある（#535）

---

## 10. ファイル一覧

| パス | 内容 |
|---|---|
| `ARCHITECTURE.md` | 依存の向き、責任の境界、アプリ別の作業、変更を入れたいときの手順 |
| `README.md` | この文書（トークン・部品の規約、意図的な見た目の変更、検収基準） |
| `tokens.md` | この文書の §2・§3・§5・§6 の本文（色の 3 層・タイプスケール・トークン名の対応表・新規トークン） |
| `decisions-layout.md` / `decisions-controls.md` / `decisions-lists-chat.md` | この文書の §4 の本文（部品ごとの決定。群ごと） |
| `visual-changes.md` | この文書の §7 の本文（意図的な見た目の変更・API の非互換） |
| `quality-standards.md` | UI の品質の基準（WCAG 2.2 の A・AA・操作・状態・文言）と確かめ方・抜けの対応表（#6302） |
| `components-reference.md` と `components-*.md` | 部品ごとの props の型・使い方・製品の分担の参照（親は目次、本文は群ごとの `components-*.md`。正は `platform/packages/ui/src`） |
| `reference/colors-*.html` / `reference/type-scale.html` | 目視確認用の見本。正本のトークンを直接読み、ライト／ダーク並びで今の値とコントラスト比を出す（§0） |
| `reference/reference.css` | 見本のページの配置だけ（トークンは定義しない） |
| `reference/computed-values.js` | 見本の値（hex・コントラスト比・文字の大きさ）をブラウザーの計算値で埋める |
| `adherence.oxlintrc.json` | lint ルール（ESLint の共通データ） |
| `design-system-plugin.mjs` | ESLint 用 JS プラグイン（`no-restricted-syntax` 相当） |

トークンの正本（このフォルダの外。`platform/packages/ui/src/styles/`）:

| パス | 内容 |
|---|---|
| `tokens.css` | 入口。層の順に `@import` し、TIER 2 を Tailwind の `@theme inline` に登録する（製品には `@production-ready/ui/styles.css` として配る） |
| `tokens/palette.css` | **TIER 1** 原色 |
| `tokens/colors.css` | **TIER 2** 意味トークン + `[data-surface]` / `[data-surface-tint]` スコープ |
| `tokens/colors-graph.css` | 図（文書構造・オントロジー）と、数値のグラフの配色 |
| `tokens/fonts.css` | 書体の並びと、端末の書体に寸法を合わせた代わりの書体 |
| `tokens/typography.css` | タイプスケール（px） |
| `tokens/spacing.css` | 余白 + アイコン寸法 + `--tab-height` / `--tab-fade-width` |
| `tokens/radius.css` | 角丸（px） |
| `tokens/elevation.css` | 影（両テーマ）+ z-index 7段 |
| `tokens/motion.css` | 動きの長さ |
| `tokens/base.css` | 14px ルート、日本語行組版、フォーカス、スキップリンク |
| `tokens/a11y.css` | `forced-colors` / `prefers-contrast` 応答層 |
| `structure/*.css` / `integrations/*.css` | 部品の構造の CSS（utility で表せない配置）と、外部ライブラリの配色の結び付け |

---

## 11. まだ決まっていないことと、画面ごとの追加の決定

引き渡しのときの「実装前に確認が必要」「別タスク」の一覧（原文は [保管した記録](../archive/design-system-token-migration.md)）の、今の状態。

**決まったこと**

1. **対応ブラウザ。** `light-dark()` をそのまま使う（Chrome 123+ / Safari 17.5+ / Firefox 120+。フォールバックは入れていない。§8-B）。
2. **Tailwind v4 の `@theme`。** TIER 2 を `@theme inline` に載せ、TIER 1 は入れない（§8-C）。
3. **表の行の高さ。** 行は `--table-row-height`（40px。#6150）。`DataTable` の `dense` は既定にせず、文章の中の小さな表（根拠の抜粋・原文の表など）にだけ使う。
4. **`Tooltip`** — 実装済み（#372、§4「`Tooltip`」）。`iconOnly` の `Button` は既定で出す。
5. **`CommandPalette`** — 3 製品とも持たないと決めた（#308）。サイドバーの起動ボタンも削除した。`--shadow-palette` / `--z-palette` は未使用のトークンとして残っている。
6. **メニュー。** `DropdownMenu` という名前の部品は作っていない。`PageHeader` の「その他の操作」（#363。§4「`PageHeader`」）と行の操作のメニュー（`packages/ui` の `object-actions.tsx`）が、共有の `FloatingActionMenu`（`floating-menu.tsx`）でメニューを出す。
7. **空状態 / ローディングの使い分け。** UX 契約 [messaging.md](../ux-contracts/messaging.md) §3.6「State views」と §3.7「処理中・経過時間」が決める。

**まだ決まっていないこと**

- **`Checkbox`** — 共有の部品は今も無い（`DataTable` の複数選択は `isRowSelected` で行の見た目だけを付ける）。
- **`html { font-size: 14px }` の撤去** — ルート上書きは利用者のブラウザ設定を無視します。撤去すると Tailwind の rem ユーティリティ経由で全余白が 14.3% 増えるため、単独のタスクとして計画が必要

#### 処理の経過の共通の文字（#3204）

ChatProgress・RunTimeline・RunTimelineSection の段名と開閉要約は sm（--font-size-xs、12px）を既定とし、操作画面・実行履歴・トレースでそろえる。所要時間は同じ補助文字の大きさ、段の状態は同じ sm のアイコンにする。ページやカードの見出しと SQL・コードの等幅文字の規則は変えない。

### 高い画面での主一覧の表示範囲

3 製品と共通の画面の主な一覧の表は `DataTable` の `growToViewport` を使い、desktop では基準の表示行数から画面の余白へ拡張する（対象と対象外の決め方・e2e の検査は [page-archetypes.md](../ux-contracts/page-archetypes.md)「主な一覧の表の高さ」。#7055）。ページ送りと下余白に 6rem を残す。少数行は自然な高さ、mobile と既定の一覧は従来の表示行数を維持する。

フィードバック詳細の根拠のカード一覧も `ViewportScrollRegion` で同じ desktop の余白を活用し、mobile は共通の表示密度を保つ。根拠を開く操作は実行詳細と共通の「根拠を表示」で右側パネルを開く。

### 関係図での節点とグループ

Wiki とオントロジーの概念の全体図には、通常の倍率から円形の節点と名前を使う。大きい近傍は方向・種類ごとに未展開の件数を円内に表示する。選択、検索一致、残件を色に加えて枠と文字でも区別する。Wiki の図内検索と凡例は画布の左上、倍率・表示範囲の操作は右下に置く。物理 ER と SQL の接地経路では表のカード・キー・使用した経路を表示する。オントロジーで特定の概念の種類に絞ったときは種類と技術名をカードで参照できる（#5897）。

### ページ送りの位置

3 製品の一覧と結果シートは、表の下に共通 Pagination を置く。左は表示範囲と件数切替、右は移動操作。表内スクロールの外へ置き、少数行の結果でも同じ配置を維持する。絞り込み後の件数と全件数は表の上の ListToolbar が表示する。

### フィードバックの比較一覧（#3649）

全幅の一覧から独立した詳細へ移り、一覧へ戻ると条件・ページ・表示件数・位置を維持する。desktop は質問・評価対象・評価・低評価理由・コメント・日時を列で比較し、狭い画面は質問の下へ摘要をまとめる。ListToolbar の secondaryFilters は広い画面の二段目に配置し、狭い画面では一段目と同じ絞り込みシートへまとめる。集計はコンパクトに表示し、ページ送りは一覧の下に置く。


### 深い処理の経過（#3790）

`RunTimeline` / `ChatProgress` は実際の親 ID で構成された深さを 1 段 1rem で表示し、固定の深さへ丸めない。6 段より深い一覧は名前と時間の可読幅を確保し、一覧内だけ横スクロールする。深い領域は一覧名付きのフォーカス可能な region とし、キーボードで移動できる。浅い一覧に不要なフォーカスを増やさず、375px でもページ全体は横へはみ出さない。詳細の原名、SDK / cache / retry の行と実際の親 ID は保持する。

### 軌跡の調査（#3891）

`TraceExplorer` は既存の処理の経過から開く調査の作業領域。概観 → 絞り込み → 並び方 → 一覧と詳細の順で、共有の `ListToolbar` / `SearchField` / `FilterSelect` / `Tabs` と既存の詳細表示を使う。置き場所が 56rem 以上なら 2 列、未満なら一覧/詳細を切り替える。状態はアイコンと文字で表し、種類の色と区別する。時刻不明の記録や現在の権限で伏せた内容を補完しない。


軌跡の時刻・技術属性の一覧は、説明文と同じ `text-xs leading-5` と `gap-y-text` を使う。文字だけの値には操作部品の最小高さを付けず、内容と折り返しに合わせる。読み取り専用の識別子のコピーは共有 `CopyButton inline` を使う。行内コピーはポインターでは `--control-height-inline`（24px）、タッチでは既存の44pxを保つ。時刻は375pxでもラベルと値を左右に並べ、コピーが必要な行だけに自然な操作高さを確保する。「処理の詳細」の識別子同士と使用したモデルへの間隔、モデル見出しと値の間隔も `gap-text` に揃える（#4246）。

`RunTimelineSection` の全体表示は製品が渡す確定した実行の `status` を優先し、再試行で最終成功した実行は緑の完了アイコンで示す。途中で失敗した試行の状態と履歴は変えない。最終状態を持たない旧記録だけ工程から集計する（#4247）。

### 呼び出しの本文と返却された思考（#3898）

`RunStepDetailsView` は概要を初期表示し、記録済みのメッセージを role ごとに開く。system / developer は折りたたみ、それ以外は開いておく。結果と返却された思考は別のタブに本文として表示し、本文をコピーできる。思考の要約は全文と区別する。未記録の思考は補完しない。長文は折り返し、本文一覧全体で縦にスクロールする。原始 JSON は Disclosure で開き、切り詰め・権限不足・未記録を明示する。概要は記録にあるモデル・token 使用量・要求オプションを表示する。軌跡の初期選択は失敗を優先し、次にモデルの呼び出しを優先する。

span の階層表示は親を先に置き、兄弟は開始時刻（同時刻・時刻不明は元の順）で並べる。時刻順の表示は全 span の開始時刻で並べる。入力の message と結果の並びは呼び出し時点のまま保持し、詳細のタブは入力・思考・結果の順にする。

embedding は入力の batch を分け、結果では記録されたベクトル数と次元数を先に示す。各ベクトルの数値は折りたたみ、展開とコピーで調べる。配列の一部だけが記録された場合は「一部のみ記録」と示し、記録済みの次元数をモデルの実際の次元数とは呼ばない。rerank は返された順に順位・元の index・関連度・対応する文書を DataTable に示す。関連度を正規化せず、別の呼び出しの分数と同じ尺度とは扱わない。

参考: [DeepSeek Harness の trajectory](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-trajectory/README.md)、[LangSmith の run の形式](https://docs.langchain.com/langsmith/run-data-format)、[LLM の記録の形式](https://docs.langchain.com/langsmith/log-llm-trace)。型ごとの表示と記録の事実を保つ原則を適用しており、これらの製品の全機能との互換を意味しない。

運用設定の監査ログの下に「軌跡の記録」を置く（3製品で共通）。既存の設定と同じ Switch・保存・未保存の離脱確認・読み込みと失敗の表示を使う。主開閉のほかに、対象の本文と常に残るメタデータ、既存の記録や業務の履歴を削除しないことを説明する。既定は無効。無効時の呼び出しは「本文の記録は設定で無効」と示し、未記録や権限不足と区別する。

全文の記録と表示previewを区別する。正式な本文参照がある長い入力・結果・入出力仕様は、明示操作で認可済みの正本APIから順に取得し、取得文字数と「続きを読む」を表示する。表示の都合で保存本文の後半を破棄しない。保存待ち、記録不完全と実際の理由、通信障害と再試行、旧形式の保存時切詰めを別々に示す。記録が不完全なときは「全文保存済み」と表示しない。現在の権限で非公開となった内容は取得済みの部分も隠す。選択変更・表示終了時は旧要求を中止し、別のspanへ遅着内容を表示しない。共通UIは任意の本文IDを使って取得せず、製品が現在の保存記録に対応したAPIを指定する。

### 並行する処理の経過（#3928）

共通の ChatProgress は開始済みの実工程を順序と階層を保って表示する。並行する末端の工程は各自の開始時に Spinner、終了時に対応する状態の印へ変わる。実在する親工程は CirclePlay を保つ。子工程の間に追跡データにない「処理を続けています」の行を追加しない。全体の状態と経過時間は見出しで示す。この規則は §7 の旧仕様（#1176・#2840・#3436）の仮の継続行と単一の回転表示を置き換える。

### 検索の実入出力（#3930・#4251）

軌跡の詳細には「処理内の位置」と「完全な処理経路」を置かない。階層は一覧で確認し、詳細の後に Span ID と開始・終了時刻を隣接して表示する。時刻のコピーアイコンは置かない。目的は処理内容に独立したフィールドとして表示する。検索文・語・Oracle Text 式と結果は実行した入力・返却値から記録し、ベクトル、本文、認証設定は追加記録しない。距離・類似度・全文スコアを区別して並び順を添える。件数は重複除去前後を区別し、詳細の既存の保存上限を超える場合は省略を明示する。

回答の末尾の「未確認 N 件」「要注意 N 件」「矛盾で除外 N 件」の集計バッジは表示しない（#3929）。個々の注意事項・理由と引用の検査は保持する。「本文をコピー」は従来の文字ボタンを保持する。

軌跡の呼び出し詳細の契約を示す Tab は「入出力仕様」とする（見出しの言い換えの説明は付けない。D-6264）。実際のデータは「入力」「結果」で示す。保存データの `schema` key と、DB の schema の呼び方は変更しない（#4261）。

スキップは実行状態であり、保存済みの入力・結果が存在しないことを意味しない。再利用や未実行の判断を保存している場合は五Tabでその内容を表示する。本文なしの旧スキップだけを未実施の案内にし、権限不足と記録OFFを優先して区別する（#4252）。

### 処理の経過と軌跡の共通表示（#4372）

両表示は同じsnapshotから同じRunTimelineStepを使い、既定では同じ名前・階層順・親子・状態・所要時間・結果摘要を表示する。RunStepSummaryが基本情報の唯一の描画を持ち、経過のinline詳細と軌跡の入力/出力・モデル診断・識別子は操作の外枠で追加する。root/MCP手続きの省略は共通投影で行い、一方の画面で別判断しない。

時間の位置・長さ・全体の範囲は共有のmeasuredRunTimingが実際の開始/終了時刻だけから求める。開始の無い記録の位置や並列実行の合計を所要時間から作らない。各行は時刻差を優先し、揃わなければ記録されたdurationMsを数値で表示できる。終了未記録は開始点のみ。微小/0msを見えるようにする最小幅は両表示同じCSSで描き、実測width/所要時間を書き換えない。

軌跡の検索・種類/状態フィルタ・開始時刻順への切替は利用者の明示操作だけで適用し、基礎の状態・名称・結果を変えない。既定は無条件の階層順。50件の段階表示では常に表示件数/全件数と必要な「さらに表示」を示す。
