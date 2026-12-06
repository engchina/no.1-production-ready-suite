/**
 * 日本語文言: `sourceProfile.*`（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const sourceProfileJa = {
  "sourceProfile.documentWorkspaceTitle": "原本情報",
  "sourceProfile.documentId": "文書 ID",
  "sourceProfile.documentIdCopy": "文書 ID をコピー",
  "sourceProfile.documentIdCopied": "文書 ID をコピーしました",
  "sourceProfile.documentIdCopyFailed": "コピーできませんでした。ID を選んでコピーしてください。",
  "sourceProfile.parser": "原本判定",
  "sourceProfile.previewKind": "プレビュー",
  "sourceProfile.contentType": "MIME type",
  "sourceProfile.hash": "SHA-256",
  "sourceProfile.unsupportedReason": "未対応理由",
  "sourceProfile.fileType.word": "Word",
  "sourceProfile.fileType.excel": "Excel",
  "sourceProfile.fileType.powerpoint": "PowerPoint",
  "sourceProfile.modality.pdf": "PDF",
  "sourceProfile.modality.image": "画像",
  "sourceProfile.modality.text": "テキスト",
  "sourceProfile.modality.html": "HTML",
  "sourceProfile.modality.email": "メール",
  "sourceProfile.modality.office": "Office",
  "sourceProfile.modality.unknown": "不明",
  "sourceProfile.preview.pdf": "PDF",
  "sourceProfile.preview.image": "画像",
  "sourceProfile.preview.text": "テキスト",
  "sourceProfile.preview.html": "HTML",
  "sourceProfile.preview.email": "メール",
  "sourceProfile.preview.office": "Office",
  "sourceProfile.preview.unsupported": "未対応",
  "sourceProfile.backend.local": "ローカル解析",
  "sourceProfile.parser.pdf": "PDF レイアウト解析",
  "sourceProfile.parser.image": "画像 OCR",
  "sourceProfile.parser.text": "テキスト構造化",
  "sourceProfile.parser.html": "HTML セマンティック解析",
  "sourceProfile.parser.email": "メール構造化",
  "sourceProfile.parser.office": "Office 構造化",
  "sourceProfile.parser.outlookMsg": "Outlook MSG 未対応",
  "sourceProfile.parser.tiffImage": "TIFF 画像未対応",
  "sourceProfile.parser.legacyOffice": "旧 Office(要変換)",
  "sourceProfile.parser.macroOffice": "マクロ付き Office(要変換)",
  "sourceProfile.parser.officeTemplate": "Office テンプレート(要変換)",
  "sourceProfile.parser.odtRtf": "ODT・RTF(要変換)",
  "sourceProfile.parser.generic": "汎用解析",
  "sourceProfile.warning.duplicate": "同一内容の文書が既に登録されています。",
  "sourceProfile.warning.contentTypeMissing": "MIME type が未確定です。拡張子と原本を確認してください。",
  "sourceProfile.warning.contentTypeMismatch":
    "MIME type と拡張子の推定が一致していません。",
  "sourceProfile.warning.largeFile": "大きなファイルのため、取込に時間がかかる可能性があります。",
  "sourceProfile.warning.unknown": "原本種別を判定できませんでした。",
  "sourceProfile.warning.unsupportedOutlookMsg":
    "Outlook MSG は現在のメール parser では取込対象外です。",
  "sourceProfile.warning.unsupportedTiffImage":
    "TIFF 画像は現在の取込対象外です。PNG/JPEG/WEBP へ変換してください。",
  "sourceProfile.warning.unsupportedLegacyOffice":
    "旧形式の Office は変換が必要です（文書レシピのファイル準備で変換を選択）。",
  "sourceProfile.warning.unsupportedMacroOffice":
    "マクロ付きの Office は変換が必要です（文書レシピのファイル準備で変換を選択。マクロは実行しません）。",
  "sourceProfile.warning.unsupportedOfficeTemplate":
    "Office テンプレートは変換が必要です（文書レシピのファイル準備で変換を選択）。",
  "sourceProfile.warning.unsupportedOdtRtf":
    "ODT・RTF は変換が必要です（文書レシピのファイル準備で Office→PDF を選択）。",
  "sourceProfile.warning.parserFallback": "一部の解析で fallback が使われました。",
  "sourceProfile.warning.officeFallback": "Office のローカル解析に失敗したため fallback します。",
  "sourceProfile.warning.officeSegmentFailed": "Office の一部 segment 解析に失敗しました。",
  "sourceProfile.warning.failedSegments": "一部 segment の再処理が必要です。",
  "sourceProfile.warning.formulaReview": "数式抽出結果の確認が必要です。",
  "sourceProfile.warning.lowConfidenceElements": "低信頼度の構造要素があります。",
  "sourceProfile.warning.generic": "原本メタデータに確認事項があります。",
  "sourceProfile.unsupported.outlookMsgNotSupported":
    "Outlook MSG 形式は現在未対応です。EML 形式に変換してください。",
  "sourceProfile.unsupported.tiffImageNotSupported":
    "TIFF 画像は現在未対応です。PNG/JPEG/WEBP へ変換してください。",
  "sourceProfile.unsupported.legacyOfficeNotSupported":
    "旧形式の Office は変換が必要です（文書レシピのファイル準備で変換を選択）。",
  "sourceProfile.unsupported.macroOfficeNotSupported":
    "マクロ付きの Office は変換が必要です（文書レシピのファイル準備で変換を選択。マクロは実行しません）。",
  "sourceProfile.unsupported.officeTemplateNotSupported":
    "Office テンプレートは変換が必要です（文書レシピのファイル準備で変換を選択）。",
  "sourceProfile.unsupported.odtRtfNotSupported":
    "ODT・RTF は変換が必要です（文書レシピのファイル準備で Office→PDF を選択）。",
  "sourceProfile.unsupported.unknownFileType": "対応する parser を判定できないファイル形式です。",
} as const;
