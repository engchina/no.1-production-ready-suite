---
title: "デザインシステム / UI の規則"
version: 1.11.0
status: approved
owner: platform
created: 2026-10-18
updated: 2027-01-01
---

# デザインシステム / UI の規則

> 扱う範囲: UI（画面・共有部品・lint・e2e）の作業で守る規則: 依存の向き・禁止事項・画面の構成・操作部品の高さと幅・読み込み中・一覧・ページング・メッセージ・UI 変更の検証。root の [AGENTS.md](../../AGENTS.md) の目次から読み、root の規則と同じ強さで守る（規則を変えるときはこのファイルを直す）。
> 正本: [platform/docs/design-system/](../../platform/docs/design-system/)（ARCHITECTURE.md・README.md・components-reference.md）と [UX 契約](../../platform/docs/ux-contracts/README.md)。この文書は UI の作業で守る規則の一覧で、寸法・部品の仕様はそちらにある。

- **UI に触る前に [ARCHITECTURE.md](../../platform/docs/design-system/ARCHITECTURE.md) を読む。** トークン値・部品の仕様・意図的な見た目の変更は [README.md](../../platform/docs/design-system/README.md)（以下 README）、実装の参照は [components-reference.md](../../platform/docs/design-system/components-reference.md)、画面の振る舞いは [UX 契約](../../platform/docs/ux-contracts/README.md)。
- **依存は「デザインシステムの決定 → `platform/packages/ui` → 各製品」の一方向。** 製品で部品やトークンを新規実装せず、`packages/ui` に入れる（同じ PR でよい）。
- **製品が持てるのは**: ナビ構造（nav config）と業務コピー（i18n）、データ取得・状態管理・権限、ドメイン enum → prop の対応表、画面固有の業務レイアウト、1 製品しか使わない部品（他の 2 製品が欲しがるなら `packages/ui`）。
- **色・型・余白・角丸・影・モーション・フォーカス表示・テーマは `packages/ui` が持つ。** `frontend/src/globals.css` は `@import "tailwindcss"` → `@import "@production-ready/ui/styles.css"` → `@source "../node_modules/@production-ready/ui/dist"` と、画面固有のレイアウトだけ（`main.tsx` から import すると共有ユーティリティが生成されない）。

## 禁止事項

- 生の hex・`rgba()` などの色の関数・生の px（inline style の数値を含む）。色は `--color-*` トークン（`bg-surface` / `text-fg-muted` 等）。旧名（`bg-card` / `text-muted` / `var(--primary)` 等）は未定義。
- `globals.css` に色トークンや `.dark { … }` の上書きを書く。
- 共有部品（`TextField` / `PageHeader` / `Button` / `StatusBadge` 等）の再実装。
- 操作部品の高さ・幅の手書き（「操作部品の高さと幅」）。
- `<table>` の手書き（`DataTable` を使う）。例外は元の文書の表を再現して編集するグリッド（RAG の `ReviewTextEditor.tsx`）だけで、理由をコメントに書く。
- 余白コンテナの手書き（`<div className="px-8 py-6">` 等）。`PageBody` を使う。
- `PageBody`・`CardContent`・`TabPanel`・`Disclosure` に間隔・余白のクラス（`space-y-*`・`gap-*`・`p*-*`）を渡す。間隔と余白は部品が持つ。決められない並びは `Stack` / `Row` か名前のクラス（`gap-action`・`space-y-block`・`p-frame` など）で段を選ぶ。数値（`gap-3`・`p-3`）と外側の余白（`mt-*`）は書かない（`platform/packages/system-settings` と 3 製品の画面は lint が止める。共通部品の内部は 6 本目で直す。[D-7515](../decisions/D-7515-spacing-owned-by-components.md)。#7515）。
- `ToggleChip` をタブに使う（見方の切り替えは `Tabs`、一覧のツールバーの絞り込みは `FilterChipGroup`、それ以外の切り替えは `ToggleChip`）。
- `loading` 中のボタンのラベルの差し替え。アイコンは `icon={Upload}` で渡し、`loading` を渡す `Button` は必ず `icon` を持つ。
- `Spinner` 以外の回転するアイコン（`animate-spin` / `animate-[spin…]`・inline style の `animation: spin`・lucide の `Loader` / `Loader2` / `LoaderCircle` / `LoaderPinwheel`）。処理中は `Spinner`、ボタンは `loading`、領域は `ProcessingIndicator` / `TimedLoadingState`。`Spinner` の形と箱は変えない（README §4「`Spinner`」、e2e の `expectSpinnerStable`）。
- `focus(-visible|-within):ring-*` のフォーカス表示と `focus(-visible):outline-none`。表示はグローバルの `:focus-visible` に任せ、調整は `focus-visible:outline-*` / `-outline-offset-*`。
- 製品での `<pre>` の手書き。SQL・DDL・JSON・コマンドの表示は `CodeBlock` を使う（文字の大きさ・面・折り返し・スクロールが出る高さは部品が決める。lint が止める。例外は components-layout.md「CodeBlock」。#7509）。
- スクロールする `<pre>`（className に `overflow-auto` / `overflow-x-auto` / `overflow-y-auto` / `overflow-scroll`）を `tabIndex={0}`・`role="region"`・`aria-label` なしで書く（中身が枠に収まらないとキーボードで続きを読めない。WCAG 2.1.1。lint が止める。#6293）。
- 必須の印の手書き（`*`・独自のバッジ・`RequiredBadge` の直置き）と「(任意)」。必須の欄だけに部品の `required`（入力は `TextField` / `SelectField` / `SecretField`、それ以外は `FieldLabel` / `FieldLegend` / `Fieldset`。README §4「必須の表示」）。
- CSS で見た目の順を DOM の順と変える（`order-*`・`flex-*-reverse`・`grid-flow-dense`・style の `order`）。読み上げと Tab の順が食い違う（WCAG 1.3.2。lint が止める。例外は名前の付いた独立の領域どうしの並べ替えだけ。components-layout.md「見た目の順と DOM の順」。#6303）。
- ドラッグだけでできる操作（クリック・ボタンの代わりが無い分割線・図のパン・図の範囲選択・並べ替え・ファイルの投入。WCAG 2.5.7。components-layout.md「ドラッグの代わりの操作」。#6303・#6317）。
- 製品ごとのアクセント色（製品は wordmark・ナビ・内容で区別する）。
- 絵文字と手描き SVG。アイコンは `lucide-react`（14 / 16 / 20 / 24px）。
- 共有 UI の内部パス（`dist/components/**`・`dist/tokens/*.css`）の import・テストでの読み込み。パッケージのルートと `styles.css` だけを使う。

