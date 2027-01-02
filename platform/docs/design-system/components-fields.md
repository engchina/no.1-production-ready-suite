---
title: "共有 UI の部品の参照: 入力欄・選択欄"
version: 1.7.0
status: approved
owner: platform
created: 2026-12-07
updated: 2027-01-02
---

# 共有 UI の部品の参照: 入力欄・選択欄

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## SecretField — **新規**（#296）

API key・パスワード・token など、**保存済みの値を画面に出さない** secret の入力欄です。システム設定のモデル設定（API key）・データベース設定（DB パスワード / Wallet パスワード）・外部 parser の接続（API key）・Agent の MCP 接続（API キー / OAuth Client Secret）・NL2SQL の DeepSec（DATA USER パスワード）が使います（#296・#6255）。製品で secret の入力欄を再実装しないでください。

| 決めたこと | 理由 |
|---|---|
| ラベルの行の右端に「保存済み / 未設定」を `StatusBadge`（`success` / `neutral`、アイコン付き）で出す。段の幅（`width`）の欄では、ラベルの行の幅を入力欄の段の幅にし（行の中身が入らなければ広げる）、バッジの右端を入力欄の右端にそろえる。補足（`helper`・`SECRET_KEEP_HINT`）で外枠が広がっても変えない（#6315） | 保存済みかどうかは値を見せずに伝える必要がある。色だけに頼らない（`StatusBadge` の規約）。ラベルの行が外枠いっぱいだったため、補足のある欄・保存済みの欄だけバッジがセルの右端に離れ、隣の欄とそろわなかった |
| placeholder に偽のマスク（`********` など）を置かない。保存済みのときは placeholder を出さないか、変更の手順を文で書く。値の形の例は `sk-xxxx…` のように `x` で書く（#6253） | `*` の字形は行の上の方に描かれ、欄の中央からずれて見える。偽のマスクは入力済みの値に見え、入力が要るかを誤解させる。保存済みかどうかはバッジ、空欄で保存したときの扱いは helper が示す |
| 入力欄は `TextField` と同じ高さ（`--field-height`）・枠線・フォーカス表示。既定はマスク（`type="password"`）、`autoComplete="off"`・`spellCheck={false}` | 2 列の grid で隣の `TextField` と上端・高さをそろえる。secret をブラウザの補完・スペルチェックへ渡さない |
| 表示の切り替えは入力欄の直後の共有 `Button`（`ghost` + `iconOnly`、`Eye` / `EyeOff`）。`aria-label` は「〜を表示 / 〜を隠す」 | アイコンだけのボタンには `aria-label` が要る。`#id + button` で引ける構造を 3 製品の E2E が使う |
| 保存済みの値をサーバーから取り出す間（`revealPending`）は、切り替えが `loading`（共有 `Spinner`）になり押せない | ボタンの loading の規約と同じ。取得中の `aria-label`（例:「DB パスワードを取得中」）は `revealPendingLabel` で渡す |
| 保存済みの値の削除は `clearOption` のチェックボックスで、**入力欄の直下**に出す（保存済みのときだけ）。指定中は入力欄と切り替えを無効にする | 削除の指定と対象の入力欄を近くに置く。削除と新しい値の入力を同時に受け付けない |
| 保存済み（`hasSavedSecret`）で削除の指定をしていないとき、helper の末尾に共通の 1 文「空欄のまま保存すると、保存済みの値を保持します。」（`SECRET_KEEP_HINT`）を部品が出す。呼び出し側は保持・状態の説明を書かず、`helper` には用途など**状態で変わらない文**だけを渡す。ラベルを繰り返すだけの説明は書かない。空欄では保存できない画面（保存ボタンが空欄で押せない）は `keepsSavedOnBlank={false}` で出さない（#6255） | 3 製品の 8 か所が保存済みの説明を別々に書き、詳しさ（状態・保持・削除の手順）、言い方（「保持します」「使い続けます」「変更する場合だけ入力」）、置き場所（helper・placeholder）がそろわず、書き忘れた欄もあった。保存済みかどうかはバッジ、削除は直下のチェックボックスが示す。削除の指定中は保持しないので出さない |
| 削除の指定・取り出し・保存は呼び出し側が持つ | `packages/ui` は API と業務語彙を知らない。文言はすべて翻訳済みの文字列で渡す |

```tsx
<SecretField
  id="enterprise-api-key"
  label="API key"
  value={draft.api_key}
  onValueChange={(value) => update("api_key", value)}
  visible={apiKeyVisible}
  onVisibleChange={setApiKeyVisible}
  hasSavedSecret={draft.has_api_key}
  savedLabel="保存済み"
  notSetLabel="未設定"
  showLabel="API key を表示"
  hideLabel="API key を隠す"
  clearOption={{ label: "保存済み API key を削除する", checked: draft.clear_api_key, onCheckedChange: updateClear }}
/>
```

### SecretField の props

```ts
import type { ReactNode, Ref } from "react";

export interface SecretFieldClearOption {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

export interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  hasSavedSecret: boolean;
  savedLabel: string;
  notSetLabel: string;
  showLabel: string;
  hideLabel: string;
  /** 省略すると内部の状態で切り替える。 */
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
  revealPending?: boolean;
  revealPendingLabel?: string;
  revealError?: string | null;
  helper?: ReactNode;
  error?: string;
  placeholder?: string;
  /** aria-required と RequiredBadge。required だけで「必須」を出す（requiredLabel は条件付きの必須の文言だけ上書き。#531）。 */
  required?: boolean;
  requiredLabel?: string;
  disabled?: boolean;
  /** hasSavedSecret のときだけ表示する。 */
  clearOption?: SecretFieldClearOption;
  autoComplete?: string;
  /** 空欄で保存すると保存済みの値を保持する欄か（既定 true）。false なら SECRET_KEEP_HINT を出さない。 */
  keepsSavedOnBlank?: boolean;
  /** input の maxLength。 */
  maxLength?: number;
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

/** 保存済みのとき helper の末尾に出す共通の 1 文（#6255）。 */
export declare const SECRET_KEEP_HINT: string;

/** @dsComponent */
export declare function SecretField(props: SecretFieldProps): JSX.Element;
```

- 補足・エラー・取り出しの失敗の id は `${id}-hint` / `${id}-error` / `${id}-reveal-error`、削除のチェックボックスは `${id}-clear` です。
- 保存の操作行は `FormActionBar`（UX 契約 buttons §5.2.1）に置きます。`<form>` の中の保存は、`FormActionDescriptor` の `type: "submit"` で form の送信（Enter による暗黙の送信と `onSubmit` の検証）をそのまま使えます（既定は `type="button"`）。

---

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

## ExecutionConfirmationField — **新規**（#379）

破壊的な操作の **実行確認語（type-to-confirm）** の入力欄です。NL2SQL の `ExecutionConfirmationField`（製品のコード、14 か所で使用）と、system-settings のシステムテーブルの確認語欄（#325 で作ったコピー）を `packages/ui` に一本化しました。Agent の実行時スナップショットの置換の確認語もこれに置き換えました。**製品で確認語の入力欄を再実装しないでください。**

