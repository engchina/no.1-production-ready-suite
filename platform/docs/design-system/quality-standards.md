---
title: "UI の品質の基準と確かめ方の対応表"
version: 1.2.0
status: approved
owner: platform
created: 2026-12-10
updated: 2026-12-31
---

# UI の品質の基準と確かめ方の対応表

> 扱う範囲: 3 製品と共通の画面が満たす品質の基準（アクセシビリティ・操作・狭い画面・状態・文言・統一）ごとに、規則の正本・確かめ方・抜けを 1 行で対応させる表（#6302）。規則の本文は書かない（各行の正本にある）。
> 使い方: UI の Issue を書くとき・UI の PR をレビューするときに、触る行を選んで `完了条件` と `検証結果` に書く（[ui.md](../../../docs/agents/ui.md)「UI の作業の流れ」）。月次の巡回（[ui-audit](../../scripts/ui-audit/audit.mjs)）の結果でこの表を直す。

## 規約と検査の対応（#6855）

[チェックリスト](./ui-checklist.json) は design-system と ux-contracts 配下の Markdown の確認欄に対応する。変更時は同じ PR で項目と検査先を更新する。
`automated` は項目全体、`partial` は一部だけを検査する。`manual` はこの表で機械検査の対応を確認できていない項目で、人の確認を続ける。
部分検査と手動検査の `review` には人が判定する範囲を書く。記載がなければ検査を止める。自動検査が一つでもある項目をすべて自動化済みとして扱わない。
製品の配色は明暗の二択で OS に追従しない（#6255）。CSS のみの互換属性 `data-theme="auto"` を一時的に与えた時の配色を実測する。側面ナビでは現在地へ Tab で戻った時の枠と操作領域、本文の禁則指定を調べる。枠の一部が切れていないか、実際の語の切れ目に違和感がないかは目視で確かめる。

`node platform/scripts/check-ui-contracts.mjs` は項目の抜け・検査先の消失を調べる。検査の実行結果は ESLint・Stylelint・単体テスト・3 製品のブラウザー検査で判定する。

メニュー・配置・基準画像を手元で一括検査するときは、共有 UI のビルドと製品の依存・Chromium の準備後、リポジトリ直下で `bash platform/scripts/check-layout.sh rag`（または `nl2sql`、`agent`）を実行する。CI と同じビルド版を起動し、部分実行・再試行・skip も検査する。ポートを変える場合は `PLAYWRIGHT_PORT` を指定し、NL2SQL では次の番号もテスト用に空ける。開発サーバーでの調査と影響分析は通常の Playwright で行う。

- ボタンの役割は [操作の規約](./decisions-controls.md) と共有部品の操作種別を使う。表示名だけから破壊的操作と判定しない。
- 色・枠・寸法の上書きは [ESLint](./button-contract.mjs) と Stylelint で検出する。動的な値や外部のスタイルは静的検査だけでは判定できない。
- [表示の検査](../../packages/ui/e2e/button-contract.ts) はヘッダー・フォーム・削除確認の配置と高さ、枠の 4 辺、通常時の背景と文字の色を調べる。幅と高さの変化や操作中の挙動は個別の検査でも確認する。
- [明暗の比較](../../packages/ui/e2e/theme-contract.ts) は 3 製品のナビ・チャット・外観設定・API キー一覧・確認画面で、同じ DOM のルート指定だけを変えて位置、寸法、文字、折り返しを比較する。旧 class と data-theme の本文色・面の色も照合する。テーマ変更で React が描画し直す内容、図のキャンバス内、疑似要素は対象外。
- [通知の検査](../../../nl2sql/frontend/tests/e2e/toast-pause.spec.ts) は4種類の通知をキーボードで開き、役割、フォーカス、アイコン、閉じる操作の領域、動きの抑制を調べる。共有の設定画面では未入力の先頭の欄を直した後も、次の不備にフォーカスと説明が移ることを確認する。
- [処理中の操作](../../../nl2sql/frontend/tests/e2e/button-loading-focus.spec.ts) は共通 Button の送信例を明暗・大小の画面で実行し、幅・高さ・ラベル・フォーカスと二重送信の抑止を調べる。製品ごとに独自の送信処理は別途検査する。
- [ページの実測](../../packages/ui/e2e/page-contract.ts) は 3 製品の外観設定・API キー一覧・削除確認を明暗各 9 サイズで調べる。余白・書体・文字サイズ・左端の位置を測り、選んだ不透明な単色の組み合わせで文字 4.5:1、操作の枠線 3:1 を下限とする。720×450 は狭い表示領域での折り返しを確認する。ブラウザー自体のズームや透過色の検証は別に行う。
- 外観設定と一覧で最初の Tab と本文への移動、一覧で前後のフォーカスの遮蔽を確認する。[タブの検査](../../packages/ui/tests/page-contract.test.tsx) は左右の矢印・Home・End で選択とフォーカスが一致することを調べる。
- [操作と表示の検査](../../packages/ui/e2e/accessibility-contract.ts) はメニュー別の合成画面で欄の幅・ツールバーの並び、代表画面で強制カラー・動きの抑制・暗色の面を調べる。アイコンは用途ごとに扱い、補足の文字に添えるものは [文字用の寸法](../../packages/ui/src/components/ui/text-icon.ts) を使う。
- [狭幅と改行の実測](../../packages/ui/e2e/narrow-reading.ts) は 3 製品のアカウント画面で日本語の禁則文字を 5 種類調べる。375px ではタブの最小幅を広げて横あふれを作り、両端と途中のフェード、キー操作後の選択位置を確かめる。
- 自動検査の範囲は共有ヘッダーの区切り、共有タブのキー操作と強制カラーの下線、[分割・図の操作](../../packages/ui/tests/drag-alternatives.test.tsx) と [ファイル選択](../../packages/system-settings/tests/file-picker-alternative.test.tsx) のドラッグ代替手段。新しいドラッグ操作を足すときは代替手段の検査も足す。