## 画面の構成

```tsx
<AppShell sidebar={<Sidebar … footer={<SidebarAccountFooter … />} />}>
  <PageHeader title="…" actions={[{ id, kind: "primary", label, icon }]} tabs={<Tabs … />} />
  <PageBody>
    <Section title="…">…</Section>
  </PageBody>
</AppShell>
```

- この構成を外れた画面は review で差し戻す。`PageHeader` の `actions` は配列で渡す（JSX を渡さない。danger → utility → secondary → primary の順に並び、右端が primary）。画面を移るだけの操作は `ButtonLink`（`<Link className={buttonVariants(...)}>` に手書きしない）。
- **詳細・作成・編集の画面**: 「一覧へ戻る」は `PageHeader` の `back`。「作成」「保存」（primary）と「変更を破棄」（その右）はフォームの末尾の `FormActionBar` に置き、左端を入力欄の左端にそろえる（`PageHeader` の右端に置かない。画面の下端に貼り付けない。#1786 / #2715）。一覧の「新規作成」は `PageHeader` のまま。対象への操作は最初のブロックの `ObjectActionBar` 1 か所で、そのブロックは 3 製品で共有の `Card`（`CardHeader` に見出しと `ObjectActionBar`。#4538）。保存の失敗は確定の行の直上の `SaveErrorBanner`。例外を含む正本は README §4「詳細・作成・編集の画面の操作」。
- **画面の説明とメッセージは消せるなら消し、残すなら短く書く**（#6264・#7120。D-6264）。読まなくても利用者が誤らない文は書かない。副題は見出しの言い換えなら無し、カードの説明は 1 文まで、欄の補足は 1 行、確認のダイアログ・エラー・通知の本文は 2 文まで、状態のバッジと表のセルは語句。サーバーが返して画面に出る文も同じ。撮影を利用者に見せる前に、足した文言を並べて削れる文を消す。実装の説明・内部の処理の順序・毎回同じ免責・開発の経緯は書かない（[messaging.md §4.4](../../platform/docs/ux-contracts/messaging.md)）。
- **フォームの操作の並びは「保存 → 変更を破棄 → 既定に戻す」**（#5458）。保存は `FormActionBar` の `primaryActions`、「変更を破棄」は `secondaryActions`、フォーム全体を既定に戻す操作（「既定に戻す」「全体の既定に戻す」など。文言は意味に合わせたまま）は `restoreDefaultsAction` に渡し、並びと間隔は部品に任せる（`secondaryActions` の並びや手書きのボタンで置き場所を決めない）。既定に戻すは既定値をフォームに入れるだけで、「保存」で確定する（確認のダイアログは出さない。戻す先を継承する画面は、戻した後に編集せずに保存したら写しではなく保存した定義を消す）。欄ごとの「既定に戻す」（言語資源の欄など）はフォームの操作ではないので対象外。接続テスト・起動・追加などのほかの操作は `secondaryActions` の「変更を破棄」の後ろに置く（#6314）。**設定のカードのフォーム**（system-settings の各画面・製品の設定のカード）は、確定の行に必ず「保存 → 変更を破棄」を置き、変更が無いときは両方を押せず、変更があるときは `status` に「未保存の変更があります。」を出す（system-settings の `discardChangesAction` / `settingsFormStatus`。#6312・#6313）。
- `PageHeader` と `PageBody` は常に画面幅いっぱい。幅を選ぶ引数は無いので、`max-w-*` で画面ごとに幅を変えない（#7507）。
- **空の表示（`EmptyState`）は、箱（`Card`）を足さずにそのまま置く**（#6251）。白い面の外では自分で白い箱になり、中では枠も面も持たない。入れ物の面は `bg-surface` の utility で塗る（style 属性で塗らない）。3 製品の e2e はテストの終わりに自動で確かめる（`findEmptyStatesOffSurface`。正本は decisions-layout.md）。**左右の中央に置く**（#7185）。入れ物に `justify-items-start` / `items-start` を付けず、寄せたいボタンだけに `justify-self-*` / `self-*` を付ける（同じく `findOffCenterEmptyStates` が確かめる）。
- 単位の境界: 文字サイズとコントロール高さは px、余白とレイアウト寸法は rem（14px ルート）。本文は `"Noto Sans JP Variable", "Noto Sans JP Fallback", "Noto Sans SC Variable", "Noto Sans TC Variable", "Roboto", "Google Sans Code", system-ui, sans-serif` の 14px（3 書体とも可変書体。JP に無い字だけを SC → TC で補う。`Noto Sans JP Fallback` は寸法を合わせた端末の書体。書体の並びは `tokens/fonts.css` だけに書く）。
- **ID・ログ・SQL・code / pre など、文字幅の整列が必要な表示は `--font-mono`（`font-mono`）を使い、Google Sans Code を優先する。** 本文の書体の優先順とは別の契約とし、製品の個別指定で上書きしない。
- **利用者の内容（回答・根拠の抜粋・質問・文書のプレビューの本文）には内容の言語の `lang` を付ける**（#3335）。共有の部品（`AnswerSections` / `AnswerPlainText` / `MarkdownText` / `ExcerptContent` / `EvidenceCard` / `ChatUserMessage` / `DocumentPreview` の text）が本文から判定して付けるので、製品で `lang` を書かず、内容を文字列のまま部品に渡す（取込で言語が分かれば部品の `lang` に渡す）。製品が内容を自前の要素で出すなら `resolveContentLang` で付ける。`lang="zh-Hans"` / `zh-Hant` / `zh-HK` の要素は SC / TC / TC を先頭にした並びになる。画面の文言は `<html lang="ja">` のまま。`lang` は内容だけを包む要素に付け、部品・製品の文言（見出し・「根拠：」の行・ボタン）を包む入れ物に付けない。製品の決まった文言を内容として部品に渡すときは段落・項目の `lang: null`（#3349）。

