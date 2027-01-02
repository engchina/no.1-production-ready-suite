---
title: "共有 UI の部品の参照: 根拠・原文のプレビュー"
version: 1.3.0
status: approved
owner: platform
created: 2026-12-07
updated: 2027-01-02
---

# 共有 UI の部品の参照: 根拠・原文のプレビュー

> [共有 UI の部品の参照（components-reference.md）](./components-reference.md) から、部品の群で分けた文書（#6157）。**節の見出しと本文は分ける前のまま**で、ほかの文書・コードのコメント・lint の文が書く「components-reference「…」」は、この文書の同じ名前の節を指す。正は `platform/packages/ui/src` の型と実装で、決定と理由は [README.md](./README.md) §4。

## 回答の根拠と本文の節: AnswerEvidence / EvidenceList / EvidenceCard / AnswerSections — **新規**（#2328。RAG の `AnswerCitations` / `CitationCard` / `AnswerText` から移した）

チャット・RAG 検索・実行の詳細で、回答の根拠と回答の本文の節を**同じ部品**で出す（見た目が似た製品ごとの写しを作らない）。製品は自分の根拠の形を下のデータの契約に写して渡すだけで、文言は `evidenceLabels()`（3 製品で同じ書き方。上書きは `evidenceLabels({ … })`）。

```tsx
import { AnswerEvidence, AnswerSections, evidenceLabels, type EvidenceListItem } from "@production-ready/ui";

// 回答の本文の下・回答の評価の前（チャット・実行の詳細で同じ位置）
<AnswerEvidence
  items={items}                       // EvidenceListItem[]
  idPrefix={`message-${id}`}          // 開くボタンの test id（`<idPrefix>-source-<番号>`）
  labels={evidenceLabels()}
  onOpenSource={source.open}          // 渡すと各カードに「根拠を表示」（部品が描く。3 製品で同じ名前）
  renderActions={(item, index) => …}  // 操作の行の右の組（根拠の評価）
/>

// 回答の本文: 要約の段落 →「資料により確認できた事項」（各項目の下に「根拠：文書 p.N」）→「資料から確認できなかった事項」
<AnswerSections blocks={[
  { kind: "paragraph", key: "p", content: "…" },
  { kind: "section", key: "s", title: "資料により確認できた事項",
    entries: [{ key: "e", content: "…", citations: [{ key: "c", label: "根拠：文書 A.pdf p.3", ariaLabel: "…", onOpen }] }] },
  { kind: "content", key: "t", content: <表など>, citations: [...] },
]} />
```

