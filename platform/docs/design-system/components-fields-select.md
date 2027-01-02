---
title: "共有 UI の部品の参照: 選択欄"
version: 1.0.0
status: approved
owner: platform
created: 2027-01-02
updated: 2027-01-02
---

# 共有 UI の部品の参照: 選択欄

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157。[components-fields.md](./components-fields.md) から #7727 で分けた）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## SelectField — 変更（#352）

選択肢の一覧を **body へ Portal で描く**ようにしました。親の `overflow: hidden / auto`（`DataTable` のセル・モーダル・カード・スクロール枠）で切れず、画面の下端では上に反転します。位置の計算は `FloatingActionMenu` と同じ `useFloatingMenuPosition`（`floating-menu.tsx`）を共有します。props・id・aria は変えていません（`id` / `${id}-option-${index}` / `aria-controls` / `aria-activedescendant` / `aria-labelledby`）。

| 決めたこと | 理由 |
|---|---|
| 一覧は `position: fixed` で body に出し、左端をトリガーにそろえる。幅はトリガーの幅以上で、選択肢の名前が省略されずに入る幅（`w-max` と `min-width` = トリガーの幅、上限は画面の幅。補足・選べない理由・`wrapOptions` の名前は幅に数えない。#5264）。右に入らなければ左へずらす。開いている間はスクロール（どの祖先でも）とリサイズに追従する | 親の overflow に切られない。375px でも画面の外にはみ出さない（左右 8px の余白で止める）。幅の狭い欄（`xs` の「表を分ける空の行」など）でも選択肢が「1 行…」と切れない |
| 下に 16rem（`max-h-64` と同じ）が入らず、上のほうが広ければ上に反転する。どちらにも入らなければ広い側に出し、空きの高さまで縮めて内部スクロールにする。反転の向きは `data-floating-menu-placement`（`top` / `bottom`） | 画面の下端のフィールドでも選択肢が見える。E2E が向きを確かめられる |
| モーダル（`aria-modal="true"` / `<dialog open>`）の中で開いたときは、body ではなくそのモーダルの中に描く | モーダルの外に出すと、支援技術がモーダルの外として読まない（aria-modal）・`<dialog>` の top layer の下に隠れる |
| z-index を持つ層（モーダル・固定ヘッダーなど）の中では、その層より 1 段上に出す。層の外は `--z-dropdown` のまま | Portal で描くと、`--z-dropdown` のままではモーダルの暗幕や層の下に隠れる |
| 外側クリックの判定は、フィールド本体と一覧の両方を内側とみなす。一覧を押してもフォーカスはボタンに残す | 一覧は DOM 上フィールドの外にある。スクロールバーや余白を押しても閉じない |
| 選択は `click` で確定する（以前は `pointerdown`） | タッチで一覧をスクロールしただけで選ばれないようにする。Portal でも React のイベントは祖先に伝わるため、一覧のクリックは表の行などへ伝えない |
| 矢印キー・Home / End・PageUp / PageDown（10 件）・typeahead で強調を動かすと、強調中の選択肢を一覧の中で見せる（`scrollIntoView({ block: "nearest" })` と同じ動き）。マウスの移動ではスクロールしない | 7 件目以降が枠の外に出たままにならない。`scrollIntoView` は一覧の外（ページ本体）まで動かすので、一覧の `scrollTop` だけを動かす |
| typeahead（W3C APG の select-only combobox）: 文字を打つと、その文字で始まる選択肢を強調する（閉じていれば開く）。続けて打つと前方一致で絞り込み、同じ文字の繰り返しは順に巡る。500ms 入力がなければ入力をリセットする。大文字小文字・全角半角は区別しない | キーボードで長い一覧（リージョン・評価指標など）を選べる。Space は従来どおり選択・開閉に使う |
| 一覧が開いているときの Esc は一覧だけを閉じ、囲むモーダルには伝えない | Esc 1 回でモーダルごと閉じない（APG: Esc は一覧を閉じる） |
| 選択中の値を選び直したときは一覧を閉じるだけにし、`onValueChange` を呼ばない（`SearchableSelectField` も同じ。#7706） | ネイティブの select と同じ。知らせると、値の変更で下の段の入力・取得した情報を消す画面が、何も変わっていないのに失う。選び直しに意味がある欄（図の「放射状」の中心の替え、変わった対象の条件の作り直し）だけが `onReselect` を渡す |