## 操作部品の高さと幅

正本は README §4「操作部品の高さと幅」と `page-archetypes.md`「入力欄・選択欄・ボタンの高さと幅」。

- 高さは `size`（`sm` 32 / **`md` 36（既定）** / `lg` 40px。タッチ端末は 44px）。**1 つの行の中の入力欄・選択欄・ボタンには同じ `size` を渡す。**
- 幅は入る値の種類で `width`（`xs` 数値・短いコード・表示件数 / `sm` 日付・期間・短い選択 / `md` 名前・ID・一般の選択 / `lg` 長い名前・対象の選択・一覧の検索欄 / `full` URL・OCID・文章・SQL・`TextareaField`）。**grid のセルの欄にも、grid の外の単独の欄にも渡す**（段の幅が上限。#1891）。通常フォームの本文は `FormGrid`（最大 60rem）に置く。**補足・エラーの文は置いた枠の幅で折り返す: 同じ行に 2 つ並ぶ欄はセルの幅、行に 1 つしか無い欄（2 列の奇数番目の最後・唯一・`col-span-full`）は行の全体にまたがり、補足は置き場所（カード）の行の幅（60rem で止めない。同じカードの切り替えの行の説明と同じ幅）。欄そのものは広げない（段の幅、`full` は 60rem）。行に 1 つの欄のために製品で `col-span-full`・補足の幅を足さない**（#2063・#5817）。prompt・Agent / Skill の指示は別区画の `FormGrid columns={1} width="full"` で所属容器の全幅を使う。検索付きの選択欄はボタンと候補一覧を同じ幅（最大 40rem）にそろえ、20rem 未満のボタンでは一覧だけ 20rem まで広げる（#5893）。入力欄とその操作の行は `FieldActionRow`、複数行の高さは `rows`。
- **container query の入れ物（`FormGrid` など）を持つ `<fieldset>` は、直下を `<legend>` と `<div data-fieldset-body>` 1 つだけにする**（#6065・#6083・#6339）。並びのクラス（`grid`・`space-y-*`）と中身はその `div` に置き、`div` は常に描く（`display: contents` にしない）。枠も `legend` も持たない無効化の fieldset は `className="contents"` でもよいが、直下は同じくこの `div` 1 つにする。fieldset の直下で要素が出し入れされると、fieldset が箱を作らなくても、Chromium で入れ物の中身が描かれなくなることがある。共有の `Fieldset` はこの形で、3 製品の e2e はテストの終わりに自動で確かめる（`findSizeContainersInFieldsetBox`）。
- **選択肢の名前には実際の動きを書き、「自動」だけの名前を使わない。既定値は具体的な選択肢にする**（#7006）。例: 「自動」ではなく「シートごとに判定（帳票・手順書・表）」「型を指定しない」。同じ動きの選択肢が別にあるなら、「自動」を足さずにその選択肢を既定にする。動きが分かる文（「構築後に自動で公開」）と機能の名前（Agent の「自動実行」）、画面に出ない設定値の `auto` は対象外。
- **欄の説明（`helper`）は用途だけを書き、状態で変えない**（#6255）。保存済みかどうかはバッジ（`SecretField` は空欄で保存したときの扱いも部品が出す）、ファイルの設定済みは状態の行で示す。書かないもの: 読み取り専用・選択欄で分かること（「手入力では変更できません」「〜固定です」・選択欄の値の例）、実装の詳細（`.env` のキー・保存先・確認の内部の手順）を操作の行の下の注記に置くこと。保存しても反映に再起動が要るなど操作に効くことは、保存の結果の通知に書く。ファイルのドロップ領域も `FormGrid` のセルに置く（最大 60rem の外に出さない）。
  - **配置に頼る語（「右の」「左の」「上の」「下の」「右側」など）と、隣のボタンの名前の繰り返し（「取得ボタンで取得します」）を書かない**（#6301）。画面の幅で並びが変わり（375px では欄の横のボタンが欄の下へ回る）、文が事実と合わなくなる。対象を指すときはラベル・ボタンの名前で指す。
  - **読み取り専用の値の直し方（`.env` の変数）の置き場所**（#6301）: 常設の `helper` には書かない。未設定で操作できない状態のときだけ、その状態の警告（「何が起きたか + どうするか」の `FormStatus`）に変数の名前を書き、設定済みの値を変える手順は配備の文書（[terraform/README.md](../../terraform/README.md)「設定ファイル」）に書く。サーバーの中の保存先（秘密鍵・Wallet の path）は画面に出さない。
  - **状態で変わる文の置き場所**（#6308）: 保存値が候補に無い（選び直しが要る）ときは欄のエラー（`SelectField` の `error`。モデルの設定のリージョンと同じ）、読み取り専用の値が未設定・読み取れないときは区画の警告（`FormStatus` の warning）に出す。`helper` を値の有無で出し分けない。
  - **検査**: 共有の設定の画面（`platform/packages/system-settings` の `tests/copy-rules.test.ts`）と 3 製品の i18n の辞書の単体テストが、すべての文に配置の語が無いこと（`@production-ready/ui` の `PLACEMENT_WORDS`。文書の構造を指す「節の下の区分」のような語を除く判定は [messaging.md §4.4](../../platform/docs/ux-contracts/messaging.md)「配置の語の判定」）と和欧の空き（§4）を確かめる。共有の設定の画面は、説明の key〔helper / help / hint〕に `.env`・環境変数の名前が無いことも確かめる。