| 部品 | 主な props | 説明 |
|---|---|---|
| `AnswerEvidence` | `items`・`idPrefix?`・`labels?`・`onOpenSource?`・`renderActions?`・`renderExtra?`・`listTestId?`・`open?` / `onOpenChange?`・`className?`・`testId?`（既定 `answer-citations`） | 見出し「AI に渡した N 件 ／ 回答で引用 M 件 ／ うち該当確認済み X 件 ／ 参考 Y 件」の plain の `Disclosure`（**既定は閉じる**）。中身は `EvidenceList`。根拠が 0 件なら何も出さない。まとまりの表示・見方の切り替え（タブ）は持たない（#2388。文書名と節はカードのチップにある） |
| `EvidenceList` | `items`・`labels?`・`onOpenSource?`・`renderActions?`・`renderExtra?`・`idPrefix?`・`testId?` | カードの一覧。`bounded-scroll-area-lg`（**一定の高さの中で縦にスクロール**し、回答の評価を押し下げない）。`onOpenSource` があれば各カードの操作の行の左の組に `EvidenceSourceButton`、`renderActions` は右の組。回答を作らない検索の結果（RAG 検索・実行の詳細）は、画面の見出し「検索結果（N）」の下にこれだけを置く |
| `EvidenceSourceButton` | `fileName`・`onOpen`・`labels?`・`data-testid?` | 根拠を右のサイドパネルで開くボタン「根拠を表示」（`secondary`・`LocateFixed`・`aria-haspopup="dialog"`・読み上げ「〈文書名〉の根拠を表示」。3 製品で同じ。#2388）。一覧の外の 1 件のカード（RAG の `CitationCard`）で使う |
| `EvidenceCard` | `item`・`index`・`labels?`・`leadingActions?`・`actions?`・`children?` | カード: 番号・文書名・旧版・引用の印（`EvidenceAnswerUseBadge`）・経路のバッジ・本文 3 行・場所のチップ（`dl`）・補足のタグ・原典のリンク・スコアの面（取得スコアと Rerank のメーター）・操作の行（左の組 `leadingActions` は「根拠を表示」、右の組 `actions` は根拠の評価など。どちらも無ければ区切り線の行を出さない） |
| `EvidenceSourceSheet` | `open`・`onClose`・`item: EvidenceListItem \| null`・`index`・`labels?`・`kind?`（`answer` 既定 / `search`）・`showScores?`（既定 `true`。検索しない原文閲覧では `false`）・`children?`（原文のプレビュー）・`returnFocusRef?`・`data-testid?`（既定 `evidence-source-sheet`） | 根拠 1 件を**右のサイドパネル**で開く（#2360）。枠は `SideSheet`（右・`wide`。sm 未満は全画面。×・Escape・scrim で閉じ、開いた操作へフォーカスを戻す）。見出しは「回答の根拠」（`kind="search"`。回答を作らない検索の結果の箇所は「検索で見つかった箇所」）。上部の要約（`evidence-source-summary`）はカードと同じ描画（番号・文書名・引用の印・経路・抜粋・チップ・スコア。操作の行は持たない。#2462）。`showScores=false` はスコア領域とその列だけを省き、測定値を書き換えない。検索・回答の実測0は既定どおり表示する（#4516）。下に `children`（`evidence-source-preview`。パネルの残りの高さ、最小 24rem / sm 以上 32rem）。`children` があれば抜粋の全文と頁・章節のチップを「抜粋とページ・章節」の `Disclosure`（plain・sm。`evidence-excerpt-details`）に入れて既定で閉じ（開くたび・根拠を替えるたびに閉じた状態から。#2502）、無ければ全文。本文の根拠の行と、一覧の「根拠を表示」は、どちらもこのパネルを開く（`children` は RAG・Agent とも共通の `DocumentPreview`。#2389） |
| `useEvidenceSource<T>()` | — | パネルで開く根拠の状態（`selected`・`shown`・`mounted`・`open(value)`・`close()`）。`shown` は閉じた後も前の根拠を覚え（滑って消える間も中身を出す）、`mounted` は一度開くまで false（閉じた後もパネルを描いたままにし、フォーカスを戻す） |
| `SourceVersionStaleNotice` / `isSourceVersionStale` | `message?`（既定は共通の文言）/ `error` | 再索引などで引用の版を表示できない根拠の案内（info の `Banner`。エラーと再試行を出さない）と、失敗がそれに当たるかの判定（`errorCode === "source_stale"`）。`EvidenceReader` と原本の対応箇所は内部で使い、製品は自前の取得（Agent のプレビューの発行・RAG の ID からの根拠の読み取り）の失敗に使う（#4092） |
| `SourceCarriedOverNotice` | なし | 引用した版が消え、今の版で本文が完全に同じ箇所を代わりに表示していることの案内（info の `Banner`）。原文の上に必ず出し、`SourceVersionStaleNotice` と同時に出さない（#4169） |
| `SourceDownloadLink` | `href` | 根拠の原文の上の右端に置く「原本をダウンロード」（`ghost`・`sm`）。どの形式の表示でも、`EvidenceSourceSheet` の `children` の先頭（`SourceCarriedOverNotice` があればその下）に 1 つだけ置く。`href` は変換した PDF ではなく原本（#7271） |
| `EvidenceAnswerUseBadge` | `use`・`labels?` | 該当確認済み =「回答で引用」（success）、参考 =「参考」（neutral・`BookOpen`）、使われ方が不明 =「回答で引用」（info） |
| `evidenceCountLabel` | `(items, labels?)` | 見出しの文。引用したかが分からない（`usedInAnswer: null`。検索だけ）なら件数だけ、0 件の項目は出さない |
| `AnswerSections` / `AnswerCitationLinks` | `blocks`・`live?`・`children?`（シート・ダイアログ）・`testId?`（既定 `answer-text`）・`passages?`・`passageLabels?` | 段落（`paragraph`）・段落にできない塊（`content`。表など）・見出しつきの箇条書き（`section`。`muted` の項目は印なしの補足。項目の `content` が表などのブロックを含むなら `block`。#4734）と、各段落・項目の下の根拠の行（`onOpen` があれば強調色の押せる行、無ければ文字だけ）。`passages`（#2738）を渡すと、段落・項目の原文（`passageText`。無ければ文字列の `content`）と印の `text` を照合して印を付け、本文の上に回答全体の注意、後ろに「根拠と矛盾し除いた内容」「確認が必要な点」の節を足す |
| `MarkdownInlineText` | `text`・`labels?` | 段落・項目の中の太字・斜体・コード・リンクだけを描く（`<p>` / `<li>` の中に置く） |