| 決めたこと | 理由 |
|---|---|
| 面は中立（`--color-surface-sunken` + `--color-border`）。入力前は danger 色を使わない | 操作前から赤いと、エラーが起きているように見える（README §4「確認語欄（実行確認語）の色」、UX 契約 messaging §3.5） |
| 見出しの行に「入力条件: `{phrase}`」と状態のバッジ（未入力 / 不一致 / 確認済み）。バッジは `aria-live="polite"` | 状態を色だけで示さない。入力の結果を読み上げで知らせる |
| 確認語は等幅・太字で、区切り（`.` / `_` / `$` / `#` など）の直後で折り返す（共有の `IdentifierText`。#6299） | 識別子（`ADMIN_EXECUTE`・`OWNER.OBJECT`）を読み違えない。375px でも横にはみ出さない |
| 一致しない語を入れたときだけ `aria-invalid="true"`、説明文とバッジを danger 色にする | 空白だけの入力は未入力として扱う |
| 入力欄は下の操作行（実行・取消）と同じ lg（`--control-height-lg` の 40px、タッチ端末は 44px。#613 で 44px 固定から変更）、`required` / `aria-required`、説明を `aria-describedby`。自動補完・自動修正・スペルチェックをしない。フォーカス中は枠線を `--color-danger-fg` にする（ring は重ねない） | 操作行と同じ高さの段にそろえる（README §4「操作部品の高さと幅」）。確認語は手で入力させる |
| 実行 / キャンセル等の操作は `actions` で渡し、区切り線（`border-t`）の下に置く。640px 未満は縦に並べる | 確認語と実行を 1 つの区画にまとめる（README §4「カード内の操作行」） |
| **一致の判定は呼び出し側**（`confirmed`）。前後の空白を許すかどうかは製品が決める。**確認語の値は、固定なら `ADMIN_EXECUTE`、対象が 1 つでその名前を入れさせる操作は対象の名前**（[D-7448](../../../docs/decisions/D-7448-one-confirmation-word.md)） | backend の確認と同じ規則で判定するため。`packages/ui` は業務の語を知らない |
| 文言は `labels` で差し替える。未指定の項目は既定（`DEFAULT_EXECUTION_CONFIRMATION_LABELS`：実行確認語 / 必須 / 入力条件: {phrase} / 未入力 / 不一致 / 確認済み） | 3 製品で同じ語をそろえる。製品固有の見出し（Agent の「確認入力」）や system-settings の上書き可能な文言は `labels` で渡す |

```tsx
<ExecutionConfirmationField
  value={confirmation}
  onChange={setConfirmation}
  confirmed={confirmation.trim() === "ADMIN_EXECUTE"}
  expectedLabel="ADMIN_EXECUTE"
  helper="ADMIN_EXECUTE を入力すると実行できます。"
  disabled={running}
  actions={
    <>
      <Button variant="danger" size="lg" className="w-full sm:w-auto" icon={Play} loading={running} disabled={!confirmed}>
        実行
      </Button>
      <ClearActionButton label="入力をリセット" size="lg" className="w-full sm:w-auto" onClick={clear} />
    </>
  }
/>
```

### ExecutionConfirmationField の props

```ts
export interface ExecutionConfirmationLabels {
  label: string;     // 見出し。既定「実行確認語」
  required: string;  // 必須のタグ。既定「必須」
  expected: string;  // `{phrase}` の位置に確認語を差し込む。既定「入力条件: {phrase}」
  pending: string;   // 既定「未入力」
  mismatch: string;  // 既定「不一致」
  confirmed: string; // 既定「確認済み」
}

export interface ExecutionConfirmationFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** 一致の判定は呼び出し側。 */
  confirmed: boolean;
  expectedLabel: string;
  /** 既定は expectedLabel。 */
  placeholder?: string;
  helper: ReactNode;
  disabled?: boolean;
  /** 既定は useId。E2E やページ内リンクで引くときだけ渡す。説明の id は `${id}-helper`。 */
  id?: string;
  labels?: Partial<ExecutionConfirmationLabels>;
  actions?: ReactNode;
  className?: string;
}

/** 表示の区分（空白だけは pending）。 */
export declare function executionConfirmationStatus(value: string, confirmed: boolean): "pending" | "mismatch" | "confirmed";

/** @dsComponent */
export declare function ExecutionConfirmationField(props: ExecutionConfirmationFieldProps): JSX.Element;
```

- ルート要素は `data-testid="execution-confirmation-field"` と `data-confirmation-status`（`pending` / `mismatch` / `confirmed`）を持ちます。3 製品の E2E はこの testid で確認語欄を引きます。
- `actions` の実行ボタンを一致するまで無効にし、使えない理由として説明（`helper`）を読み上げるときは、`id` を渡し、ボタンの `aria-describedby` に `${id}-helper` を一致しない間だけ指定します（例: Agent の実行時スナップショットの置換。#426）。
- 確認語はページを離れる・戻るとき、対象や入力が変わったときに呼び出し側で空に戻します（UX 契約 workspace-state.md）。

---

## TextField — 変更（#384）

先頭アイコン（`leadingIcon`）・後置スロット（`trailing`）・クリア（`onClear`）を足しました。検索欄は製品で手書きせず、これで作ります（決めたことの表は README §4「`TextField` の先頭アイコン・後置スロット」）。既存の props・id・aria は変えていません。

```tsx
import { TextField } from "@production-ready/ui";
import { Search } from "lucide-react";

// 一覧の絞り込みの検索欄は TextField ではなく SearchField で作る（components-lists.md の「SearchField」、#535）。

// 重い検索の質問欄（明示的に実行する）: Enter の判定は IME 対応の isSubmitEnter
<TextField
  id="search-test-query"
  label={t("knowledgeBases.searchTest.title")}
  labelHidden
  value={query}
  onValueChange={setQuery}
  onKeyDown={(e) => { if (isSubmitEnter(e)) void submit(); }}
  leadingIcon={Search}
/>

// lg の Button と同じ行に並べる質問欄
<div className="flex flex-col gap-action sm:flex-row">
  <TextField id="search-query" label={t("nav.search")} labelHidden size="lg" leadingIcon={Search}
    value={query} onValueChange={setQuery} className="min-w-0 flex-1" />
  <Button size="lg" icon={Search} loading={busy}>{t("search.button")}</Button>
</div>

// 単位・件数などの後置
<TextField id="limit" label="取得件数上限" inputMode="numeric" value={limit} onValueChange={setLimit}
  trailing={<span className="px-frame text-sm text-fg-muted">件</span>} />
```

### TextField の props（追加分）

```ts
export type TextFieldSize = ControlSize; // "sm" | "md" | "lg"（#613）

export type TextFieldProps = {
  /** label を sr-only にする（検索欄だけ。フォームの入力欄では使わない）。 */
  labelHidden?: boolean;
  /** 高さ。sm 32px / md 36px（既定）/ lg 40px（--control-height-*）。タッチ端末は 44px。同じ行の Button と同じ size にする。 */
  size?: TextFieldSize;
  /** 幅（xs / sm / md / lg / full。既定は親の幅いっぱい）。sm 未満は全幅（#613）。 */
  width?: FieldWidth;
  /** 先頭の 16px のアイコン（lucide-react）。aria-hidden・pointer-events: none。 */
  leadingIcon?: LucideIcon;
  /** 末尾の任意の要素（単位・件数・ボタン）。実際の幅だけ文字の右の余白を空ける。 */
  trailing?: ReactNode;
  /** 値を消す。値があるときだけクリアボタンを出し、Escape でも消す。value を制御して使う。 */
  onClear?: () => void;
  /** クリアボタンの読み上げ名と Tooltip（翻訳済み）。onClear と一緒に渡す。 */
  clearLabel?: string;
  // …既存の id / label / helper / error / required / requiredLabel / className / inputClassName / onValueChange / ref
} & Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "required" | "size">;
```