- E2E で一覧を引くときは、フィールドを囲む要素ではなく `page.getByRole("listbox", { name: "<ラベル>" })` で引きます（一覧は body の直下、モーダルの中ならモーダルの直下にあります）。
- 一覧は `position: fixed` です。`transform` / `filter` / `contain` を持つ要素（固定の containing block）をモーダルの外枠にすると位置がずれるため、モーダルの中央寄せは flex で行います（`ConfirmDialog` と同じ）。
- 純粋関数 `computeFloatingMenuLayout`（位置と反転）・`floatingLayerZIndex`（重なり順）・`selectPortalContainer`（描く先）・`findTypeaheadIndex` / `typeaheadStartIndex`（typeahead）・`nearestScrollTop`（強調中の選択肢のスクロール）・`isInsideAny`（外側クリック）は `packages/ui/tests/select-field.test.tsx` が確かめます（操作メニューの左右の反転は `packages/ui/tests/floating-menu.test.ts`）。パッケージのルートからは export しません。

### SelectField — `disabled` / `labelHidden` / `data-testid`（#631）

製品のネイティブの `<select>` を置き換えるために、次の props を足しました（既存の props・id・aria は変えていません）。

```tsx
<SelectField
  id="relation-source-key"
  label={t("expression.sourceKey")}
  value={key}
  options={columnOptions}
  onValueChange={setKey}
  disabled={relationSource !== "MANUAL"}   // 無効
  labelHidden                              // 表の行などで、ラベルを読み上げだけにする
  data-testid="relation-source-key"        // ボタン（role=combobox）に付く
  size="sm"
/>
```

| 決めたこと | 理由 |
|---|---|
| `disabled` はボタンのネイティブの `disabled`（`aria-disabled` ではない）。押しても・矢印キー・Enter / Space・typeahead でも開かない。開いているときに無効になったら一覧を閉じる | 無効な選択欄は操作できないので Tab で止めない（ネイティブの select と同じ）。`Button` の `loading` と違い、フォーカス中に無効になる流れ（押した直後の処理中）が無い |
| 無効の地・文字は `--color-surface-disabled` / `--color-fg-disabled`、シェブロンも `--color-fg-disabled`、カーソルは `not-allowed`。ホバーの地は有効なときだけ（`enabled:hover:`）。枠線は残す | `TextField` の無効と同じ見た目にし、押せそうに見せない。欄の形は残して、並んだ欄と位置がそろう |
| `labelHidden` はラベルを `sr-only` にし、`aria-labelledby` で読み上げ名は残す | 表の行・一覧のツールバーのように周りで目的が分かる所だけに使う（`TextField` の `labelHidden` と同じ）。フォームの欄では使わない |
| 同じ欄が行ごとに並ぶときは、画面のラベルに番号を付けず（「接続」）、どの行かは `aria-label`（「モデル 1 の接続」）だけで伝える（#7432） | 番号は並びで分かり、行を消すと変わる。読み上げでは行の区別が要る |
| ボタンと選択肢（`role=option`）に値の `data-value` を出す | e2e が値で選び（`selectOption` の代わり）、選択中の値を確かめられる（`toHaveValue` の代わり）。表示には使わない |
| `SearchableSelectField` の無効も同じ見た目・動き（ホバーは有効なときだけ、シェブロンと文字の色、開いているときに無効になったら閉じる）にそろえた | 2 つの選択欄で無効の見え方が違わないように |

- ネイティブの `<select>` は adherence の lint が検出します。`<optgroup>` や選べない選択肢（`<option disabled>`）が要るなど `SelectField` で表せない所だけ、理由を添えて局所的に除外し、`fieldControlClassName({ size, width })` で見た目をそろえます。
- e2e は combobox を押して一覧の選択肢を選びます（NL2SQL `tests/e2e/_helpers/select-field.ts`・Agent `e2e/fixtures/select-field.ts` の `chooseSelectFieldOption(combobox, "値" | { label })` / `expectSelectFieldValue`）。
- 単体テストは `packages/ui/tests/select-field-disabled.test.tsx`。

### SelectField — `emptyOptionLabel` / `describedBy`（#647）

任意の選択欄を未選択へ戻す選択肢と、欄の外の説明への `aria-describedby` を足しました（既存の props・id・aria は変えていません）。