## 確かめ方の種類

| 記号 | 確かめ方 | 走る時 | どこ |
|---|---|---|---|
| L | 遵守の lint（違反は CI で止まる） | commit の前・PR | [adherence.oxlintrc.json](./adherence.oxlintrc.json)。規則のテストは `rag/frontend/src/design-system-adherence.test.ts` |
| E | e2e の共通の検査（合成のデータ。desktop / 375px） | PR（影響する spec）・nightly（全件） | `platform/packages/ui/e2e/`（`layout-checks.ts`・`loading-checks.ts`・`field-load-failure.ts`・`font-checks.ts`・`focus-checks.ts` など）と各製品の spec |
| X | axe（WCAG 2.2 の A・AA の tag。serious / critical を失敗。[D-6302](../../../docs/decisions/D-6302-wcag-aa.md)） | nightly | 3 製品の `a11y.nightly.spec.ts`（ナビの全画面。ライト / ダーク） |
| U | 単体テスト（部品の属性・トークンの値） | PR | `platform/packages/ui/tests/` |
| R | 実データの巡回（文字の切れ・横あふれ・小さい操作・axe。画像は人が見る） | 月次・大きな UI の変更の後 | [platform/scripts/ui-audit/audit.mjs](../../scripts/ui-audit/audit.mjs) |
| A | AI のレビュー（UI の観点） | commit の前・MEDIUM 以上の PR | [review-rules.md](../../../docs/agents/review-rules.md)「UI の観点」 |
| M | 手の確認（PR の `検証結果` に書く） | UI の PR | [ui.md](../../../docs/agents/ui.md)「UI 変更の検証」・[README §9](./README.md) |

**機械で確かめられる行は L・E・X・U に寄せる。** 同じ指摘が A・M・R で 3 回出たら、機械の検査を足す Issue を作る（[knowledge.md](../../../docs/agents/knowledge.md)「知見の蓄積」と同じ基準）。合成のデータの検査（E・X）は、候補のある選択肢・あふれる長い文字・mock していない API の画面を通らないので、R で補う（#6292〜#6294 は R で見つかった）。

## 1. アクセシビリティ（WCAG 2.2 の A・AA）

時間のあるメディア（1.2.x の字幕・音声解説）は、製品に動画・音声が無いので対象外。