**データの契約（`EvidenceListItem`）**: `key`・`fileName`・`text`・`usedInAnswer: boolean | null`・`answerUse: "confirmed" | "reference" | null`・`superseded?`・`routeBadges?`（翻訳済み）・`score: number | null`・`rerankScore: number | null`・`chips?: { id, label, value }[]`（`label` は読み上げ）・`tags?: { id, value, icon?, tone? }[]`・`sourceUrl?`（https）。

- RAG: `RetrievedChunk` → `citationEvidenceItem`（`platform/packages/system-settings/src/rag-screens/search/citation-evidence.ts`）。根拠のパネルは `CitationSourceSheet`（`EvidenceSourceSheet` に原文のプレビュー `DocumentPreview` を渡す）。
- Agent: 成果物 `answer_evidence`（backend の `answer_evidence.py`）→ `answerEvidenceData`（`platform/packages/system-settings/src/agent-chat/answer-evidence.ts`）。RAG の回答をそのまま出した回答は、`ragAnswerView` で RAG 検索の `AnswerText` に渡す形にし、同じ部品で描く（原文のシートだけ `renderSource` で渡す。#7758）。根拠のパネルは `EvidenceSourceSheet` に RAG と同じ `DocumentPreview`（`RagSourcePreview`）を渡す。原文は RAG の画面用の Cookie の API ではなく、Agent の backend（`GET /api/runs/{run_id}/source-preview`）が閲覧者として RAG に作らせた短命の署名つきの URL で読む（#2389）。
- 単体テストは `packages/ui/tests/answer-evidence.test.tsx`・`answer-sections.test.tsx`・`answer-passage-marks.test.tsx`（段落の印の契約の事例を読む）・`evidence-figure.test.tsx`。

---

## 原文のプレビュー: DocumentPreview / PreviewViewer / evidencePreviewFocus — **新規**（#2389。RAG の `DocumentPreview` / `PreviewViewer` / `lib/bbox.ts` / `lib/preview-viewer.ts` から移した）

RAG の文書の詳細・根拠のパネルと、Agent の根拠のパネルで、原文のプレビュー（ページの画像・ページ送り・拡大縮小・幅に合わせる・全体表示・回転・強調の位置へ移動・「p.N の M か所を強調しています」・bbox の強調）を**同じ部品**で出す。部品は製品の API を知らず、データの取り方は props で渡す。

```tsx
import { DocumentPreview, documentPreviewLabels, evidencePreviewFocus } from "@production-ready/ui";

const focus = evidencePreviewFocus(chunkMetadata);   // 最初のページ・bbox・要素ごとの強調（RAG と Agent で同じ計算）
<DocumentPreview
  kind="pdf"                                          // pdf | image | text | unsupported（製品が決める）
  fileName={fileName}
  pages={{ status: "ready", pages: [{ pageNumber: 1, points: { width, height }, imageUrl: (dpi) => url }] }}
  imageUrl={imageUrl}                                 // kind=image
  loadText={(signal) => fetchText(url, signal)}       // kind=text（失敗は throw → 理由と再試行）
  textKey={url}
  downloadUrl={downloadUrl}                           // 表示できない形式と、描けない PDF（pages の status が fallback）のダウンロード（無ければボタンなし）
  unsupportedMessage={message}                        // 製品だけの案内（Agent の根拠のダウンロードの案内など）
  {...focus}
  labels={documentPreviewLabels({ retry: t("common.retry") })}
  sizing="fill"                                       // fill（親に合わせる）/ page（ページの縦横比）/ bounded（高い一覧と同じ共通上限）
/>
```

