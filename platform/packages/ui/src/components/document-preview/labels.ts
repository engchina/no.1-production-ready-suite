/**
 * 原文のプレビュー（ページの画像のビューア・テキスト・表示できない形式の案内）の文言（すべて翻訳済み。#2389）。
 * RAG の文書の詳細・根拠のパネルと、Agent の根拠のパネルで同じ書き方にするため、既定の {@link documentPreviewLabels}
 * を使う。製品だけの案内（Agent の根拠のパネルのダウンロードの案内など）は部品の `unsupportedMessage` で渡す。
 */
export interface DocumentPreviewLabels {
  toolbar: string;
  region: (fileName: string) => string;
  keyboardHint: string;
  previousPage: string;
  nextPage: string;
  pageStatus: (page: number, total: number) => string;
  pageStatusLabel: (page: number, total: number) => string;
  zoomIn: string;
  zoomOut: string;
  zoomStatus: (percent: string) => string;
  zoomStatusLabel: (percent: string) => string;
  fitWidth: string;
  fitPage: string;
  rotateLeft: string;
  rotateRight: string;
  focusHighlight: string;
  highlightStatus: (page: number, count: number) => string;
  highlightElsewhere: string;
  highlightPages: string;
  highlightPage: (page: number) => string;
  highlightPageLabel: (page: number) => string;
  /** ページの一覧を読み込んでいる間。 */
  loading: string;
  /** ページの画像を読み込んでいる間（#2474）。 */
  pageLoading: string;
  pageError: string;
  textLoading: string;
  textRange: (start: number, end: number, total: number) => string;
  /** テキストのプレビューで、引用した箇所を見つけて強調したときの案内（#2512）。 */
  textHighlightStatus: string;
  fetchError: string;
  retry: string;
  /** ページの画像を描けないとき（テキスト）の位置の案内。値は % の文字列。 */
  bboxFocus: (values: { page: number | string; x: string; y: string; width: string; height: string }) => string;
  bboxMapLabel: (page: number | string) => string;
  bboxPreviewLabel: (page: number | string) => string;
  unsupported: string;
  /** ページの画像を描けない PDF（パスワード付き・破損など。#7660）。 */
  unrenderable: string;
  download: string;
}

/** 3 製品で同じ原文のプレビューの文言。 */
export function documentPreviewLabels(overrides: Partial<DocumentPreviewLabels> = {}): DocumentPreviewLabels {
  return {
    toolbar: "プレビューの操作",
    region: (fileName) => `${fileName} のプレビュー`,
    keyboardHint:
      "キーボード: + / - で拡大・縮小、0 で全体表示、W で横幅に合わせる、R で右に回転（Shift+R で左）、PageUp / PageDown でページ送り、Home / End で最初・最後のページ、H で強調した位置へ移動、矢印キーで移動します。Ctrl を押しながらホイールでも拡大・縮小できます。",
    previousPage: "前のページ",
    nextPage: "次のページ",
    pageStatus: (page, total) => `${page} / ${total}`,
    pageStatusLabel: (page, total) => `${total} ページ中 ${page} ページ目`,
    zoomIn: "拡大",
    zoomOut: "縮小",
    zoomStatus: (percent) => `${percent}%`,
    zoomStatusLabel: (percent) => `表示倍率 ${percent}%`,
    fitWidth: "横幅に合わせる",
    fitPage: "全体を表示",
    rotateLeft: "左に回転",
    rotateRight: "右に回転",
    focusHighlight: "強調した位置へ移動",
    highlightStatus: (page, count) => `p.${page} の ${count} か所を強調しています`,
    highlightElsewhere: "強調した位置は別のページにあります",
    highlightPages: "強調のあるページ",
    highlightPage: (page) => `p.${page}`,
    highlightPageLabel: (page) => `強調のある ${page} ページ目を表示`,
    loading: "プレビューを読み込んでいます",
    pageLoading: "ページを読み込んでいます",
    pageError: "このページの画像を表示できませんでした。",
    textLoading: "テキストを読み込んでいます",
    textRange: (start, end, total) => `${start.toLocaleString()}–${end.toLocaleString()} / ${total.toLocaleString()} 文字`,
    textHighlightStatus: "引用した箇所を強調しています",
    fetchError: "プレビューを取得できませんでした。",
    retry: "再試行",
    bboxFocus: ({ page, x, y, width, height }) => `位置: p.${page} / bbox x=${x}% y=${y}% w=${width}% h=${height}%`,
    bboxMapLabel: (page) => `p.${page} の bbox 座標マップ`,
    bboxPreviewLabel: (page) => `p.${page} の bbox プレビュー`,
    unsupported: "このファイル形式はプレビューに対応していません。",
    unrenderable: "このファイルはプレビューできません。ダウンロードして確認してください。",
    download: "ファイルをダウンロード",
    ...overrides,
  };
}

export const DEFAULT_DOCUMENT_PREVIEW_LABELS: DocumentPreviewLabels = documentPreviewLabels();

/** 引用の版を表示できないときの案内（3 製品で同じ文言）。 */
export const SOURCE_VERSION_STALE_MESSAGE = "資料が再処理されたため、回答時点の引用の版は表示できません。";

/** 引用の版が消え、今の版の同じ本文の箇所を表示しているときの案内（3 製品で同じ文言。#4169）。 */
export const SOURCE_CARRIED_OVER_MESSAGE = "資料が再処理されたため、現在の版で本文が同じ箇所を表示しています。";

/** 原本対応の表示文言。RAGとAgentが同じリソースを使用する。 */
export function originalSourceLabels() {
  return {
    title: "原本の対応箇所", loading: "原本の対応箇所を読み込んでいます",
    retry: "再試行", failed: "原本の対応箇所を取得できませんでした。",
    unrecorded: "原本のノード位置は記録されていません。対応する解析方式で再解析すると保存できます。",
    unresolved: "原本との対応を確認できません。似た本文への移動は行いません。",
    versionMismatch: "保存した解析版と原本が一致しません。新しい版へ自動で移動しません。",
    original: "原本", prepared: "処理後ファイル",
    citationElement: "原本と抽出要素の対応です。引用の文字範囲は未確定です。",
    note: "強調部分が抽出本文に対応します。整形で追加した見出しや記号は含みません。",
    previousNode: "前の原本ノード", nextNode: "次の原本ノード",
    previous: "前の部分を読む", next: "後の部分を読む", body: "原本の対応本文",
  };
}

/** 保存された表の座標と描画粒度の共通文言。 */
export function sourceTableHighlightLabels() {
  return {
    cells: "表は対応するセル単位で強調しています。",
    text: "表の行列を確認できないため、原文の文字位置を強調しています。",
  };
}