- **ファイルの選択欄は共有の `FileDropzone`（`@production-ready/system-settings`）1 つで、中の文を切らない**（#6296・#7500）。中身を読み込むファイル（Excel・CSV・SQL・文書）は大きい枠（既定）、中身を見ない鍵・証明書（PEM・Wallet・CA 証明書）は 1 行の枠（`variant="compact"`）。テンプレートは欄の名前の右、形式と上限は枠の中、記入ルールは枠の下の閉じた「列構成と記入ルール」（[D-7500](../decisions/D-7500-one-upload-field.md)）。製品で別の実装を作らない（チャットの添付は対象外）。長い文は枠の中で折り返して高さを伸ばす。`truncate`・固定の高さ・固定の最大幅を付けない。3 製品の e2e はテストの終わりに自動で確かめる（`findClippedFileDropzoneTexts`。正本は decisions-controls.md「ファイルのドロップ領域」）。
- **placeholder は欄の幅に収める**（収まらなければ短い例にし、説明は `helper` へ）。e2e は共通の `findClippedPlaceholders`（`platform/packages/ui/e2e/layout-checks.ts`）で確かめる。
- **製品で書かない**: `touchTarget`、操作部品への `h-*` / `min-h-*`、欄への `w-*` / `max-w-*`（lint が検出する）。
- **検索・回答プロファイル / 業務プロファイル / 業務 Agent を選ぶ欄は共有の `TargetSelectField`、一覧の絞り込みは `FilterSelect` と `targetOptions`**（先頭に「未選択」が要るフォームの欄は `SearchableSelectField` と `targetOptions`。#7501。[D-7501](../decisions/D-7501-target-select-field.md)）。幅・並び・候補の中身を画面で決めない。
- **フォームの入力は共有の部品**（`SelectField` / `SearchableSelectField` / `TextField` / `SecretField` / `SearchField` / `TextareaField`）。ネイティブで残すのは checkbox / radio / file / range / hidden / color と部品で表せない所だけで、理由を添えて lint を局所的に除外し `fieldControlClassName({ size, width })` を使う。e2e は combobox を押して選び（`chooseSelectFieldOption`）、高さは入力方式で期待する（`expectedControlHeight`）。

## 読み込み中・一覧・ページング

3 製品で NL2SQL の基準にそろえ、新しい一覧は NL2SQL の同種の画面を見本にする。部品と定数は components-reference.md「読み込み中と一覧の表示密度」、一覧の型と例外は `page-archetypes.md`「一覧の型と、基準から外す例外」。

- **読み込み中**: 領域の先頭に `TimedLoadingState`（または `ProcessingIndicator`）で「〜を読み込んでいます」と経過時間を 1 か所だけ出し、領域は内容の形の `Skeleton` で覆う。文字だけの「読み込み中…」・空白・画面全体のスピナーは使わない。再読み込みは前の内容を出したまま（Skeleton で覆わない）、ボタンの `loading` で示す（`messaging.md` §3.6）。取り直しの行は最初の読み込みと同じ領域の先頭に出し、300ms 待ってから出す。前の案内の枠・空の状態と入れ替えて出すときは待たせない（`messaging.md` §3.4.3。#7059）。前の条件の内容は薄くする（components-reference「読み込み中」）。
  - **見た目（#4649）**: 見本は NL2SQL のテーブルの管理の詳細の DDL タブ。灰色の枠（`bg-surface-sunken`）・左に処理の名前・右に経過時間（取り消せるときだけ「キャンセル」）・下に内容と同じ形と高さの `Skeleton`（内容が出る場所だけ）。`TimedLoadingState` は常に枠を持ち（枠を外す指定は無い）、単独の `ProcessingIndicator`（操作の進行を含む）も既定で枠を持つ。すでに灰色の枠を持つ部品の中に入れるときだけ `surface="plain"`。
  - **大きさ**: 置き換える内容の領域と同じ幅（全幅）にし、ツールバーの欄・狭い列・`w-fit` の箱に入れない。チャットのツールバーの選択欄の読み込みは、`FieldSkeleton`（`fieldLabel={false}` と `size="sm"`）だけを置き、経過時間は会話の領域の先頭に 1 つ。**処理の名前と経過時間は 1 行に並べる**（#7341）。置かれた領域が狭いとき（container query。375px・狭い列）は「経過時間」の文字を省いて時計の印と時間だけにし、長い名前は切らずに折り返す。
  - **読み込み後に何も出ない場所に `Skeleton` を置かない**（#7341）。届いた内容が見出しのバッジ・別の欄にだけ出る読み込みは、`TimedLoadingState` に子を渡さず 1 行だけにする。`Skeleton` は、いつもの読み込み後の内容の高さに合わせる（大きめの `FormSkeleton`・`h-24` を目安で置かない）。
  - **時間がかかっていることの案内を出さない**（[D-7341](../decisions/D-7341-no-slow-notice.md)）。経過時間だけで伝える。
  - **1 つの領域に 1 つ**: 同時・順に読み込む複数の要求は 1 つの表示（読み込み中の状態を合わせる）にし、ほかは `Skeleton` だけ。フィールド単位の読み込みは `FieldSkeleton` で場所を確保し、経過時間を足さない。読み込み中に「まだありません」の空の表示を出さない。
  - **すぐ終わる送信（#5495）**: ログイン・パスワード変更のように通常 1 秒ほどで終わるフォームの送信は、ボタンの `loading` だけにし、`ProcessingIndicator` と経過時間を足さない。
  - **検査**: `packages/ui` の外で `<Spinner>` を直接置くことを lint が止める（項目の状態の印だけ理由を添えて除外）。e2e は `platform/packages/ui/e2e/loading-checks.ts` の `findLoadingStandardViolations`（灰色の枠・経過時間・全幅・あふれ・Skeleton・数）で desktop と 375px を確かめる。