| 部品 | 主な props | 説明 |
|---|---|---|
| `DocumentPreview` | `kind`・`fileName`・`pages?`（`loading` / `ready` / `fallback` / `error`〔`error`・`onRetry`〕）・`imageUrl?`・`loadText?` / `textKey?`・`downloadUrl?`・`unsupportedMessage?`・`focus*`・`highlights?`・`sizing?`・`labels?` | 読み込み中は `TimedLoadingState` と内容の形の `Skeleton`（`preview-loading`）、理由のある失敗は `ApiErrorState`（理由・詳細・再試行）、PDF・画像は `PreviewViewer`、本文は中でスクロールする `pre`、表示できない形式と、ページの画像を描けない PDF（パスワード付き・破損など）は案内とダウンロード。ブラウザ内蔵の PDF 表示は、フォーカスとスクロールを奪うので使わない（#7660） |
| `PreviewViewer` | `pages`・`fileName`・`kind`（`pdf` / `image`）・`focusPage?`・`highlights?`・`sizing?`・`labels?` | ツールバー（ページ送り・縮小 / 拡大・横幅に合わせる・全体を表示・回転・強調した位置へ移動）、強調の状態の行、Ctrl + ホイール・キーボード・ドラッグのパン。ページの画像は `referrerPolicy="no-referrer"` で読む（署名つきの URL） |
| `evidencePreviewFocus` | `(metadata)` | 根拠の metadata（頁・bbox・座標の解釈・要素の表示領域）から `focusPage` / `focusBbox` / `focusBboxMode` / `focusBboxUnit` / `focusPageSize` / `highlights` を作る |
| `documentPreviewLabels` | `(overrides?)` | 文言の既定（3 製品で同じ書き方） |
| bbox の計算（`bboxFromMetadata` ほか）・`previewLayout` ほか | — | 旧 RAG の `lib/bbox.ts` / `lib/preview-viewer.ts`（RAG の文書の詳細の強調の計算も使う） |

- RAG: `platform/packages/system-settings/src/rag-screens/documents/DocumentPreview.tsx` が RAG の文書の API（原本・処理後のファイル・preview-pages・ページの画像・本文の文字コードの判定）をつなぐ。根拠のパネル（`CitationSourceSheet`）と文書の詳細（`DocumentWorkspace`）が使う。
- Agent: `agent/frontend/src/components/evidence/RagSourcePreview.tsx` が `GET /api/runs/{run_id}/source-preview`（RAG の `rag_read_source` の `include_preview` で、閲覧者に縛った 5 分の署名つきの URL）をつなぎ、開いている間は期限の前に取り直す。
- 単体テストは `packages/ui/tests/document-preview.test.tsx`・`bbox.test.ts`・`bbox-highlights.test.ts`・`preview-viewer.test.ts`。

---

## 内容の言語: resolveContentLang / detectContentLang / normalizeContentLang — **新規**（#3335）

利用者の内容（回答・根拠の抜粋・質問・文書のプレビューの本文）の要素に内容の言語の `lang` を付け、共有の tokens（`tokens/fonts.css`）の `:lang()` で漢字の字形を切り替える（`zh-Hans` は Noto Sans SC、`zh-Hant` は TC、`zh-HK` は TC を先頭にした並び。画面の文言は `<html lang="ja">` のまま）。決めたことと理由は README §2「内容の言語の字形」。

| 部品・関数 | `lang` の渡し方 | 付ける要素 |
|---|---|---|
| `AnswerSections` | `lang?`（無ければ段落・項目の `passageText` / 文字列の `content` から判定）。段落・項目の `lang?`（`null` は製品の決まった文言。#3349） | 段落・項目の文・表やコードの塊・引用だけ。節の見出しは見出しの文字から判定。入れ物・根拠の行・ボタン・段落の印・`extra` には付けない（#3349） |
| `AnswerPlainText`（新規） | `lang?`（無ければ `text` から） | 節に分けない回答（生成中・書式に合わない本文）の `p`。`children`（カーソル）を後ろに置くときは本文だけを包み、`children` は外（#3349） |
| `MarkdownText` | `lang?` | 外側の `div`（リンクの読み上げの補足は `uiTextLang()`） |
| `ExcerptContent` | `lang?` | 段落・表の題・セル（表の読み上げの名前 `tableLabel` は外。#3349） |
| `EvidenceCard` などの根拠の一覧 | `EvidenceListItem.lang?` | 抜粋（`citation-text`） |
| `ChatUserMessage` / `ChatTurn` | `lang?` / `questionLang?`（無ければ文字列の質問から） | 質問の吹き出し |
| `DocumentPreview`（`kind="text"`） | `textLang?` | 本文の `pre` の中の本文（`preview-text-body`。領域の読み上げの名前は外。#3349） |
| `uiTextLang()` | — | 画面の文言の言語（`<html lang>`、無ければ `ja`）。内容の要素の中に置くしかない部品の文言にだけ付ける（#3349） |
| `resolveContentLang(lang, text)` | 値（BCP 47）ならそれ（`normalizeContentLang` でそろえる）、`null` なら付けない、`undefined` なら `detectContentLang(text)` | 製品が内容を自前の要素で出すとき |