| 達成基準 | 規則の正本 | 確かめ方 | 抜け |
|---|---|---|---|
| 1.1.1 非テキスト（アイコンだけのボタンの名前・装飾のアイコンを隠す） | [components-controls.md](./components-controls.md)（`Button` の `iconOnly` は `aria-label` 必須） | X・U・A | — |
| 1.3.1 情報と関係（見出し・リスト・表・欄とラベルの結び付き） | [README §9](./README.md)・[components-fields.md](./components-fields.md)・[components-lists.md](./components-lists.md) | X・L（`<table>`・`<select>`・`<details>` の手書きを止める）・A | — |
| 1.3.2 意味のある順序（CSS で見た目の順を DOM の順と変えない） | [components-layout.md](./components-layout.md)「見た目の順と DOM の順」 | L（`order-*`・`*-reverse`・`grid-flow-dense`）・A・M | — |
| 1.3.3 感覚的な特徴（「右のボタン」と位置で指さない） | （規則なし） | A・M | #6301（規則と文言の検査を足す） |
| 1.3.4 表示の向き・1.4.10 リフロー（375px で横にスクロールしない） | [ui.md](../../../docs/agents/ui.md)「UI 変更の検証」 | E（`measureHorizontalOverflow`）・R | #6297（表の狭い画面の見せ方） |
| 1.3.5 入力の目的（`autocomplete`） | [components-fields.md](./components-fields.md)「入力の目的（`autocomplete`）と認証の入力」（自分の ID・パスワードは目的の値、secret・候補・ほかの利用者の欄は `off`） | U（`auth-input-purpose.test.tsx`）・A | — |
| 1.4.1 色だけで示さない | [README §9](./README.md)（`StatusBadge` のアイコン） | U・M（グレースケール） | — |
| 1.4.3 文字のコントラスト 4.5:1・1.4.11 非テキストのコントラスト 3:1 | [tokens.md](./tokens.md)（トークンごとの比） | U（`tokens-css.test.ts`）・X・L（生の色を止める） | — |
| 1.4.4 文字の拡大 200%・1.4.12 文字の間隔 | [tokens.md](./tokens.md)（rem の型のスケール） | L（px の文字サイズを止める）・M | 200% の確認の手順が無い（月次の巡回で 1 画面ずつ） |
| 1.4.13 ホバー・フォーカスで出る内容（Esc で消せる・消えない） | [decisions-controls.md](./decisions-controls.md)（Tooltip） | U・M | — |
| 2.1.1 キーボード（スクロールする領域に届く・全操作がキーで） | [components-lists.md](./components-lists.md)・[ui.md](../../../docs/agents/ui.md)「禁止事項」 | X（`scrollable-region-focusable`）・L（スクロールする `<pre>`。#6293）・M | — |
| 2.1.2 キーボードの罠が無い・2.4.3 フォーカスの順序 | [components-layout.md](./components-layout.md)（ダイアログ・シート） | U・M | — |
| 2.2.1 時間の調整（自動で消える通知） | [messaging.md](../ux-contracts/messaging.md) | U・M | — |
| 2.3.1 点滅・2.3.3 相当の動きの抑制（`prefers-reduced-motion`） | [decisions-layout.md](./decisions-layout.md)・[decisions-controls.md](./decisions-controls.md) | M | — |
| 2.4.1 ブロックのスキップ（本文へスキップ） | [README §9](./README.md) | E・M | — |
| 2.4.2 ページのタイトル（document の `<title>`） | [decisions-layout.md](./decisions-layout.md)「`PageHeader`（変更）」11（「画面の見出し - 製品の名前」。`useDocumentTitle`） | E（全画面の spec の `readDocumentTitle`）・U・X | — |
| 2.4.6 見出しとラベル | [page-archetypes.md](../ux-contracts/page-archetypes.md) | X・R（h1 が 1 つ） | — |
| 2.4.7 フォーカスの表示 | [README §9](./README.md)・[ui.md](../../../docs/agents/ui.md)「禁止事項」 | L（ring・`outline-none` の単独を止める）・M | — |
| 2.4.11 フォーカスが隠れない（固定のヘッダー・下部の固定の行の下に隠れない） | [decisions-layout.md](./decisions-layout.md)「`PageHeader`（変更）」10（貼り付いた帯の高さだけ `scroll-padding`。`useStickyScrollPadding`） | E（`findObscuredFocus`。3 製品の spec。帯を除いた見える範囲より背の高い部品は、どう送っても上か下が隠れるので対象外）・U・M | — |
| 2.5.1 ポインタのジェスチャ（2 本指のタップ・ピンチに 1 本のポインタの代わり） | [components-layout.md](./components-layout.md)「ドラッグの代わりの操作」（`GraphExplorer` のメニューのボタン。#6331） | U（`drag-alternatives.test.tsx`）・E（RAG の `knowledge-base-graph.spec.ts` の 375px のタップ）・M | — |
| 2.5.3 名前に見えている文字を含む | [components-lists.md](./components-lists.md)（ListPicker。#6292） | X（`label-content-name-mismatch`）・R | — |
| 2.5.7 ドラッグの代わりの操作（分割線・図のパン・図の範囲選択・ファイルの投入） | [components-layout.md](./components-layout.md)「ドラッグの代わりの操作」 | U（`drag-alternatives.test.tsx`）・E（RAG の `knowledge-base-graph.spec.ts`）・M | — |
| 2.5.8 操作の大きさ 24px（24×24 未満でも、中心の 24px の円がほかの操作と重ならない間隔なら合格。文の中のリンク・ブラウザの既定のままの部品は例外。タッチ端末は `Button` などが 44px） | [README §9](./README.md)・[decisions-controls.md](./decisions-controls.md)（タッチ端末の当たり判定） | X（`target-size`）・R（間隔の例外と `sr-only` を除いて数える。#6322） | — |
| 3.1.1 ページの言語・3.1.2 部分の言語 | [tokens.md](./tokens.md)・[components-evidence.md](./components-evidence.md)（`lang`） | X・U | — |
| 3.2.1〜3.2.2 フォーカス・入力で勝手に移らない・3.2.3〜3.2.4 ナビと名前の一貫性 | [page-archetypes.md](../ux-contracts/page-archetypes.md)・[shared-features.md](../../../docs/agents/shared-features.md) | A・M | — |
| 3.2.6 同じ場所の助け | [page-archetypes.md](../ux-contracts/page-archetypes.md) §0 の 10 | A・M | — |
| 3.3.1 エラーの特定・3.3.3 エラーの直し方の提案 | [messaging.md](../ux-contracts/messaging.md)・[decisions-controls.md](./decisions-controls.md)（欄の直下） | L（`role="alert"` の手書きを止める）・U・A | — |
| 3.3.2 ラベルと説明（必須の表示） | [decisions-controls.md](./decisions-controls.md) | L（「(任意)」・必須の手書きを止める）・X | — |
| 3.3.4 誤りの防止（消す・戻せない操作の確認） | [buttons.md](../ux-contracts/buttons.md) | A・M | — |
| 3.3.7 入力の重複・3.3.8 認証の手間（貼り付けを止めない） | [components-fields.md](./components-fields.md)「入力の目的（`autocomplete`）と認証の入力」 | U（`auth-input-purpose.test.tsx`）・A・M | — |
| 4.1.2 名前・役割・値 | [components-*.md](./components-reference.md) | X・U | — |
| 4.1.3 状態のメッセージ（`role="status"`・`aria-live`） | [messaging.md](../ux-contracts/messaging.md) | U・L・A | — |