```tsx
<SelectField
  id="scope-filter-column"
  label={t("scopeFilterColumn")}
  value={columnName}                         // 未選択は ""（値の型が "" を含むときだけ emptyOptionLabel を渡せる）
  placeholder={t("scopeFilterColumnPlaceholder")}   // 未選択のときのボタンの文言（例:「列を選択」）
  emptyOptionLabel={t("unselected")}         // 一覧の先頭の「未選択」。選ぶと onValueChange("")
  options={columnOptions}
  onValueChange={setColumnName}
/>

<SelectField id="dataset" label={t("dataset")} value={dataset} options={datasets}
  describedBy="dataset-description"          // 右に置いた説明の id（helper・error の id の後ろに足す）
  onValueChange={setDataset} />
<p id="dataset-description">{t(`dataset.${dataset}.description`)}</p>
```

| 決めたこと | 理由 |
|---|---|
| 未選択へ戻す手段は、消去のボタンではなく**一覧の先頭の空の値の選択肢**（`emptyOptionLabel`） | W3C APG の select-only combobox は、ボタンの中に別の操作（消去のボタン）を入れない（Tab の止まり・読み上げ名が増える）。ネイティブの select の `<option value="">` と同じ操作で、↑↓・Home / End・typeahead・Enter・読み上げがそのまま効く。`SearchableSelectField` には消去の手段が無く、そろえる既存の形は無かった。値の選択肢と区別できるよう文字は `--color-fg-muted`（選択中・強調中は他と同じ） |
| 未選択のあいだ、ボタンは `placeholder`（無ければ `emptyOptionLabel`）を控えめの色で出す。`data-value` は `""` | 「列を選択」のように何を選ぶ欄かを見せ続ける。e2e は `chooseSelectFieldOption(combobox, "")` で未選択を選べる |
| `required` の欄と、`options` に空の値が既にある欄（「すべて」「既定の Binding」など、空の値が意味を持つ選択肢）には出さない | 必須の欄を未選択へ戻しても送信の検証で止まるだけ（誤りは別の値を選び直す）。空の値を 2 つ並べない |
| 値の選択肢が 0 件のあいだは開かない（「未選択」だけの一覧を出さない） | 候補の取得中に開いて空の一覧に見えるのを防ぐ（既存の動きのまま） |
| `emptyOptionLabel` の型は `"" extends T ? string : never` | 空の値を取れない列挙（`SelectField<"hr" \| "sales">` など）に渡すと型エラーにし、`onValueChange` に想定外の `""` が届かないようにする |
| `describedBy` は `helper`・`error` の id の後ろに足して `aria-describedby` に渡す（`SearchableSelectField` も同じ） | `TextField` の `aria-describedby` と同じ順。欄の横・下に置いた説明（NL2SQL のサンプルデータの種類の説明）を読み上げる |

- 使っている所: NL2SQL の Deep Data Security（`ScopeExpressionEditor` の「列」・関連テーブル条件の「候補を選ぶ Profile」「関連テーブル」「対象テーブルの列」「関連テーブルの列」）、`describedBy` は NL2SQL のサンプルデータの種類。Agent の Run の「実行先 Binding」は既定が無いとき必須なので出さない。
- 単体テストは `packages/ui/tests/select-field-empty-option.test.tsx`。

### SelectField — 選べない選択肢（`disabled` / `disabledReason` / `badge`）と `RoadmapBadge`（#3374）

準備中（ロードマップ）の機能など、まだ選べない選択肢を隠さずに灰色で出す形を足しました（既存の props・id・aria は変えていません）。

```tsx
import { DEFAULT_ROADMAP_LABEL, RoadmapBadge, SelectField } from "@production-ready/ui";

<SelectField id="engine" label={t("engine")} value={engine} onValueChange={setEngine}
  options={[
    { value: "docling", label: "Docling" },
    { value: "planned", label: "Engine B", disabled: true,
      badge: DEFAULT_ROADMAP_LABEL, disabledReason: t("engine.planned.reason") },
  ]} />

<RoadmapBadge />   {/* カード・一覧の行で同じ印を出す（既定の文言は DEFAULT_ROADMAP_LABEL） */}
```