| 決めたこと | 理由 |
|---|---|
| 入力欄を常に `div.relative` で包み、先頭アイコンは入力欄の**後ろ**（DOM 上）に置いて `peer-disabled:` で色を変える | クリアボタンの出し入れで入力欄が作り直されない（フォーカスと IME の変換を失わない）。`peer` は前の兄弟にしか効かない |
| 後置スロットは枠線まで含めた右端（`inset-y-0 right-0`。`SecretField` の表示切替と同じ）。幅は `ResizeObserver` で測り、入力欄の `padding-right` にする。測る前（SSR・初回）は `pr-[var(--field-height)]`（四角のボタン 1 つ分） | 幅の決まらない要素でも文字と重ならない。スロットのボタン（クリア・`SearchableMultiSelect` の一覧の開閉）が入力欄と同じ高さ（md 36px・タッチ端末 44px）になる。以前の枠線の内側（`inset-y-px right-px`）では 2px 低かった（#1132） |
| スロットのボタンは `TEXT_FIELD_TRAILING_BUTTON_CLASS`（`h-full` の正方形・外側の角だけ `rounded-r-control`・`bg-clip-padding`） | 枠線は透明のまま地を枠線の内側だけに塗るので、ホバーの地が入力欄の枠線に重ならず、見た目は枠線の内側に収まる |
| クリアボタンは `aria-controls` で入力欄を指し、`mousedown` を止める。押したら `onClear()` の後に入力欄へ `focus()` | ボタンが消えてもフォーカスが body に落ちない。blur で確定する検索欄が消す前の値を確定しない |
| 強制カラーモードでは、スロットのボタンの輪郭の上・右・下が入力欄の枠線とちょうど重なり、左の区切りだけが増える（クリアの左に並ぶ一覧の開閉は、右を `Canvas` にする） | Button は強制カラーモードで輪郭を出すが、入力欄の枠線と二重の線にしない |
| `type="search"` の `::-webkit-search-cancel-button` / `::-webkit-search-decoration` を `appearance: none` | 共有のクリアと二重にしない（README §7 #33） |

- 純粋関数 `hasTextValue` / `shouldClearOnEscape` / `clearTextField` と class の組み立ては `packages/ui/tests/text-field-slots.test.tsx` が確かめます（パッケージのルートからは export しません）。実ブラウザは RAG の `e2e/feedback.spec.ts`（desktop / 375px の高さ・角丸・アイコン・クリア・Tab 順・Escape、強制カラーモードのタブ）。
- 検索欄の E2E は `getByRole("searchbox" | "textbox", { name })` で引きます。先頭アイコンは入力欄の親（`xpath=..`）の `[data-text-field-slot="leading"]`、後置は `[data-text-field-slot="trailing"]` です。

---

## TextField — 候補（`suggestions`、#547）

候補から選べて、候補に無い値もそのまま入力できる入力欄（editable combobox）。RAG の文書の分類（大・中・小分類）で、保存済みの値を候補に出して表記の揺れを防ぐために足しました。既存の props・id・aria は変えていません。

```tsx
<TextField
  id="document-classification-large_category"
  label={t("documents.classification.large_category")}
  value={value}
  onValueChange={setValue}
  suggestions={options?.large_categories}   // 翻訳しないデータの値。空・未指定なら普通の入力欄
/>
```

| 決めたこと | 理由 |
|---|---|
| 候補の一覧は独自の listbox ではなく、ネイティブの `<datalist>`（入力欄の `list`） | キー操作（↓ で開く・Enter で選ぶ）・読み上げ（role=combobox）・モバイルの候補表示・`color-scheme` によるダークテーマを OS / ブラウザに任せる。`type="date"` の日付選択と同じ扱いで、選んだ値は普通の入力と同じく `onChange` / `onValueChange` に届く |
| 候補があるときだけ `list` と `autoComplete="off"`（呼び出し側の `autoComplete` が優先） | ブラウザの入力履歴を候補に混ぜない。候補が無いときは従来と同じ入力欄 |
| `list` 属性は props で受け取らない（`TextFieldProps` から除く） | datalist の id は `useId` で作り、ほかの入力欄の候補と取り違えない |

- 候補の一覧の見た目（ポップアップ）はブラウザが描くため、トークンの色・角丸にはなりません（日付選択と同じ）。候補を絞り込む・複数選ぶ・候補に無い値を拒む入力は、この部品ではなく `SelectField` や `SearchableSelectField` / `SearchableMultiSelect`（#578）の型です。
- テストは `packages/ui/tests/text-field-slots.test.tsx`（datalist との結び付き・`autocomplete`）、実ブラウザは RAG の `e2e/structure-explainability.spec.ts`（文書詳細の分類、desktop / 375px、light / dark）。

---

## 入力の目的（`autocomplete`）と認証の入力（WCAG 1.3.5・3.3.7・3.3.8、#6303）

利用者が自分の情報を入れる欄には入力の目的を `autoComplete` で渡し、ブラウザ・パスワード管理ツール・支援技術が値を補えるようにする（1.3.5）。ログインと流れの中の入力で、覚えている値の書き写し・同じ値の再入力を求めない（3.3.7・3.3.8）。共有の `TextField` / `SecretField` は渡した `autoComplete` をそのまま `<input>` に付ける。

| 欄 | `autoComplete` | 理由 |
|---|---|---|
| ログインのユーザー ID | `username` | 利用者自身のアカウントの ID。パスワード管理ツールが ID とパスワードを組で入れる |
| ログインのパスワード・パスワード変更の「現在のパスワード」 | `current-password` | 保存したパスワードを入れられる（覚えて書き写させない。3.3.8） |
| パスワード変更の新しいパスワードと確認 | `new-password` | 管理ツールが強いパスワードを作って両方に入れられる。確認の再入力はセキュリティのための例外（3.3.7） |
| 管理者がほかの利用者の ID を入れる欄（ユーザーの作成） | `off` | 管理者自身の ID・パスワードを補完させない（1.3.5 は入れる人自身の情報だけが対象） |
| 管理者が決める一時パスワード | `new-password` | 管理者自身の保存したパスワードを入れさせない |
| secret（API キー・トークン・接続のパスワード。`SecretField`）・候補のある欄（`suggestions`）・一覧の検索欄 | `off`（部品の既定） | 秘密の値と入力履歴をブラウザの補完に渡さない |

- **認証の欄で貼り付け・自動入力を止めない**（3.3.8）。`onPaste` / `onCopy` で `preventDefault` しない、`readOnly` を外すまで入力させない仕掛けを作らない、パスワードの欄を `type="password"` 以外（文字を 1 つずつ入れる欄など）で作らない。パズル・画像の文字の書き写しなどの認知の確認を足さない。
- **同じ流れで入れた値をもう一度入れさせない**（3.3.7）。段を分けた操作では、前の段で入れた値・選んだファイルを次の段で再入力させない（NL2SQL の表の取込は段の表示があっても欄を 1 つの画面に並べ、値を残したまま確認と実行へ進む）。送信の失敗・検証のエラーでも入力を消さない（[messaging.md](../ux-contracts/messaging.md) の保存の失敗と同じ）。危険な操作の確認語（`ExecutionConfirmationField`）は前に入れた値の再入力ではない。
- **検査**: 単体テスト `platform/packages/system-settings/tests/auth-input-purpose.test.tsx`（ログインとパスワード変更の欄の `autocomplete`、貼り付けを止めないこと）。