- **一覧**: `DataTable` の `stickyHeader` と `visibleRows`（共通の定数）で表の中を縦スクロールにし、製品で行数・高さを書かない。表ではない行リストは `ListScrollRegion`（高い行は `size="card"`）。詳細・評価・サイドの領域の中の小さな一覧も同じ。会話・実行の詳細の流れの中で増えるブロックは入れ子のスクロールにせず `useCollapsedList`（10 件を超えたら畳む）。lint が高さの無い `DataTable` と行リストの手書きの `max-h-*` を止める（#4636）。
- **主な一覧の表は画面の下端まで伸ばす（必須。#7055）**: 画面の本文の最後にあり、後ろにページ送り・「さらに読み込む」しか無い全幅の表（`DataTable`・`PagedDataTable`・`RunHistoryTable`）には、`visibleRows` に加えて **`growToViewport`** を渡す。渡さないと、下に余白があるのに 10 行で止まる。行が少ない表は中身の高さのまま（空の枠を伸ばさない。`fillVisibleRows` を足さない）、375px は 5 行のまま。**`SideSheet` の最後の表**にも渡す（footer があればその直上まで伸びる。#7430・#7462）。**主な一覧として扱わない表**（求めない）: 後ろに保存などの操作や別の区画がある表、詳細・編集の画面とダイアログの中の表、左右に並ぶ列の中の表、セルの高い表。**タブの中の一覧と、詳細を開くと一覧と入れ替わる画面の一覧は対象**（#7524）。すでに渡している詳細のタブの長い表（NL2SQL の列の一覧）は外さない。新しい一覧の画面は最初から従う。3 製品の e2e がテストの終わりに自動で確かめる（`findShortMainLists`。逆に、伸びる表の下に 1 行の操作より高い内容が続くと `findListsPushingContent` が失敗する。#7541。正本は `page-archetypes.md`「主な一覧の表の高さ」）。
- **狭い画面の表**: 一覧の表は 375px で横にスクロールさせない。主な列・状態・行の操作は列のまま、ほかの列は `DataTable` の列の `narrow: "summary"`（数・日時は `summaryLabel`）で主な列の下の補足に畳み、表の `min-w-[…]` は `md:` 以上だけにする。製品で `hidden md:table-cell` と補足の `md:hidden` を手書きしない。横スクロールは列を見比べる表（結果の表・プレビュー・比較）だけで `horizontalScroll` を渡す。3 製品の e2e はテストの終わりに自動で確かめる（`findNarrowTableViolations`。正本は decisions-lists-chat.md「一覧の表の狭い画面の見せ方」。#6297）。
- **表のセルの余白**: `DataTable` の既定に任せ、`columns[].className` に `py-*` / `px-*` を足さない（行の高さがほかの一覧とずれる。例外は [components-lists.md](../../platform/docs/design-system/components-lists.md)。#7515）。
- **識別子**: 等幅の識別子（ID・ツール名・モデルの ID・DB のオブジェクト名など）は共有の `IdentifierText`（並びは `IdentifierList`）で出し、語の途中で折らない（#6299）。照合・コピーに使う ID と 1 行にそろえる列は `truncate`（1 行・末尾を省略・全体は `title`。貼って使う ID は `copy`）、名前として読む識別子は既定（区切りの位置でだけ折る）。省略する識別子は列を広げないので、列の幅は列の定義の `w-*` / `min-w-*` で代表的な長さに合わせる。製品で識別子に `break-all`・`[overflow-wrap:anywhere]`・`<wbr>` を手書きしない（正本は README §4「識別子の見せ方」。e2e は `findIdentifierWrapViolations`）。ボタン・リンクの中の折る識別子は、要素に元の値の `aria-label` を付けるか（中の文が識別子だけ）、`inAccessibleName` を渡す（ほかの本文もある。Chromium は `<wbr>` ごとに読み上げ名へ空白を入れる。e2e は `chromiumAccessibleNames`。#6353）。
- **切れてはいけない文字**: ボタンの名前・見出し・状態の印・欄のラベル・集計の指標の名前は `truncate` で切らない（入らなければ折り返す）。省略してよいのは、全体を見る手段（`title`〔照合・コピー用の識別子と `ListPicker` の行だけ。タッチ・キーボードで出ないので、表のセルの名前・文の手段にしない〕・Tooltip・詳細・選択欄を開く・その場で開く）があり、規則で決めた所だけ（照合・コピー用の ID、1 行にそろえる列、`ListPicker` の行の名前と補足、選択欄の値）。一覧の表のセルの名前は折り返し（セルの中のチップも名前をチップの中で折り返す。#6337。カードの中のチップも同じで、RAG は `InfoChip` 1 つで出す。#6344）、詳細で全文を読める長い文（説明・コメント）は共有の `ClampedText` で省略する（製品でセルに `truncate` / `line-clamp-*` を手書きしない。#6320。正本は decisions-lists-chat.md「一覧の表のセルの文字」）。`break-words` と `[overflow-wrap:anywhere]` を同じ要素に併せて書かない（`anywhere` が打ち消され、列が縮まない。lint が止める。#6310）。集計の指標のタイルは共有の `MetricTile`（#6319）。`ListPicker` は狭い一覧で状態のバッジを補足の行へ回し、名前を押しつぶさない（#6318）。3 製品の e2e がテストの終わりに `findClippedNameTexts` で確かめる（表のセルで、規則で許した所〔`IdentifierText` の省略・行の題名・`ClampedText`・選択欄・理由を書いて `data-clip-allowed` を付けた所〕の外の省略を含む）。
- **日時**: 画面の日時は年つきの「2026/12/30 21:42」（`@production-ready/ui` の `DISPLAY_DATE_TIME`。製品の `formatDateTime` / `formatDate` が使う）。書式の指定を画面に直接書かない。秒が要る所は `DISPLAY_DATE_TIME_SECONDS`、進行の記録の時刻だけの所は `DISPLAY_TIME_SECONDS`（#7496）。
- **件数**: 一覧の件数は `ListToolbar` の `count`（`ListCount`。「全 N 件」/「N 件（全 M 件）」）1 か所。フィードバックの一覧だけは見出しと同じ行の右端（D-7513）。1 ページでも出し、見出しのバッジと二重にしない。一覧そのものを書き出すボタンは件数の右（`ListToolbar` の `actions`）、結果全体のファイル（評価の「結果 Excel をダウンロード」）は結果の見出しの右に置く（#7475）。一覧の検索欄は `ListToolbar` が `lg` で固定する（#1891）。
- **ページング**: 共通の `Pagination` / `usePagination`（既定 100 件。#7208）を表の直下に置く。1 件以上なら 1 ページでも出し、0 件では出さない（部品だけが決める。D-7513）。形は advanced（「1–100 / 123 件」・表示件数・最初へ / 前へ / ページ番号の入力 / 次へ / 最後へ。#1891）。手元の全件の表は `PagedDataTable`、サーバーの 1 ページの表は `ServerPagedDataTable`（表でない一覧だけ `OffsetPagination`）、カーソル型は `useCursorPages` + `CursorPagination`（前へ・N / M ページ・次への縮約版）、表示件数の選択は `onPageSizeChange`（10 / 25 / 50 / 100。既定 100）。文言の写しは製品に作らない。製品でページングのつなぎを書かない。ページ番号と表示件数は作業状態に残す。backend は `pr_backend_core.api` の helper（backend-standard.md「一覧のページング」）。
- **一覧の絞り込み**は `SearchField`（検索ボタンを置かない）。**検索欄は見えるラベルを持たない**（`label` は読み上げの名前、絞り込む対象は placeholder。欄の上に「検索」のラベルを置かない・包む部品で出し分けない。#6298）。重い検索（LLM・ベクトル検索・SQL の生成）は `type="search"` にせず、ボタンと Enter（`isSubmitEnter`）で実行する（`page-archetypes.md`「一覧の絞り込みの検索」）。
- **一覧のツールバーの絞り込み**は、部品を同じ高さ（md）で縦の中心にそろえ、欄の上にラベルを置かない: 選択は `FilterSelect`（「種類: すべて」）、「すべて」を含め 5 つまでの排他の状態は `FilterChipGroup`（件数つき可）、条件があるときだけ `ListToolbar` の `onClearFilters`（「条件をクリア」）。375px は検索欄を先頭に全幅、絞り込みが 3 つ以上なら `filtersLayout="sheet"`（「絞り込み（N）」→ シート）。期間はプリセットの `FilterSelect`、状態は作業状態に残す。ツールバーの中の欄の幅の段は画面ではなくツールバーの幅（container）で切り替わる（`ListToolbar` が包む）。e2e は `findToolbarMisalignment` / `findToolbarFieldWidthMismatch`（`page-archetypes.md`「一覧の絞り込みの部品」。#1933）。ツールバーの中の見えるラベルと、読み上げの名前・placeholder の無い検索欄は、3 製品の e2e がテストの終わりに自動で確かめる（`findToolbarLabelViolations`。#6298）。
- 基準から外す一覧は、`page-archetypes.md` の例外の表に理由を書く。
- Playwright で読み込み中・行が多いとき・2 ページ以上（ページ番号を入れて移る `jumpToPage`）を desktop と 375px で確かめる。

