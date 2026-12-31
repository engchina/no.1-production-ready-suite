---
title: "部品ごとの決定: ボタン・入力欄・選択欄などの操作部品（README §4）"
version: 1.2.1
status: approved
owner: platform
created: 2026-12-07
updated: 2026-12-30
---

# 部品ごとの決定: ボタン・入力欄・選択欄などの操作部品（README §4）

> [デザインシステムの正本（README.md）](./README.md) から分けた文書（#6157）。**節の番号と見出しは分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「README §4「…」」は、この文書の同じ名前の節を指す。規則の文は移しただけで変えていない。
> README §4（柱 C — 新コンポーネントと統一基準）を部品の群で 3 つに分けたうちの 1 つ。ほかの群: [decisions-layout.md](./decisions-layout.md)（ページの骨格と画面の操作）・[decisions-lists-chat.md](./decisions-lists-chat.md)（一覧・実行履歴・チャット・通知）。props の型と使い方は [components-reference.md](./components-reference.md)。

## 4. 柱 C — 新コンポーネントと統一基準

### `Button`（変更）— ★ アイコンと loading の統一基準

アイコンの有無と loading 表示がバラバラだった問題を、**1つのルールで結びました。**

> **非同期の操作を起こすボタンは必ずアイコンを持つ。loading 中はアイコンがスピナーに置き換わる。**

**API 変更:** `icon` プロップ（`lucide-react` のコンポーネント。型は `LucideIcon`）を新設。**子要素にアイコンを直接書かない。**
（Lucide 名の文字列で受ける方式は全アイコンをバンドルに含めるため採用しない。RAG 実測で JS +38%）

```jsx
import { Ellipsis, RefreshCw, Upload } from "lucide-react";

<Button variant="primary" icon={Upload}>文書アップロード</Button>
<Button variant="secondary" icon={RefreshCw} loading={refreshing}>最新情報を取得</Button>
<Button variant="ghost" iconOnly icon={Ellipsis} aria-label="その他の操作" />
```

**役割と配置から選ぶ（色と高さは別々に判断する）**

| 配置 / 操作 | variant | size（desktop） | アイコン |
|---|---|---|---|
| ページヘッダーの主操作 | `primary` | `md`（36px） | 操作を示すアイコン |
| ページヘッダーの表示更新・DB構造再取得 | `secondary`（`kind=utility`） | `md`（36px） | `RefreshCw` |
| 工程・フォーム末尾で次工程へ進む操作（情報取得・生成・保存・実行） | `primary` | `lg`（40px） | 取得 `Database` / 生成 `Sparkles` / 保存 `Save` / 実行 `Play` 等 |
| 同じ工程操作行の再試行・リセット・キャンセル | `secondary` / `ghost`（補助） | 主操作と同じ `lg` | `RefreshCw` / `X` 等 |
| コンテンツのコピー・ダウンロード・状態再確認 | `secondary` | `sm`（32px） | `Copy` / `Download` / `RefreshCw` |
| 一覧の追加読込 | `secondary` | `sm`（32px） | `ListPlus` |
| 一括選択 / 選択解除 | `secondary` / `ghost` | 同じ `sm`（32px） | `CheckSquare` / `X` |
| 確認ダイアログの確定 / 取消 | `primary` または `danger` / `secondary` | 共通ダイアログに従い、同じ行で統一 | ダイアログの専用規約を優先 |
| 入力欄に隣接する操作（取得・接続テスト） | 操作の役割で決定 | 入力欄と同じ段（既定 `md`。lg の入力欄の横は `lg`）。`touchTarget` は使わない（#613） | 操作を示すアイコン |

- **タッチ端末は全サイズ44px**（入力欄・選択欄も。#613）。32/36/40pxは位置に応じた密度の違いであり、primaryだけを大きくする規則ではない。同じ操作行のprimary/secondary/ghostと、同じ行の入力欄・選択欄は同じ高さにする（下の「操作部品の高さと幅」）。
- **取得という動詞だけでsecondaryにしない。** 対象選択・内容確認へ進む唯一の主操作はprimary。すでに表示した一覧・状態の取り直し（「最新情報を取得」。UX 契約 buttons.md §7）はsecondary。
- disabledでも同じサイズとアイコンを保つ。未選択だからアイコンを消したり、高さを変えたりしない。
- サイズ・色・角丸・アイコン枠は`packages/ui`の`Button`とトークンが実装する。アプリはrole/placementからpropsを選び、独自CSSや同等部品を作らない。

**アイコンをいつ付けるか（role で決まる。好みで決めない）**

| 場面 | アイコン |
|---|---|
| ページ / 工程の primary | **必ず付ける**（一番速く見つける対象なので目印になる） |
| secondary・utility で定番のグリフがある | 付ける（最新情報を取得 `RefreshCw` / CSV をダウンロード `Download` / 削除 `Trash2` / 編集 `Pencil`） |
| ダイアログのアクション行 | **付けない**（tone アイコンと競合しノイズになる） |
| 表の行・密なツールバー | `iconOnly` + `aria-label`（場所が無い） |
| ページ送り | 方向に合わせる（前へ = 先頭に `ChevronLeft`、次へ = `trailingIcon` に `ChevronRight`） |

> **同じグループ内では全員がアイコンを持つか、全員が持たないか。** 混在したグループは壊れて見えます。

`trailingIcon` は方向・開閉・外部リンクのみ。アイコンを2つ持たせない。

**loading の規約**

- **ラベルは変えない。**「実行中…」「処理中…」に差し替えないこと（3アプリで訳が分岐し、幅も跳ねる）
- アイコンと同じ 16px 枠なので **幅が変わらない**。そのため **`loading` を渡す `Button` は必ず `icon` を持つ**（adherence の lint が「`loading` があるのに `icon` が無い `Button`」を検出する。`{...props}` で渡す場合は対象外）
- **フォーカスを保つ（#355）**: `loading` 中はネイティブの `disabled` を付けず、`aria-busy="true"` と `aria-disabled="true"` を付ける。フォーカス中のボタンに `disabled` を付けると、フォーカスが `body` へ外れ、キーボード・スクリーンリーダーの利用者が位置を失うため（Chromium で確認）
  - `loading` 中はクリック・Enter / Space・form の送信（入力欄での Enter による暗黙の送信を含む）を止める。呼び出し側の `onClick` / `onPointerDown` / `onMouseDown` は呼ばない。Tab・Escape などのキーはそのまま渡す
  - 見た目は `disabled` と同じ（`aria-disabled:` に同じ色・カーソル。hover / active の塗りは付かない）
  - `disabled` prop はネイティブの `disabled` のまま。`disabled` と `loading` が重なったら `disabled` を優先する（`aria-busy` は付く）
  - 完了後もフォーカスはボタンに残る。結果へフォーカスを移すかどうかは画面の規約（buttons.md §4.1）に従う
  - Playwright の `toBeDisabled()` は `aria-disabled` も無効と判定する。jest-dom の `toBeDisabled()` と CSS の `:disabled` は判定しないので、loading の検証は `aria-disabled` / `aria-busy` で行う
- **旧実装のバグ:** `loading` でスピナーを**追加**していたため、スピナー＋アイコン＋ラベルの三重表示で幅が跳ねていました
- 1秒を超えて領域全体が待ちになる処理は、ボタンではなく領域側で `LoadingState`。ボタンのスピナーは「この操作が進行中」だけを表す
- **スピナーは押したボタンだけ（#819）**: `loading` は、そのボタンが始めた処理の間だけ true にする。同じ処理の間に使えない他のボタンは `disabled` だけにし、スピナーを出さない（Material・Carbon・Apple HIG と同じ）。1 つの mutation を複数のボタンが使うときは、押したボタンを `activeOperation`・`mutation.variables`・行の id で区別し、共有の `busy` を複数のボタンの `loading` に渡さない。再取得のボタンに query の `isFetching` をそのまま渡さない（定期の取り直し・他の操作の後の invalidate でも回るため。押した取り直しを `useActionPending` などで持つ）。例外は**ボタンが表す操作そのものが進行中のとき**で、誰が始めたか（この画面・別のタブ・CLI・配備）に関わらず `loading`（押せない）にする（ADB の「起動」と `STARTING`、システムテーブルの「作成・更新」と lease の `running`。#5278）。このときもラベルは変えず、状態の文言はボタンの隣に出し、`disabled` を重ねない（`disabled: busy && !loading`）。詳細は UX 契約 buttons.md §8
- アイコンとスピナーは `sm` / `md` / `lg` とも **16px**（`BUTTON_ICON_SIZE`、`--icon-md`）。ボタンの高さで寸法を変えない（18px は §3 のアイコン寸法の 4 段に無く、`sm` の 14px は周りの 16px のアイコンとそろわない。#395）
- `loading` 中のスピナーの色は `--color-fg-muted`。地と文字は disabled と同じ（`--color-surface-disabled` / `--color-fg-disabled`）だが、`fg-disabled` のままではライトで地に対して 2.82:1 になり、処理中を示す図形の 3:1（WCAG 1.4.11）に届かないため（`fg-muted` はライト 4.39:1 / ダーク 7.28:1。#395）
- その場で結果を待ち、止められる操作（検索・チャットの送信など）は `loading` を使わず、実行中はボタンを「停止」に切り替える（UX 契約 buttons.md §3.1、#413）。スピナーは結果の領域の `ProcessingIndicator` が出す

**画面を移るだけの操作は `ButtonLink`（#800）**