| 決めたこと | 理由 |
|---|---|
| 選べない選択肢は一覧から消さず、灰色の文字（`--color-fg-disabled`）と禁止のカーソルで出し、`aria-disabled="true"` を付ける | 何が無いのかを伝える（隠すと「無い」のか「探せない」のか分からない）。W3C APG の listbox の無効の選択肢と同じく、↑↓ で強調して読み上げられるが、クリック・Enter・Space では選ばれない（一覧も閉じない） |
| 理由（`disabledReason`）は選択肢の下の行に、読める濃さ（`--color-fg-muted`）で折り返して出す | 一覧の中では Tooltip を出せない（`Tabs` の `disabledReason` は `title`。ここでは常に見せる）。灰色の文字だけでは 4.5:1 にならないため、理由の行は灰色にしない |
| `badge` は中立色の `StatusBadge`（アイコンなし）。カード・一覧の行の印は `RoadmapBadge`（中立色・`CalendarClock`） | 状態を色だけで表さない（文字で「準備中（ロードマップ）」）。3 製品で同じ語にそろえるため、既定の文言 `DEFAULT_ROADMAP_LABEL` を `packages/ui` が持つ（`DEFAULT_TAB_INVALID_LABEL` と同じ） |
| 保存済みの値が選べない選択肢でも、閉じたボタンはそのラベルを出す | 以前に保存した値を消さずに見せ、別の値を選び直させる |

- 使っている所: RAG の処理レシピの「文書解析」（Dots.OCR）。`RoadmapBadge` は RAG の文書解析の使用エンジンのカード。
- 単体テストは `packages/ui/tests/select-field.test.tsx`、動きは RAG の e2e（`document-processing-config.spec.ts`）。

### 選択欄のラベルを押したとき（#7182）

`SelectField`・`SearchableSelectField`・`SearchableMultiSelect` と、それらに `FieldLabel` で付けたラベルに共通の動きです。処理は `packages/ui/src/components/ui/label-focus.ts` の 1 か所にあります。

| 決めたこと | 理由 |
|---|---|
| ラベルを押しても一覧を開かず、欄へフォーカスだけ移す。続けて ↓ で開ける | 選択欄の本体は `<button>` で、何もしなければブラウザがラベルの click をボタンへ伝えて一覧が開く。ブラウザの標準の `<select>`・W3C APG の select-only combobox・`TextField` と同じ動きにそろえる |
| 移した先にフォーカスの枠を必ず出す（`focus({ focusVisible: true })`） | 本文の `main` は `tabindex=-1` で、押した瞬間にフォーカスがいったん `main` へ入る。そのままの `focus()` では枠が出ず、押しても何も起きないように見える |
| 一覧が開いているときにラベルを押すと、閉じてフォーカスを欄に置く | ラベルは一覧の外側。標準の `<select>` と同じ |
| 対象は `aria-haspopup` を持つボタンだけ。チェックボックス・`Switch`・ファイル選択のラベルは標準の動き（切り替わる・ファイルを選ぶ画面が開く）のまま | ラベルで切り替えられるのは標準の動きで、押せる範囲を広げている |

- 一覧を開くボタンに `<label>` を手書きで付けず、部品のラベルか `FieldLabel` を使います。
- 単体テストは `packages/ui/tests/label-focus.test.tsx`、実画面は RAG の e2e（`knowledge-base-searchable-select.spec.ts`）。

---

## SearchableSelectField / SearchableMultiSelect — **新規**（#578）

数十〜数百件の選択肢から検索して選ぶ部品（単一・複数）。十数件までの固定の選択肢は `SelectField`、大量の候補から一覧で見比べて選ぶもの（表・ビューの選択など）は別の一覧型の部品にする。見た目の変更は README §7 の 50。

**選択肢がデータから来る単一選択は `SearchableSelectField` にする（#5266）。** データから来るとは、API から来る・利用者が増やせる・取り込んだファイル由来のもの（プロファイル・モデル・業務 Agent・表・列・Excel のシートと列・ガイドの中で定義した条件と手順・改訂の履歴など）。コードの固定の列挙（状態・並び順・はい / いいえ・方式・リージョン・数の段階）は長くても `SelectField` のまま。データ由来でも件数の上限が小さく常に少ないもの（上限 3 の接続・レシピなど）は `SelectField` でよい。一覧のツールバーの絞り込みは `FilterSelect` の `searchable`。検索欄・件数・候補なしの文言は製品の i18n の `searchableSelectLabels()`（3 製品と system-settings で同じ文）から `labels` に渡す。未選択へ戻す値（「指定なし」「すべて」）は `SelectField` の `emptyOptionLabel` が無いので、先頭の選択肢（`value: ""`）として `options` に入れる。検索・回答プロファイル / 業務プロファイル / 業務 Agent を選ぶ欄は、下の `TargetSelectField` を使う（#7501）。