- 取込などで言語が分かっていれば値を渡す（`zh-CN` → `zh-Hans`、`zh-TW` → `zh-Hant`、`zh-HK` / `zh-Hant-HK` → `zh-HK`、`ja-JP` → `ja`）。今は 3 製品とも取込で言語を持たないので、本文からの判定で付く。
- `detectContentLang` は決められなければ `undefined`（`lang` を付けない）。`zh-HK` は判定しない。
- 単体テストは `packages/ui/tests/content-lang.test.tsx`。e2e は `font-checks.ts` の `renderedLangFonts`（3 製品の書体の spec）と、RAG の `chat.spec.ts` の中国語の内容の会話（Chromium が実際に使った書体を CDP で確かめる）。


### 文書プレビューの現在ページの通知（#3610）

`DocumentPreview` / `PreviewViewer` は任意の `onPageChange(page: number)` を受けます。同じページへの再移動には `focusRequestKey` を変えて通知します。ページ画像の初期表示・ページ送り・出典への移動で、表示中の実ページ番号を通知します。本文だけの表示は通知しません。呼び出し側は表示の絞り込みに使い、出典の強調の focusPage とは別に保持します。

抽出項目の定義のように複数の欄を横に並べる表形式の編集行は、通常の単一入力フォームの FormGrid の最大幅で止めず全幅を使用します（#3608）。名前・型の幅の段は維持し、説明に残りの幅を割り当てます。


`SelectField` の `wrapOptions`（既定 false）は、展開した選択肢のラベルを省略せず折り返します。番号例などが判断に必要な長い選択肢で使います。欄の幅は従来の width の段で指定します（#3613）。

### `ViewportScrollRegion`

カードの主一覧を標準の 5 / 10 行相当の上限で縦スクロールにする。desktop では主一覧の `DataTable.growToViewport` と同様に、スクロール位置を差し引いた表示領域の下余白まで上限を伸ばす。小さな画面では標準密度を維持する。`RunHistoryTable.growToViewport` は同じ指定を内側の `DataTable` に渡す。

### TraceExplorer

`RunTimeline` の「軌跡を調べる」から開く、3 製品共通の呼び出し調査。時間の概観・検索・種類/状態・階層/開始時刻順・選択連動の詳細を提供する。広い置き場所は 2 列、狭い場所は一覧/詳細を切り替える。`RunTimelineStep.operationName` に記録された操作名を渡す。文言は `explorerLabels`（`DEFAULT_TRACE_EXPLORER_LABELS`）で上書きできる。振る舞いの正本は [run-history.md](../ux-contracts/run-history.md) の「軌跡の調査」。

### 実行の詳細のフィールド間隔

`RunStepDetailsView` は識別子・時刻・技術属性を同じ列幅と行間で表示する。文字だけの行は本文の行高に合わせ、識別子のコピーだけに共有の行内操作の高さを確保する。開始・終了時刻にはコピー操作を置かず、Span ID の直後に表示する。処理内容がないグループは余白も作らない。

「処理の経過」の収縮行は名前・状態・所要時間に限定し、結果・スキップ理由を行の直下に重複表示しない。必要な説明は展開した詳細と軌跡に保持する。

### テキスト原本の表示範囲通知（#3995）