- 別の画面で設定する導線（ロールの詳細の「権限管理で設定」など）は、`<button onClick={navigate}>` ではなくリンクにする（新しいタブで開ける・読み上げで「リンク」と分かる）。
- `ButtonLink` は `Button` と同じ見た目・寸法（`size`）・アイコンの寸法（16px）のリンク。アイコンは `icon` / `trailingIcon` で渡し、`<Link className={buttonVariants(...)}>` の子にアイコンを手書きしない。react-router の `Link` は `linkComponent` で渡す（`packages/ui` はルーターに依存しない）。既定の variant は `secondary`。`loading` / `disabled` は持たない（移動は待ちが無く、移動できないときはリンクを出さない）。

**variant と tone（danger の使い方）**

- 赤塗りの `variant="danger"` は **実際の破壊的な確定**（確認ダイアログの確定、確認語を入力した「危険な操作」区画の実行）にだけ使う。
- 確定の前の起点（確認ダイアログを開くボタン）や、取り消せる停止・拒否（処理中のジョブのキャンセル、承認の拒否、Run のキャンセル）は、`secondary` / `ghost` + `tone="danger"`（赤文字）にするか、「その他の操作」メニューに入れる。
- `variant="danger"` と `tone="danger"` は**型で同時に指定できない**（赤地に赤文字になり読めない）。

### `Spinner`（変更）— ★ 線の実寸・トラック・reduced-motion（#395）、対称のアーク・固定の箱（#1180）

処理中を示す回転アイコンは共有の `Spinner` 1 つだけ（`Button` の `loading`、`ProcessingIndicator` / `TimedLoadingState`、`ChatProgress`、`LoadMoreFooter`、製品の状態バッジ）。lucide の `Loader2` / `RefreshCw` などに `animate-spin` を付けて回さない・回転用の lucide のアイコン（`Loader` / `Loader2` / `LoaderCircle` / `LoaderPinwheel`）を使わない（adherence の lint が検出する）。

| 項目 | 決定 | 理由 |
|---|---|---|
| 形 | 全周のトラック + **180 度対称の 2 本のアーク（90 度 × 2。12 時→3 時と 6 時→9 時）**。外形は大きさによらず直径 20/24 | 濃いアークの重心が回転角によらず中心に残る。欠けた円弧（`Loader2`）や 1 本のアーク（#395 の 270 度）は重心が中心から外れ、回転でその重心が中心のまわりを回るため「上下・左右に揺れる」と見えた（16px で 1.8px。トラックは薄く、揺れを打ち消さない。#1180） |
| 箱 | 回転しない固定の正方形（`span.pr-spinner`。`contain: strict`・`display: inline-block`・`flex: none`・`line-height: 0`・`vertical-align: middle`）の中で、内側の svg（`display: block`）だけが回る。`className`（色）は箱に付け、svg は `currentColor` で受ける | 回転した正方形の外接矩形（最大 1.41 倍）が周りの行の位置・高さ・スクロールの領域に入らない。文の中でもベースライン・行の高さに乗らない |
| 線の太さ | **実寸 2px**（14 / 16 / 20 / 24px で viewBox 上 3.429 / 3 / 2.4 / 2）。太くした分は円の半径を内側へ寄せる | 旧実装は viewBox 24 に線幅 2 固定で、16px では 1.33px、14px では 1.17px まで細り、等倍の画面でかすれていた。GitHub Primer・Fluent 2 の 16〜28px のスピナーも 2px |
| トラックの色 | `--color-spinner-track`: アークと同じ色（`currentColor`）をライト 30% / ダーク 35% で透かす。強制カラーモードは `GrayText` | アーク対トラックの境目 3:1 以上を保つ上限の濃さ（下の実測）。トラックを 3:1 の `--color-border-control` にすると、アーク（`--color-accent-fg`）との差がライト 1.58:1 / ダーク 2.43:1 になり、回っている部分が見分けにくくなる |
| 回転 | `transform` の等速（linear 1s）だけ | 合成スレッドで回るので、メインスレッドが詰まっても（回答の描画・SSE の解析中）止まらない。弧長の伸縮（`stroke-dasharray`）はメインスレッドで描き直すため詰まると止まり、加減速は 1 周ごとに遅くなる区間が「止まりかけ」に見える |
| `prefers-reduced-motion` | **回転を止めない**（#440）。`base.css` の一括無効化（`animation-duration: 0.01ms`）より詳細度の高い規則で 1s に戻す | その場で回るだけの小さな動きで、処理中を伝える本質的な表示（画面の移動や視差ではない）。#395 では回転を止めてアークの濃さを変えていたが、変化が小さく「固まった」と見えた（Windows のアニメーション効果オフ・リモートデスクトップ・VM で起きやすい）。macOS / iOS の標準の処理中表示も Reduce Motion で止まらない |
| 色 | 置かれた場所の文字色（`currentColor`）。`ProcessingIndicator` は `--color-accent-fg`、ボタンの `loading` は `--color-fg-muted` | 地に対してアーク 3:1 以上（下の実測） |

**実測（コントラスト比。アーク / 地、トラック / 地、アーク / トラック）**

| 置き場所 | ライト | ダーク |
|---|---|---|
| `ProcessingIndicator`（`surface`） | 4.92 / 1.52 / 3.24 | 7.34 / 2.03 / 3.62 |
| `TimedLoadingState`（`surface-sunken`） | 4.63 / 1.50 / 3.09 | 8.00 / 2.02 / 3.97 |
| 最も条件の悪い地（ライト `surface-hover`、ダーク `surface-overlay`） | 4.47 / 1.49 / 3.00 | 5.94 / 1.95 / 3.05 |
| `Button` の `loading`（`surface-disabled`、`fg-muted`） | 4.39 / 1.45 / 3.03 | 7.28 / 2.15 / 3.39 |

旧実装（トラック 25%）のトラック / 地はライト 1.39〜1.41:1、ダーク 1.59〜1.62:1。

**動くスピナーは同じ処理に 1 つだけ（UX 契約 messaging §3.7）。** 起点の `Button` が `loading` を出している間、同じ処理の `ProcessingIndicator` / `TimedLoadingState` は `activityIcon="none"`（ラベル・経過時間・時間がかかる案内だけ）にする。`ProcessingIndicator` がボタンの状態を自動で読み取る仕組みは持たない（同じ処理かどうかは画面にしか分からないため、呼び出し側が `activityIcon` で指定する）。同じ処理のスピナーを別の場所の行が回している間は `activityIcon="static"`（回さない実行中の印 `CirclePlay`。印の場所を空けないので文言の位置が動かない）にする。実行の詳細の概要の進行表示（`RunJobProgress`）は、開いた処理の経過が今の段を回している間、`RunDetailLayout` の調停で自動的に `static` になる（#3445）。

### タッチ端末の当たり判定（新設）— ★ 見た目は変えず 44px（#364）

- **タッチ端末（`pointer: coarse`）では、`ToggleChip` / `Switch` の当たり判定を 44px（`--control-height-touch`）以上にする。見た目の大きさは変えない。** マウス環境は変えない（WCAG 2.5.8 の 24px は満たしている。#338 のレビューで、マウス環境の 44px は見送り）。`Button` は `--button-height-*` が 44px になって実際に大きくなるが、チップとスイッチは密度を保つため擬似要素で当たり判定だけを広げる
- 仕組みは `pr-touch-target`（`structure/touch-target.css`）。`::before` が見た目の中心から縦横それぞれ 44px 以上に広がる当たり判定、`::after`（`z-index: 1`）が自分の見た目の範囲。**隣の部品の広げた当たり判定が自分の見た目を覆わない**（折り返したチップの行・間隔の狭いスイッチの並びでも、見た目の上のタップは必ずその部品に届く）
- 部品の間隔が、両側の広がりの合計（チップは約 19px、スイッチは 20px）より狭いときは、**重なった間の当たり判定は後ろ（下・右）の部品が取る**。どの部品にも見た目の上のタップは届くので誤タップにはならないが、前の部品の実効の当たり判定は 44px より小さくなる（例: `gap-2`（7px）で縦に並べたスイッチは、上が 34px・下が 41px）。どちらも 44px にするには `gap-6`（21px）以上を空ける
- スクロール領域の端（余白なし）に置くと、広げた当たり判定の分だけスクロールできる範囲が伸びることがある。カード・フォームの余白の中に置く
- 製品は何も書かない（`ToggleChip` / `Switch` を使えば付く）。同じことを製品で手書きしない

### 操作部品の高さと幅（新設）— ★ 同じ行は同じ高さ、選択欄は値の長さの幅（#613）

画面ごとに入力欄・選択欄・ボタンの高さと幅がそろっていませんでした。製品が `touchTarget` / `size="lg"` / `h-10` / `h-11` / `min-h-[44px]` を画面ごとに選び（3 製品で 75 か所。高さは 35 / 36 / 38.5 / 40 / 44px が混在）、同じ行でも部品ごとに高さが違いました。タッチ端末では Button だけが 44px になり、入力欄（36px）とずれていました。選択欄の幅には規則が無く、短い値（「DEFAULT」「90 日」）の選択欄が親の幅いっぱい（1,280px の画面で約 560px、1,920px で約 900px）に伸びていました。

**高さ（3 段 + タッチ端末）**

| 段 | 高さ | 使う場面 |
|---|---|---|
| `sm` | 32px（`--control-height-sm`） | 表の行・密なツールバーの中の操作、内容のコピー・ダウンロード、追加読込、一括選択、ページ送り、空の状態の「検索語をクリア」 |
| `md`（既定） | 36px（`--control-height-md`） | すべての入力欄・選択欄、一覧のツールバー（検索・絞り込み）、フォームの欄とその横の操作（取得・接続テスト）、ページヘッダーの操作、ダイアログ |
| `lg` | 40px（`--control-height-lg`） | 工程・フォームの末尾で次へ進む主操作の行（`FormActionBar`・保存・実行）、主な問い合わせの入力の行（チャットの入力欄と送信・検索テスト・オントロジーの質問）、確認語欄、ログインなど 1 つの作業だけの画面のフォーム |
| タッチ端末 | 44px（`--control-height-touch`） | `pointer: coarse` では 3 段とも 44px（入力欄・選択欄も）。画面幅ではなく入力方式で決める |