## TextareaField — 新規（#584）

複数行の入力欄。3 製品が `<textarea>` を手書きしていて、地（`bg-surface` / `bg-surface-sunken`）・角丸（`rounded-md`）・余白・フォーカスの枠線・disabled の見た目（`opacity-50` など）・ラベルと必須とエラーの付け方・文字数の表示が画面ごとに違いました。`TextField` と同じ見た目と API の部品にそろえます。

```tsx
import { TextareaField } from "@production-ready/ui";

<TextareaField
  id="search-answer-profile-system-prompt"
  label={t("searchAnswerProfiles.field.systemPrompt")}
  helper={t("searchAnswerProfiles.field.systemPromptHelper")}
  value={prompt}
  onValueChange={setPrompt}
  rows={3}
/>

// 必須・エラー・文字数（上限があれば「12 / 1,000」。関数で翻訳済みの文言にできる）
<TextareaField id="faq-answer" label={t("faq.answer")} required error={errors.answer} maxLength={20000}
  showCount={(count) => t("faq.answerCount", { count })} value={answer} onValueChange={setAnswer} />

// SQL・JSON・プロンプトの雛形は等幅。読み取り専用のプレビューは resize="none"
<TextareaField id="preview" label={title} labelHidden readOnly monospace resize="none" value={json} />
```

| 決めたこと | 理由 |
|---|---|
| 枠線・角丸・地・フォーカス・disabled・read-only は `TextField` と同じ class（`fieldControlClass`）。上下の余白は `py-2`、行間は `leading-relaxed` | 1 行の入力欄と並べても同じ部品に見える。read-only は `bg-surface-sunken`（プレビュー）、disabled は `bg-surface-disabled`（`opacity` で薄めない） |
| 既定 `rows={3}`（半端な値〔3.5 など〕は高さを行の高さ × 行数にする。#2008）・縦だけ伸ばせる（`resize-y`）。`resize="none"` で固定 | 横に伸ばすと列の幅を崩す。高さは `rows` で決める |
| `monospace` は `--font-mono` の 12px | SQL・JSON・プロンプトの雛形を画面ごとに `font-mono text-xs` で書いていた |
| `surface="code"` は暗いコードの面（`data-surface="code"`）・等幅で、read-only でもコードの地のまま | 生成した SQL などの読み取り専用の表示。`bg-surface-sunken` はコードの面で定義し直されず、明るい地に明るい文字になるため |
| `showCount` は `maxLength` があれば「現在 / 上限」、無ければ「n 文字」。右下に `tabular-nums` で置き、補足と同じく `aria-describedby` で結ぶ（`aria-live` にしない） | 打鍵ごとに読み上げると入力の邪魔になる。欄に入ったときに上限と一緒に読める |
| 必須は `required`（`aria-required` と「必須」のタグ）、エラーは `error`（`aria-invalid`・枠線の色・欄の直下の `FieldError`） | `TextField` と同じ（README §4「必須の表示」、UX 契約 messaging.md §3.2.1） |
| 条件付きの必須は `requiredAnnouncedByControl={false}`（`aria-required` を付けず、`requiredLabel` のタグをラベルの一部として読ませる） | 「「違う」のとき必須」のように常に必須ではない欄で、条件を読み上げに残す（`FieldLabel` の同名の prop と同じ） |
| `autoGrow` を渡した欄だけ、高さを入力の量に合わせる（#7299。既定は伸ばさない）。最小は `rows`、上限は `textareaClassName` の `max-h-*` で、超えたら欄の中でスクロールする。動きは付けない | 長い質問を、手で広げずに全体を見ながら書ける。使うのはチャットの入力欄（`ChatComposer`）と NL2SQL の SQL 生成の質問。設定の画面の欄は、打つたびに下の欄が動くと読みにくいので伸ばさない |
| 高さは値が変わるたびに測る（`useTextareaAutoGrow`）。`field-sizing: content` は使わない | 質問テンプレートの挿入・送信の後の空・下書きの復元・日本語の変換中も同じに扱う。`field-sizing` は対応しないブラウザーがあり、2 つの計算を持つと高さがずれる |
| `autoGrow` の欄のつまみ: 手で変えた高さは**欄が空になるまで**（送信など）保ち、空になったら自動に戻る。つまみは上限より大きくできる | 手で決めた高さを、続きを書いただけで戻さない。次の質問は最小の高さから書ける |

- adherence の lint が製品の JSX の `<textarea>` を検出します（`design-system/restricted-syntax`）。例外は元の文書の表を再現して編集するグリッドのセルなど、`TextareaField` で表せない所だけで、理由を添えて `eslint-disable-next-line` で局所的に除外します。
- 単体テストは `packages/ui/tests/textarea-field.test.tsx` と `textarea-auto-grow.test.tsx`、lint の規則は RAG の `src/design-system-adherence.test.ts`。

---

## 必須の表示: RequiredBadge — 変更 / FieldLabel・FieldLegend・Fieldset — **新規**（#531）

3 製品と system-settings のフォームで、必須の欄の見せ方と読み上げを 1 通りにします。仕様と判断の理由は README §4「必須の表示」、画面の振る舞い（未入力のエラー・フォーカス）は UX 契約 `messaging.md` §3.2.1。

```tsx
import { FieldLabel, FieldLegend, Fieldset, SelectField, TextField } from "@production-ready/ui";

// 1 行の入力・選択・secret: required だけで「必須」のタグと aria-required が付く（requiredLabel の既定は「必須」）
<TextField id="profile-name" label={t("profiles.field.name")} required value={name} onValueChange={setName}
  error={nameError ?? undefined} />
<SelectField id="region" label={t("settings.oci.region")} required value={region} options={regions} onValueChange={setRegion} />
// 条件付きの必須だけ文言を上書きする（別の見た目を作らない）
<TextField id="compartment" label={t("settings.model.compartment")} required requiredLabel={t("settings.model.requiredInOci")} />

// textarea・ファイル選択・独自の入力: FieldLabel + 入力の aria-required（タグは読み上げない）
<FieldLabel htmlFor="direct-sql" label={t("directSql.field.sql")} required />
<textarea id="direct-sql" aria-required="true" aria-invalid={Boolean(sqlError)} aria-describedby={sqlError ? "direct-sql-error" : undefined} />
<FieldError id="direct-sql-error" message={sqlError} />

// aria-required を持てない独自の入力（グリッドの選択など）: タグを読み上げ対象に残す
<FieldLabel htmlFor="scope-grid" label={t("search.scope")} required requiredAnnouncedByControl={false} />

// チェックボックスの群・複数選択: Fieldset（role=group）。必須は legend の中のタグで伝える
<Fieldset id="user-roles" legend={t("security.users.roles")} required helper={t("security.users.rolesHelper")}
  error={rolesError}>
  {roles.map((role) => <label key={role.code}><input type="checkbox" … /> {role.name}</label>)}
</Fieldset>

// ラジオ: role="radiogroup" で aria-required を群に付ける（タグは読み上げない）
<Fieldset id="scope-mode" legend={t("deepsec.scope.mode")} role="radiogroup" required>…</Fieldset>

// 選択肢のレイアウトを自分で組む fieldset は FieldLegend だけを使ってよい
<fieldset><FieldLegend required>{t("deepsec.targets")}</FieldLegend>…</fieldset>
```

### props