```tsx
import { SearchableMultiSelect, SearchableSelectField } from "@production-ready/ui";

// 複数選択: ボタン（選択の 1 行の要約「A、B 他 3 件」）→ 上の層の popover（最上部に検索欄・候補・下部の操作）＋ ボタンの下の chip
<SearchableMultiSelect
  id="kb-scope"
  label="参照するナレッジベース"
  required
  options={options}                 // { value, label, description?, meta?, badge?, searchText?, hideable? }[]
  value={selectedIds}
  onValueChange={setSelectedIds}
  selectedOptions={chips}           // 候補のページに無い選択済みの名前・状態（任意）
  onQueryChange={setQ}              // 確定した検索語（300ms・Enter・IME の確定後）
  onOpenChange={onOpenChange}       // 開いた・閉じたとき（任意）。選び終えてから 1 回だけ検索し直す画面で使う（#7187）
  remote={many ? { total, hasMore, loadingMore, searching, onLoadMore } : undefined}
  labels={{ searchPlaceholder: "ナレッジベースを検索して追加…" /* ほか */ }}
/>

// 単一選択: ボタン（選択中の名前を折り返して全体を出す）→ 同じ popover（最上部に検索欄・候補）を開く
<SearchableSelectField
  id="kb-filter"
  label="ナレッジベース"
  value={value}
  options={options}
  selectedOption={current}          // 候補のページに無い選択中の名前（任意）
  onValueChange={setValue}
  onQueryChange={setQ}
  remote={many ? { total, hasMore, loadingMore, searching, onLoadMore } : undefined}
/>
```