## 2. 操作と配置

| 基準 | 規則の正本 | 確かめ方 | 抜け |
|---|---|---|---|
| 共有の部品を使う（部品・トークンを製品で作らない） | [ARCHITECTURE.md](./ARCHITECTURE.md)・[ui.md](../../../docs/agents/ui.md) | L・A | — |
| 間隔と余白（4 段と 3 種類。数値と外側の余白を書かない） | [D-7515](../../../docs/decisions/D-7515-spacing-owned-by-components.md)・[tokens.md](./tokens.md)・[components-layout.md](./components-layout.md)「間隔を持つ部品と Stack / Row」 | L（`design-system/spacing`）・U（`spacing.test.tsx`）・A（段と関係が合うか） | NL2SQL と RAG の画面は lint が未適用（#7515） |
| コード・SQL・JSON の表示 | [components-layout.md](./components-layout.md)「CodeBlock」 | L（`<pre>` の手書き）・U | — |
| ファイルの選択欄 | [D-7500](../../../docs/decisions/D-7500-one-upload-field.md)・[decisions-controls.md](./decisions-controls.md)「ファイルのドロップ領域」 | E（`findClippedFileDropzoneTexts`）・A | — |
| プロファイル・業務 Agent を選ぶ欄 | [D-7501](../../../docs/decisions/D-7501-target-select-field.md) | U・A | — |
| 操作部品の高さと幅（トークン） | [ui.md](../../../docs/agents/ui.md)「操作部品の高さと幅」 | L・E | — |
| 画面の型（一覧・詳細・作成・編集・設定）と確定の行の置き場所 | [page-archetypes.md](../ux-contracts/page-archetypes.md)・[buttons.md](../ux-contracts/buttons.md)・[decisions-layout.md](./decisions-layout.md)「フォームの操作の並び」 | L（`PageHeader` の actions）・U（設定のカードの保存と変更を破棄の活性）・E（並び）・A | — |
| 狭い画面（375px）で主な情報と操作が画面の中にある | [ui.md](../../../docs/agents/ui.md)「UI 変更の検証」 | E（横あふれ）・R | #6297（表）・#6296（ドロップ領域） |
| 文字を切らない（省略するなら全体を見る手段がある） | [ui.md](../../../docs/agents/ui.md)「切れてはいけない文字」・[decisions-lists-chat.md](./decisions-lists-chat.md)（識別子の見せ方・`MetricTile`・`ListPicker`・一覧の表のセルの文字） | E（`findClippedNameTexts`（表のセルの `table-cell-text` を含む。#6320）・`findClippedFileDropzoneTexts`・`findIdentifierWrapViolations`）・L（指標のタイルの手書き・`break-words` と `anywhere` の併記。#6310）・R（`sr-only` を除いて数える。#6322） | — |
| 主な一覧の表の高さ（広い画面で下端まで伸びる） | [page-archetypes.md](../ux-contracts/page-archetypes.md)「主な一覧の表の高さ」 | E（`findShortMainLists`・`findListsPushingContent`）・R（対象外の表の理由） | — |
| 一覧の並び・件数・ページング | [D-7208](../../../docs/decisions/D-7208-list-default-page-size-100.md)・[components-lists.md](./components-lists.md) | U・L（一覧の高さ） | — |
| 一覧のツールバー（検索欄・絞り込み） | [components-lists.md](./components-lists.md) | L（`SearchField`）・E（ツールバーの高さと幅） | #6298（検索欄のラベル） |