```ts
/** 既定の文言「必須」。packages/ui が持ち、3 製品で同じ語にそろえる。 */
export const DEFAULT_REQUIRED_LABEL = "必須";

export function RequiredBadge(props: {
  /** 既定「必須」。 */
  label?: string;
  className?: string;
  /** 入力側の aria-required が必須を伝えるときは true（二重読み上げを避ける）。 */
  "aria-hidden"?: boolean;
}): JSX.Element;

type RequiredProps = {
  required?: boolean;
  /** 既定「必須」。条件付きの必須（「OCI 運用時必須」）だけ上書きする。 */
  requiredLabel?: string;
  /** 入力・群が aria-required で伝えるなら true（タグは aria-hidden）。FieldLabel の既定 true、FieldLegend の既定 false。 */
  requiredAnnouncedByControl?: boolean;
};

export function FieldLabel(props: {
  id?: string;
  htmlFor: string;
  label: ReactNode;
  className?: string;
  /** タグの後ろに置く要素。 */
  children?: ReactNode;
} & RequiredProps): JSX.Element;

export function FieldLegend(props: { id?: string; children: ReactNode; className?: string } & RequiredProps): JSX.Element;

export type FieldsetProps = {
  id?: string;
  legend: ReactNode;
  /** legend の直下の補足。fieldset の aria-describedby に結ぶ。 */
  helper?: ReactNode;
  /** 群の直下の FieldError（「〇〇を選択してください。」）。aria-describedby に結ぶ。 */
  error?: string | null;
  /** "radiogroup" のときだけ fieldset に aria-required / aria-invalid を付け、タグは読み上げない。 */
  role?: "radiogroup";
  className?: string;
  legendClassName?: string;
  children: ReactNode;
  required?: boolean;
  requiredLabel?: string;
};
```

| 決めたこと | 理由 |
|---|---|
| `requiredLabel` の既定を「必須」にし、`TextField` / `SelectField` / `SecretField` は `required` だけでタグを出す | 呼び出し側が毎回文言を渡す作りでは、渡し忘れた欄が見た目で必須と分からない（WCAG 3.3.2）。`packages/ui` は日本語の既定文言を持つ（「閉じる」「本文へスキップ」と同じ扱い） |
| `FieldLabel` / `FieldLegend` を `packages/ui` に置く（NL2SQL と system-settings が同じ実装を別々に持っていた） | TextField 以外の入力（textarea・ファイル選択・チェックボックスの群・ラジオ・独自の入力）でも、タグの位置・余白・読み上げの扱いを 1 か所で決める |
| `FieldLabel` のタグは既定で `aria-hidden`、`FieldLegend` のタグは既定で読み上げる | label に結ばれた入力は `aria-required` で「必須」と読まれるので、タグも読むと「必須、必須」になる。fieldset（role=group）は `aria-required` を持てない（WAI-ARIA 1.2）ので、legend の中の文字で伝える |
| `Fieldset` の `role="radiogroup"` では fieldset に `aria-required` を付け、タグを読み上げない | radiogroup は `aria-required` を持てるロール。群に入ったときに 1 回だけ伝える |
| 任意の欄には何も付けない。placeholder・ラベルの「(任意)」は lint で検出する | 必須だけを示せば、印の無い欄は任意と分かる（凡例が要らない）。placeholder は入力を始めると消える |

- 製品で `RequiredBadge` を直接ラベルに並べない（adherence の lint が検出する）。ラベルでない所（カードの見出しに付ける条件付きの必須など）に置く必要があるときだけ、理由を添えて局所的に lint を外す。
- 単体テストは `packages/ui/tests/required-field.test.tsx`（既定の文言・`aria-required`・タグの読み上げの扱い・任意の欄に何も付かないこと・`Fieldset` の `aria-describedby`）。lint の検出と許容の例は RAG `frontend/src/design-system-adherence.test.ts`。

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
- 製品の対象への変換は 1 か所ずつ: RAG `searchAnswerProfileTarget`、NL2SQL `profileTarget`（分類は名前に添える）、Agent とチャット `agentTarget`（`@production-ready/system-settings/agent-chat`）。
- Select AI の DB プロファイル・ナレッジベース・モデル・版は対象ではない（`SearchableSelectField` / `SelectField` のまま）。
- 単体テストは `packages/ui/tests/target-select-field.test.tsx`。

---

## OneTimeSecret — **新規**（#1805。Agent の #790 から共有へ移した）

発行・作成の直後に **1 回だけ** 見せる秘密（API キーなど）。起点の操作（「発行」の `FormActionBar`）の直下・カードの全幅に、success の `Banner` の中で読み取り専用の入力欄 + コピー + 「保管しました」を出す（messaging.md §10.1）。

```tsx
{created ? (
  <OneTimeSecret
    key={created.token}
    id="api-key-created-token"
    title="API キーを発行しました"
    description="このキーは今だけ表示します。…"
    label="API キー"
    value={created.token}
    copyLabel="コピー"
    copiedMessage="API キーをコピーしました"
    copyFailedMessage="コピーできませんでした。欄の文字を選択してコピーしてください。"
    doneLabel="保管しました"
    onDone={() => setCreated(null)}
  />
) : null}
```

| 決めたこと | 理由 |
|---|---|
| 秘密は読み取り専用の入力欄だけに出す。Toast・console・Banner の本文に入れない | Toast はスクリーンショット・通知の履歴・読み上げに残りやすい |
| コピーの失敗は秘密を含まない中立の文言を欄の直下に出し、欄の文字を選択する | 手でコピーできるようにする（クリップボードが使えない環境） |
| 「保管しました」で閉じる。閉じたら二度と出さない（秘密は保存していない） | 発行と保管の確認を 1 か所にする |

---

## 操作部品の高さと幅: `size` / `width` / `FieldActionRow` / `fieldControlClassName` — **新規**（#613）

入力欄・選択欄・ボタンの高さと、入力欄・選択欄の幅を部品の prop で決めます（規則は README §4「操作部品の高さと幅」）。製品は `h-*` / `min-h-*` / `w-*` を書かず、`touchTarget` を使いません（adherence の lint が検出する）。

```tsx
import { FieldActionRow, SelectField, TextField, TextareaField, fieldControlClassName } from "@production-ready/ui";

// 高さ: 同じ行の部品に同じ size（既定 md）。幅: 値の長さで選ぶ（grid のセルに置く欄は指定しない）
<SelectField id="retention" label="保存期間" value={v} options={o} onValueChange={set} size="lg" width="md" />
<Button size="lg" icon={Save}>保存期間を保存</Button>

// 入力欄と、その値への操作（送信・実行・取得）の行。操作は入力欄の下端にそろい、375px では下に全幅
<FieldActionRow actions={<RunStopButton size="lg" … />}>
  <TextareaField id="chat-composer" label="メッセージ" labelHidden rows={3.5} … />
</FieldActionRow>

// ネイティブの select / input を例外として残す画面（<optgroup> など。#631 で理由付きの lint の除外が要る）は、同じ見た目・高さ・幅のクラスを使う
<select className={fieldControlClassName({ size: "lg", width: "sm" })}>…</select>
```

