---
title: "部品ごとの決定: 一覧・実行履歴・チャット・通知（README §4）"
version: 1.3.0
status: approved
owner: platform
created: 2026-12-07
updated: 2027-01-02
---

# 部品ごとの決定: 一覧・実行履歴・チャット・通知（README §4）

> [デザインシステムの正本（README.md）](./README.md) から分けた文書（#6157）。**節の番号と見出しは分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「README §4「…」」は、この文書の同じ名前の節を指す。規則の文は移しただけで変えていない。
> README §4（柱 C — 新コンポーネントと統一基準）を部品の群で 3 つに分けたうちの 1 つ。ほかの群: [decisions-layout.md](./decisions-layout.md)（ページの骨格と画面の操作）・[decisions-controls.md](./decisions-controls.md)（ボタン・入力欄・選択欄などの操作部品）。props の型と使い方は [components-reference.md](./components-reference.md)。

## 4. 柱 C — 新コンポーネントと統一基準

### `SearchField`（新規）— ★ 一覧の絞り込みは入力に合わせて、検索ボタンを置かない（#535）

一覧を絞り込む検索の操作が画面ごとに違いました。RAG の検索・回答プロファイルの一覧は検索欄の隣に「名前・説明で検索」のボタンがあり、ボタンか Enter で検索、ナレッジベース・文書の一覧は Enter か blur で検索、フィードバックは入力に合わせて（300ms）、NL2SQL は入力のたびに（一部は各ページの 250ms の debounce）、学習候補・アプリ内フィードバックは「絞り込み」ボタン、Agent のメモリは入力のたびに問い合わせていました。日本語入力の変換中の読み（「じ」「じん」…）でも問い合わせる画面がありました。`TextField` を包んだ `SearchField` にそろえます。規則（どの検索を入力に合わせるか・明示実行にするか・例外）は UX 契約 [page-archetypes.md「一覧の絞り込みの検索」](../ux-contracts/page-archetypes.md#一覧の絞り込みの検索535)。

```jsx
import { SearchField } from "@production-ready/ui";

// value には作業状態に保存している「適用中」の検索語を渡す。入力中の文字は部品が持つ。
<SearchField id="search-answer-profile-search" label="名前・説明で検索"
  value={q} onSearch={(next) => setView({ ...view, q: next, offset: 0 })}
  clearLabel="検索語をクリア" resultCountLabel={`${total} 件が一致しました`}
  placeholder="名前・説明で検索" className="w-full sm:w-64" />
```

| 決めたこと | 理由 |
|---|---|
| `type="search"`・先頭の `Search`（16px）・値があるときの消去（×、Escape でも消す）は `TextField` のスロットをそのまま使う。見た目（高さ・角丸・地・アイコンの位置）は `TextField` と同じ | 検索欄の見た目を 1 つにする（#384 のまま） |
| **入力が止まって 300ms**（`SEARCH_FIELD_DEBOUNCE_MS`）で `onSearch` を呼ぶ。**Enter はすぐ**呼び、囲む form を送信しない。消去もすぐ | 1 打鍵ごとに問い合わせない。待たずに確定したい利用者は Enter で確定できる（NN/g・Material 3 の「入力に合わせた絞り込み」） |
| **IME の変換中は呼ばない。** `compositionstart` で待っている分を取り消し、`compositionend` で確定した値を予約する。変換を確定する Enter（`isComposing`、Safari の `keyCode 229`）では呼ばない | 未確定の読みで一覧を絞らない。確定の Enter を検索の Enter と取り違えない |
| `onSearch` には正規化した値（既定は `trim`、`normalize` で変えられる）を渡し、前回と同じなら呼ばない | 空白を足しただけ・Enter を押し直しただけでページを 1 ページ目へ戻さない・選択を解除しない |
| `value` が外から変わったとき（条件のリセット・作業状態の復元）だけ入力欄を合わせ、待っている分を捨てる。自分が渡した値の戻りでは入力欄を書き換えない | 入力中の文字を親の値で上書きしない |
| 入力欄が外れるとき（一覧 ⇄ 作成の切り替え・読込中の表示）に待っている分があれば、その場で確定する | 消した・入力した検索語が、一覧に戻ったときに元に戻らない |
| `resultCountLabel` は、検索語があるときだけ入力欄の後ろの `role="status"`（`aria-live="polite"`、`sr-only`）に入れる。領域は最初から置く | 絞り込んだ結果を画面を見ずに知る（WCAG 2.2 SC 4.1.3）。後から足した live region は読まれないことがある |
| `formatInput` で入力中の文字の見せ方を変えられる（例: 所有者名を大文字）。IME の変換中は変えない | 未確定の文字を書き換えない |
| **見えるラベルを持たない**（#6298）。`label` は読み上げの名前（`sr-only` の `<label>`）で、絞り込む対象は `placeholder` に書く（省くと `label` を出す）。`labelHidden` は受け取らない | 出すかどうかを包む部品がそれぞれ決めていて、system-settings のユーザー・ロール・権限管理、権限の対象の候補、軌跡の調査、Agent のスキルの候補だけ欄の上にラベルが出ていた（ほかの一覧は placeholder だけ）。ラベルのある一覧は検索欄が 1 行ぶん下がり、同じ行の `FilterSelect` と中心がそろわない。部品が決めれば、画面ごとに分かれない |
| 既定で `autocomplete="off"`・`enterkeyhint="search"` | ブラウザの入力履歴の候補を一覧の上に重ねない。モバイルのキーボードの Enter を「検索」にする |

- **e2e が、一覧のツールバーの中の見えるラベルを検出します（#6298）。** 3 製品の `test` の fixture（`packages/ui/e2e/toolbar-label-fixture.ts`）が、すべてのテストの終わりの画面で `findToolbarLabelViolations`（`[data-list-toolbar]` の中の、入力欄・選択欄に結び付いた見える `<label>` と、読み上げの名前・placeholder の無い検索欄）を確かめます。包む部品・手書きの欄・`SearchField` 以外の入力欄がツールバーへ見えるラベルを持ち込んでも止まります。
- **adherence の lint が、`type="search"` の `TextField` / `<input>` を検出します。** 一覧の絞り込みは `SearchField` で作ってください。重い検索（LLM・ベクトル検索・SQL の生成）の質問欄は `type="search"` にせず、`TextField` と明示的な実行（ボタンと `isSubmitEnter` の Enter）で作ります。
- IME 対応の Enter の判定 `isImeComposing` / `isSubmitEnter` も `@production-ready/ui` から使います（RAG の `@/lib/keyboard` は再 export）。

### `DataTable`（変更）

- **ソートの当たり判定を `<th>` 全体に**（`.pr-sort-header`）。旧実装は `<button>` が文字高（約15px）しかなく、**24px 最小タップ領域も割っていました**。hover も無く押せると分かりませんでした
- `wordBreak: "break-word"` を廃止 → 日本語が任意の文字で分断される問題を解消
- 外枠と角丸（`rounded-md border border-border bg-surface`）を持つ白い箱。表頭は窪みの地（`bg-surface-sunken`。#6239）。灰色の地・ほかの箱の上で、表の範囲が分かるようにする（#6241。外枠なし・下の 1 本の線にした #6150 を戻した）
- 見出しセルは折り返さない。並べ替えボタンの高さは `--button-height-sm`（タッチ端末 44px）
- 一覧用の optional props（platform #56）: `stickyHeader`、`visibleRows`（表頭 + 先頭 N 行の実測高さで内部スクロール）、`scrollAriaLabel`（キーボードでスクロールできる region）、`selectedRowKey` / `isRowSelected`、`rowProps`、`renderRowDetail`、列の `rowHeader`。詳細は `components-reference.md`。**アプリで `<table>` を手書きしない**（例外は、元の文書の表を再現して編集する見出しなしのグリッドだけ。#129）

### 一覧の表の狭い画面の見せ方（新設）— ★ 主な列と行の操作は列で、ほかは主な列の補足に畳む（#6297）

狭い画面（375px）での一覧の表の見せ方が画面ごとに違いました。列を隠して名前の下に補足を出す画面（3 製品のユーザー管理・ロール管理、RAG のフィードバック・実行履歴）と、表を横にスクロールさせる画面（Agent の業務 Agent・評価・利用状況・スキル・API キー・外部接続、NL2SQL の API キー・業務プロファイル、RAG のファイル一覧）があり、後者は 1 列目しか見えず、行の操作・状態が画面の外に出ていました。畳む画面も、列の定義に `hidden md:table-cell` を手で書き、補足の行を自分で足していました。見せ方を 1 つに決め、`DataTable` の列の定義で表します。

| 項目 | 決定 | 理由 |
|---|---|---|
| 狭い画面で列のまま見せるもの | **主な列**（名前など、行を見分ける列。`rowHeader`）・**行の操作**（`RowActionMenu`・行の中の選択欄やボタン）・**状態**（`StatusBadge` 1 つの列）・行の選択のチェックボックス | 行が何か・どうなっているか・何ができるかは、横にスクロールせずに見えないと操作を決められない |
| ほかの列 | 列の定義に `narrow: "summary"` を付ける。`md`（48rem）未満では列を隠し、値を主な列の下の補足（12px・副次の色。値を「·」で区切って 1 行に並べ、入らなければ折り返す）に出す。数・日時など値だけでは何か分からない列は `summaryLabel` で見出しを添える（「更新日時 2026/12/01 10:00」） | 既にあった畳む画面（ユーザー管理など）の見せ方。列の情報を捨てずに、横スクロールなしで読める |
| 補足に出さない列 | `narrow: "hidden"`。主な列が同じ内容を自分で出す列（フィードバックの一覧の評価・日時など、主な列の補足を製品が組み立てている一覧）と、詳細の画面で読める長い文の列（説明など）。ほかで読めない長い文（版の履歴のメモ）は `narrow: "summary"` にし、列の順で補足の末尾に置く | 同じ値を 2 回出さない。長い文を補足に入れると、ほかの値が読めなくなる。ただし、ほかで読めない文を隠すと情報が無くなる |
| 列を出し始める幅 | 既定は `md`（48rem）。主な列の横に詳細を開く一覧（フィードバックの一覧と詳細の分割など）は列の `wideFrom` で `lg` / `xl`。列が多く、全部を出すと主な列を読める幅が残らない一覧（RAG の文書インデックス）は、優先度の低い列を `3xl`（104rem）にする（#7668） | desktop の列の構成は変えない。一覧の横に詳細を置く画面は、md でも一覧の幅が狭い |
| 補足の中身 | 既定は列の `render` の値。列の値が補足に合わない（チップ・棒・1 行に省略する識別子）ときは `renderSummary` で補足用の値を渡す。空（`null`・空文字）の値は補足に出さない | 補足は 1 行の文として読める形にする（列と補足は片方だけを描くので、列の値の testid はそのまま補足に出てよい） |
| 表の最小の幅 | 製品は `tableClassName` の `min-w-[…]` に `md:` を付け、広い画面だけに効かせる（列の `min-w-*` / `max-w-*` / `w-*` も、狭い画面で列のまま出す列のほかは `md:` 以上） | 最小の幅が残ると、列を畳んでも表が横にスクロールする |
| 折り返す名前の主な列の幅 | 最大の幅だけでなく、最小の幅も決める（`md:min-w-[…]`。20 文字の名前が 2 行に入る 13〜14rem）。ほかの列が入らなければ、`wideFrom` で補足に畳む（#7668） | `[overflow-wrap:anywhere]` の名前は中身の最小の幅が 1 文字になり、列を足すたびに見出しの幅まで縮んで 3 行以上に折れる |
| 横スクロールを残す表 | 列を見比べる表（`ResultTable` の結果の表・原文の表のプレビュー・抜粋の表・評価の比較・取り込む前の行のプレビュー・ケースごとの指標の表）だけ。`DataTable` の `horizontalScroll` を渡す | 列を見比べる表は、列を畳むと比べられない |
| 畳んだ列の並べ替え | 狭い画面で並べ替えられるのは、見出しが見えている列だけ（#7461）。表の上に「並べ替え」の選択を置かない。広い画面で選んだ並びは幅を変えても残し、補足の基準の項目に向きの印を付ける | 表の上の選択（#6297 で置いた）: 見出しを押すのと別の操作が増え、一覧が下へ押される。利用者の決定で消した |
| 検査 | 3 製品の e2e はテストの終わりに、狭い画面の列を畳む表（`data-narrow-layout="collapse"`）が横にあふれず、行の最後の列が画面の中にあることを確かめる（`findNarrowTableViolations`。`platform/packages/ui/e2e/narrow-table-fixture.ts`） | 画面ごとに test を書かずに、列の幅の指定の残り・畳み忘れを見つける |

- 製品で `hidden md:table-cell` などの列の隠しと、補足の `md:hidden` の行を手書きしない（`narrow` で表す）。例外は、主な列が補足を自分で組み立てる一覧（Agent・NL2SQL・RAG のフィードバックの一覧、Agent のフィードバックの信号、RAG の評価の履歴・Wiki の検索の候補、NL2SQL の DB オブジェクトの選択と一覧の行の題名の補足）。畳む列を `narrow: "hidden"` にし、主な列の中の補足は製品が描く。`RowTitleButton` の `subtitle` の全体を隠すときは、列を出し始める幅に合わせた `wideFrom` を使う（#7673）。一部だけを隠すとき（RAG のフィードバック）と、ボタンの外に置く補足（DB オブジェクトの選択）は、`lg:hidden` などで隠す。
- 補足は主な列の中（行の題名のボタンの外）に出す。行の題名のボタンの読み上げ名は変えない。
- 列と補足は、今の画面の幅（`matchMedia`）で片方だけを描く。隠した側の複製を DOM に置かない（読み上げ・ページ内の検索・テストの locator が同じ値に 2 回当たる）。画面の幅が分からないサーバーの描画だけは両方を描き、CSS で片方を隠す。
- 補足と行の題名（`RowTitleButton`）は語の途中でも折り返し（`[overflow-wrap:anywhere]`）、長い ID で列の最小の幅を広げない。`break-words` を併せて書くと、生成される CSS の順で `anywhere` が打ち消される。残っていた箇所（実行の履歴・詳細・軌跡、列で見る一覧、3 製品の 8 か所）は #6310 で 1 つにし、lint（`design-system/ui-tokens`）が同じ文字列の併記を止める。
- 状態の列の長い文言（ファイル一覧の「ファイル準備確認待ち」など）で 375px の表があふれる一覧は、その列だけ `StatusBadge` を印の中で折り返す（列の `className` に共有の `STATUS_COLUMN_WRAP_CLASS`。印の最小の幅は `5em`）。長い状態だけを折り返し、5 文字までの状態（「索引済み」など）は、画面の幅が 360px 以上なら 1 行のままにする（#7291）。360px 未満（拡大した画面など）は、1 行にすると表が横にあふれるので折り返す。隣の列に幅の広いボタンがあり、短い状態も折り返さないと入らない表（実行履歴の詳細の「この実行へのフィードバック」）には使わない。
- 新しい一覧の表は最初から、既存の表は触るときにこの形にする。#6297 で移さなかった表（Agent の監査ログ・NL2SQL の学習データ・フィードバックの登録）は PR の残課題に書いた。

### `RowTitleButton`（新規）— ★ 一覧の行の題名のボタンは 1 つの実装（#421）

一覧の行を選んで詳細を開く（B 型）・エディタを開く（A 型）ときの、先頭セルの対象名のボタンです。行のクリック（`DataTable` の `onRowClick`）はマウスの補助で、キーボード（Tab → Enter / Space）の導線はこのボタンが持ちます（UX 契約 page-archetypes §0-7）。RAG と Agent がそれぞれ `EntityLayout` に同じ部品を持ち、NL2SQL と system-settings は手書きしていたものを `packages/ui` に一本化しました。

| 項目 | 決定 | 理由 |
|---|---|---|
| 選択の状態 | `current` で **`aria-current="true"`**。見た目の選択（淡アクセント面 + 左バー）は行（`selectedRowKey`）やカードが持ち、ボタンの見た目は変えない | APG: 押しても解除しない「詳細に表示中の項目」なので `aria-pressed`（トグル）ではない。開閉する領域を持たないので `aria-expanded` でもない。`aria-selected` は grid / listbox の役割が要る。`aria-current` は行（`DataTable`）と同じ意味で、Tab で届いたボタンでも「現在の項目」と読まれる。選択の見た目を行に 1 つだけ持たせ、アクセントを「現在の項目」の印に限る |
| 見た目 | 文字だけのボタン。題名は 14px / 500 / `--color-fg`、ホバーで下線（`underline-offset-2`）。補足（`subtitle`）は 12px / `--color-fg-muted` | 3 製品の多数（RAG・Agent）の見た目。例外は、名前ではない値（評価の実行日時）を題名にする「過去の評価」で、`titleSize="inherit"` で表の文字の大きさ（12px）にそろえる（#7673）。題名を常にアクセント色にすると、選択行のアクセントと区別しにくい。押せることは行の hover の地・pointer・下線で示す |
| 長い題名 | 既定は切り詰めず、単語の途中でも折り返す（`overflow-wrap: anywhere`）。`maxLines`（1〜3）で切り詰めたときは、**実際に切り詰められているときだけ**ホバー（400ms）とキーボードのフォーカスで全文の `Tooltip` を出す。ただし先頭 120 文字まで（超えたら「…」） | 折り返しを優先し、省略するなら全文を見る手段を持たせる。Tooltip は短い文の部品なので、メモ・質問などの長い全文は詳細で見せる（吹き出しが一覧を覆わない）。読み上げ名には全文が入っているので、吹き出しは説明として結び付けない（`Tooltip` の `describe={false}`、`aria-hidden`） |
| フォーカス | グローバルの `:focus-visible`（outline 2px、offset 2px）。部品は何も書かない | §4「フォーカスの表示」 |
| タッチ端末 | `pr-touch-target` で、見た目の大きさを変えずに当たり判定を 44px 以上にする | §4「タッチ端末の当たり判定」。行全体も押せるが、カード一覧（375px）では題名が主な的になる |
| 使えないとき | `disabled`（`--color-fg-disabled`、`cursor: not-allowed`、下線なし） | NL2SQL の対象の選択で、選べないオブジェクトを示す |

- 製品は `current`・`aria-label`（「〜の詳細を表示」など、行の中で何が起きるかを含める）・`onClick` を渡すだけにする。`<button>` で題名を手書きしない。
- 補足があるときは、題名と補足の間に空白の文字を置く（2 つの `span` は block なので画面には出ない。#4571）。見えている文を語に分けて比べる検査（axe の `label-content-name-mismatch`。WCAG 2.5.3）が、区切りの無い「題名の末尾 + 補足の先頭」（例: 英字どうし）を 1 語につなげ、読み上げ名「操作の説明 題名 補足」に含まれないと判定していた。読み上げ名と見た目は変えない。
- 題名に識別子の表示部品（共有の `IdentifierText`、NL2SQL の `DbObjectName`、system-settings の ID）を渡してよい。色は部品の既定（`--color-fg`）にそろえ、題名の中でアクセント色を付けない。
- 一覧から別のページへ移る（ナレッジベース・文書の一覧など）ときはリンク（`<Link>`）のままにする（役割が違う）。
- **URL で開く対象（A 型のエディタの `?id=`・NL2SQL の `?profile=` など）は `href` を渡してリンクの形にする（#583）。** `<a href>` になり、Ctrl / ⌘ / Shift + クリック・中クリック・コンテキストメニューで新しいタブ・ウィンドウに開ける。修飾キーの無いクリック（Enter を含む）は既定の遷移を止めて `onClick` を呼ぶ（画面内で開き、ページを読み直さない。離脱の確認など画面の処理をそのまま通す）。見た目・当たり判定・`current` はボタンの形と同じで、`disabled` のときはボタンのまま。行のクリック（`onRowClick`）はリンクのクリックを重ねて扱わない。選択して詳細を切り替えるだけ（B 型の分割ペイン）はボタンのまま（URL を持たない・新しいタブで開く意味が無い）。
- 分割ペイン（`FixedSplitPane`）は既に共有部品で、製品の `RagSplitPane` / `AgentSplitPane` は保存 key の接頭辞と文言を渡す薄いラッパーなので、`packages/ui` には上げない。

### 識別子の見せ方: `IdentifierText` / `IdentifierList`（新規）— ★ 等幅の識別子は語の途中で折らない（#6299）

ID・ツール名・モデルの ID・DB のオブジェクト名・migration の名前などの等幅の識別子は、共有の `IdentifierText`（並びは `IdentifierList`）で出します。一覧の表で、識別子のセルに `break-all` / `overflow-wrap: anywhere` を付けて任意の位置で折っていたため、1 つの値が 2〜4 行になり、語の途中で切れて読めませんでした（Agent の品質評価・業務 Agent・監査ログ、3 製品のシステムテーブル）。NL2SQL の `IdentifierText` と確認語欄（`ExecutionConfirmationField`）が別々に持っていた「区切りの後で折る」実装も、この 1 つにまとめました。

見せ方は 2 つで、値の読み方で選びます。

| 見せ方 | 使う場面 | 決定 | 理由 |
|---|---|---|---|
| **1 行に収めて省略する**（`truncate`） | 照合・コピーに使う ID（実行 ID・トレース ID・UUID など、先頭の数文字で見分け、全体は貼り付けて使う値）。一覧の表で 1 行の高さをそろえる列（モデルの ID など、ほとんどの値が列の幅に入る識別子） | 1 行（`white-space: nowrap`）。収まらない分は末尾を「…」で省略し、全体を `title` に入れる。全体を別の画面に貼って使う ID には `copy`（行内のコピーのボタン）を付ける | ID は読む値ではないので、行を増やして全部を見せても役に立たない。行の高さがそろい、値を目で追える。`title` はキーボードとタッチで出せないので、使う ID はコピーで全体を渡す |
| **区切りの位置でだけ折る**（既定） | 名前として読む識別子（ツール名・DB のオブジェクト名・migration の名前・索引名・エラーコード）。区切りの後ろの部分で見分ける値。カード・タイル・詳細の中の識別子 | 区切り（`.` `_` `$` `#` `-` `/` `:`）の直後に `<wbr>` を挟み、そこでだけ折る。識別子の並び（ツールの呼び出しの順など）は `IdentifierList` で、識別子の間で先に折る | 末尾を省略すると、同じ接頭辞の名前（`server__tool_a` / `server__tool_b`）を見分けられない。区切りで折れば 2〜3 行でも語として読める |

| 項目 | 決定 | 理由 |
|---|---|---|
| 折る識別子の最後の手段 | `overflow-wrap: break-word`（`anywhere` ではない）。幅の決まった入れ物に 1 つの区間が入らないときだけ、区間の中で折る | `anywhere` は中身の最小の幅を 1 文字にするので、表（自動レイアウト）がその列を 1 文字の幅まで縮め、`<wbr>` があっても語の途中で折れる。`break-word` は最小の幅を縮めないので、列は最も長い区間より狭くならず、足りない幅は表の中の横スクロールになる |
| 省略する識別子の幅 | 自分の幅を 0 として数えさせ（`w-0`）、置き場所の幅いっぱいに出す（`min-w-full`。コピーつきは `flex-1`）。**列の幅は列の定義が決める**: 代表的な長さを `w-*`、読める下限を `min-w-*` で渡す | 折らない長い値は、そのままだと列を値の長さまで広げ、ほかの列を最小の幅に押しつぶす・表を横スクロールにする。列が幅を決めれば、広い画面では代表的な長さが入り、狭い画面では列が縮んで省略が増える（表は広がらない） |
| 列の幅 | 中身の代表的な長さに合わせる。省略する ID だけの列は `w-*`（＋ `min-w-*`）、折る名前の列は 1〜2 区間が 1 行に入る `min-w-*`（必要なら代表的な長さの `w-*`） | 幅の指定が無い列は、ほかの列の残りで決まり、値より狭くなる |
| 書体・大きさ・色 | 等幅（`font-mono`）。大きさと色は置き場所から受け継ぎ、`className` で渡す（表の中は 12px）。識別子だけの行は、行の要素そのものを等幅にする（`className="block …"` を渡すか、親に `font-mono` を付ける） | 本文の書体の行に等幅の文字だけを入れると、2 つの書体の高さが合わさって行の高さが変わる |
| コピー・検索・読み上げの文字 | textContent・選択してコピーした文字・ページ内検索は、どの見せ方でも元の値のまま（`<wbr>` と CSS の省略は文字を変えない。`inAccessibleName` は下の例外）。**読み上げ名は、Chromium が `<wbr>` の位置ごとに空白を入れる**（`server__ tool_ name`）ので、名前を持つ要素（行見出し・ボタン・リンク）に置くときは元の値を読み上げ名に残す: 要素の中の文がこの識別子だけなら元の値の `aria-label`（`DataTable` の列は `rowHeaderLabel`）、ほかの本文（補足・状態の印）もあるなら `IdentifierText` / `IdentifierList` の `inAccessibleName`（見た目の識別子を `aria-hidden` にし、元の値を `sr-only` で残す。#6353）。`inAccessibleName` のときは DOM に 2 つの文字が残り、textContent とページ内検索には値が 2 回入る。範囲選択のコピーは読み上げ用の側を `select-none` にして 1 回にする。e2e は読み上げ名を `chromiumAccessibleNames`、見た目の文字を `aria-hidden` の側で確かめる | 省略・折り返しは見た目だけ。空白を入れない書き方（inline-block・U+200B）も Chromium では空白か U+200B が入る。要素全体の `aria-label` は中のほかの本文を読み上げ名から消すので、本文のある要素には使わない |

- 製品で識別子のセルに `break-all`・`[overflow-wrap:anywhere]`・`<wbr>` を手書きしない。新しい画面は最初から、既存の画面は触るときにこの部品へ移す（#6299 で移したのは、症状のあった Agent の 3 画面と共有のシステムテーブルのカード、NL2SQL の `IdentifierText`）。
- 利用者が付けた名前（NL2SQL のプロファイル名など）を区切りで折りたいときも使ってよい。等幅にしないなら `className="font-sans"` を渡す。
- 文の中の識別子（「承認で未実行: a_b, c_d」のように文言と識別子が 1 つの文字列になっているもの）は、文字列ごと `IdentifierText` に渡してよい（区切りの後と空白で折れる）。
- e2e は共有の `findIdentifierWrapViolations` / `countIdentifiers`（`platform/packages/ui/e2e/identifier-checks.ts`）で、1 行の識別子が 1 行のままか・省略したときに全体が `title` にあるか・幅がつぶれていないか・折る識別子が語の途中で折れていないかを確かめる。名前を持つ要素の中の識別子の読み上げ名は、同じファイルの `chromiumAccessibleNames`（CDP の `Accessibility.getFullAXTree`）で確かめる（Playwright の `getByRole` の名前は `<wbr>` の空白を再現しない。#6353）。

### 一覧の表のセルの文字: `ClampedText`（新規）— ★ 名前は折り返し、詳細で読める長い文だけを省略する（#6320）

RAG の文書インデックス（ファイル名）・ナレッジベース（名前・説明）・利用者フィードバック（質問の下の検索・回答プロファイルの名前）で、製品がセルの文に `truncate` / `line-clamp-1` を手書きしていました。狭い列・375px で名前や説明が「…」で切れ、全体を見る手段が `title`（マウスだけ）か、何も無いセルがありました。

| 項目 | 決定 | 理由 |
|---|---|---|
| 名前（ファイル名・ナレッジベースの名前・プロファイル名など、行や値を見分ける文） | 省略せず、列の幅で折り返す（`[overflow-wrap:anywhere]`）。`title` も付けない | 名前は何の行かを示すので、切ると選べない。`title` はタッチとキーボードで出ない。`RowTitleButton` の既定（折り返す）と同じ |
| 詳細で全文を読める長い文（説明・コメントなど） | 共有の `ClampedText`（既定 2 行、`maxLines` 1〜3）で省略する。実際に省略しているときだけ全文を `title` に入れる。全文は同じ行の名前のリンク・行の題名のボタンで開く詳細で読める（キーボード・タッチ） | 長い文を全部出すと行が何十行にもなり、一覧として見比べられない。「一覧の表の狭い画面の見せ方」が補足から外す「詳細で読める長い文」と同じ扱い |
| Tooltip にしない | `ClampedText` は `title` で全文を出す | 共有の `Tooltip` はフォーカスできる要素に付ける短い文の部品。文の段落はフォーカスを受けない（Tab の止まる所を増やさない） |
| 検査 | 3 製品の e2e がテストの終わりに、表（`[data-data-table]`）のセルで実際に省略している文のうち、規則で省略を許した所（`IdentifierText` の省略〔`data-identifier="truncate"`〕・行の題名の中・`ClampedText`・選択欄の値・理由を書いて `data-clip-allowed` を付けた所）の外にあるものを返す（`findClippedNameTexts` の `table-cell-text`）。`title` があるだけでは許さない（タッチ・キーボードで出ない） | 画面ごとに test を書かずに、手書きの省略の残りを見つける |

- 製品で表のセルの文に `truncate` / `line-clamp-*` を手書きしない。照合・コピー用の ID と 1 行にそろえる列は `IdentifierText`（「識別子の見せ方」）、行の題名は `RowTitleButton`、詳細で読める長い文は `ClampedText`。
- 詳細で全文を読めない文（その一覧にしか出ない文）は省略せずに折り返す。例外は、行の高さを大きく使う長い説明に、同じセルで全文を開く `Disclosure` を添えたとき（Agent のツールの説明。モデルに渡す Markdown の全文なので、一覧は先頭の段落の 2 行、全文は `MarkdownText`。#7681）。
- `data-clip-allowed` は、その場で全文を開ける（結果の表の「全文を表示」・`Disclosure` の要約）・別の画面で全件を見る（結果の表の下見）・識別子（実行の履歴のモデルの ID）など、規則で決めた手段がある省略にだけ付け、理由をコメントに書く。
- #6320 で移したのは RAG の文書インデックス・ナレッジベース・利用者フィードバック（説明・コメント・低評価の理由）・承認済み FAQ の回答（詳細が無いので折り返す）・検索・回答プロファイルの一覧のアーカイブ済みの説明（行を開けないので折り返す）と、NL2SQL の Select AI のフィードバックの SQL（`ClampedText`。全文は右の詳細）・品質評価のケース別結果の質問（詳細が無いので折り返す。375px のカードも同じ）。文書インデックスのナレッジベースのチップは #6320 では一時の例外（`data-clip-allowed`）として残し、#6337 で折り返して印を外した（次の項）。
- **セルの中のチップ（名前を並べるタグ）も名前を省略しない。** チップの中で名前を折り返し（`max-w-full` + `[overflow-wrap:anywhere]`）、`title` を付けない。角は `rounded-xl`（12px）にする: 1 行のチップ（`text-xs` + `py-0.5` + 枠で高さ 22px）は角丸が高さの半分（11px）に収まって丸（pill）のまま、折り返したチップは角だけが丸い四角になる。`rounded-full` のまま折り返すと 2 行以上で両端が半円になり、行の端の文字が角の外へ出る（#6337。RAG の文書インデックスのナレッジベースの列）。狭い画面で列を補足に畳むときは、`renderSummary` で名前を「、」でつないだ文にする（補足は折り返すので全部読める）
- **チップは表のセルの外（カード・行の補足・工程の印）でも同じ規則で、RAG と Agent は共有部品 `InfoChip`（`@production-ready/ui`）で出す**（#6344）。値は「…」で省略せず `title` も付けず、チップの中で折り返して、区切りの無い長い英数字も置いた行・カードの外へ出さない（`max-w-full` + `[overflow-wrap:anywhere]` + `rounded-xl`）。チップの中の識別子（文書の詳細の要素 ID・解析名、Chunk の要素 ID の並び）は `IdentifierText` / `IdentifierList`（既定の区切りの位置でだけ折る。カードの中の識別子なので省略しない）に包んで渡す。ボタン・リンクの中のチップ（文書の詳細のカードのボタン）では識別子に `inAccessibleName` を渡し（#6344 の RAG の `InfoChipIdentifier` を #6353 で共有の `IdentifierText` / `IdentifierList` へ移した）、見た目の識別子を読み上げから外して元の値を `sr-only` で読み上げ名に残す（Chromium は `<wbr>` の位置ごとに読み上げ名へ空白を入れる。ボタン全体の `aria-label` にすると中の本文が読み上げ名から消えるので使わない。e2e は CDP の AX tree の名前で確かめる）。表示名・文に組んだ印（章節の経路・解析エンジンと版・埋め込みモデルと次元・失敗の理由・適用中の条件・抽出項目の名前・ナレッジベースの名前）は名前・値として折り返す。製品の画面でチップの `rounded-full border … bg-surface-sunken` を手書きしない。RAG の e2e は `expectInfoChipsFit`（`rag/frontend/e2e/_helpers.ts`）で、合成の長い値のチップが切れず・`title` に頼らず・チップの枠も中の文字も置き場所の外へ出ないことを確かめる。RAG と Agent の共通の根拠では、場所・種類を表すチップの用語と値（`dt`・`dd`）を保ち、補足タグにも同じ折り返しを使う（#6345）

### `ListToolbar` / `ListPicker` / `LoadMoreFooter`（新規）— ★ 検索欄は左、大量の候補は一覧で選ぶ（#600）

一覧の上の検索欄の位置が製品ごとに違いました（RAG は右端に固定幅、NL2SQL は左に 2:1、platform・Agent は全幅）。数千〜数万件の候補から選ぶ画面は、RAG の「文書を追加」が検索欄 + 選択欄 +「追加」で 1 件ずつ、NL2SQL の「許可する表・ビュー」は手書きのチェックボックスの一覧と仮想スクロールでした。規則は UX 契約 [page-archetypes.md「一覧のツールバー」「大量の候補から選ぶ」](../ux-contracts/page-archetypes.md)。

| 決めたこと | 理由 |
|---|---|
| `ListToolbar`: 左に検索欄（先頭・`lg` 28rem で固定。#1891）→ 絞り込み、右端に件数（`count` = `ListCount`）→ 一覧への操作（主操作は右端）。並べ方はツールバー自身の幅（container query）で決め、42rem 以上は 1 行（入らない絞り込みは折り返す）、28rem 未満は縦に積んで検索欄を先頭に全幅 | 読む順と Tab の順の先頭に「見る範囲を決める」操作を置く（Atlassian・GitHub・Polaris と同じ向き）。横に並べたパネルの中でも同じ規則で崩れない。検索欄は複数の語が見え、隣の部品とつり合う幅（以前の 2:1 の比率では 1920px で約 1,000px に伸びた） |
| `ListPicker`: ツールバー（検索）→ 選択の行（一括選択・「選択中だけ表示（K）」）→ 候補の一覧 → フッター（件数・さらに読み込む）→ 確定の操作行（任意） | NL2SQL の型を共通にした。選んだ候補は検索語を変えても残り、確かめられる |
| 候補の一覧は選択肢の listbox（`aria-multiselectable`・`aria-checked`・`aria-posinset` / `aria-setsize`、フォーカスは listbox に 1 つで `aria-activedescendant`）。グループは見出し（件数・一括選択のボタン）と listbox を分ける | Tab 1 回で一覧を抜けられる（候補の数だけ Tab を押させない）。listbox の中にボタンを置かない（ARIA の子の制約） |
| 行は 3.5rem、一覧は 5 / 10 行（md 未満 / 以上）。100 行を超えたら見えている行だけを描く | 数千件を読み込んでも重くならない。少ないときはページ内検索・読み上げで全部に届く |
| **一覧の幅が 32rem 未満（375px の画面・横の狭い列）の行は、名前に行の幅をすべて渡し、状態（`meta`）と選べない理由のバッジを補足の行の右へ回す**。32rem 以上は今までどおり右端で 2 行の中央。並びは一覧の幅（container query `@container/list-picker`）で決め、行の高さ（3.5rem）・DOM の順は変えない（#6318） | バッジは縮まないので、横に並べたままだと狭い一覧で名前が「R…」まで押しつぶされ、何の候補か読めなかった（Agent のスキルの選択・NL2SQL の対象選択の 375px）。名前は 1 行で省略してよい（全体は `title`）が、バッジに幅を奪われて切れてはいけない |
| チェックの印は `--color-accent-emphasis` の塗り + `Check`（14px）、選んだ行は `--color-accent-subtle`。キーボードの位置は、キーボードで操作しているときだけ行の内側に outline（`--color-focus-ring`） | 選択の状態を色と形の両方で示す。マウスで選んだときに枠を出さない |
| 選べない候補（例: 追加済み）は `aria-disabled` と理由のバッジ（中立の灰色の `StatusBadge`・`Link` のアイコン）。状態（`meta`）は行の右端に固定し、理由のバッジはその左に置く。行は元の位置のまま（下へ移さない・隠さない。#5279）。一覧全体の `disabled`・囲む `<fieldset disabled>` の間は切り替えない | 色だけに頼らない（文字とアイコン）。理由の有無で状態の列がずれない。名前の順を保ち、追加済みの行も見て確かめられる。保存中に選択が変わらない |
| **ページの一覧へ追加する操作は `ListPickerSheet`（右から出す `SideSheet` の `md`・sm 未満は全画面）で開く**（#5279）。見出しは開くボタンと同じ語だけ、検索は placeholder だけ（読み上げの名前は残す）で開いたらフォーカス、下部に「N 件を追加 / キャンセル」を固定し、結果（一部失敗）はその直上の `FormStatus`。開くボタンは開くだけ（`aria-haspopup="dialog"`）で、閉じたら開くボタンへフォーカスを戻す。フォームの値として常に見せる `ListPicker`（NL2SQL の許可する表・ビュー、権限管理の「利用できる対象」）はページの中のまま | ページの中に差し込むと一覧のツールバーと一覧の間が大きく動き、ページの一覧の検索欄とピッカーの検索欄が並んで見分けにくかった。シートなら一覧の文脈を保ったまま選び、確定の操作が常に見える |
| `LoadMoreFooter`: 左に件数、右に「さらに読み込む」、失敗は再試行付きの `Banner`（スピナーは 1 つ） | NL2SQL の `DbObjectSelectorFooter` を共通にした（NL2SQL は包むだけ） |

### 集計の指標のタイル: `MetricTile`（新規）— ★ 指標の名前は切らない（#6319）

集計の指標のタイル（左の縦線・小さいラベル・大きい数値・補足）を、RAG のフィードバック、Agent の品質評価・利用状況・フィードバックが製品ごとに写していました。どれもラベルに `truncate` を付けていたため、タイルの幅が狭いと「解決しなかった・再…」のように指標の名前が切れ、全体は `title`（マウスだけ）でしか見られませんでした。

| 決めたこと | 理由 |
|---|---|
| 指標のタイルは共有の `MetricTile`（`label`・`value`・`detail`・`secondaryDetail`）。製品で手書きしない（lint が `border-l-2 border-accent-emphasis pl-frame` の手書きを止める） | 同じ形を 1 つの実装にし、直すときに 1 か所で済む |
| ラベルは切らず、タイルの幅に入らなければ折り返す | 指標の名前は数の意味そのもの。切ると何の数か分からない |
| 補足が無くても 1 行分の高さを取る | 並んだタイルの下端がそろう |
| 並び（grid の列の数）は製品が決める | 画面ごとに指標の数が違う |

- e2e は 3 製品がテストの終わりに `findClippedNameTexts`（`platform/packages/ui/e2e/name-text-fixture.ts`）で、指標のラベルと `ListPicker` の行の名前が切れていないことを確かめる（#6318・#6319）。

### `ColumnBrowser`（新規）— ★ 階層の一覧は列で見て、ページ全体を伸ばさない（#2141）

段の決まった階層（RAG の文書の分類 = 大分類 → 中分類 → 小分類）の管理を、全段を展開した 1 本の縦の一覧で描いていたため、件数が増えるとページ全体が伸び、いまの行がどの枝か分からなくなっていました。段を左から列に並べるカラムブラウザ（Miller columns。macOS Finder の列表示・EC の商品カテゴリの管理・SharePoint の用語ストアと同じ型）を共通にします。

| 決めたこと | 理由 |
|---|---|
| 段ごとに 1 列。列は見出し（段の名前・件数・その段への追加）と、中で縦にスクロールする行の一覧（一覧の表示密度の 5 / 10 行、行 3.5rem。画面の本文の最後に置くときは `growToViewport` で、md 以上は 10 行を下限に画面の下端まで。#7065）。見出しの高さは追加のボタンの有無で変えず、名前が長いときは名前だけを省略して件数は切らない。選んだ行の下の段を右の列に出す。上の段を選んでいない列は案内だけ（追加の操作を出さない） | 枝を 1 つだけ見られ、上の段の文脈（どの枝か）が常に見える。追加する場所が「その列の見出し」で決まる。ページ全体は伸びない |
| 行は名前と補足（下の段の数・件数）のボタンと右端の操作（`RowActionMenu`）。選択中は `aria-current="true"` と淡アクセント面 + 左バー（`DataTable` の選択行と同じ）。下の段のある行は右端に `ChevronRight` | 選択を色と形の両方で示す。押すと右に何かが出ることを印で示す |
| キーボード: Tab で行のボタンへ入り、↑↓ / Home / End で列の中、→ で右の列の先頭、← で左の列の選択中の行 | Finder の列表示と同じ向き。列の数だけ Tab を押させない |
| 置き場所（コンテナ）が 48rem 未満は、案内の無い一番右の列だけを出し、見出しの上の戻るボタン（「大分類に戻る」）で上の段へ戻る。上の段の名前は列の見出し（「10_業務A の中分類」）が示す。出す列は製品が `activeColumnId` で選べる（検索中は上の段から順にたどらせる。#7065） | 375px で 3 列は読めない。1 列ずつ掘り下げる（iOS の階層のリスト・Material の list-detail と同じ） |
| 選択の状態は製品が持つ（URL・作業状態）。部品は状態を持たない | 共有・再読込・戻るで同じ位置を開ける |

- 段の数が決まっていない・深い階層（4 段を超える）にはツリー（未実装）を使う。少ない候補から 1 つを選ぶ欄は `SelectField`（RAG の文書の詳細の分類の選択）。
- 全段の名前の検索は製品が `ListToolbar` + `SearchField` で持ち、検索中も列のまま、列の中を絞り込む（結果の表に替えない。#7065。利用者の決定で、#2141 の段のパスつきの表を置き換えた）。出すのは、名前が一致した項目・下の段に一致がある項目・一致した項目の下の段の全部で、行に一致の数（「一致 3 件」）を出す。広い置き場所は一致した最初の位置まで開き（今の選択が残っていれば保つ）、狭い置き場所は最初の段からたどる。並べ替えの操作は検索中に出さない。検索語を消したら開いていた位置を残し、追加したら検索語を消して追加した行へフォーカスを移す。

### 一覧の絞り込み: `FilterSelect` / `FilterChipGroup` / 条件のクリア（新規）— ★ ツールバーの部品は同じ高さで中心をそろえ、欄の上にラベルを置かない（#1933）

一覧のツールバーの絞り込みの形が製品ごとに違い、1 行の中で高さと中心がそろいませんでした（選択欄の上のラベル・約 26px の `ToggleChip`・下端でそろえる `ListToolbar`）。画面の規則（2 つまでは折り返し・3 つ以上はシート・期間・作業状態・業界の比較と採らなかった案）は UX 契約 [page-archetypes.md「一覧の絞り込みの部品」](../ux-contracts/page-archetypes.md)。

| 決めたこと | 理由 |
|---|---|
| `ListToolbar` の部品は縦の中心でそろえる（`items-center`）。件数・操作の群れは 1 行目にそろえる（`items-start`）。上のラベルの欄（`data-field-label="top"`。`SelectField` / `SearchableSelectField` / `TextField` がラベルを出しているとき付く）が入っているあいだだけ下端でそろえる（移行前の画面の互換） | 同じ高さの部品は中心でそろえるとずれない。移行前の画面は今の見た目のまま動く |
| `FilterSelect`: `SelectField` の `labelPlacement="inline"`。ボタンの中に「種類: すべて」（ラベルは `--color-fg-muted`、`aria-hidden`）。読み上げ名はラベル（`aria-labelledby` の `sr-only` のラベル）。既定（`defaultValue`、無ければ先頭の選択肢）以外は値を `font-semibold` + `--color-accent-fg-strong`、枠を `--color-accent-fg`（`data-filter-active="true"`）。既定の幅 `sm` | Carbon の fluid / inline・Primer の「Label: value」・Cloudscape の `inlineLabelText`。値の文字が変わるので、色だけで絞り込み中を伝えない |
| `FilterChipGroup`: `role="group"` + `aria-label`、チップは `aria-pressed` のボタンで高さは `CONTROL_HEIGHT_CLASS[size]`（md 36px・タッチ端末 44px）、`text-sm`、角は丸（`rounded-full`）。選んだチップは `--color-accent-emphasis` の塗り、選んでいないチップは `--color-border-control` の枠と `--color-fg` の文字。件数は `tnum` の `text-xs`（読み上げは `aria-describedby`。名前は文言だけ）。選択肢は 5 つまで（`FILTER_CHIP_MAX_OPTIONS`） | 検索欄・選択欄と同じ段の高さにする。Primer の segmented control の 2〜5。塗りと枠の有無でグレースケールでも区別できる |
| 選択肢がデータから来る絞り込み（プロファイル・業務 Agent など）は `FilterSelect` の `searchable`（#5266）。中は `SearchableSelectField` の `labelPlacement="inline"` と `active` で、形・強調・幅は下の行と同じ | 選択肢が増えても検索して選べる。固定の列挙（状態・期間・評価）は `SelectField` のまま |
| 数百件から選ぶ対象（RAG の文書一覧のナレッジベース）は `SearchableSelectField` の `labelPlacement="inline"` と `active`（#1933 段 2）。ボタンの中に「ナレッジベース: すべて」、選んだ名前は 1 行で切って全文を `title` に出す（上のラベルの形は名前を折り返す）。強調と読み上げ名は `FilterSelect` と同じ | 検索できる選択でもツールバーの行の高さ・中心をそろえる。候補の検索とさらに読み込みは今までどおり |
| 「条件をクリア」: `ListToolbar` の `onClearFilters`。`activeFilterCount` > 0 か `searchActive` のときだけ、絞り込みの後ろに ghost・`X` の md のボタンを 1 か所 | Polaris・Carbon の「Clear all」。条件が無いときは出さない |
| 狭い置き場所（ツールバーが 28rem 未満）: `filtersLayout="sheet"` なら「絞り込み（N）」（secondary・`ListFilter`）と「条件をクリア」だけを出し、`SideSheet`（右）に絞り込みを縦に並べる。末尾に「N 件を表示」（primary。閉じる）と「条件をクリア」。既定の `wrap` は縦に積む | 絞り込みが 3 つ以上だと 375px で 1 画面を占める（Polaris・GitLab の「Filters (n)」）。2 つまでは積んでも収まる |
| ツールバーの中の欄の幅の段は container（ツールバーの幅 28rem。`@md:`）で切り替える。`ListToolbar` が絞り込みを `FieldWidthScopeProvider scope="container"` で包み、`TextField` / `SelectField` / `SearchableSelectField` / `SearchableMultiSelect` / `SecretField` / `TextareaField` / `fieldControlClassName({ scope })` が `FIELD_*_CONTAINER_CLASS` を使う。シートの中（`@container` の外）は全幅 | 検索欄と並べ方はツールバーの幅で決まるのに、欄の幅だけ画面の幅（`sm:` 640px）で決まり、狭い分割のペインで検索欄（全幅）と隣の欄（段の幅）がそろわなかった（#1891 の段 3） |
| 文言は `labels`（`DEFAULT_LIST_TOOLBAR_LABELS`。「条件をクリア」「絞り込み（N）」「絞り込み」「絞り込みを閉じる」「N 件を表示」）で製品の i18n に差し替えられる | パッケージは i18n に依存しない（`ListCount` と同じ） |

### 実行履歴: `RunHistoryTable` / `RunHistoryToolbar` / `RunStatusBadge` / `RunSummary` / `RunTimeline`（新規）— ★ 3 製品の実行履歴を同じ列・状態・詳細の順にする（#1955）

3 製品の「実行履歴」は別々に作られ、一覧の列・状態の表し方・絞り込み・詳細の構成がそろっていませんでした。画面の規則（一覧 → 全幅の詳細・列の順・状態の写し方・詳細の節の順・375px の形・業界の比較と採らなかった案）は UX 契約 [run-history.md](../ux-contracts/run-history.md)。

| 決めたこと | 理由 |
|---|---|
| `RunStatusBadge`: 共通の 7 つの状態（待機中・実行中・応答待ち・完了・ブロック・失敗・停止）を `StatusBadge` の variant と形の違う lucide のアイコン（`Clock` / `CirclePlay` / `CirclePause` / `CircleCheck` / `ShieldAlert` / `CircleX` / `CircleSlash`）に写す。実行中も回さない。`data-run-status` に値 | 色だけに頼らない（グレースケール・強制カラー）。一覧に回るものを並べない（回すのは `Spinner` だけ） |
| `RunHistoryTable`: 列は「質問（`RowTitleButton` のリンク・2 行）/ 状態 / 種類 / 実行者 / 開始日時 / 所要時間 /（token・費用）/（製品の列 2 つまで）/ 操作」。所要時間・token は右寄せの `tnum`。日時は絶対時刻（`formatRunDateTime`）。表の置き場所が 56rem（`@4xl`）未満は題名と操作の 2 列にし、状態・日時・所要時間・種類・実行者を題名の下の 1 行（`data-run-history-compact-meta`）にまとめる。`stickyHeader` + `INFORMATION_TABLE_VISIBLE_ROWS` | 題名が行の見出しで、狭い画面でも残る 1 列。カードのリストに作り替えると DOM と読み上げの規則が 2 つになる |
| `RunHistoryToolbar`: `ListToolbar` に検索 → 状態 → 種類 → 期間 → 実行者の順で `FilterSelect` を置く。既定は「すべて」（期間だけ `DEFAULT_RUN_PERIOD` の過去 24 時間。#7189）、既定と違う値の数で「条件をクリア」、絞り込みが 3 つ以上なら `filtersLayout="sheet"` | 並びと既定を部品で固定し、3 製品でずれないようにする（#1933 の部品の組み合わせ） |
| 詳細: `RunDetailLayout` が節の順（概要 `RunSummary` → 処理の経過 `RunTimeline` → 回答 → 根拠 / SQL / 検証 → フィードバック → 技術的な詳細）を固定し、タブで隠さない。`RunSummary` は記録の無い事実を並べない（「—」の並びにしない） | ページ内検索・印刷・読み上げで全部に届く |
| `RunTimeline`: 1 行 = 1 段（ツールの呼び出し・工程は字下げ。3 段まで）、状態のアイコン・名前・所要時間（文字）と、全体の中の位置と長さの線（`aria-hidden`、置き場所が 36rem 未満は隠す）。チャットの処理の経過（`ChatProgress` の一覧）も同じ部品（#2265）。中身は `aria-expanded` のボタン + `DisclosureChevron`（行の文字の大きさにそろえる: `md` 14px / `sm` 12px。#2338）で開き、失敗した段は最初から開く。詳細は 1 つの形 `RunStepDetails`（見出しと値・行・SQL / JSON の箱・省略の印。`RunStepDetailsView`）で、詳細のある段だけを開ける（#2294）。実行中の末端の段（子の段を持たない段）だけ `Spinner`。子の段を持つ実行中の段（親の工程）は常に回さない実行中の印 `CirclePlay`（#3436）。`spinRunning={false}` は末端の段も `CirclePlay`（チャットの処理の経過の、今の段階以外の実行中の段。#2840） | Datadog・Langfuse のウォーターフォール。時間は必ず文字でも出す |

### 読み込み中と一覧の表示密度（新設、#265）— ★ 3 製品で NL2SQL の基準にそろえる

- 一覧の表示行数・行の高さは `packages/ui` の定数を使う（`INFORMATION_TABLE_VISIBLE_ROWS` = md 未満 5 行・md 以上 10 行、`INFORMATION_TABLE_ROW_CLASS` = `--table-row-height`（40px。#6150）など）。製品で数値を書かない
- `Skeleton` の見た目は 1 つ（`SKELETON_CLASS`: `--color-surface-hover` の地、`prefers-reduced-motion` で点滅しない）。形のある `TableSkeleton` / `ListSkeleton` / `FormSkeleton` を `TimedLoadingState` の子に置き、読み込み後の寸法を予約する
- ページングは共通の `Pagination` / `usePagination`（既定 100 件。#7208）。ページ番号の保持は `usePagination` の `page` / `onPageChange` / `resetKey`
- **ページ送りは advanced の 1 つの形（#1891）**: 左に件数の範囲「1–100 / 123 件」（en dash・桁区切り・`tnum`）と、渡したときだけ表示件数（`PageSizeSelect`、10 / 25 / 50 / 100、既定 100。#7208）。右に「最初へ・前へ・[ページ番号の入力] / N ページ・次へ・最後へ」。入力は数値（`inputMode="numeric"`・全角も可）で、Enter か欄を離れたときに移り、範囲の外は直前のページに戻して理由（「1〜5 のページ番号を入力してください」）を入力欄の下に出す。置き場所が 28rem 未満（375px・会話の履歴のパネル）では最初へ・最後へを畳む。`nav` のランドマークと `aria-label`、今のページは `role="status"` で読む。1 件以上なら 1 ページでも出し、0 件では出さない（D-7513。例外は page-archetypes.md の表）。カーソル型（`CursorPagination`）は隣のページにしか移れないので「前へ・N / M ページ（総数が無ければ N ページ目）・次へ」の縮約版。任意のページへ移る必要がある一覧はサーバーを offset 型にする
- **一覧の件数は `ListCount` を `ListToolbar` の右に 1 か所（#1891）**: 絞り込みなし「全 N 件」、絞り込み中「N 件（全 M 件）」。1 ページでも出し、見出しのバッジと二重に出さない
- **ページングの「つなぎ」も共通（#1266）**: 文言は `Pagination` の `labels`（既定 `DEFAULT_PAGINATION_LABELS`。「a–b / n 件」「p / n ページ」「/ n ページ」「ページ番号」「最初のページ」「前へ」「次へ」「最後のページ」「表示件数」、数値はすべて `formatPaginationNumber`（桁区切り）で製品ごとに書式を変えない。製品は写しを持たない。#7513）と `range`。サーバー側（offset / limit / total）は `ServerPagedDataTable`（表とページ送り）か `OffsetPagination`（今のページが空で返ったら最後のページへ寄せる。`outOfRangeOffset` / `lastPageOffset`）、カーソル型（`next_cursor` + `total`）は `useCursorPages`（カーソルの履歴）+ `CursorPagination`（`cursorPagination`）、1 ページの件数の選択は `Pagination` の `onPageSizeChange`（中身は `PageSizeSelect`、選択肢 10 / 25 / 50 / 100・既定 100、ラベル「表示件数」、幅 `xs`。`ResultTable` も同じ部品）、件数の範囲は `paginationRange`、「さらに読み込む」の失敗の文言は `loadMoreErrorMessage`。製品で「最後のページへ戻す」「カーソルの stack」「件数の文言の計算」「件数の選択欄」を書かない
- API と標準の組み合わせは `components-reference.md`「読み込み中と一覧の表示密度」

### `ResultTable`（新規。旧名 `ChatResultTable`）— ★ データの結果の表（#1154 / #1178）

データの結果（読み取りだけの行と列）は、どの画面でもこの部品で出します。チャットで SQL・ツールを実行した結果（回答の吹き出しの中、SQL の下）と、画面のクエリの結果・テーブルのデータの表示・取り込みのサンプル行が同じ形になります（#1178。どの画面が合うかの基準は UX 契約 [page-archetypes.md「データの結果の型」](../ux-contracts/page-archetypes.md#データの結果の型resulttable1178)）。ChatGPT の Advanced Data Analysis・Databricks Genie・Snowflake Cortex Analyst・Amazon Q in QuickSight・BigQuery の結果の表に倣い、その場は要約とプレビューに絞り、すべての行は別の面で見ます。製品で結果の表・ページング・CSV を組み立てない。行の操作・選択・編集のある一覧は対象外（`DataTable` / `PagedDataTable` の一覧の型）。

- 旧名 `ChatResultTable` / `ChatResultTableProps` / `ChatResultTableColumn` / `ChatResultTableLabels` / `ChatResultFullResultLink` / `DEFAULT_CHAT_RESULT_TABLE_LABELS` / `CHAT_RESULT_PREVIEW_ROWS` / `CHAT_RESULT_PAGE_SIZES` / `chatResultSummaryText` は別名として残す（非推奨。新しいコードは `ResultTable` などの新しい名前）。

| 決めたこと | 理由 |
|---|---|
| 1 行目に要約（「12 行・5 列・0.8 秒」。打ち切りは「先頭の 1,000 行を取得しました（さらに行があります）」、総件数が分かれば「（全 1,234 行）」、0 行は「該当する行はありません」） | 結果の大きさと完全さを最初に伝える。打ち切りを黙って隠さない（Genie・Cortex Analyst・BigQuery と同じ） |
| プレビューは先頭の 50 行（`RESULT_PREVIEW_ROWS`）を `DataTable` の `stickyHeader` + `visibleRows`（md 未満 5 行・md 以上 10 行）で描き、それを超える行と横に広い列は**表の中で**縦横にスクロールする | 吹き出し・会話の欄・画面のカードを伸ばさず、会話・作業の流れを保つ。列名は固定 |
| NULL は斜体・淡色の「NULL」（空文字と区別。色だけに頼らない）。数値の列は右寄せ・`tabular-nums`。プレビューの長い値は 1 行で省略し title に全文、全行の表は折り返して 6 行で省略（最小幅 16rem）。実際に省略されたセルは「全文を表示」で開き、「折りたたむ」で戻せる（#4826） | 値の種類を見分ける。長い値で列が潰れ行が極端に高くならない |
| 「すべての行を見る」は `SideSheet` の `size="wide"`（sm 未満は全画面）で、`PagedDataTable viewport="bounded"`（既定 100 件/ページ、25 / 50 / 100 を選べる）。ページ送りは表の下・スクロール領域の外に置き、1 ページでも範囲・1 / 1 ページと無効な移動ボタンを出す | 表内を共通の最大高さ（17.5 / 35rem）でスクロールし（広い画面ではシートの下端まで伸ばす。打ち切りの注記は表の前。#7462）、表頭を固定する。取得済み全行をページで送り、CSV は全行を出力する。仮想化はしない |
| 「CSV をダウンロード」は取得した行だけ（BOM・CRLF・RFC 4180、`=` `+` `-` `@` で始まる文字列に `'` を付ける）。打ち切ったときは案内（info の `Banner`）に「表示と CSV は取得した行だけ」と、製品が渡す全件の導線（`fullResult`）を出す | チャットで無制限に取得しない。全件は製品の実行の画面で（CSV injection は OWASP の推奨） |
| 実行中・失敗・実行の操作は部品の外（製品が `ProcessingIndicator`・danger の `Banner`・`Button` で出す） | 実行の仕組み（同期の API・ジョブ）は製品ごとに違う |
| 「CSV をダウンロード」は要約の行と、シートの見出しの右の 2 か所に出す（testid は `<testId>-csv` と `<testId>-all-csv`。#1178） | シートを開かなくても、開いた後でも出力できる |
| 要約の文の右に、画面固有の補足を `meta` で置ける（NL2SQL の「取得上限 100 件」・実行した接続の `StatusBadge`。#1178）。行数・列数・打ち切りは部品の要約が出すので `meta` で重ねない | 画面で指定した条件は結果と並べて見せる。同じ数を 2 か所に出さない |
| 回答の本文の表（共有の `AnswerBody`）も、データの結果と同じ表示にする（#4822。先頭の行のプレビューで長い値は 1 行で省略し、全文は「すべての行を見る」のシートで読む）。プレビューで省略する幅は sm 以上 32rem（全角で約 37 字。シートのセルの最大幅と同じ）・sm 未満 20rem（表の中の横スクロールを短くする）。回答の表だけの別の表示は持たない。セルの描き方を変えるときは `renderCell`（回答の表の出典の列の印 `AnswerSourceMarks` など）で、プレビューとシートの両方に効き、CSV は値のまま | 3 製品の回答・結果の表の見え方と操作を 1 つにする（表ごとに省略の有無が違うと、全文の読み方を画面ごとに覚え直すことになる） |
| 表の形の JSON（ツールの結果・成果物）と回答の本文の Markdown の表は、`toTabularData` / `splitMarkdownTables` で列と行にしてから渡す（#1158）。表とみなすのは `{ columns, rows }`・`{ rows }`・オブジェクトの配列で、セルは文字列・数値・真偽値・null だけ。表でない値（入れ子の値・列の分からない 0 行など）は `null` で、製品は今の表示（JSON・本文）のまま出す。Markdown の表の値がすべて数の列は `type: "number"`（右寄せ） | 判定を製品ごとに書くと、同じ JSON が製品で表になったりならなかったりする。入れ子の値を 1 つのセルの JSON にすると読めないので、表にしない |

### `MarkdownText`（新規）— ★ LLM の回答の Markdown を記号のまま出さない（#1808）

LLM の回答など Markdown で書かれた本文は、この部品で描きます。見出し・段落・**太字**・*斜体*・箇条書き（入れ子）・番号付き・インラインコード・コードブロック・リンク・引用・区切り線を React の要素で描き、表は扱いません（本文の表は `splitMarkdownTables` で先に取り出して `ResultTable` で出す。共有の `AnswerBody`。#4734）。製品で Markdown の解析・描画を書かない（依存のライブラリも足さない）。

| 決めたこと | 理由 |
|---|---|
| 生の HTML は解釈せず文字のまま出す。`dangerouslySetInnerHTML` を使わない | LLM の出力・利用者の入力を経た本文で XSS を起こさない。HTML の sanitizer の依存を持たない |
| リンクは `http(s)` / `mailto` だけ。`http(s)` は新しいタブ（`rel="noopener noreferrer"`）で、読み上げに「（新しいタブで開きます）」（`labels.newTab`）を足す。ほかの scheme（`javascript:` など）・相対の URL はリンクにせず文字のまま。色は `--color-accent-fg` と下線（色だけに頼らない） | 回答の中のリンクは外部の資料。画面の作業を失わない。押せることを下線でも示す |
| 見出しの段は本文の `#` の数をそのまま使わず、本文の最上位の見出しを `headingLevel`（既定 h3。置く場所の見出しの下）にして下を 1 段ずつ下げる。最上位は 16px / 600（`--text-section-title` の大きさ）、その下は 14px / 600 | LLM は `###` から書き始めることが多く、そのままだと見出しの段が飛ぶ。本文（14px）より 1 段だけ大きくし、ページ・カードの見出しを越えない |
| 段落の中の改行は改行のまま（空白にまとめない）。文は `.pr-message-text` で文節で折り返し、長い URL・語は枠の中で折り返す | 日本語の回答は改行を区切りに使う。375px でもページを横にはみ出さない（#899 と同じ） |
| コードブロックは `bg-surface-sunken`・`border`・`rounded-md`・`p-frame`・等幅 12px で、長い行は**枠の中で**横にスクロールする（折り返さない）。スクロールする枠はフォーカスを受ける（`tabIndex=0`） | コードの行を折り返すと読み違える。キーボードでも横に動かせる（axe の scrollable-region-focusable） |
| 引用は左の罫線（`--color-border-strong`）と淡色の文字、箇条書きの記号は淡色 | 本文との区別を罫線と字下げでも示す |

- 解析は `parseMarkdownBlocks` / `parseMarkdownInline`（`packages/ui/src/lib/markdown.ts`）。単体テストは `packages/ui/tests/markdown-text.test.tsx`。
- 使う所: Agent のチャットの回答・実行の詳細の「回答」（`AnswerBody`）。RAG の回答は回答エンジンの書式（節・根拠の行）を `AnswerText` で、NL2SQL の回答は短い説明を `MessageText` で出し、Markdown ではないので使わない。

### `ClarificationCard` / `ClarificationRecord`（新規）— ★ 回答前の確認のカードと会話に残す表示（#1839）

曖昧な質問に答える前にシステムから確かめる「回答前の確認」のカードと、利用者の答えを会話に残す表示です。3 製品で同じ部品・同じ文言・同じ操作にします（NL2SQL の旧「AI要件確認」の質問の欄・確認のカードと、RAG の確認の選択の良い所を合わせた）。いつ聞くか・操作の結果・往復の上限・履歴・3 製品の割り当ては UX 契約 [confirm-before-answer.md](../ux-contracts/confirm-before-answer.md) が正本です。製品で確認のカードを組み立てない。

| 決めたこと | 理由 |
|---|---|
| 構成は 題（`MessageCircleQuestion` +「〈回答〉の前に確認させてください」。上に「確認事項 1 / 3」「確認 1 回目（上限 2 回）」）→ 確認事項（文・確認する理由・選択肢・「その他（自由入力）」）→ 製品の中身（`children`）→ 失敗（`error`）→ 操作の行 → 補足 | 何を・なぜ聞くかを先に読み、答えて確定する順。失敗は確定の行の直上（`SaveErrorBanner` と同じ考え方） |
| 選択肢はネイティブのラジオ（1 つ）/ チェックボックス（複数）を包んだ行。行全体が押せ、44px 以上（`--control-height-touch`）。選ぶと `--color-accent-emphasis` の枠と `--color-accent-subtle` の地、ラジオ・チェックの印でも示す。列の数は置き場所の幅で決める（`repeat(auto-fill, minmax(min(100%, 16rem), 1fr))`） | 矢印キーの移動・読み上げをブラウザに任せる。回答の枠の中（狭い）と画面のパネル（広い）で同じ部品。状態を色だけで示さない |
| 「その他（自由入力）」（`TextareaField`、2 行）は選択肢があっても常に出す。1 つだけ選ぶ確認事項では選択肢と自由入力はどちらか一方、複数では併せて答えられる。選択肢の無い確認事項は欄を「答え」（placeholder「答えを書いてください」、押せない理由「答えを書くと押せます。」）にする（`freeText` / `freeTextPlaceholder` / `confirmBlockedFreeText`。#3366） | 選択肢に無い答えの逃げ道（業界の基準）。1 つだけの確認事項で 2 つの答えを送らない（NL2SQL の今の振る舞い）。選択肢が無いのに「その他」と言わない |
| 操作の行は左寄せで「この内容で〈回答〉」（primary・`Send`）→ 製品の操作 →「確認せずに〈回答〉」（secondary・`SkipForward`）。**「確認をやめる」は置かない**（確認を終えるのはスキップだけ。質問を取り消すのは入力欄の「停止」。#2311）。製品が開いた入力の取りやめ（「直すのをやめる」。`dismissAction`）だけを ghost・`X` で反対の端に置く。640px 未満は縦に並べて全幅 | §4「カード内の操作行」。取り消しに読めるボタンで質問を失わせない。3 製品で部品が「確認をやめる」を持たないので、製品ごとにずれない |
| 確定を押せない間は理由を操作の行の下に出し、確定の `aria-describedby` で結ぶ。スキップの補足（「前提を示して回答します。」）も同じ場所に出し、スキップの説明にする | 押せない理由と押した結果を、押す前に読める（#1772 / #1776） |
| 確定（`busyAction="confirm"`）を押したら、フォームと操作の行を、答えた内容の短い記録（確認事項の文と答え）と経過の行 1 つ（`ProcessingIndicator`。スピナー・確定から数える経過時間・遅いときの案内、任意で「確認せずに〈回答〉」）に置き換え、フォーカスを題へ移す。失敗で戻したらフォームと入力を戻す。スキップの処理中は押したボタンだけ `loading`、ほかは `disabled` | 1 つの処理にスピナー 1 つ（messaging.md §3.7）。送った答えが残ったまま無効になったフォーム・古い警告を見せない（#2311） |
| 確認事項の文は題の 1 段下の見出し。確認事項が変わったら答えを空にして最初の確認事項の文へフォーカスを移す。最初に出たときは `autoFocus` のときだけ移す（チャットは送信の直後に出るので渡す） | 1 件ずつ聞く・往復の 2 回目に、読み上げで新しい確認事項をそのまま聞ける。利用者の操作の外で出たときは位置を奪わない |
| 文言は `clarificationLabels({ stage, action })` が組む（既定 `DEFAULT_CLARIFICATION_LABELS` は「回答」）。英数字で始まる名詞の前に空白を入れる（「この内容で SQL を生成」） | 3 製品で同じ文型にし、製品は名詞だけを渡す（AGENTS.md「言語」。`useChatHistoryActions` の `DEFAULT_…_LABELS` と同じ作り方） |
| カードを出す間は、同じ問いだけの回答の本文を重ねない。確認だけの返答には回答の評価を出さない（#7678）。どちらも backend の印（`confirmation_only`・`ratable`）で決め、画面で文を比べない | 同じ文を 2 回読ませない。まだ答えていない返答の評価を集計に混ぜない |
| `ClarificationRecord` は会話の利用者の側の吹き出し（`bubble`。`ChatUserMessage` と同じ地・右寄せ・最大 85%）か、回答の枠の中の折りたたみ（`disclosure`。`Disclosure` の plain・sm・`ListChecks`）。答えは「今月」「東日本、西日本、その他: 沖縄」、スキップは「確認せずに回答しました（前提を示して回答）」 | 選んだ答えを利用者の発言として残す（業界の基準）。回答の詳細でも同じ内容を確かめられる |

- 単体テストは `packages/ui/tests/clarification-card.test.tsx`。製品の画面の e2e は載せ替え（#1839 の段 2〜4）で足す。
- 使う所（予定）: NL2SQL の SQL の生成の前の確認（`RequirementQuestionForm` / `RequirementConfirmForm` の置き換え。要件の一覧は `children`、物理名・根拠は選択肢の `detail`）、RAG の回答の前の確認（`ClarificationChoice` の置き換え。章節は `detail`）、Agent のツールの結果の確認と `ask_user_confirmation`。

### `Toaster`（変更）— ★ 置き場所は画面幅ごとに決まった 1 か所（#1728。#411 を置き換え）

通知（Toast）は**画面幅ごとに決まった 1 か所**に出し、ページの内容（`PageHeader` の操作の有無・幅、スクロール）では動かしません。置き場所は `Toaster` が決め、製品・画面では変えません（`placement` プロップは無い）。規則の正本は UX 契約 [messaging.md §3.1](../ux-contracts/messaging.md#31-toast)。

| 幅 | 置き場所（`data-toast-placement`） |
|---|---|
| md 以上 | `bottom-right`: 画面の右下。右端から 1rem（`max(1rem, env(safe-area-inset-right))`）、下端から `--toast-offset-bottom`（**8rem** = 112px。`max(var(--toast-offset-bottom), calc(var(--toast-clear-bottom, 0px) + 1rem), env(safe-area-inset-bottom))`）。下端に固定された入力欄（チャット）がそれより高い画面では、入力欄の上端から 1rem 上（#2103）。新しい通知は下に足し、古い通知が上へ押し上げられる。下から現れる（`--toast-enter-y: 0.5rem`）。幅は内容に合わせて `--toast-width-min`（22rem）〜`--toast-width-max`（32rem）（#899） |
| md 未満 | `top-bar`: 上端の全幅。上端のバーに重ねて上端から 0.5rem（`max(0.5rem, env(safe-area-inset-top))`）、右端から 1rem、左はメニューのボタン（左の余白 0.5rem + 44px）の後ろ `calc(1rem + var(--control-height-touch))`。新しい通知は下に足す。上から現れる（`--toast-enter-y: -0.5rem`） |

- **位置を内容で動かさない。** 以前（#411）は `PageHeader` のページの操作の位置を測って通知の右端をその左にそろえたため、操作のある画面（NL2SQL の SQL 生成の「表示を更新」「DB 構造を再取得」など）では見出しの中ほど、無い画面では右端に出て、利用者がどこを見ればよいかが一定しなかった。Sonner（shadcn/ui の既定）・Fluent 2 の Toast（既定は bottom-end）と同じく、desktop は右下の 1 か所に固定する
- **下端から 8rem（共通の定数）にする理由**: desktop で画面の下端に固定される主操作は、チャットの入力欄と送信の行（#2008 の前は画面の下端から約 6.7rem = 94px まで。3.5 行の今は下の「下端に固定された入力欄の上に出す」）と、スクロールしきったページの末尾の操作（`FormActionBar`・`ContentActionBar` の「SQL 生成」「保存」など。下端から約 7rem まで）。8rem はそのすぐ上で、ポインタが通知に乗って自動の消去が止まって（一時停止。#351）も主操作を押せる。Material の Snackbar が下端の操作（bottom app bar・FAB）の上に出すのと同じ考え方を、画面ごとの計算ではなく 1 つの定数で行う。md 以上のページの末尾の操作は、通知の表示中だけ下の「通知の表示中だけページの末尾に通知の分の余白を空ける」で通知の上に来る（ページの末尾の操作の「下端から約 7rem まで」は、通知が無いとき（`PageBody` の下の余白が 1.5rem）の値）。値を変えるときは 3 製品の全画面の e2e（下記）で確かめる。製品・画面ごとに変えない
- **下端に固定された入力欄の上に出す（#2103）**: 質問の入力欄を 3.5 行にした（#2008）後、チャットの入力欄の領域は画面の下端から約 10rem（1440 × 900 で上端の線が 140px、入力欄の上端が 128px）まで伸び、下端から 8rem の通知が入力欄の上の端に約 16px 重なった（3 製品の `/chat`。desktop だけ）。入力欄の高さは設定の行（`options`）・送信の前の案内（`notices`）・入力欄の下の通知（`footer`）でも変わるので、定数を上げて追いかけず、`ChatLayout` が入力欄の領域の上端から画面の下端までの高さを測って `--toast-clear-bottom`（`documentElement` の CSS 変数）に書き（`useToastClearance`。入力欄が画面の下半分に見えている間だけ）、`Toaster` の下端の距離を `max(8rem, その高さ + 1rem)` にする。右下の角に出すこと・ページの内容（`PageHeader` の操作・スクロール）で動かないことは変えない（Material の Snackbar の「下端のバー・FAB の上に出す」、Slack・Teams・ChatGPT の送信の欄を通知で覆わない作り）
- **375px は上端（下端にしない理由）**: 375px では画面の下端が親指の届く範囲で、全幅のページの末尾の操作（縦に積んだ「保存」「変更を破棄」）・チャットの入力欄と送信・ソフトウェアキーボードが来る。下端の通知はこれらを覆い、避けるには下端の余白を大きく空けるか通知を画面の中ほどに浮かせることになる。上端のバーにはメニューのボタンのほかに操作が無く、#411 からの位置（固定）を変えない。スマートフォンの OS の通知も上端から出る

md 未満の上端の通知がナビゲーションのバーより高い場合は、共有 `AppShell` が通知の下端まで本文の前に空間を確保する。通知の折り返し・追加・削除・画面幅の変更に追従し、通知がなくなるか md 以上へ戻ると解放する。戻る操作・PageHeader・本文を通知で覆わない。通知の領域は `--toast-max-height-narrow`（40dvh）を上限に中をスクロールさせ、本文の操作領域を残す。上端のメニュー、通知のアクションと「閉じる」は操作可能なままにする。（#3751）

- 一時停止（ホバー・フォーカス中はすべての通知の自動消滅を止める）と表示時間は変えない
- **幅は内容に合わせる（#899）**: md 以上は `min-width: min(var(--toast-width-min), calc(100vw - 2rem))`・`max-width: min(var(--toast-width-max), calc(100vw - 2rem))` の shrink-to-fit。上限（32rem = 448px、本文の 1 行が約 25 字）までは折り返さない。積んだ通知は最も広い通知の幅にそろう。md 未満は画面の幅（左右の間隔の内側）。以前の固定の 22rem では、短い 1 文（「Oracle Profile の反映が完了しました。」）でも「…完了しま / した。」と語の途中で 2 行になった。上限は Material の Snackbar（344〜672px）・Atlassian の Flag（400px）の間。Carbon の Toast（288px 固定）より広いのは、日本語の 1 文が英語より横に長いため
- **通知の表示中だけページの末尾に通知の分の余白を空ける（#5354・#5388・#6108）**: md 以上で通知が出ている間、スクロールしきったときに通知の範囲に入る操作（ボタン・リンク・入力欄など）があるときだけ、`PageBody` の下の余白を、その操作が通知の上端 + 1rem より上に出る高さまで広げる（`md:pb-[max(var(--space-6),var(--toast-reserve-bottom,0px))]`）。`--toast-reserve-bottom` はトークンではなく、`<Toaster/>` の `useToastBottomReserve` が通知の領域と各 `PageBody` の操作の位置を測って書く値（通知の件数・折り返し・画面と本文の高さに従い、覆う操作が無いか通知の領域が空になると消す）。スクロールしきったとき、通知（積んだ通知を含む）の範囲の下に操作が来ない。通知が何も覆わない画面は空けない（#6108）。操作に数えるのは押す・入力する要素だけで、フォーカスのための枠（`TabPanel`・表のスクロール領域）は数えず、表の中のスクロールで隠れている行の操作は表の枠の下端で測る（#7459）。通知が無いときは 1.5rem のまま（#5354 は常に 14rem = 196px を空け、通知が無い全画面の末尾に大きな空白が残った。#5388 で通知の表示中だけにした）。通知が出てページが長くなっても自動でスクロールしない。md 未満の上端の通知の高さを本文の前に確保する #3751（`useToastTopClearance`）と同じ型。#5354 の前は下の余白が 1.5rem だけで、組み込みの 5 つの業務 Agent が並ぶ Agent の `/agents`（1280 × 720）では、ページがスクロールできないまま最後の行の行メニュー（y≈502〜534）が通知の範囲（y=524〜608）に入った。今は通知の表示中にページの末尾が伸び、末尾までスクロールすると行メニューが通知の上に来る。表の行メニュー（`RowActionMenu`）は通知で覆ってはならない主操作に含める。md 未満（通知は上端）は 1.5rem のまま。下端に固定された入力欄（`ChatLayout`。埋め込みの `data-chat-layout-embedded` を除く）を持つ本文は、通知が入力欄の上に出る（#2103）ので 1.5rem に戻す（`md:has-[[data-chat-layout]:not([data-chat-layout-embedded])]:pb-6`）。`DataTable` の `growToViewport` と `ListDetailLayout` の列の高さは、`PageBody`（`data-page-body`）の通常の下の余白（1.5rem。`pb-0` ならその値）で測り、通知の表示中の余白を数えない（通知の表示中に測り直しても表・列が低くならない）。製品・画面では余白を足さない・変えない（ページの末尾ではない `PageBody` だけ `pb-0 md:pb-0`）
- 計算は `lib/toast-placement.ts` の `resolveToastPlacement({ narrow })`（画面幅だけを読む。`PageHeader` の位置・スクロールは読まない）。`PageHeader` の `data-page-header` / `data-page-header-actions` は e2e の目印として残す
- 新しい通知は下に足す（DOM の順 = 読み上げ・Tab の順 = 見た目の上下の順）
- それでも覆いうるもの: desktop で通知の位置（右下、下端から 8rem より上）にスクロールで来た本文の中ほどの欄・ボタン（スクロールすれば離れる）。desktop で通知が出た時点で通知の範囲にあったページの末尾の操作（ページは自動でスクロールしないので、末尾までスクロールすれば通知の上に来る。積んだ通知・高い通知でも空ける高さが従う。#5388）。375px で 2 件以上積んだときの下の通知（スクロールしていない `PageHeader` の操作に届く）。連続した操作で通知を積み上げない（messaging.md §4.2）
- 確かめる e2e: 3 製品の `a11y.nightly.spec.ts` の「〈画面〉の主操作は通知の置き場所と重ならない」（サイドナビの全項目、desktop と 375px。通知が無いときに `PageBody` の下の余白が 1.5rem 以下であることと、通知の領域に最も広く高い通知 1 件の大きさの箱を出してから、`PageHeader` の操作・`FormActionBar`・`ObjectActionBar`・チャットの入力欄と送信・ページの末尾の操作・スクロールしきった後に画面の下半分にある表の行メニュー（`RowActionMenu` の起動のボタンの `data-row-action-menu`。#5354））と、代表の画面の `expectToastPlacement`（NL2SQL `toast-placement.spec.ts` ほか、RAG `oci-settings-layout.spec.ts`、Agent `agent-settings.spec.ts`）。helper は 3 製品に同じ内容で置く（RAG `e2e/_toast-placement.ts`・Agent `e2e/fixtures/toast-placement.ts`・NL2SQL `tests/e2e/_helpers/toast.ts`）

### メッセージの本文の折り返し（新設）— ★ 日本語を文節で折り返し、語の途中で切らない（#899）

メッセージの部品（`Toast`・`Banner`（`SettingsTestResultPanel`・`SaveErrorBanner` を含む）・`FormStatus`・`FieldError`・`ProcessingIndicator`・`BlockedPageNotice`・`ErrorState` / `EmptyState`・`ConfirmDialog`）の本文は、共有の CSS の `.pr-message-text` で折り返す。`MessageText` が自分に付けるので、`MessageText` で描く文字列はすべて対象になる。部品の面にも付けるので、`Banner` の子に渡した ReactNode も対象になる。

```css
.pr-message-text {
  word-break: normal;
  word-break: auto-phrase;   /* 文節で折り返す。Chrome / Edge 119+、<html lang="ja"> のときだけ */
  overflow-wrap: anywhere;   /* 1 行に入らない文節・URL・ID だけ、その中で折り返す */
  text-wrap: pretty;         /* 最後の行に 1〜2 文字だけ残さない */
}
```

| 決めたこと | 理由 |
|---|---|
| 1 文が 1 行に入るなら折り返さない。入らないときは文末（`MessageText` の文ごとの inline box）→ 文節の順に折り返す | 「完了しま / した。」のような語の途中の改行は、読み手が語を組み立て直す負担になる（W3C の日本語組版の要件 JLReq、Chrome の `auto-phrase` の説明） |
| 未対応のブラウザ（Firefox・Safari）は `auto-phrase` の宣言を捨て、直前の `normal`（`body` と同じ禁則処理つきの折り返し）に残る。`text-wrap: pretty` も未対応なら通常の折り返し | 機能の検出（`@supports`）を書かなくても、CSS の宣言の上書きで同じ劣化になる。見た目が崩れることはない |
| `overflow-wrap: anywhere` を必ず併せる | `auto-phrase` は文節を分けない単位にするため、狭い面（375px の Toast・表の中の `FormStatus`）で文節や URL が枠の外へ出る。最小幅（min-content）も文字単位になり、flex の中で面を押し広げない |
| 本文（`body`）全体には入れない | 表のセル・チップ・バッジ・ナビ・grid の狭い列では文節の幅が最小幅になり、列が広がる・はみ出す（`body` は `overflow-wrap: normal`）。`text-wrap: pretty` は長い文章で描画が遅くなる（MDN）。短い文章のメッセージだけに使う |
| 片仮名の複合語は、構成する語の間（「バック｜グラウンド」）で折り返すことがある | Chrome の `auto-phrase` の文節の判定。語の途中（「バックグ｜ラウンド」）では切らない |

- 文言は短くする: 1 文目は「何が起きたか」だけにし、補足は Toast の `description`、技術的な詳細は「詳細」（`Disclosure`）に分ける（UX 契約 messaging.md §3.1・§10.3）。幅を広げても、長い文は折り返す。
- 製品で `word-break` / `text-wrap` / `overflow-wrap` をメッセージに書かない（部品が持つ）。ID・パス・SQL は従来どおり `.pr-break-anywhere`（等幅の識別子だけを出す所は「識別子の見せ方」の `IdentifierText`）。