| 決めたこと | 理由 |
|---|---|
| 検索欄は `SearchField`（debounce 300ms・Enter はすぐ・IME の変換中は絞らない・× と Esc で消す）を role=combobox で使う。親で遅延させない | #535 の規則を 1 か所で守る。変換の途中の読みで問い合わせない |
| `remote` を渡さなければ `options` を画面側で絞る（全角半角・大文字小文字を区別しない部分一致、空白区切りはすべて含む）。渡すと絞らず、`onQueryChange` の検索語で呼び出し側が問い合わせる | 件数の少ないときは 1 文字ごとに問い合わせない。多いときは全件を読まない（切り替えの基準は製品が決める。RAG の KB は 201 件以上） |
| **単一・複数とも同じ形**（#5267）: トリガーは `button`（`aria-haspopup="dialog"`）で、開いても大きさ・位置・見た目は変わらない。開いた層（`role="dialog"`、非モーダル）は Portal で上の層に描き（`SearchablePopover`。内部の部品）、下の内容を押さない。検索欄は層の最上部で、開くとそこへフォーカスが移る。ボタンの名前はラベルと値（単一は選択中の名前、複数は要約。`aria-labelledby`）。必須はラベルの「必須」のタグで読む（ボタンは `aria-required` を持てない） | 開くと欄の形・高さが変わり下の内容が動くと、どこを操作しているか見失う。shadcn/ui の Combobox（Popover + Command）・Radix・MUI の Select と同じ「ボタンで開き、層の中で検索する」形に 1 つにそろえる |
| ↑↓ / PageUp / PageDown で強調（`aria-activedescendant`）、Enter で選ぶ。IME の変換中の矢印・Enter は候補の操作に使わない。単一選択は選んで閉じ、ボタンへ戻る。複数選択は選んでも閉じず（続けて選べる）、「完了」・Esc で閉じてボタンへ戻る。検索語は閉じると消える | APG の Combobox。続けて複数を選べる |
| Tab: 単一選択は Tab で閉じてボタンへ戻る（Shift+Tab はボタンに止まる）。複数選択は Tab で層の中の操作（さらに表示・表示中をすべて選択・クリア・完了）を順に巡り、最後の操作からの Tab で閉じてボタンの次へ進む。検索欄からの Shift+Tab は閉じてボタンへ戻る。外側のクリック・層の外へのフォーカスの移動でも閉じる（ボタンの下の chip を押しても閉じない） | Portal の層に Tab で入れない問題を避け、フォーカスの行き先を決める |
| **ボタンと層の幅をそろえ、両方の上限を 40rem にする**（#5893）。20rem 未満のボタンでは層を 20rem に広げる。画面の左右に各 1rem の余白を取る。右に入らなければ右端をトリガーにそろえ、それでも入らなければ画面の余白の内側へずらす（`floating-menu` の `widthRange`）。画面の空きが足りないときは候補の一覧だけを縮め、検索欄と下部の行は残す | `full` の欄で層が画面いっぱいに広がると、候補の名前と右端の件数が離れて読みにくい。狭い欄では候補の名前が入る最小の幅を保つ |
| 複数選択のボタンは 1 行の要約（先頭 2 件の名前と「他 N 件」。`labels.summaryRest`・`summarySeparator`、未選択は `labels.noneSelected`「未選択」）。名前が入らなければ名前を省略し、「他 N 件」は省略しない。全文は `title` とボタンの下の chip | ボタンの高さを固定し、開閉で形を変えない。選んだもの全部は chip で読める |
| 続きのページは、複数選択は「さらに表示」、単一選択は一覧の下端までのスクロールか最後の候補からの ↓ | 単一選択の層の中に Tab で届くボタンを置かない |
| 選択済みは chip（`<ul aria-label="選択中の…">`）で、名前を省略せず折り返す。`badge` で状態（アーカイブ済み・見つかりません）を文字で添える | 長い名前を最後まで読める。色だけに頼らない |
| 単一選択の一覧の高さは一覧側（`bounded-scroll-area`）で決め、層全体は実寸で測る | 層に max-height を掛けると実寸の測り直しで高さが揺れる |
| 複数選択の層の下部の行は、左に「N 件選択中」（折り返さない）、右に操作の組（「表示中をすべて選択」「クリア」「完了」。`sm`。ボタンの間は `gap-text`。#5465）。層が 28rem 以上なら 1 行、狭いときは件数の文と操作の組を 2 段にする（操作の組は分けない。#2091） | 件数の文が 2 行に折り返し「完了」が次の行へ落ちない |
| **閉じたボタンに虫眼鏡（`Search`）を付けない。** ボタンは値（未選択なら placeholder・「未選択」）と開閉の印（`ChevronDown`）だけを出し、虫眼鏡は開いた層の中の検索欄（`SearchField`）だけが持つ（#1771。#5267 で複数選択も同じ） | ボタンで開き、層の中で検索する選択欄の一般的な形。ボタンは文字を打てる欄ではなく、虫眼鏡を付けると検索欄に見え、開くと虫眼鏡が 2 つ縦に並ぶ |

- 層の幅の計算は `packages/ui/tests/searchable-popover-layout.test.ts`、実ブラウザの幅・下部の行・位置は共通の e2e の検査 `measureSearchablePanels` と `expectedSearchablePopoverWidth`（`packages/ui/e2e/layout-checks.ts`。RAG の `expectSearchablePanelFits`・Agent の `agent-data-scope.spec.ts`）（#2091・#5267）。
- 単体テストは `packages/ui/tests/searchable-select.test.tsx`（300 件の画面側の絞り込み・`remote`・↑↓/Enter/Esc/Tab・IME の `compositionstart`〜`compositionend` と確定の Enter・chip・hideable・件数の読み上げ・ボタンの名前）。
- 実ブラウザは RAG `e2e/knowledge-base-searchable-select.spec.ts`（モックで 300 件と 120 件。評価・文書インデックス・アップロード・検索・回答プロファイル、desktop / 375px、ライト / ダーク）。
- 製品の置き換え: RAG（文書インデックスの絞り込み、アップロードの登録先、検索・回答プロファイルの参照 KB、品質評価、文書詳細の所属先、RAG 検索・チャットの対象の検索・回答プロファイル（#635 で単一選択の `SearchableSelectField` に統一））。RAG 固有の `MultiSelectCombobox` は削除した。
- `leadingIcon`（任意。#635、#1771 で用途を限った）: 単一選択のボタンの先頭に 16px のアイコン（読み上げない）を出す。**対象の種類を表すアイコン（`Database`・`Bot` など）にだけ使い、虫眼鏡（`Search` 系）は渡さない**（adherence の lint が検出する。上の表）。#635 の RAG の対象の検索・回答プロファイルと NL2SQL のチャットの業務プロファイルの `leadingIcon={Search}` は #1771 で外し、3 製品の単一選択はどれもボタンにアイコンを持たない。