```ts
export type ControlSize = "sm" | "md" | "lg";                 // 32 / 36 / 40px。タッチ端末は 44px
export type FieldWidth = "xs" | "sm" | "md" | "lg" | "full";  // 8 / 12 / 20 / 28rem / 100%。sm 未満は全幅

// TextField / SearchField / SecretField / SelectField / SearchableSelectField に追加
size?: ControlSize;   // 既定 md（SearchableSelectField は最小の高さ。長い名前は折り返して高くなる）
width?: FieldWidth;   // 既定なし（親の幅いっぱい）。入力欄・選択欄のボタンに付き、外枠はラベルの 1 行の幅まで広がる（#1746）

export function FieldActionRow(props: {
  children: ReactNode;   // 入力欄 1 つ（行の残りを埋める）
  actions: ReactNode;    // 操作（入力欄と同じ size の Button）。null / false なら操作の列を描かない（#631）
  footer?: ReactNode;    // 補足・エラー（欄の helper / error の代わり）
  fit?: boolean;         // 欄に xs〜lg の width を渡したとき true。欄はその幅のまま、操作を欄の直後に並べる（#1891）
  className?: string;
  "data-testid"?: string;
}): JSX.Element;

export function fieldControlClassName(options?: { size?: ControlSize; width?: FieldWidth; className?: string }): string;
export const CONTROL_HEIGHT_CLASS: Record<ControlSize, string>;      // h-[var(--control-height-*)]
export const CONTROL_MIN_HEIGHT_CLASS: Record<ControlSize, string>;  // min-h-[var(--control-height-*)]
export const FIELD_WIDTH_CLASS: Record<FieldWidth, string>;          // w-full sm:w-[var(--field-width-*)] sm:max-w-full（ラベルの無い欄・fieldControlClassName）
export function fieldWidthClass(width?: FieldWidth): string | undefined;
// ラベルを持つ欄（#1746）: 外枠 / 入力欄・選択欄のボタン / 補足・エラーの文
export const FIELD_BOX_WIDTH_CLASS: Record<FieldWidth, string>;                // w-full sm:w-fit sm:max-w-full（full は w-full）
export const FIELD_CONTROL_WIDTH_CLASS: Record<FieldWidth, string | undefined>; // sm:w-[var(--field-width-*)] sm:max-w-full（full は無し）
export const FIELD_TEXT_CONTAIN_CLASS: string;                                 // sm:[contain:inline-size]（外枠を広げない。1 行の上限は外枠が持つ。#2063・#5817）
export const FIELD_BOX_TEXT_WIDTH_CLASS: string;                               // w-full sm:w-auto sm:max-w-[calc(min(100%,60rem)+行の広げる幅)] sm:-mr-[行の広げる幅]（補足・エラーのある外枠は置いた枠の幅で 60rem まで。FormGrid の 2 列で行に 1 つの欄は置き場所の行の幅まで。#2063・#5817）
export const FIELD_BOX_TEXT_WIDTH_CONTAINER_CLASS: string;                     // w-full @md:w-auto @md:max-w-[…] @md:-mr-[…]（ツールバーの中の欄。scope="container"。viewport 版と同じ規則）
export const FIELD_BOX_TEXT_MIN_WIDTH_CLASS: string;                           // sm:min-w-[min(var(--field-width-md),100%)]（補足・エラーのある外枠の最小。横に並べる行で効く。#1891 段 5）
export const FIELD_BOX_TEXT_MIN_WIDTH_CONTAINER_CLASS: string;                 // @md:min-w-[min(var(--field-width-md),100%)]（ツールバーの中の欄。scope="container"）
export const FIELD_TEXT_MIN_WIDTH_REM: number;                                 // 20（補足・エラーを折り返す最小の幅）
export function labeledFieldWidthClasses(width?: FieldWidth, scope?: FieldWidthScope, hasText?: boolean): { box?: string; control?: string; text?: string };
```

| 決めたこと | 理由 |
|---|---|
| 高さのトークンを `--control-height-sm` / `md` / `lg`（32 / 36 / 40px）に一本化し、`--button-height-*` と `--field-height` はその別名にした | ボタンと入力欄が同じ値を参照するので、同じ `size` なら必ず同じ高さになる |
| タッチ端末（`pointer: coarse`）では 3 段とも 44px。**入力欄・選択欄も 44px**（以前は Button だけ） | タッチ端末で入力欄 36px・ボタン 44px とずれていた。Apple HIG 44pt / WCAG 2.5.5。画面幅ではなく入力方式で決める（マウスで狭いウィンドウを使うときは密度を保つ） |
| `touchTarget`（マウス環境でも 44px）は製品で使わない。`TextField` の `touchTarget` は削除 | 「入力欄の横の操作は 44px」の規則で、同じ画面の入力欄 36px と 44px が混ざっていた |
| 幅（段）は入力欄・選択欄のボタンに付け、外枠は sm 以上で `w-fit`（段の幅とラベルの 1 行の幅の広いほう）、sm 未満は `w-full`。外枠も入力欄も `max-w-full`。補足・エラーは `contain: inline-size` で外枠を広げない（#1746。以前は外枠に段の幅を付けていた） | 外枠に段の幅を付けると、`xs`（8rem）の「取得件数上限」のようにラベルと必須の印が段の幅で 2 行に折り返した。入力欄の幅は値の長さのまま、ラベルは 1 行で読める。補足・エラーの文は外枠の幅で折り返す。狭い親の中で親より広くならない。375px では全幅（片手で押しやすい） |
| 補足・エラー（`TextareaField` の文字数・`SecretField` の取り出しの失敗を含む）のある段の欄は、外枠を sm 以上で `width: auto` にし、置いた枠（grid のセル・`FormGrid` の段・カード）の幅まで広げる（`labeledFieldWidthClasses(width, scope, true)`。#2063）。横に並べる行（flex）の中では中身の幅で、最小の幅は `min(20rem, 親の幅)`（#1891 段 5）。文の 1 行は 60rem まで（`FormGrid` の 2 列で行に 1 つの欄は 60rem で止めず、置き場所の行の幅まで。#5817）。入力欄の幅は段のまま、文は `aria-describedby` で結んだまま | `xs`（8rem）・`sm`（12rem）の欄の補足が欄の幅で 3〜6 行に折り返した（#1891 段 5）。20rem に広げた後も、1 文の補足（約 23 文字超）が右に余白のある列で 2 行になった（#2063）。外枠は置いた枠（セル）の幅なので、隣の欄には重ならず、狭いセル・375px で横にはみ出さない。flex の行では `auto` が中身の幅になり並びを変えない。文の無い欄は外枠を広げない。代わりの案（画面ごとに補足の幅を指定する prop・欄の段を上げる・`InfoTip` に移す）は、3 製品の同じ型の欄に効かない・値の手がかりが崩れる・入力の条件を隠すので採らない |
| `FieldActionRow` は `items-end`。欄の helper / error は `footer` に出す | 上に見えるラベルがある欄でも、複数行の入力欄でも、ボタンの下端が入力欄の下端に合う。欄の下に文があると下端でそろえた操作が文の下端に合ってしまう |
| `ClearActionButton` の `matchButtonHeight` を削除。既定は `sm`（空の状態の「検索語をクリア」）で、行に置くときは行と同じ `size` を渡す | 以前はマウス環境でも 44px が既定で、`matchButtonHeight` を付け忘れた行がずれた |
| `fieldControlClassName` は TextField と同じ見た目（枠線 `--color-border-control`・`--radius-control`・地・フォーカス・disabled・read-only）に、高さ・幅・`aria-invalid` の枠線を足す | ネイティブの `<select>` / `<input>` を残す画面も、手書きの `h-10` / `h-11` / `min-h-[44px]`（35 / 38.5 / 44px）をやめて同じ段にする |

