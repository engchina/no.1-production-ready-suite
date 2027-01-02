export const uploadJa = {
  "upload.selection.listLabel": "選んだファイルの一覧",

  "upload.file": "ファイル",
  "upload.dropzoneHint":
    "一度に {count} 件まで選べます（1 ファイル・合計とも最大 {size}）。",
  "upload.dropzoneMultiple": "複数選択できます。",
  "upload.dropzoneExtensions": "対応拡張子: {formats}",
  "upload.dropzoneContentTypes": "この環境で許可されている MIME タイプ: {formats}",
  "upload.dropzoneNoContentTypes": "この環境で許可されている MIME タイプはありません。",
  "upload.selection.problem.mimeNotAllowed":
    "この形式（MIME タイプ）はアップロードできません。管理者に確認してください。",
  "upload.policy.loadError": "アップロードの設定を読み込めないため、送信できません。",
  "upload.dropzoneFormats": "対応形式: {formats}",
  "upload.dropzoneUnsupported":
    "HEIC / HEIF・EPUB・音声・動画は対応していません。JPEG / PNG・PDF・書き起こしたテキストに変換してください。",
  "upload.rejected.unsupported":
    "この形式は対応していません。PDF・Word・PowerPoint・Excel・CSV・テキスト・Markdown・HTML・JPEG / PNG のいずれかに変換してからアップロードしてください。",
  "upload.rejected.heicImage":
    "HEIC / HEIF の画像は対応していません。JPEG / PNG に変換してからアップロードしてください。",
  "upload.rejected.epubBook": "EPUB の電子書籍は対応していません。PDF に変換してからアップロードしてください。",
  "upload.rejected.audioVideo":
    "音声・動画のファイル（MP3・WAV・OGG・MP4 など）は対応していません。内容をテキストに書き起こしてからアップロードしてください。",
  "upload.uploading": "{count} 件のファイルをアップロードしています",
  "upload.progress.aria": "送信の進み具合",
  "upload.progress.sent": "送信済み {sent} / {total}（{percent}%）",
  "upload.progress.saving": "送信が完了しました。保存先への保存と文書の登録を待っています。",
  "upload.progress.cancel": "中止",
  "upload.progress.files": "ファイルごとの送信状況",
  "upload.progress.fileBytes": "{sent} / {total}",
  "upload.progress.state.waiting": "待機中",
  "upload.progress.state.sending": "送信中",
  "upload.progress.state.sent": "送信済み",
  "upload.error.failed": "アップロードできませんでした。しばらくしてから再試行してください。",
  "upload.selection.tooManyFiles":
    "一度に送れるのは {count} 件までです。ファイルを外すか、分けて送ってください。",
  "upload.selection.totalTooLarge":
    "合計が上限（{size}）を超えています。ファイルを外すか、分けて送ってください。",
  "upload.error.requestTooLarge":
    "送信サイズが上限を超えました。ファイルを分けるか、管理者に上限を確認してください。",
  "upload.selection.title": "選んだファイル",
  "upload.selection.summary": "送る {sendable} 件・合計 {size}。",
  "upload.selection.blocked": "送れない {count} 件は送りません。",
  "upload.selection.clear": "すべて外す",
  "upload.selection.remove": "{name} を外す",
  "upload.selection.start": "アップロードを開始（{count} 件）",
  "upload.selection.problem.unsupported": "対応していない形式",
  "upload.selection.problem.tooLarge": "上限を超えるサイズ",
  "upload.selection.problem.empty": "空のファイル",
  "upload.selection.problem.heicImage": "HEIC / HEIF は対応していません",
  "upload.selection.problem.epubBook": "EPUB は対応していません",
  "upload.selection.problem.audioVideo": "音声・動画は対応していません",
  "upload.batch.failedTitle": "一部のファイルをアップロードできませんでした",
  "upload.batch.allFailedTitle": "ファイルをアップロードできませんでした",
  "upload.batch.failedFiles": "対象のファイル（{count} 件）",
  "upload.batch.failedDetails": "詳細",
  "upload.batch.failedStatusCode": "HTTP {status}",
} as const;