- **1 つの行の中では、入力欄・選択欄・ボタンを同じ段にする。** lg の Button の隣の入力欄は `size="lg"`、入力欄の横の操作は入力欄と同じ `md`。Button・`TextField`・`SearchField`・`SecretField`・`SelectField`・`SearchableSelectField` が同じ `size`（`sm` / `md` / `lg`）を受け取り、同じトークン（`--control-height-*`。`--button-height-*` / `--field-height` は別名）を参照する。
- **製品で `touchTarget` を使わない。** タッチ端末では全部品が 44px になるので、マウス環境で 44px にする理由が無い（以前の「入力欄に隣接する操作は `touchTarget`」は廃止。`TextField` の `touchTarget` は削除した）。`touchTarget` は `packages/ui` の画面の端の閉じる・メニューのボタン（Toast・Banner・AppShell の上端のバー）だけが使う。
- **製品で `h-*` / `min-h-*` を操作部品に書かない。** フォームの入力は共有の部品（`SelectField` / `TextField` など）で書く（#631。ネイティブの `<select>` は adherence の lint が検出する）。ネイティブの `<select>` / `<input>` を例外として残す画面（`<optgroup>` を使う選択など）も、`fieldControlClassName({ size, width })` で同じ見た目・高さにする。
- 例外（理由をコメントに書いて局所的に除外）: 説明文を含むカード型の選択肢（NL2SQL の回答エンジンの選択）。

読み取り専用メタデータの行内コピーだけは `CopyButton inline` の24px（`--control-height-inline`）を使う。タッチ端末は同じ44pxを保ち、フォーム・ツールバー・内容全体のコピーの3段は変更しない（#4246）。

**幅（値の種類で選ぶ 5 段。#613 / #1891）**

| 段 | 幅 | 入る値の種類 |
|---|---|---|
| `xs` | 8rem（112px） | 数値・短いコード（〜6 文字。「10」「DEFAULT」）・表示件数 |
| `sm` | 12rem（168px） | 日付・期間・短い選択（状態・種類・言語）・有効期限・リージョン |
| `md` | 20rem（280px） | 名前・ID・メール・一般の選択（ユーザー名・ロール名・表名・保存期間） |
| `lg` | 28rem（392px） | 長い名前・対象の選択（検索・回答プロファイル・ナレッジベース・業務 Agent・モデル）・一覧の検索欄 |
| `full` | 親の幅（フォームでは `FormGrid` の 60rem まで） | URL・OCID・パス・文章・SQL・プロンプト・`TextareaField` |

- **欄には値の種類の `width` を渡す。フォームの grid のセルでも渡す**（段の幅が上限。#1891。`FormGrid` の 2 列は各セルが `lg` の 28rem 以上のときだけなので、どの段の欄もセルで切られない（#1891 段 5）。製品の画面固有の grid の狭い列では列の幅が上限。以前の「grid のセルには渡さない」は廃止。名前の欄が 2 列の grid のセル（1920px で約 770px）まで伸びた）。長い値（`full`）はセルを 2 列にまたがせる（`col-span-full`）。フォームの本文は `FormGrid`（最大 60rem）に置く。**grid の外に単独で置く選択欄・短い値の入力欄も必ず `width` を渡す**（カードの先頭の対象の選択、ツールバーの絞り込み、表示件数、操作の横の選択）。
- 3 製品の検索付きの対象選択は、検索フォームの左端、またはチャットのツールバーの割当幅に合わせる。ボタンと候補一覧の上限は 40rem。質問欄は行全体を使う（#5893）。
- 一覧の検索欄は `ListToolbar` が `lg` で固定する（`SearchField` に `width` を渡さない）。
- 最も長い選択肢（入る値）が収まる段を選ぶ。ラベルの長さで段を広げなくてよい。
- **placeholder は欄の幅に収める**（#1891）。収まらないときは短い例（「例: 経理の規程」）にし、説明は欄の下の補足（`helper`）に移す。`TextField`・`SearchField`・`TextareaField` は収まらない placeholder に `data-placeholder-clipped` と `title`（全文）を付け、e2e の共通の検査（`findClippedPlaceholders`）が検出する。`SelectField` の未選択の表示（`data-field-placeholder`）も同じ検査が見る。
- **ラベルと必須の印は、段の幅で折り返さず 1 行に出す**（#1746）。段の幅は入力欄・選択欄そのもの（`TextField` の入力欄、`SelectField` / `SearchableSelectField` のボタン、`SecretField` の入力欄）に付き、欄の外枠（ラベル・補足・エラーを含む）は sm 以上で「段の幅」と「ラベルの 1 行の幅」の広いほうになる（`sm:w-fit`）。補足・エラーは外枠を広げず、外枠の幅で折り返す（`contain: inline-size`）。例: NL2SQL の「取得件数上限」（`xs` 8rem）は、入力欄は 8rem のまま、ラベルと「必須」は 1 行。
- **補足（`helper`）・エラーの文は、欄の幅ではなく欄を置いた枠（grid のセル・`FormGrid` の段・カード）の幅で折り返す**（#2063。以前は `min(20rem, 親の幅)` で、#1891 段 5）。補足・エラー（`TextareaField` は文字数、`SecretField` は取り出しの失敗も）のある段の欄は、外枠が sm 以上で `width: auto`（`FIELD_BOX_TEXT_WIDTH_CLASS`）になり、置いた枠の幅いっぱいに広がる。文はその幅で折り返し、1 行はフォームの最大幅（`--form-max-width` 60rem）まで。grid のセルではセルの幅なので、長い補足も隣の欄にははみ出さない。**`FormGrid` の 2 列で行に 1 つしか無い欄（奇数番目の最後の項目・唯一の項目。`col-span-full` の後はその後から数える。`col-span-full` の項目も）は行の全体にまたがり、補足は 60rem で止めず置き場所（カード）の行の幅で折り返す**（#5817。同じカードの切り替えの行の説明と同じ幅。入力欄の幅は段のまま（`full` の欄の入力欄は 60rem のまま）。同じ行に 2 つ並ぶ欄は 2 列・セルの幅のまま。規則は `styles/structure/form-grid.css`）。横に並べる行（flex。`FieldActionRow` など）の中では外枠は中身の幅で、最小の幅は `min(var(--field-width-md), 100%)`（`FIELD_BOX_TEXT_MIN_WIDTH_CLASS`）。入力欄の幅は段のまま。補足・エラーの無い欄は外枠を広げない（ツールバーの `xs` / `sm` の欄の並びは変わらない）。文は `aria-describedby` で欄に結んだまま。e2e は共通の `findNarrowFieldTexts` で確かめる（block・grid のセルの欄は置き場所の幅、横に並べる行の欄は `min(20rem, 置き場所の幅)` より狭く折り返す文を返す）。
- 外枠も入力欄も親より広くはならない（`sm:max-w-full`）。親に入らないときだけラベルが折り返す。sm（640px）未満はどの段も全幅で、ラベルは画面の幅に入らないときだけ折り返す（横あふれを作らない）。
- **製品で `w-*` / `max-w-*` を欄に書かない。** adherence の lint が検出する。

**複数行の入力と操作の行**

- 入力欄と、その値への操作（送信・実行・取得）を 1 行に置くときは `FieldActionRow` を使う。操作は**入力欄の下端にそろえる**（チャットの入力欄の型。ラベルが上にある 1 行の入力欄でも同じ）。375px では操作を入力欄の下に全幅で置く。欄の補足・エラーは `footer` に出す（欄の中に出すと、下端でそろえた操作が文の下端に合ってしまう）。
- 複数行の入力欄の高さは `rows` で決める。最小の高さは 1 行の入力欄と同じ段（`--control-height-md`）で、横の操作より低くならない。

**根拠（業界の指針）**