## 操作の結果・状態のメッセージ

正本は [`messaging.md` §10](../../platform/docs/ux-contracts/messaging.md#10-操作の結果状態の出し方位置幅形出す情報705)。新しい画面は最初から、既存の画面は触るときに従う。結果は起点の操作の**直下**に**全幅**で出し、テスト・接続確認は `SettingsTestResultPanel`（成功は 1 行、失敗と警告はパネル。`ActionResultRegion` で包み、画面の外なら見える位置へ動かす）、保存は Toast / `FormStatus`、処理の失敗は danger の `Banner`、対象の状態は見出しの `StatusBadge`（緑の枠は lint の `banners/success` が止める。#7068）。技術的な詳細は「詳細」に畳み、自動で消さない。

- **同じ区画（カード・フォーム・1 つの回答）の案内の枠は 1 つ**（#5183。正本は `messaging.md` §3.4.3）。複数の事柄は共有の `CombinedBanner` の項目で同じ枠に並べ、`Banner` を積まない。色は最も重い項目（danger > warning > info）、見出しは最も重い事柄にし、見出しの `StatusBadge` の文字を繰り返さない。区画で数える（チャットは回答ごとに 1 つ）。製品で重複の除去を個別に書かない。
- **案内の枠は、カードの縁・見出し・隣の部品から空ける**（#7059。正本は `messaging.md` §3.4.3）。`CardContent` の中に置き、余白の無い `Card` の直下に置くときは `<div className="p-frame">` で包む。枠を続けて並べること・`Card` の縁に接することは lint の `banners/placement` が止める。
- **チャットの送信の前の案内（送ると失敗しうる・送れない条件）は `ChatComposer` の `notices`（入力欄の上）、操作の後の通知（停止の失敗・件数の上限）は `footer`（送信 / 停止のボタンの下）に出す**（#5412。正本は components-reference の `ChatComposer`）。案内を送信のボタンの後に置かない。
- **欄の候補・欄の値の読み取りの失敗は、共有の `DataLoadFailureState` の `layout="field"`（製品の `components/DataLoadStates.tsx` の `DataLoadFailure`）で欄の直下に出す**（#4817。正本は `messaging.md` §3.6.1）。`fallback` には欄ごとの文（「〈欄の名前〉の候補を読み込めませんでした。」。i18n）を渡し、製品で `Banner`・警告の文・`helper` / `error` の文・手書きの枠を作らない。候補が無いままの失敗を「候補なし」「すべて」だけと見せない・欄ごと消さない。e2e は `findFieldLoadFailureViolations` で確かめる。

## 文言・操作・状態の決まりの入口

作る前に、当たる行の正本を読む。

| 作るもの | 決まり | 正本 |
|---|---|---|
| ファイルをダウンロードするボタンと通知 | 「〈中身〉 〈形式〉 をダウンロード」とアイコン `Download`。「書き出す」「出力」「エクスポート」を使わない | [buttons.md](../../platform/docs/ux-contracts/buttons.md)「ファイルをダウンロードする操作」（#7529） |
| 確認語を入れさせる操作 | 固定の語は `ADMIN_EXECUTE` だけ。対象の名前を入れさせる操作はその名前 | [D-7448](../decisions/D-7448-one-confirmation-word.md) |
| 「その他の操作」のメニュー | 区切り線は、通常の操作の後に危険な操作が続く所だけ | buttons.md（#7444） |
| 起動中・停止中がある対象の設定 | 移っている間は、設定の欄と保存も無効にする | buttons.md（#7425） |
| 利用者の評価のバッジ | 評価の有無ではなく中身で色を決める。悪い評価を成功の色で出さない | [messaging.md §10](../../platform/docs/ux-contracts/messaging.md#10-操作の結果状態の出し方位置幅形出す情報705)（#7467） |
| 正常で利用者のすることが無い状態 | 何も出さない。確かめていない接続を「利用できます」と書かない | messaging.md §10（#7447） |
| ほかの製品で作る対象が無いとき | 作るボタンを出さず、製品名と画面名を文で示す | messaging.md §10・[D-7516](../decisions/D-7516-product-changes-only-by-menu.md) |
| 説明つきの選択肢（`RadioOptionGroup`） | 列の数を決めない。選んだカードの内容を下の箱で繰り返さない | [decisions-controls.md](../../platform/docs/design-system/decisions-controls.md)（#7523） |
| 行ごとに並ぶ同じ欄 | 画面のラベルに番号を付けず、読み上げの名前だけに付ける | [components-fields-select.md](../../platform/docs/design-system/components-fields-select.md)（#7432） |
| 応答の後に対象を開く・閉じる処理 | `useAfterNavigation` / `useRemovedTarget` を使う | [components-layout.md](../../platform/docs/design-system/components-layout.md)（#7499・#7531） |
| サイドバーの開閉 | 利用者が閉じたセクションは、製品を移っても閉じたまま | [decisions-layout.md](../../platform/docs/design-system/decisions-layout.md)（#7517） |
| サイドバーのスクロール | 現在地と開いたセクションは共通の `Sidebar` が自動で見せる。製品側でナビを動かさない | 同上（#7590） |
| チャットに似た画面 | 「新しい会話」・モデルの選択・履歴の行をチャットと同じにする | [page-archetypes.md §6](../../platform/docs/ux-contracts/page-archetypes.md)・[components-chat.md](../../platform/docs/design-system/components-chat.md)（`ChatHistoryList`）・[D-7510](../../nl2sql/docs/decisions/D-7510-db-admin-chat-matches-chat.md) |
| 品質評価の画面 | 区画・列・文言を 3 製品でそろえる | [D-7494](../decisions/D-7494-evaluation-screens-same-shape.md) |

## lint

- 遵守ルールの正本は `platform/docs/design-system/adherence.oxlintrc.json` と `design-system-plugin.mjs`。各製品は **コピーせず相対パスで参照する**（書き方は [platform/AGENTS.md](../../platform/AGENTS.md)「lint」）。
- 製品固有のルールは adherence と同じルール名を上書きせず（セレクタが消える）、別名にする。
- 誤検知・正当な例外は `// eslint-disable-next-line <rule>`と理由のコメントで局所的に除外する。ルールを緩めるなら adherence を変える Issue を立てる。

## 既存ルールとの優先順位

- 部品の見た目と振る舞い（サイズ・variant・アイコン・loading・ヘッダーの並び・フォーカス・ダークテーマ）は、`ui-ux-pro-max` skill の一般論や製品の `docs/` より `platform/docs/design-system/` を優先する。
- 画面の振る舞いは `platform/docs/ux-contracts/` が 3 製品共通の正本。製品の `docs/frontend-*.md` には、それらが決めない製品固有の差分（割り当て・例外）だけを書く。

## UI の作業の流れ

基準と確かめ方の対応は [quality-standards.md](../../platform/docs/design-system/quality-standards.md)（以下 対応表）。「UI を良くする」のような範囲の無い依頼は、対応表の行に落としてから始める。

1. **Issue**: ひな形の「UI の作業」の節（使う部品と規則の文書・対応表の行・状態・幅とテーマ・エラーの出し方・同じ型の画面）と、画面で確かめられる `完了条件` を書く。見た目の不統一は、同じ型の画面を全部挙げてから 1 つの Issue にする。
2. **実装**: 共有の部品とトークンだけで作る。足りない部品は `packages/ui` に足す（同じ PR）。新しい規則を足したら対応表の行も直す。**画面の決まりを変える PR は、履歴（`visual-changes.md`）の行だけで終わらせず、規則の正本（この文書・design-system・UX 契約）も同じ PR で直す**（履歴は規則として読まれない。#7578）。
3. **検証**: 下の「UI 変更の検証」。見た目が変わる PR は影響度に関係なく、変更前後の撮影を利用者に見せて確認を取ってから merge する（[change-control.md](./change-control.md)「レビューの段階」の例外）。
   - **利用者に見せる撮影には、見てほしい所に印を付ける**（#7129）: 赤い枠で囲み、見る順に番号（①②③）を振り、小さい所や動きは矢印で指す。番号ごとに「何が変わったか」を 1 行で添える。印は 1 枚に 5 つまでで、確かめる文字や部品を隠さない。変更前後を並べるときは同じ所に同じ番号を付ける。印の無い原本も残す（崩れの確認は原本で行う）。
4. **レビュー**: AI のレビューは [review-rules.md](./review-rules.md) の「UI の観点」も見る。
5. **知見**: 同じ指摘が 3 回出たら、対応表の確かめ方を機械（lint・e2e・axe）に寄せる Issue を作る。
6. **月次の巡回**: 実データの画面を `node platform/scripts/ui-audit/audit.mjs` で撮って測り（出力は `./tmp`。commit しない）、画像を見て、見つけた不具合を Issue にし、対応表の `抜け` を直す（[knowledge.md](./knowledge.md)「月次の確認」）。合成のデータの e2e と nightly の axe が通らない状態（候補のある選択肢・あふれる長い文字・mock していない API）を補う。

## UI 変更の検証

- **UI/UX の作業（設計・実装・レビュー・改善）は必ず `ui-ux-pro-max` skill を使う。**
- 変更ごとに Playwright で実画面を確かめる: desktop と 375px、必要に応じて空 / 読込 / エラー / ブロック、ライト / ダーク、1280px / 1920px（タイトルと本文の左端が揃う）、キーボード（最初の Tab で「本文へスキップ」、フォーカスリング、`Tabs` の ← → / Home / End）。状態は色だけで表さない。意図的な見た目の変更は README §7 と照合して PR に書く。
- **アクセシビリティの基準は WCAG 2.2 の A・AA**（#6290）。機械の検査は 3 製品の `a11y.nightly.spec.ts`（axe。対象の tag は 2.0・2.1・2.2 の A / AA、失敗にするのは impact が serious / critical。nightly だけで実行）で、ナビの全画面をライト / ダークで確かめる。2.2 で足された基準のうち axe が確かめるのは 2.5.8 Target Size (Minimum)（操作部品は 24px 以上。小さい部品は中心から 24px の円がほかの操作部品と重ならない間隔）だけなので、ほかは画面を変えるときに確かめる: 2.4.11（フォーカスした部品が固定の帯・通知に隠れない。貼り付く帯は共有の `useStickyScrollPadding` で余白を空け、e2e の `findObscuredFocus` で確かめる。#6303）・2.4.2（document の `<title>` は「画面の見出し - 製品の名前」。`PageHeader` が付けるので製品で書かない）・2.5.7（ドラッグの操作に、押すだけの代わりの操作がある）・3.2.6（ヘルプ・問い合わせの導線が画面ごとに同じ場所）・3.3.7（同じ流れで入力した値をもう一度入力させない）・3.3.8（ログインで貼り付けとパスワード管理ツールを妨げない。1.3.5 の `autocomplete` と合わせて components-fields.md「入力の目的（`autocomplete`）と認証の入力」）。部品を小さくしたとき・操作部品を詰めて並べたときは、ローカルで `npx playwright test <a11y.nightly.spec.ts> -g "<画面の path>"` を実行する。
- **画面は、その画面の権限だけで開けることを `menu-only-screens.spec.ts` が確かめる**（#1113・#7652）。RAG と NL2SQL はナビの全画面、Agent は spec の `SCREENS` に書いた画面だけ（Agent に画面を足したら `SCREENS` にも足す）。403 は backend の `permissions.py` で決めるので、画面が読む API を足したら、その画面の権限を backend の許可にも足す。RAG と NL2SQL は読み込みが終わった画面で確かめるため、合成の応答（`screen-responses.json`）が無い API も失敗にする。失敗の文に出た API の応答を足す（応答を作らずに 404 で済ませると、読み込みの後に出る部品の 403 を見落とす）。
- ローカルの e2e は関係する spec だけを、1 回おおむね 1 分以内で（`-g` や spec のパス）。
- **画面幅で結果が変わる test には `{ tag: "@responsive" }` を付ける**（レイアウトの位置・幅・並び、ナビのドロワー、横スクロール・折り返し、タッチ端末の高さ・タップ、`isMobile` / project 名で確かめる内容が変わるもの。mobile だけで実行する test は必ず。spec 全体なら先頭の describe に）。中で `setViewportSize` で幅を決める test と、末尾の汎用の横あふれの確認だけの test には付けない。迷ったら付ける。規則の正本は `platform/scripts/e2e-impact/mobile-scope.ts`。PR の mobile と同じ範囲は `E2E_MOBILE_SCOPE=responsive npx playwright test …` で確かめる。
- **画面のコードを変えたら、その画面を検証する既存の spec も同じ PR で直す（#885）。** 影響を受ける spec は `python3 platform/scripts/e2e_impact.py select --product <製品> --base origin/main --download`（CI の `e2e-impact` と同じ選択）で選び、PR の前に実行する。spec は `test` を製品の fixture（RAG・Agent `e2e/fixtures/test.ts`、NL2SQL `tests/e2e/_helpers/test.ts`）から import する（CI の `check-imports`）。