## 3. 状態とメッセージ

| 基準 | 規則の正本 | 確かめ方 | 抜け |
|---|---|---|---|
| 読み込み中（領域の先頭に 1 つ・時間で段階） | [ui.md](../../../docs/agents/ui.md)「読み込み中」 | E（`loading-checks.ts`）・L（Spinner の直置き） | — |
| 空・取得の失敗・再試行 | [messaging.md](../ux-contracts/messaging.md) | E（`field-load-failure.ts`）・L・X（失敗の画面） | — |
| 操作の結果（成功・失敗の置き場所） | [messaging.md](../ux-contracts/messaging.md)・[buttons.md](../ux-contracts/buttons.md) | L・A | — |
| ライト / ダーク | [tokens.md](./tokens.md) | X（両方）・M | — |

## 4. 文言

| 基準 | 規則の正本 | 確かめ方 | 抜け |
|---|---|---|---|
| 文言は i18n 経由・日本語が主 | [AGENTS.md](../../../AGENTS.md)「言語」 | A | — |
| 3 製品で同じ機能は同じ書き方（「質問」など） | [shared-features.md](../../../docs/agents/shared-features.md) | A | — |
| 欄の説明は用途だけ（状態・実装の詳細を書かない） | [ui.md](../../../docs/agents/ui.md)（欄の説明。#6255） | A・M | — |
| 位置に頼る語（「右の」「下の」）を使わない | （規則なし） | A・M | #6301 |
| ダウンロードのボタンと通知の文言（「〈中身〉 〈形式〉 をダウンロード」） | [buttons.md](../ux-contracts/buttons.md)「ファイルをダウンロードする操作」 | A | — |
| 固定の確認語は `ADMIN_EXECUTE` だけ | [D-7448](../../../docs/decisions/D-7448-one-confirmation-word.md) | U・E | — |
| 日時は年つき（`DISPLAY_DATE_TIME`） | [ui.md](../../../docs/agents/ui.md)「日時」 | U・A | — |
| 確定のボタンの文言 | [buttons.md](../ux-contracts/buttons.md) | A | #6300 |

## 5. 更新の手順

- 新しい規則を足したら、この表に行を足すか、既存の行の `規則の正本` と `確かめ方` を直す（同じ PR）。
- 月次の巡回・レビューで抜けを見つけたら Issue を作り、`抜け` に番号を書く。直したら `抜け` を「—」に戻し、確かめ方の記号を足す。
- 確かめ方が `M` だけの行は、機械の検査にできないかを月次の確認で見直す。