| 指針 | 取り入れたこと |
|---|---|
| [Carbon Form](https://carbondesignsystem.com/components/form/usage/)（入力欄・選択欄・ボタンが 32 / 40 / 48px の 3 段。同じ行は同じ段） | 部品をまたいで同じ段を使い、行の中では段をそろえる。既定は中の段 |
| [Material 3 Density / Accessibility](https://m3.material.io/foundations/designing/structure)（密度は 4dp 刻みで下げる、タッチの当たり判定は 48dp） | 段を 4px 刻み（32 / 36 / 40）にし、タッチ端末では当たり判定を広げる |
| [Apple HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（操作の最小 44 × 44pt）・[WCAG 2.2 SC 2.5.5 / 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html) | タッチ端末では入力欄も含めて 44px。マウス環境は 2.5.8 の 24px を満たす密度のまま |
| [GOV.UK Design System Text input](https://design-system.service.gov.uk/components/text-input/)（「欄の幅は入る値の長さに合わせる」、固定幅は狭い画面では画面の幅に縮む）・Baymard Institute の入力欄の幅の研究 | 値の長さで選ぶ幅の段。狭い画面では全幅 |
| [Atlassian Textfield](https://atlassian.design/components/textfield/)（`width` で欄の最大幅を決める） | 幅を部品の prop にし、製品で幅のクラスを書かない |
| GOV.UK の文字数の幅（2 / 3 / 4 / 5 / 10 / 20 / 30 文字）と 2/3 の列・ONS・Baymard の欄の幅の研究（固定長は文字数ぴったり、可変長は種類ごとの既定の幅。長すぎ・短すぎは誤解のもと） | 値の種類で段を選ぶ。フォームの本文は 60rem で止める（#1891） |
| 検索欄の幅（University of Virginia: 約 27 文字以上、Visma / Spiris のツールバー: 200〜510px） | 一覧の検索欄は `lg`（28rem）で固定し、行を埋めない（#1891） |

### ファイルのドロップ領域（新設）— ★ 1 つの実装。文は切らず、入らない幅では下へ回す（#6296）

ファイルの選択とドラッグ＆ドロップの欄（アイコン・主な文・右の形式 / 操作の表示を 1 行に並べたコンパクトな欄）は、主な文を `truncate`、右の表示を `max-w-24 truncate`（sm 以上 `max-w-56`）で、入力欄と同じ固定の高さの 1 行に収めていました。375px では主な文（「秘密鍵ファイルを差し替える」「ドラッグ＆ドロップまたは選択」）も右の表示（「クリックして差し替え」）も「…」で切れ、どのファイルを・どう操作するかが読めませんでした（3 製品の OCI 認証の秘密鍵・データベースの Wallet ZIP、NL2SQL の SQL ファイルなど）。同じ部品が `packages/system-settings` と NL2SQL に 1 つずつあり、同じ切れ方をしていました。

| 決めたこと | 理由 |
|---|---|
| ファイルの選択欄は共有の `FileDropzone`（`@production-ready/system-settings`）1 つ。中身を読み込むファイルは大きい枠、鍵・証明書は 1 行の枠（[D-7500](../../../docs/decisions/D-7500-one-upload-field.md)。下の行の「1 行」は鍵・証明書の枠の規則）。製品の画面の欄も同じ部品で出し、製品に別の実装を置かない（NL2SQL の `components/ui/file-dropzone.tsx` と `lib/file-dropzone.ts` は削除） | 2 つの実装は片方だけ直すとずれる。ファイルの判定（accept の規則・複数選択・重複の除去）も同じ package から出す |
| **中の文（主な文と、形式・操作の表示）は切らない。** `truncate`・`line-clamp-*`・固定の最大幅を付けない | 主な文は「何をすればよいか」、右の表示は「受け付ける形式」「押すとどうなるか」で、どちらも欠けると操作を決められない。`title` の全文はタッチ端末では出ない |
| 1 行に入る幅では今までどおり 1 行で、高さは入力欄と同じ md（36px。タッチ端末 44px） | 同じ行・同じフォームの入力欄と高さをそろえる（#613）。desktop の見た目は変えない |
| 1 行に入らない幅では、形式・操作の表示を主な文の下へ回す（`flex-wrap`。主な文の基準の幅は文の長さ）。それでも入らない文（長いファイル名など）は枠の中で折り返す（`.pr-message-text`。文節で折り返し、長い語はその中で折り返す）。高さは中身に合わせて伸ばす（最小が md。固定しない） | 主な文を 2 行に割るより先に表示を下へ回すほうが、文がまとまって読める。高さを固定すると、折り返した文が枠の外へ出る |
| 並びを切り替えるのは画面の幅（`sm:`）ではなく、置いた場所の幅と文の長さ | desktop でも狭い列（2 列の grid のセル・サイドパネル）に置く。文の長さは画面・言語・選んだファイルの名前で変わるので、決まった幅では切り替えられない |
| 文の要素には目印（`data-file-dropzone`・`data-file-dropzone-text`）を付け、e2e の共通の検査（`findClippedFileDropzoneTexts`・`measureFileDropzones`。`platform/packages/ui/e2e/layout-checks.ts`）で確かめる。3 製品の e2e はテストの終わりの画面で自動で確かめる（`file-dropzone-text-fixture.ts`。desktop と 375px） | 画面ごとに test を書かなくても、ドロップ領域のあるどの画面でも切れを見つける |

- クリアの操作（`onClear`）は、1 行の枠では右（sm 未満は下に全幅）、大きい枠では選択中だけラベルの行の右に出す。

### `Tooltip`（新規）— ★ アイコンだけのボタンの説明（#372）

アイコンだけのボタン（`iconOnly`）は、名前が `aria-label` にしかなく、目で確かめる手段が HTML の `title` 属性だけでした。`title` はマウスで長く止めないと出ず、キーボードのフォーカスでもタッチでも出ません。**WAI-ARIA APG の Tooltip パターン**に従う共有の `Tooltip` を入れ、`Button` の `iconOnly` から使います。

> **`iconOnly` の `Button` は既定で、`aria-label` と同じ文言の Tooltip を出す（opt-out）。** 出したくないときだけ `tooltip={false}`。

- **既定にした理由**: アイコンだけのボタンは、文字のボタンと違って名前が画面に無い。見える名前を持たせるのは部品の責任で、製品の書き忘れに任せない（opt-in だと 3 製品の全箇所に書き足す必要があり、書かれない所から欠ける）。文言は必須の `aria-label` を使うので、製品の追加の作業は無い。
- **二重に読み上げない**: 文言が `aria-label` と同じなら `aria-describedby` で結び付けず、吹き出しは `aria-hidden`。文言が違う（ショートカットキーを添える等。`tooltip="前のページ（PageUp）"`）ときだけ説明として結び付ける。説明にする吹き出しは閉じている間も `hidden` で置いておき、フォーカスした時点で説明が読まれるようにする。
- **`title` 属性は使わない**: Tooltip を出す `Button` は `title` を無視する（ブラウザの吹き出しと二重になる）。`iconOnly` でない、実質アイコンだけの `Button` にも `tooltip="…"` で出せる（見た目を変えずに `title` を置き換える）。

| 振る舞い | 決めたこと | 理由 |
|---|---|---|
| 出すきっかけ | ホバー（**400ms 待つ**）とキーボードのフォーカス（**すぐ**）。マウスで押したときのフォーカス（`:focus-visible` でない）では出さない | ポインタが通り過ぎただけで出さない。キーボードの利用者を待たせない |
| 続けて出す | ホバーで開いた Tooltip が閉じてから 300ms 以内に隣のボタンへ移ったら、待たずに出す | ツールバーをなぞるときに毎回待たせない |
| 消えない | トリガーから吹き出しへポインタを移しても消えない（離れてから 100ms の猶予）。フォーカス中はポインタが離れても消えない | WCAG 1.4.13 hoverable / persistent |
| 1 つだけ | 画面に出す吹き出しは 1 つだけ。別の Tooltip が開いたら、先に開いていたものを閉じる（ポインタを置いたままのボタンの吹き出しは、キーボードで別のボタンへ移ったら閉じる） | ホバーの吹き出しとフォーカスの吹き出しを重ねて出さない（#655） |
| 閉じる | Escape で閉じる（フォーカスもポインタも動かさない）。**開いている間の Escape は吹き出しだけを閉じ、囲むモーダル・メニューに伝えない**。ボタンを押したら閉じ、ポインタが離れるまで出さない | WCAG 1.4.13 dismissible。1 回目の Escape で文脈ごと閉じない（SelectField と同じ）。押した結果を隠さない |
| 位置 | 既定は上、トリガーの中央。入らなければ下に反転し、左右は画面の内側（8px）にずらす（`data-tooltip-placement`） | `computeFloatingMenuLayout`（#363）と同じ考え方 |
| 描く先 | body へ Portal（モーダルの中ならモーダルの中）。z-index は `--z-popover`、z-index を持つ層（固定ヘッダー・モーダル）の中ではその層より 1 段上 | 親の `overflow`（ツールバーの横スクロール等）に切られない。固定ヘッダーの下に隠れない |
| ポインタ | ホバーで開いたときだけ吹き出しがポインタを受ける。フォーカスで開いたときは下の要素を押せる | 1.4.13 の hoverable はポインタで開いたときの要件。キーボードで開いた吹き出しがマウスの操作を塞がない |
| タッチ端末 | `pointer: coarse` とタッチのポインタでは出さない（説明の結び付けは残す） | 指で吹き出しが隠れ、長押しの操作と競合する。読み上げの説明は変わらない |
| 見た目 | 常に暗い吹き出し（`data-surface="inverted"`・`--color-surface-overlay`・`--color-border`・`--shadow-popover`）、12px / 500、最大幅 16rem で折り返す。矢印は付けない | サイドバーの折りたたみ時のラベルと同じ見た目。トークンだけで作る |
| 動き | `overlay-in`（150ms の fade）だけ。`prefers-reduced-motion` では `base.css` が止める | 動きで意味を伝えない |

- 中身は短い文だけ。リンク・ボタンなど操作できる要素を入れない（APG: tooltip はフォーカスを受けない）。
- `disabled` のボタンはフォーカスを受けないので、キーボードでは出ない。使えない理由は画面の文言で示す。
- アイコン以外の要素（文字のボタン等）に説明を足すときは `<Tooltip content="…"><button …/></Tooltip>` で直接使える。トリガーはフォーカスできる要素 1 つにする（切り詰めた文字の `span` の全文表示には使わない）。
- 操作・欄の**補足の説明**（文で読むもの）は `Tooltip` ではなく次の `InfoTip` を使う。

### `InfoTip`（新規）— ★ 補足の説明は常設せず、ラベルの横の info アイコンから出す（#901）

チャット・検索の操作の行（「回答するモデル」など）が、操作の補足の説明を常に表示していて、画面を占めて読みにくくなっていました。補足の説明を出す共通の部品が無く、各画面が説明文を常設していたためです。ラベル（または操作）の横に info アイコンを置き、説明は必要なときだけ吹き出しで出します。

**業界の指針**（決めた振る舞いの根拠）

| 出典 | 指針 |
|---|---|
| Carbon（Tooltip / Toggletip） | 補足の短い説明は hover / focus で出す Tooltip、押して開閉する（Enter / Space・Esc・外側を押すと閉じる）のが Toggletip。**作業に欠かせない情報・入力に必要な条件は隠さない** |
| Inclusive Components「Tooltips & Toggletips」 | 説明だけを持つ info アイコンのボタン（Toggletip）。hover だけではタッチ端末で読めない（押している間しか出ない）。Esc と外側のクリックで閉じる |
| CMS Design System の Tooltip | info アイコンのトリガーで、hover・focus・click のどれでも開き、Esc で閉じる。「作業に必要な情報を吹き出しの操作の裏に隠さない」 |
| GOV.UK の hint / Material の helper text | 入力に必要な説明（形式・条件）は欄の近くに常設する。吹き出しに入れない |
| WCAG 1.4.13 / 2.1.1 / 2.5.8 | 出した内容は Esc で消せ、ポインタを移しても消えず、自分で閉じるまで残る。キーボードだけで開ける。当たり判定は 24px 以上 |
| Apple HIG | タッチ端末にホバーは無い。hover だけに頼った情報はタップで出せるようにする |

**常設の hint と `InfoTip` の使い分け**

| 置き場所 | 書く内容 | 例 |
|---|---|---|
| 常設（`TextField` の `helper`・欄の下の hint・`FieldError`・`FormStatus`・`Banner`） | 作業に欠かせない情報: 入力の形式・必須の条件・押せない理由・エラー・結果・保存したときの影響（索引を作り直さない等） | 「1〜100000 の整数」「回答前の確認を始めるには質問を入力してください。」 |
| `InfoTip` | 操作・選択肢がどう振る舞うかの**補足の説明**（知らなくても操作でき、知りたい人だけが読むもの）。とくに、密な操作の行（チップ・選択欄・スイッチの行）のラベルの横 | 回答するモデルの既定の振る舞い、購読方式の違い |

- 設定画面のフォームのスイッチ・欄の説明（ラベルの下の helper）は常設のまま（フォームの hint は欄と一緒に読む）。`InfoTip` に移すのは、操作の行のラベルの横に常設していた補足の説明。
- 説明は 1〜3 文。リンク・ボタンなど操作できる要素は入れない（要るときはダイアログや詳細の画面に置く）。

| 振る舞い | 決めたこと | 理由 |
|---|---|---|
| アイコン | `lucide-react` の **`Info`（ⓘ）、16px**、`--color-fg-muted`（ホバー・開いている間は `--color-fg`） | 中身は「この操作の補足の情報」で、使い方の手引き・ヘルプの文書（`CircleHelp` の ? が示すもの）ではない。Carbon の Toggletip も information のアイコン。3 製品で 1 種類にそろえる |
| ボタン | `<button type="button">`、見た目 24px の円（WCAG 2.5.8）。タッチ端末（`pointer: coarse`）では見た目を変えず当たり判定だけ 44px（`pr-touch-target`、§4「タッチ端末の当たり判定」）。フォーカスは共通の `:focus-visible` の outline（offset 0 で円に沿わせ、隣のラベルに重ねない） | キーボードで届き、押せる。行の高さを変えない |
| 読み上げ | 名前は `label`（「回答するモデルの説明」など、何の説明か分かる名前）。説明の文は吹き出しを `aria-describedby` で結び付け、**閉じている間も `hidden` で置いておく**（開閉の状態は読み上げない）。`contentId` を渡すと、説明の対象の欄（`SelectField` の `describedBy`）からも同じ説明を結び付けられる | フォーカスした時点で説明が読まれる。開閉のたびに読み上げを足さない |
| ホバー | ポインタを乗せて **150ms** で出す（Tooltip の 400ms より短い。アイコンは説明を出すためだけにある）。ポインタが離れたら 100ms の猶予の後に閉じ、その間に吹き出しへ移れば消えない | 通り過ぎただけでは出さない。WCAG 1.4.13 hoverable |
| フォーカス | キーボードのフォーカス（`:focus-visible`）ですぐ出し、フォーカスが外れたら閉じる。マウスで押したときのフォーカスでは出さない | 2.1.1。Tab でたどる利用者も読める |
| 押す | クリック・タップ・Enter / Space で**開いたまま固定**する（ポインタが離れても閉じない）。もう一度押す・Escape・外側を押す・フォーカスを外すで閉じる。吹き出しの中を押しても閉じない（文を選べる） | タッチ端末にはホバーが無い（タップだけで開く）。Carbon の Toggletip と同じ閉じ方 |
| タッチ端末 | ホバー・フォーカスでは出さず、タップで開閉する | 指で吹き出しが隠れ、フォーカスとタップが同時に起きる |
| Escape | 吹き出しだけを閉じ、囲むモーダル・メニューに伝えない。フォーカスは動かさない | `Tooltip` と同じ（1.4.13 dismissible） |
| 1 つだけ | `Tooltip` と合わせて、画面に出す吹き出しは 1 つだけ（#655） | 吹き出しを重ねない |
| 見た目 | `Tooltip` と同じ暗い吹き出し（`data-surface="inverted"`・`--color-surface-overlay`・`--shadow-popover`）、12px / **400**・`leading-relaxed`、最大幅 **20rem**（狭い画面は画面幅 − 1rem）。位置・反転・Portal・重なり順も `Tooltip` と同じ | 文で読む説明なので、名前の吹き出し（500・16rem）より広く、行間を空ける |

```tsx
<span className="inline-flex items-center gap-0.5">
  <span className="text-xs font-medium text-fg-muted">{t("chat.compare.label")}</span>
  <InfoTip label={t("chat.compare.infoLabel")} content={t("chat.compare.default")} />
</span>
```

- E2E は、閉じている間を `toBeHidden()`、説明を `toHaveAccessibleDescription(...)`、開いた吹き出しを `contentTestId` で確かめる。タッチ端末の project ではホバーの代わりに `tap()` する。info アイコンの名前は「<ラベル>の説明」なので、同じ行のボタンを `getByRole("button", { name: "<ラベル>" })` で引くときは `exact: true` を付ける（部分一致で 2 つに当たる）。

### フォーカスの表示（新設）— ★ outline に一本化（#355）

- 確認カードの非操作の質問見出しは、読み上げのためのプログラムによるフォーカスを受け取るが外枠を表示しない。選択肢・入力・ボタンは通常のキーボードフォーカス表示を維持する。（#3118）

- **フォーカスの表示は outline 1 つ。** 既定はグローバルの `:focus-visible`（`tokens/base.css`、2px の `--color-focus-ring`、`outline-offset: 2px`）が出す。部品・製品はフォーカスのために何も書かないのが基本。
- グローバルの `:focus-visible` は **`@layer base`** に置く。レイヤーの外に置くと Tailwind のユーティリティ（utilities レイヤー）に常に勝ち、部品の `focus-visible:-outline-offset-2` 等の調整が効かず、`focus-visible:outline-none` + `ring` を書いた箇所で outline と ring が二重に表示されていた。
- 形を変えるときは outline のユーティリティだけを使う: 内側に描く（スクロール領域の端で切れる行・タブ）は `focus-visible:-outline-offset-2`、詰めた部品は `focus-visible:outline-offset-1` など。
- **ring（box-shadow）をフォーカスの表示に使わない。`focus:` / `focus-visible:` で outline を消さない。** adherence の lint が `focus:ring-*` / `focus-visible:ring-*` / `focus-within:ring-*` / `peer-focus-visible:ring-*` / `focus(-visible):outline-none` を検出する（フォーカス以外の ring、例えば選択中の強調の `ring-2` は対象外）。
- **テキスト入力（input / textarea / select）** は例外で、枠線の色 + 内側 1px の影（`tokens/base.css`、レイヤーの外で常に優先）。label や隣の要素に outline が重ならないようにするため。入力欄に ring を足さない（影で上書きされて効かない）。
- **中の要素が見えない複合部品**（`sr-only` のファイル入力を包むドロップゾーン、枠の中に枠なしの入力欄を置く検索欄・コンボボックス）は、外枠に `focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus-ring`（`sr-only` の入力の隣の要素は `peer-focus-visible:outline-*`）を付ける。中の要素（チェックボックス・ラジオ）が見える場合は、外枠に付けない（中の要素の outline と二重になる）。
- `prefers-contrast: more` では 3px（`tokens/a11y.css`）、強制カラーモードでは `CanvasText` の輪郭。
- **条件なしの `outline-none` も書かない**（#4571）。Tailwind v4 の `outline-none` は utilities の層でグローバルの `:focus-visible` に勝ち、`--tw-outline-style: none` も設定するので、`focus-visible:outline-2` を足しても outline が出ない。`SelectField` / `SearchableSelectField` のボタンはこれで枠線の色が 1px 変わるだけになっていた。outline の形は `focus-visible:outline-*` で調整し、消さない（例外はフォーカスを受けても表示しない入れ物: ドロワー・シート・分割ペインの面・`AppShell` の `main#pr-main`。#6145）。

### `ExecutionConfirmationField`（新規）— ★ 確認語欄は 1 つの実装（#379）

破壊的な操作の実行確認語（type-to-confirm）の入力欄を `packages/ui` に置きました。NL2SQL の製品のコードと system-settings のコピーの 2 つに分かれていた実装を一本化し、Agent のスナップショットの置換の確認語も置き換えました。見た目と振る舞いは NL2SQL の実装が基準です（[decisions-layout.md](./decisions-layout.md)「カード内の操作行」の「確認語欄（実行確認語）の色」）。

- 一致の判定（`confirmed`）・確認語（`expectedLabel`）・説明（`helper`）・操作（`actions`）は製品が渡す。文言は `labels` で差し替え、未指定は既定（実行確認語 / 必須 / 入力条件: {phrase} / 未入力 / 不一致 / 確認済み）
- 固定の確認語は `ADMIN_EXECUTE` だけ。操作・製品ごとの語を作らない。対象が 1 つの操作は対象の名前（[D-7448](../../../docs/decisions/D-7448-one-confirmation-word.md)）
- 製品で確認語の入力欄を手書きしない。props と実装の参照は `components-reference.md`「ExecutionConfirmationField」

### `Disclosure`（新規）/ `DisclosureChevron`（変更）— ★ 開閉できる領域は 1 つの実装（#397）

開閉できる領域（「処理の詳細(診断)」・技術詳細・SQL・根拠の一覧など）を、製品が `<details>` / `<summary>` と CSS（`list-none` / `[&::-webkit-details-marker]:hidden`）と Chevron の組み合わせで手書きしていました。RAG の多くは `summary` に `display: flex` を当てたためブラウザの三角が消え、代わりの Chevron も無く、**押せる見出しなのか静的な枠なのか、いま開いているのか**が見分けられませんでした。Chevron の形・位置・向きも 3 種類（右端の `ChevronDown` を 180° 回す / 先頭の `ChevronRight` を 90° 回す / 右端の `DisclosureChevron`）に分かれていました。`<details>` を包む共有の `Disclosure` を入れ、製品の手書きを置き換えます。

```jsx
import { Wrench } from "lucide-react";

// 枠付きの面（既定）。見出しの行全体が押せ、右端の Chevron が開閉の状態を示す。
<Disclosure summary="処理の詳細(診断)" icon={Wrench} open={open} onOpenChange={setOpen}>…</Disclosure>
// 件数・状態バッジは meta（Chevron の左）。補足は description（見出しの下）
<Disclosure summary="見出し" meta={<span className="tnum text-xs text-fg-muted">12</span>} surface="sunken">…</Disclosure>
// 枠なし（回答の根拠・表のセルの中）。Chevron は見出しの直後
<Disclosure variant="plain" size="sm" summary="分析">…</Disclosure>
// 状態色の区画（警告の一覧・危険な操作）
<Disclosure tone="danger" summary="構成を解除" description="…">…</Disclosure>
```

| 決めたこと | 理由 |
|---|---|
| **ネイティブの `<details>` / `<summary>` を包む**（button + region を自作しない） | Enter / Space・読み上げの「展開 / 折りたたみ」の状態・ページ内検索での自動展開（Chromium の hidden until found）をブラウザが持つ。APG の Disclosure パターンと同じ状態が伝わり、`aria-expanded` / `aria-controls` を書き忘れる余地がない |
| **開閉の状態は必ず `DisclosureChevron`**。折りたたみ = **右向き**、展開 = **下向き**（90° 回転、200ms ease-out、`prefers-reduced-motion` で止める） | 共有 `Sidebar` のセクション・ブラウザ標準の ▸ / ▾ と同じ向き。旧 `DisclosureChevron` は折りたたみが左向きで、Sidebar（右向き）と逆だった。回転の向きの変化で「その場で下に開く」ことを示す |
| Chevron の向きは部品の状態（React）から決める（`group-open` の CSS に頼らない） | `group-open` は祖先のどの `<details>` にも反応するため、外側が開いているだけで内側の閉じた Chevron が下向きになっていた（NL2SQL のオントロジー構築の工程表の中の工程など） |
| クリック・Enter / Space は部品が状態を切り替える（ブラウザの切り替えを止める）。受控（`open` + `onOpenChange`）/ 非受控（`defaultOpen`）のどちらも使える。ページ内検索でブラウザが開いたときは `toggle` で状態に戻す | React の状態を正本にし、受控の `open` と DOM の `open` をずらさない（ブラウザに切り替えさせると、親が `onToggle` で状態を戻さない限り DOM だけが開閉する） |
| **見出しの行全体が押せる**。`card` は高さ `--button-height-lg`（40px。タッチ端末は 44px）、左右 `--space-3`、hover で `--color-surface-hover`（状態色の面では文字色を 5% 重ねる） | 押せることを hover でも示す。当たり判定は Button と同じトークン |
| フォーカスは outline（`card` は枠の内側 `-outline-offset-2`）。ring を使わない | §4「フォーカスの表示」。枠線と輪郭を重ねない |
| `card` は開くと見出しと内容の間に区切り線（`border-t`）。内容の余白は `p-3`（`contentClassName` で上書き） | どこまでがこの領域の内容かを示す |
| **内容の子どうしの間は既定で 0.75rem（`space-y-3`。14px ルートで 10.5px）**。`contentClassName` の `space-y-N` が tailwind-merge で置き換える（ラベルと値の 2 行は `space-y-1`）。内容を `grid` / `flex` にして `gap-N` で空けるときは `space-y-0` も渡す（#6265） | 間隔を呼び出し側に任せていたため、渡し忘れた所で並べたブロック（操作の行と入れ子の `Disclosure` など）が間隔 0 で接していた。Tailwind v4 の `space-y` は詳細度 0（`:where()`）の margin なので、子の `mt-*` などはそのまま効く。`gap` と margin は足し合わさるので、gap を使う所は既定を外す |
| 見出しに操作できる要素（ボタン・リンク）を置かない。`meta` は件数・バッジだけ | `<summary>` の中の操作は押し間違いと読み上げの混乱を招く（HTML の仕様でも対話的な内容は置けない） |

- **`summary` は開閉で文言を変えない。** 見出しは開閉にかかわらず同じ固定の名詞（「文書構造グラフ」）にし、「〜を表示」/「〜を隠す」と切り替えません。開閉の状態は `DisclosureChevron` が示し、読み上げも `<details>` の展開 / 折りたたみが伝えます。現在値・補足は `description`、件数・状態のバッジは `meta` に置きます。adherence の lint が `Disclosure` の `summary={… ? … : …}` を検出します（#5480）。
- **フォームの区画・図などの開閉に `plain` を使わない。** 入力欄や図を畳む区画は既定の `card` にし、カードの中では `surface="sunken"` にします。`variant="plain" size="sm"` は回答の根拠・表のセル・結果の中の「詳細」など、文の流れの中の小さな補足だけに使います。区切り線（`border-t`）を手書きして plain の見出しを区画に見せません（#5480）。
- **表・一覧を状態色（`tone`）の面に置かない。** 状態色の区画は警告の文の一覧・危険な操作（「構成を解除」など）だけに使います。失敗を含む表・一覧は中立の面（カードの中は `surface="sunken"`）に置き、失敗は行の状態の表示と理由・既定で開くこと（`key` と `defaultOpen`）・再試行の領域で示します（#5480）。
- 閉じたまま見せたい現在値（「未設定」・選んだ分類）は `description` に置きます（#5480）。見出しの下に別の行を足す `summaryFooter` は #7341 で削除しました。
- **製品で `<details>` を手書きしない。** adherence の lint が JSX の `<details>` を検出します（#397）。`Disclosure` で表せない所（見出しを表の列にそろえる「展開できる表の行」、工程名と状態を 1 行に並べる工程表の行）だけ、理由を添えて局所的に除外し、状態は `DisclosureChevron` で示します。
- **button + region の開閉**（見出しの外に置くボタン・一覧の行の開閉・「全文表示」など）は `Disclosure` を使わず、`Button`（または `button`）に `aria-expanded`（と `aria-controls`）を付け、**`DisclosureChevron expanded={open}` を必ず置きます**。「＋ / −」の文字や、向きの変わらない `icon={ChevronDown}` で開閉を示さない。
- メニューを開くボタン（「その他の操作」）の Chevron も同じ `DisclosureChevron` です（閉 = 右向き / 開 = 下向き）。

### `StatusBadge`（変更）

- **アイコンを必須化**（`icon` 既定 `true`）。success / danger の輝度がほぼ同じで色覚型によって見分けられないため、**形で冗長に符号化**します。強制カラーモードでも意味が残ります
- `pending` バリアントは **非推奨**（旧実装で `warning` と**完全に同値**でした）。互換のため `VARIANTS.pending = VARIANTS.warning` を残していますが、呼び出し側は `warning` に置換してください

### 必須の表示（変更・#531）— ★ 必須の欄だけに「必須」。必須は「情報」であり「状態」ではない

必須の欄の見せ方を、3 製品と system-settings のすべてのフォームで次の 1 通りにします。`TextField` / `SelectField` / `SecretField` は `required` だけで出し（`requiredLabel` の既定が「必須」）、それ以外の入力は `FieldLabel` / `FieldLegend` / `Fieldset` で出します（components-reference「必須の表示」）。

```jsx
<TextField id="user" label="ユーザー名" required />
// textarea・ファイル選択・独自の入力
<FieldLabel htmlFor="sql" label="SQL" required />
<textarea id="sql" aria-required="true" />
// チェックボックスの群・複数選択（ラジオは role="radiogroup"）
<Fieldset legend="ロール" required error={rolesError}>…</Fieldset>
// 条件付きの必須だけ文言を上書きする
<TextField id="region" label="リージョン" required requiredLabel="OCI 運用時必須" />
```

| 決めたこと | 理由 |
|---|---|
| **必須の欄だけ**、ラベルの後ろに中立色のテキストタグ「必須」を付ける | 必須だけに印があれば、印の無い欄が任意だと分かります。ラベルの直後に置くのは、欄を読む順（ラベル → 必須 → 入力）で見落とさないためです |
| **記号 `*` ではなくテキスト「必須」** | `*` は意味を伝える凡例文（「* は必須入力項目です」）が要ります。しかし利用者は凡例を読みません。小さな記号は弱視の利用者に見落とされ、色（赤）に頼ると色覚の違いで伝わりません（NN/g「Required Fields」、WCAG 1.4.1）。GOV.UK Design System はアスタリスクを使わず、デジタル庁デザインシステムも入力欄のラベルにテキストの「※必須」を付けます。日本語の業務 UI では「必須」の文字が期待されます |
| **任意の欄には何も付けない。placeholder・ラベルに「(任意)」を書かない** | 印を 2 種類にすると、どちらが基準か迷わせます。placeholder は入力を始めると消え、コントラストも低く、ラベルの代わりになりません（WCAG 3.3.2 Labels or Instructions）。lint が placeholder の「任意」と「(任意)」「（任意）」を検出します |
| **状態色（warning / danger）を使わない。** 文字 `--color-fg-muted`、輪郭 `--color-border-strong`（装飾）、地は塗らない | 状態色は**利用者の対応が要る状態**の信号です。必須は操作前から決まっている項目の属性なので、状態色で出すと、フォームを開いた瞬間に注意表示が並んでしまいます。そうなると、本物の警告やエラーが埋もれます。未入力で送信したときの `FieldError`（danger）だけが状態色を使います |
| 文字コントラスト 4.5:1 以上 | 実測: light は surface 上 4.83:1、sunken 上 4.55:1。dark は surface 上 8.72:1、overlay 上 7.06:1。淡い灰色の必須表示は弱視の利用者が見落とします（NN/g） |
| 形は pill（`--radius-pill`）、`ring-inset` の輪郭で行の高さを変えない | バッジの角丸トークンに合わせます。アイコンは付けません。`StatusBadge`（状態 = アイコン必須）と区別するためです |
| **支援技術には `aria-required="true"`（またはネイティブの `required`）で伝え、タグは二重に読み上げない** | 入力の名前・役割・状態をプログラムで伝えます（WCAG 4.1.2 Name, Role, Value）。`TextField` / `SelectField` / `SecretField` / `FieldLabel` のタグは `aria-hidden` です（「必須、必須」を防ぐ）。fieldset（role=group）は `aria-required` を持てないため、`FieldLegend` / `Fieldset` のタグは読み上げます（群の名前「ロール 必須」として 1 回だけ読まれる）。`role="radiogroup"` の `Fieldset` は群に `aria-required` を付け、タグを読みません |
| 条件付きの必須も同じタグで、文言で区別する（例:「OCI 運用時必須」） | info 色のバッジで別扱いすると、必須表示が 2 種類になります |
| **未入力のエラーは欄の直下に「〇〇を入力してください。」「〇〇を選択してください。」**。保存時は最初のエラーの欄へフォーカスする | 何が足りないかと直し方を、問題の欄のそばで伝えます（WCAG 3.3.1 / 3.3.3、GOV.UK「Error message」）。文言の型とフォーカスは UX 契約 `messaging.md` §3.2.1 |

- **`requiredLabel` は渡さなくてよくなりました**（既定「必須」）。以前は呼び出し側が必ず渡す作りで、渡し忘れた欄は見た目で必須が分かりませんでした。条件付きの必須の文言だけ上書きします
- ネイティブの `required` 検証は `TextField` / `SelectField` に付けません。未入力の検出と `FieldError` の表示はアプリ側で行います（従来どおり。`SecretField` と `ExecutionConfirmationField` はネイティブの `required` も付けます）
- 必須の欄かどうかは、backend の検証（Pydantic の必須フィールド・`min_length`）か画面の送信ガード（未入力では保存できない）で決まっている欄だけです。表示のために必須を増やしたり減らしたりしません
- 必須表示を**アプリで再実装しない**でください（赤い `*`・warning バッジ・info バッジが 3 アプリに混在していました）。製品で `RequiredBadge` を直接ラベルに並べることも、adherence の lint が検出します（「必須」の span / `StatusBadge` / `t("common.required")` の直接表示・手書きの `*` も）

### `TextField` の先頭アイコン・後置スロット（変更）— ★ 検索欄を手書きしない（#384）

検索欄などの「アイコン付きの入力欄」を、製品が `relative` + 絶対配置の `Search` + `<input className="pl-9">` で手書きしていました（RAG 5・NL2SQL 3・system-settings 1 の 9 箇所）。高さが 31.5 / 35 / 38.5 / 44px、アイコンの位置が 0.625 / 0.75rem、地が surface / surface-sunken とばらばらでした（14px ルートでは `h-9` = 31.5px・`h-11` = 38.5px で、どのコントロールの高さのトークンにも合いません）。`TextField` にスロットを足し、共有部品で作ります。

```jsx
import { Search } from "lucide-react";

// 一覧の絞り込みの検索欄は TextField ではなく SearchField で作る（decisions-lists-chat.md の「`SearchField`」、#535）。
// TextField の先頭アイコン・クリアは、重い検索の質問欄や、単位・件数を後ろに置く入力欄に使う。

// lg の Button と同じ行: size="lg"（同じ行の部品は同じ size。#613 で touchTarget は削除）
<TextField id="search-query" label="RAG 検索" labelHidden size="lg" leadingIcon={Search} … />
```

| 決めたこと | 理由 |
|---|---|
| **高さはトークンだけ。** 既定は `md`（36px）。同じ行に `lg` の Button を置くときは `size="lg"`、密な行は `size="sm"`（`--control-height-*`、タッチ端末は 44px）。Button の `size` と同じ段（#613。`touchTarget` は削除） | 並ぶ操作部品と上端・下端がそろう。製品で `h-9` / `h-11` を書かない |
| 先頭アイコン（`leadingIcon`）は 16px（`--icon-md`）、左 `--space-3`、`--color-fg-muted`（無効の入力欄では `--color-fg-disabled`）。`aria-hidden`、`pointer-events: none` | 読み上げは label が担う。アイコンを押しても下の入力欄にフォーカスが入る |
| 文字の開始位置 = `--space-3` + `--icon-md` + `--button-gap`（34.5px） | アイコン付きの Button と同じ、アイコンと文字の間の 8px |
| クリア（`onClear` + `clearLabel`）は、**値があるときだけ**末尾に `ghost` の `iconOnly` Button（`X`）を出す。入力欄の枠線の内側に、入力欄の高さの正方形で置き、外側の角だけ `--radius-control` − 1px | 空の欄に押せない × を出さない。ホバーの地が入力欄の枠線に重ならない。`iconOnly` なので既定で Tooltip が出る |
| クリアボタンは入力欄の直後の Tab 順。押すと値を消して**入力欄にフォーカスを戻す**。ポインタで押したときは入力欄からフォーカスを外さない（`mousedown` を止める） | ボタンは値が空になると消えるので、戻さないとフォーカスが body へ落ちる。blur で検索語を確定する一覧（RAG のファイル一覧・ナレッジベース）が、消す前の値を確定しない |
| Escape でも消す。値があるときだけで、IME の変換中は消さない。消したときは囲むダイアログ・メニューに Escape を伝えない | 空の欄の Escape はダイアログを閉じる操作として残す。変換の取り消しと取り違えない |
| `type="search"` のブラウザ既定のクリア（`::-webkit-search-cancel-button`）を出さない | Chromium・Safari にしか無く、キーボードで届かず、読み上げ名を訳せない。共有のクリアと二重にしない |
| `trailing` は任意の要素（単位・件数・ボタン）。実際の幅（`ResizeObserver`）だけ文字の右の余白を空ける | 幅の決まらない要素でも文字と重ならない |
| `labelHidden` は label を `sr-only` にする。**検索欄でだけ使う**（フォームの入力欄では使わない） | 見出しの無い toolbar の検索欄。プレースホルダをラベルの代わりにしない |

- **adherence の lint が、アイコンの分の左の余白（`pl-7`〜`pl-12` / `ps-*` / `pl-[…]`、variant 付きを含む）を持つ `<input>` を検出します。** 検索欄は `TextField` で作ってください。
- 対象外（手書きのまま）: 枠の中に枠なしの入力欄を置く**複合部品**（NL2SQL のオントロジーのグラフのツールバーの検索欄）。外枠に `focus-within:outline-*` を付ける型（§4「フォーカスの表示」）で、`pl-*` を使いません。

### `TextareaField`（新規）— ★ 複数行の入力欄は 1 つの実装（#584）

3 製品が `<textarea>` を手書きしていました（RAG 17・NL2SQL 28・Agent 11・system-settings 1）。地が `bg-surface` / `bg-surface-sunken`、角丸が `rounded-md`（`--radius-control` ではない）、disabled が `opacity-50` / `opacity-60` / `bg-surface-hover`、ラベル・必須・エラー・文字数の付け方も画面ごとに違いました。`TextField` と同じ見た目と API の `TextareaField` にそろえます（props・決めたことは components-reference.md「TextareaField」）。

- 枠線・角丸（`--radius-control`）・地（`bg-surface`、read-only は `bg-surface-sunken`、disabled は `bg-surface-disabled`）・フォーカスは `TextField` と同じ。SQL・JSON などは `monospace`（`--font-mono` の 12px）。
- ラベル（`label` / `labelHidden`）・補足（`helper`）・必須（`required`）・エラー（`error`）・文字数（`showCount`）は `TextField` と同じ位置と読み上げ。
- adherence の lint が製品の JSX の `<textarea>` を検出する。例外（理由を添えて局所的に除外）は、RAG の `ReviewTextEditor.tsx` の元の文書の要素・表のセルを再現して編集するエディタ（ラベルにバッジを並べる・枠を表が持つ）と、NL2SQL のフィードバック管理の「管理者レビューコメント」（ラベルの行に「利用者コメントを反映」ボタンを並べる）の 3 か所だけ。
- 条件付きの必須（「「違う」のとき必須」など）は `requiredAnnouncedByControl={false}` で、`aria-required` を付けずにタグをラベルの一部として読ませる（`FieldLabel` と同じ）。

### 検索して選ぶ選択欄（変更）— ★ 単一・複数とも「ボタン ＋ 上の層の popover」、検索は popover の中に統一（#1771・#5267）

検索して選ぶ単一選択（`SearchableSelectField`）と複数選択（`SearchableMultiSelect`）は、同じ形にします。以前は単一選択が「ボタン → 層の中で検索」、複数選択が「欄そのものが検索欄（autocomplete）で、一覧は通常の流れの中に出て下を押し下げる」と、2 つの形を意図して分けていました（#1771・#2091）。複数選択は開くと欄の見た目と高さが変わり、chip と下の内容が動きました。

```jsx
// ボタン: 値（単一は選んだ名前、複数は「A、B 他 3 件」の 1 行の要約。未選択は placeholder・「未選択」）と開閉の印だけ。
// 開くと上の層（Portal）の popover の最上部の SearchField（虫眼鏡つき）へフォーカスが移る。
<SearchableSelectField id="kb-filter" label="ナレッジベース" required width="lg"
  placeholder="ナレッジベースを検索して選択…" value={id} options={options} onValueChange={setId} />
<SearchableMultiSelect id="kb-scope" label="参照するナレッジベース" required width="lg"
  options={options} value={ids} onValueChange={setIds} />
```

| 決めたこと | 理由 |
|---|---|
| **トリガーは `button`（`aria-haspopup="dialog"`）で、開いても大きさ・位置・見た目は変わらない。** 候補の一覧は Portal で上の層に浮かべ（`role="dialog"`、非モーダル）、下の内容（chip・次の欄）を押さない | 開閉で欄の形が変わり下が動くと、どこを操作しているか見失う。「ボタンで開き、層の中で検索する」選択欄の業界の一般的な形（shadcn/ui の Combobox（Popover + Command）・Radix・MUI の Select） |
| **検索欄は popover の最上部に置き、開いたらそこへフォーカスする。** 閉じたボタンは値と開閉の印（`ChevronDown`）だけで、虫眼鏡は popover の中の検索欄（`SearchField`）だけが持つ | ボタンは文字を打てる欄ではなく、虫眼鏡を付けると検索欄に見え（押すまで打てない）、開くと虫眼鏡が 2 つ並ぶ。検索できることは placeholder と開いた後の検索欄で伝わる |
| popover は単一・複数で共有する（`SearchablePopover`。内部の部品）。単一選択は 1 回押すと選んで閉じる。複数選択は選んでも閉じず、下部に「N 件選択中 / 表示中をすべて選択 / クリア / 完了」を置く | 枠・幅・位置・検索欄の規則を 1 か所にする。複数選択は続けて選べる |
| **ボタンと候補一覧を同じ幅にそろえ、最大 40rem とする**（#5893）。20rem 未満のボタンでは一覧を 20rem まで広げる。どの画面でも左右に 1rem の余白を取る | `full` の欄で popover が画面いっぱいに広がると、候補の名前と右端の件数が離れて読みにくい。狭い欄（チャットのツールバー）でも候補の名前が入る幅を保つ |
| 複数選択のボタンは 1 行の要約（先頭 2 件の名前と「他 N 件」）で、名前が入らなければ省略し（「他 N 件」は残す）、高さは固定。ボタンの下の chip は残し、× で 1 件ずつ外せる（popover は上の層なので、開いても chip を押さない） | ボタンの形を変えずに、選んだものの数と先頭が分かる。全部は chip と `title` で読める |
| 検索は今までどおり（`remote` が無ければブラウザの中の絞り込み、`remote` ならサーバー） | 絞り込みの規則（#535・#578）は変えない |
| `leadingIcon`（単一選択）は残し、**対象の種類を表すアイコン（`Database`・`Bot` など）にだけ使う**。`Search` 系のアイコンを渡すと adherence の lint が検出する（`SearchableSelectField` の `leadingIcon` の中の `Search` / `SearchIcon` / `TextSearch` などの識別子） | アイコンの用途を 1 つに決めて、画面ごとの差を出さない。TypeScript の型ではアイコンを区別できない（lucide のアイコンはどれも `LucideIcon`）ので lint で守る |

### 操作部品の角丸（新設）— `--radius-control`（#384）

| トークン | 値 | 使う部品 |
|---|---|---|
| `--radius-control`（utility `rounded-control`） | **6px**（px。ルート非依存） | 入力欄（`TextField` / `SecretField`）・`SelectField`・`Button` |
| `--button-radius` / `--input-radius` | `var(--radius-control)` の別名 | 旧名。新規コードは `rounded-control` |

- 3 つとも同じ値にします。以前は Button が 6px、入力欄・SelectField が `rounded-md`（0.375rem = 5.25px）で、隣に並べると角の形が違いました。高さ（`--button-height-*` / `--field-height`）と同じく px にし、ルートの文字サイズで変わらないようにします。
- 入力欄の中に置くボタン（クリア・`SecretField` の表示の切り替え）は、内側の角を `rounded-l-none`、外側の角を入力欄と同じ（枠線の内側なら 1px 小さく）にします。
- カード・バナー（`--radius-lg`）、ダイアログ（`--radius-xl`）、バッジ・チップ（`--radius-pill`）は操作部品ではないので別の値のままです。
- **角丸のトークンはすべて整数の px**（#6164）: `rounded-sm` 4px・`rounded-md` 6px（`--radius-control` と同じ）・`rounded-lg` 8px・`rounded-xl` 12px。14px ルートの rem（3.5 / 5.25 / 7 / 10.5px）は縁がにじみ、操作部品と隣の面（`rounded-md` のパネル・チップ）の角がそろわなかった。接尾辞なしの `rounded`（Tailwind の固定値 0.25rem）はトークンを通らないので使わず、`rounded-sm` を使う（lint が検出します）。
- `cn()`（tailwind-merge）に `rounded-control` を角丸として登録しているので、呼び出し側の `rounded-none` / `rounded-full` などで上書きできます。

### `RadioOptionGroup`（新規）— ★ 名前と説明を持つラジオの群は 1 つの実装（#5340）

1 つを選ぶ選択肢に説明を添えて並べる部品です。3 製品と platform の画面のラジオはすべてこの部品で出し、製品で `type="radio"` の行を手書きしません（#5343）。`Fieldset role="radiogroup"`（legend・補足・エラー・必須は `Fieldset` のまま）の中に、ネイティブのラジオを包んだ行を並べます。行の見た目は `ClarificationCard` の選択肢の行と同じです。

| 決めたこと | 理由 |
|---|---|
| 行全体が押せるネイティブのラジオ。名前は `aria-labelledby`、説明は `aria-describedby` でラジオに結ぶ | 矢印キーの移動・読み上げをブラウザに任せる。説明を名前に混ぜない |
| 行の高さは 44px 以上（`--control-height-touch`）。選んだ行は `--color-accent-emphasis` の枠と `--color-accent-subtle` の地に加え、ラジオの印でも示す | タッチの最小。状態を色だけで示さない |
| 列の数は決めず、1 枚の幅を 20〜40rem に収めて置き場所の幅から決める（`repeat(auto-fit, minmax(min(100%, 20rem), 1fr))`、群の幅は 40rem × 選択肢の数まで）。375px では縦に 1 列。製品で列の数・群の幅を足さない（#7523） | 群の幅を 60rem で止めると、選択肢が 5〜7 個でも 3 列で折り返し、広い画面の右側が空いた。下限で説明の折り返しを、上限で 1 行の長さを抑える |
| 選んだ選択肢の名前・値を、群の下に箱で繰り返さない。カードに無い値だけを出す（#7523） | 選んだカードで分かる。同じ内容を 2 か所で読ませない（D-6264） |
| `disabled`（実行中など）は群の全部のラジオを無効にし、色は変えずに押せないことだけを示す | 実行中も選んだ内容を読める（`ClarificationCard` と同じ） |
| 選択肢だけの `disabled`（準備中など）は、その行の地を `--color-surface-disabled`、名前を `--color-fg-disabled` にし、説明（選べない理由を含む）は読める濃さのまま残す | 選べないことを色と無効のラジオの両方で示し、理由は読める（#3374 の準備中のエンジンと同じ） |
| 行に置けるのは、名前の左の印（`icon`。lucide・20px・高さを名前の 1 行にそろえる）、名前の横のバッジ（`badges`。既定・推奨・状態など）、説明（`description`。複数の行・選べない理由を含めてよい）、行の右の独立した操作（`trailing`）だけ | 画面ごとの行の手書きをなくす。読み上げの名前は名前だけにし、バッジと説明はこの順で `aria-describedby` に結ぶ（#5343） |
| `trailing` は label の外（行の枠の中の右）に置き、押しても選択肢を選ばない | 「接続の設定を開く」のような行ごとの操作で選択を変えない（#4740） |
| ラジオの input に付けられるのは `inputData` の `data-*` 属性だけ | 状態の印（`data-availability`）・e2e の目印を付ける。名前・説明の結び方は部品が持つ |
| 読み込み中は `RadioOptionGroupSkeleton`（見出しと補足はそのまま、選択肢を同じ並びと 44px の `Skeleton`） | 読み込み後に下を押し下げない（#4649） |

- 単体テストは `packages/ui/tests/radio-option-group.test.tsx`。最初の利用は RAG の品質評価の「回答の方法」（#5340。#7456 で廃止）。RAG の設定画面・処理レシピの追加、NL2SQL の業務プロファイルの推薦、platform の API キー・アップロードの保存先・ユーザーのロールの手書きのラジオは #5343 で載せ替えた。

### 削除

- **`.pr-icon-button` クラス。** 中身が hover ルールだけで、サイズ・radius・focus・disabled が未定義だったため製品ごとにサイズが違っていました。`<Button variant="ghost" iconOnly>` に一本化