- 単体テストは `packages/ui/tests/control-size.test.tsx`（段のクラス・各部品の `size` / `width`・`fieldControlClassName`・`FieldActionRow`）と `tokens-css.test.ts`（トークンと `pointer: coarse` の 44px）。
- 実ブラウザの高さは、e2e の helper `expectedControlHeight(page, size)`（RAG `e2e/_helpers.ts`、NL2SQL `tests/e2e/_helpers/control-height.ts`）で入力方式から期待値を出して確かめる（タッチ端末 44px、それ以外は 32 / 36 / 40px）。

### 幅の基準・`FormGrid`・placeholder の切れ（#1891）

```tsx
import { FormGrid, ListCount, ListToolbar, SearchField, TextareaField, TextField } from "@production-ready/ui";

// フォームの本文: 最大 60rem（--form-max-width）で左寄せ、置き場所が 57.5rem（lg の欄 2 つ + 列の間）以上で 2 列。欄は値の種類の width
// 2 列で行に 1 つしか無い欄（奇数番目の最後・唯一）は行の全体にまたがり、補足は置き場所（カード）の行の幅で折り返す（#5817）
<FormGrid>
  <TextField id="name" label="名前" width="md" required />
  <SelectField id="region" label="リージョン" width="sm" … />
  <TextField id="url" label="URL" className="col-span-full" />          // 長い値は full のまま 2 列にまたがる
  <TextareaField id="prompt" label="プロンプト" className="col-span-full" />
</FormGrid>

// 一覧のツールバー: 検索欄は lg（28rem）で固定し、件数は count（ListCount）
<ListToolbar
  search={<SearchField id="q" label="名前で検索" value={q} onSearch={setQ} clearLabel="検索語をクリア" />}
  filters={<SelectField id="state" label="状態" labelHidden width="sm" … />}
  count={{ total, matched: q ? matched : undefined, labels: listCountLabels() }}   // 「全 123 件」「12 件（全 123 件）」
  actions={…}
/>
```

```ts
// 追加・変更
export const FIELD_WIDTH_REM: { xs: 8; sm: 12; md: 20; lg: 28 };       // e2e の「幅が段のどれか」の検査
export function FormGrid(props: ComponentProps<"div"> & { columns?: 1 | 2 }): JSX.Element;  // 既定 2（置き場所 57.5rem 以上で 2 列）
export const FORM_GRID_TWO_COLUMN_MIN_REM: number;                       // 57.5 = lg 28rem × 2 + 列の間 1.5rem（#1891 段 5）
TextareaField: width?: FieldWidth;            // 既定は親の幅いっぱい（full）
SearchableMultiSelect: width?: FieldWidth;    // ボタンと chip の幅（開いた層はボタンに合わせて 20〜40rem。#5267）
ListToolbarProps.count?: ListCountProps;      // 右側の件数（summary は件数以外の状態の文言だけに使う）
export function ListCount(props: { total: number; matched?: number; labels?: Partial<ListCountLabels>; live?: boolean; className?: string; testId?: string }): JSX.Element;
export function listCountText(props: { total: number; matched?: number; labels?: Partial<ListCountLabels> }): string;
// placeholder の切れ
export function placeholderOverflows(input: PlaceholderFitInput): boolean;            // 判定（純粋な関数）
export function measurePlaceholderClip(element: HTMLInputElement | HTMLTextAreaElement): boolean;
export function usePlaceholderFit(ref, placeholder, title): { ref; clipped: boolean; title?: string };
```

| 決めたこと | 理由 |
|---|---|
| 幅は値の**種類**で選ぶ 5 段（`xs` 数値・短いコード・表示件数 / `sm` 日付・期間・短い選択・有効期限・リージョン / `md` 名前・ID・メール・一般の選択 / `lg` 長い名前・対象の選択・一覧の検索欄 / `full` URL・OCID・パス・文章・SQL・プロンプト・`TextareaField`） | 欄の長さが入る値の手がかりになる（Baymard・GOV.UK の文字数の幅）。以前は「grid のセルには渡さない」規則で、名前の欄が 2 列の grid のセル（1920px で約 770px）まで伸びた |
| grid のセルでも種類の `width` を渡す（段の幅が上限。セルが狭ければセルの幅） | 部品の段の幅は `max-w-full` 付きなので、セルに置いても崩れない |
| container query の入れ物（`FormGrid` など）を持つ `<fieldset>` は、直下を `<legend>` と `<div data-fieldset-body>` 1 つだけにする。並びのクラス（`grid`・`space-y-*`）と中身はその `div` に置き、`div` は常に描く（`display: contents` にしない）。枠も `legend` も持たない無効化の fieldset は `className="contents"`（箱を作らない）でもよいが、直下は同じくこの `div` 1 つにする。共有の `Fieldset` は、補足・中身・エラーをこの `div` に入れる（#6065・#6083・#6339） | Chromium は fieldset の箱の直下にレイアウトの箱が足される・外れると fieldset の中のレイアウトを作り直す。それがフォントの読み込み（初回の表示・新しい字の subset）によるスタイルの再計算と重なると、中の入れ物の中身が作り直されず、欄が画面から消える（DOM にはあり、描き直すまで戻らない。NL2SQL の業務プロファイルの編集で約 2〜8%、フォントの読み込みに失敗すると約 7〜22%）。直下を常設の `div` 1 つにすると、出し入れが `div` の中で起きるので起きない（100 回中 0 回。`display: contents` の `div` では 11 回）。fieldset を `display: contents` にしても、直下で出し入れすると起きる（DeepSec の DATA USER の欄で 375px の 120 回中 12 回、直下を常設の `div` 1 つにすると 120 回中 0 回。#6339）。`fieldset` と `legend` の意味・見た目・`disabled` の伝わり方は変わらない。e2e は fixture（`packages/ui/e2e/fieldset-box-fixture.ts`）が、すべてのテストの終わりに `findSizeContainersInFieldsetBox` で確かめる |
| `FormGrid` だけがフォームの本文を 60rem（840px）で止める。カード・`Section` は 100% のまま | 1920px で 1 つの欄が 1,500px を超えない。2 列のセル（約 29rem）に `lg` の欄が入る |
| `FormGrid` の 2 列は置き場所 57.5rem（`lg` × 2 + 列の間）以上だけ。それより狭いと 1 列（#1891 段 5。推奨で確定） | 以前の 42rem の境では、42〜57.5rem の間のセル（約 20〜28rem）に `lg` の欄が入らずセルの幅で切られた。代わりの案: (a) 42rem のまま欄をセルで止める（`lg` が `md` と区別できず、長い名前の選択が切れる。e2e は止められた欄を例外にする必要がある）、(b) その間だけ `lg` の欄を 2 列にまたがせる（意味のペアが割れ、行の並びが欄の段で変わる）、(c) 中身（`:has(lg の欄)`）で境を変える（同じカードの 2 つの `FormGrid` で列の数がずれる）。1 列は Baymard の単一列のフォームの推奨で、1280px・1920px（置き場所 60rem）と 375px は変わらない |
| 一覧の検索欄は `ListToolbar` が `lg`（28rem）で固定し、行を埋めない。置き場所が 28rem 未満なら全幅 | 複数の語が見え（約 27 文字以上）、隣の絞り込み・件数とつり合う（Visma / Spiris のツールバーの検索欄 200〜510px） |
| 件数は `ListCount` を `ListToolbar` の右に 1 か所（「全 N 件」、絞り込み中は「N 件（全 M 件）」）。1 ページでも出す。見出しのバッジと二重にしない | 製品ごとに「N 件」「a / b 件」「件数: N」「条件一致 N 件」とばらばらで、RAG は 1 ページだと件数が無かった |
| `TextField`・`SearchField`・`TextareaField` は placeholder が欄に収まらないとき `data-placeholder-clipped` と `title`（全文）を付ける。`SelectField` の未選択の表示は `data-field-placeholder` | 切れた placeholder を e2e と開発者が見つけられる。直すのは文言（短い例 + helper）で、`title` は直すまでの補い |
| `type="number"` の欄は、ブラウザの上下の矢印の幅（`NUMBER_SPIN_BUTTON_WIDTH_PX`。Chromium の実測 16px）も内側の幅から引いて測る。部品と e2e の検査は同じ値を使う（#5402） | 矢印は見えていないときも幅を取り、DOM から測れない。引かないと「1792（既定」のような切れを収まると判定していた |