---

## TargetSelectField / targetOptions — **新規**（#7501）

検索・回答プロファイル / 業務プロファイル / 業務 Agent を 1 つ選ぶ欄。中身は `SearchableSelectField` で、幅・並び・候補の中身をここで決める（決定は [D-7501](../../../docs/decisions/D-7501-target-select-field.md)）。製品は対象の一覧と文言だけを渡す。

```tsx
import { FilterSelect, targetOptions, TargetSelectField, type SelectTarget } from "@production-ready/ui";

// SelectTarget: { id, name, description?, meta?, isDefault? }
<TargetSelectField
  placement="form"                  // "form": 上のラベル・md・lg ／ "composer": 読み上げだけのラベル・sm・full（質問の入力欄のすぐ上）
  id="evaluation-agent"
  label="業務 Agent"
  targets={agents.map(agentTarget)}
  value={agentId}
  onValueChange={setAgentId}
  labels={searchableSelectLabels()}
/>

// 一覧の絞り込み: 「すべて」の後ろに同じ並び・同じ中身の候補を置く
<FilterSelect searchable width="md" options={[{ value: "", label: "すべて" }, ...targetOptions(targets)]} /* ほか */ />
```

- 並びは既定の対象（`isDefault`）が先頭、ほかは名前の順（`sortByName`）。渡した一覧は並べ替えないので、画面が最初に選ぶ対象は変わらない。
- 候補は名前の下に説明（1 行。空なら出さない）、右端に `meta`（RAG の「参照 KB N 件」）。名前と説明のどちらの文字でも絞り込める。`FilterSelect` は `meta` を出さない。
- 同じ名前（大文字と小文字・空白などの違いだけも含む）の対象が 2 つ以上あるときだけ、名前に ID を添える（「名前（ID）」）。業務 Agent は同じ名前を断らない（断ると、見えない業務 Agent があることが分かる）ので、選択肢と選んだ後の欄で見分ける（#7989）。
- 製品の対象への変換は 1 か所ずつ: RAG `searchAnswerProfileTarget`、NL2SQL `profileTarget`（分類は名前に添える）、Agent とチャット `agentTarget`（`@production-ready/system-settings/agent-chat`）。
- Select AI の DB プロファイル・ナレッジベース・モデル・版は対象ではない（`SearchableSelectField` / `SelectField` のまま）。
- 単体テストは `packages/ui/tests/target-select-field.test.tsx`。

---

## RadioOptionGroup — **新規**（#5340）

名前と説明を持つ選択肢から 1 つを選ぶラジオの群。仕様と理由は README §4「`RadioOptionGroup`」。

```tsx
import { RadioOptionGroup } from "@production-ready/ui";

<RadioOptionGroup<"fast" | "accurate">
  id="sample-method"
  legend={t("sample.method.legend")}
  options={[
    { value: "fast", label: t("sample.method.fast"), description: t("sample.method.fastDescription") },
    { value: "accurate", label: t("sample.method.accurate"), description: t("sample.method.accurateDescription") },
  ]}
  value={method}
  onValueChange={setMethod}
  disabled={running}
/>
```

- props: `legend`・`helper`・`error`・`required`（`Fieldset` と同じ）、`options`、`value`（未選択は `null`）、`onValueChange`、`disabled`（群の全体）、`id`（各ラジオの id は `${id}-${value}`）、`name`（省略時は `id`）、`testId`（選択肢の並びの要素）。
- `options` の項目: `value`・`label`（読み上げの名前はこれだけ）・`description`（複数の行・選べない理由を含めてよい）・`disabled`（この選択肢だけ）・`icon`（名前の左の lucide）・`badges`（名前の横。説明の前に `aria-describedby` で結ぶ）・`trailing`（行の右の独立した操作。label の外で、押しても選ばない）・`inputData`（input の `data-*`）（#5343）。
- 読み込み中は `<RadioOptionGroupSkeleton legend helper count />`（`aria-busy` と名前は置く側の要素に付ける）。
- 製品でラジオの行・選んだ行の枠と地・44px・列の数を手書きしない（1 枚は 20〜40rem で、列の数は置き場所の幅で決まる。#7523）。

---