`DocumentPreview` の `loadTextRange` は `DocumentTextRange` を返す。任意の `revision` と `previous_offset`／`next_offset` を使って、長さ上限を保った構造単位の移動ができる。`onTextRangeChange` は取得に成功して実際に表示した範囲だけを通知する。座標は Unicode codepoint とし、原本と抽出本文の座標の変換・版の検証は製品が担当する。失敗・取消した応答では通知しない。`focusRequestKey` を変えるとテキストの引用／章節位置も再取得する。

---

## 構造化した原文の共通表示（#4888）

`EvidenceReader`は`blocks[].record`があるとき、共有の`SourceRecordView`でCSV/Excelの表行列とWord段落/表を表示する。引用した記録の表は「項目 → 値」の縦の一覧（`RunFactList`。375px は 1 段、改行・40 文字超の値は全幅、空の値は「—」）にし、記録の枠ごと左の線と薄い背景で強調する（値ごとの下線は付けない。#5415）。前後の記録の表は`DataTable`で、セルを上にそろえ、長い値の列に最小幅 20rem を付ける。段落の文の強調は`CodepointHighlight`。保存された記録単位の強調を文字単位の精密な引用と区別し、原生の行列/段落位置を出す。引用に含まれない前後文と、`highlight=false`の未確定の引用は強調しない。

解析画面は`purpose="selection"`で選択位置の文言を使い、Chatは既定の引用の文言を使う。位置と版の検証は製品backend、配色・文字・表・フォーカス・明暗テーマは共有UIが担う。取得失敗/再試行・版失効・有限の前後文・目次の既存動作を維持する。

### 引用readerの通常表の高亮（#4892）

`ExcerptContent.highlights` は元HTML上のcodepoint範囲を受ける。`parseExcerpt` が文字のあるセル片の原文範囲を任意に記録し、対応するセル全体を既存の`CodepointHighlight`で強調する。既定の解析結果・コピー用テキスト・表の意味やレイアウトは変えない。タグ属性・scriptなどの非表示部分・無効な座標はセルへ投影しない。引用readerは未確定の引用と参考文脈を強調せず、表はセル単位である旨を案内する。HTMLの実行や同文の検索で位置を推測する機能ではない。

```bash
cd platform/packages/ui
npx vitest run tests/excerpt-highlight.test.tsx tests/excerpt-text.test.tsx tests/evidence-reader.test.tsx tests/source-record-view.test.tsx
npm run typecheck
npm run build
```

### 保存済み表の引用範囲（#4897）

`ExcerptContent contentKind="table"` はHTMLに加え、解析器が保存する縦線の表も共有の`DataTable`で表示する。
セルの元文字列のcodepoint範囲から強調し、列数が不揃い・行途中・1行だけなど行列を確定できない断片は元の文字列と範囲を保って表示する。
強調する範囲（`highlights`）のある通常の本文では、縦線の並びを表と推測しない。別表現のHTMLへ差し替えて座標を再利用しない。

### 抜粋の Markdown の表（#7682）

`ExcerptContent` は、強調する範囲が無い本文の中の Markdown の表（区切りの行の無い `| A | B |` の行の並びを含む）も、前後の文と分けて `DataTable` で出す。見分け方は回答の本文と同じ `splitMarkdownTables`（`headerlessRows`）で、列の番号は足さず、列数の違う行のセルも捨てない（`sourceRows`）。根拠のカードの 3 行の抜粋は `excerptDisplayText` を使い、表を「セル / セル」の行にする。

- 使う所: 根拠のカードとパネル、Wiki 検索の原文、Graph 検索の原文と根拠の原文（`SourceQuote`）、実行履歴の Graph の根拠、チャットの「参考情報」の表の引用。
- Wiki 検索の一覧の抜粋（検索結果と「構成」）は `ListExcerpt` を使う（#7767）。抜粋は原文の先頭を文字数で切ったものなので、途中で切れた最後の行を閉じてから `excerptDisplayText` に渡す。表のある抜粋だけ 3 行で出す。
- 原本の中の引用の位置を探す文字は `excerptPlainText` のままにする（表の記号を除くと、`.md` などの原本で当たらなくなる）。

```bash
cd platform/packages/ui
npx vitest run tests/excerpt-highlight.test.tsx tests/excerpt-text.test.tsx tests/evidence-reader.test.tsx tests/tabular-data.test.ts
npm run typecheck
cd ../../../rag/frontend
PLAYWRIGHT_PORT=3198 npx playwright test e2e/citation-text-preview.spec.ts
```