- e2e の共通の検査は `platform/packages/ui/e2e/layout-checks.ts`（`measureHorizontalOverflow`・`findClippedPlaceholders`・`findFieldsOffWidthScale`・`findNarrowFieldTexts`・`jumpToPage`・`setFormGridMaxWidth`）。`findFieldsOffWidthScale` は `FormGrid` のセルからはみ出した欄（`reason: "exceeds-cell"`）も返し、製品の画面固有の grid の `lg` より狭い列で止められた欄は返さない（`FormGrid` の列で止められた欄は返す）。`findNarrowFieldTexts` は補足・エラーの文が置き場所の幅（block・grid のセルの欄はセルの幅、60rem まで。`FormGrid` の 2 列で行に 1 つの欄は置き場所の行の右端まで。横に並べる行の欄は `min(20rem, 外枠の親の幅)`）より狭い欄を返す（#2063・#5817）。`measureShellHiddenOverflow` は `AppShell` の外枠の隠れたあふれを、`findEscapedAbsoluteElements` は本文のスクロール領域から抜け出した absolute の要素（`sr-only` など）を返す（#2064）。RAG `form-field-layout.spec.ts` と Agent `list-field-standards.spec.ts` は、1280px で `setFormGridMaxWidth` により置き場所を 42 / 50 / 57 / 58rem に狭めても同じ検査を通す（#1891 段 5）。`@playwright/test` の型を import しないので、製品の spec から相対パスで読む。
- 単体テストは `packages/ui/tests/pagination-jump.test.tsx`（ページ番号の入力・最初へ / 最後へ・表示件数・`ListCount`）と `field-width-placeholder.test.tsx`（`placeholderOverflows`・`TextareaField` / `SearchableMultiSelect` の `width`・`FormGrid`）。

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

## FileDropzone — 3 製品で 1 つの実装（#6296）

ファイルの選択とドラッグ＆ドロップの欄。中身を読み込むファイル（Excel・CSV・SQL・文書）は大きい枠（既定）、中身を見ない鍵・証明書（PEM・Wallet・CA 証明書）は 1 行の枠（`variant="compact"`）で出す（[D-7500](../../../docs/decisions/D-7500-one-upload-field.md)）。**`@production-ready/system-settings` が持つ**（`packages/system-settings/src/oci/FileDropzone.tsx`。共有の設定画面の秘密鍵・Wallet ZIP と、製品の画面のファイルの選択が同じ部品を使う）。製品に別の実装を置かない。決定と理由は [decisions-controls.md](./decisions-controls.md)「ファイルのドロップ領域」。

```tsx
import { FileDropzone, mergeUniqueFiles } from "@production-ready/system-settings";

<FileDropzone
  label="取込ファイル"
  accept=".csv,.xlsx"
  formatLabel=".csv / .xlsx"
  maxRows={200}
  maxBytes={10 * 1024 * 1024}
  hint="1 行に 1 件を書いた表を選びます。"
  labelAside={<Button size="sm" variant="secondary" icon={Download}>テンプレートをダウンロード</Button>}
  guide={<MessageText text="必須は「名前」だけです。" />}
  selectedText={filename}
  required
  dataTestId="sample-file"
  onFiles={([file]) => onPick(file)}
  onClear={onClear}
/>
```

| prop | 内容 |
|---|---|
| `variant` | `area`（既定。大きい枠）/ `compact`（鍵・証明書の 1 行の枠） |
| `label` / `ariaLabel` / `required` | 欄のラベル（共有の `FieldLabel`）と、ファイル入力の名前・必須 |
| `accept` / `formatLabel` / `multiple` | 受け付ける形式（`<input accept>` と同じ規則）と、形式の表示（小文字。`.xlsx`）。大きい枠は主な文の下、1 行の枠は未選択のときの右。対象外・複数のファイルは部品が断り、欄の下にエラーを出す（`onReject` を渡すと呼び出し側が出す） |
| `maxRows` / `maxBytes` / `details` / `guide` | 大きい枠だけ。形式の後ろに出す行数・サイズの上限、枠の中に足す行、枠の下の閉じた「列構成と記入ルール」 |
| `acceptAll` | 形式・件数を部品で確かめず、そのまま渡す（文書のアップロードのように、画面がファイルごとに理由を出すとき） |
| `selectedText` / `selectedCount` | 選んだファイルの名前（大きい枠は「…を選択中。別のファイルを…」と置き換えの案内まで部品が書く）。複数選択は件数 |
| `actionText` / `activeText` / `replaceText` / `addText` / `loadingText` / `clearText` | 既定の文言の差し替え（既定は `OCI_MESSAGES` の `common.fileDropzone.*`） |
| `labelAside` | ラベルの行の右端。状態（`StatusBadge`）か、テンプレート・エクスポートのボタン（`size="sm"`） |
| `hint` / `errorText` | 補足（大きい枠は枠の上、1 行の枠は枠の下）・枠の下のエラー |
| `loading` / `disabled` / `resetSignal` | 読み込み中（欄の下に `ProcessingIndicator`）・無効・外からの解除 |
| `onFiles` / `onClear` / `onReject` | 選んだファイル・解除（渡すと「クリア」のボタンが出る。大きい枠は選択中だけ、ラベルの行の右）・断った理由 |

- **中の文は切らない**: 主な文（`data-file-dropzone-text="main"`）と形式・操作の表示（`"action"`）は、1 行の枠では 1 行に入る幅なら 1 行（高さは入力欄と同じ md）、入らない幅では表示が主な文の下へ回る。大きい枠はいつも縦に並べる。どちらも長い文は枠の中で折り返す。高さは中身に合わせて伸びる。`className` / `controlClassName` で高さ・`truncate` を足さない。
- **検証の誤り・警告は `FileImportIssues`**（件数の `Banner` と、場所・内容の表）。場所の文（「3 行目・質問」）は呼び出し側が作る。読み込んだ行のプレビューは画面ごとに持つ。
- ファイルの判定の関数（`fileMatchesAccept`・`validateFileDropzoneSelection`・`mergeUniqueFiles`）も同じ package から出す。
- e2e: 共通の `findClippedFileDropzoneTexts`（切れた・枠の外へ出た文）と `measureFileDropzones`（高さ・並び）。3 製品の `test` がテストの終わりに自動で確かめる（`platform/packages/ui/e2e/file-dropzone-text-fixture.ts`）。1280px と 375px を続けて確かめるシナリオは `platform/packages/system-settings/e2e/file-dropzone-layout.ts` の `expectFileDropzoneKeepsText`。
