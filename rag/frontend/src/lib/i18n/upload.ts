/**
 * 日本語文言: `upload.*`（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const uploadJa = {
  "upload.selection.listLabel": "選んだファイルの一覧",

  "upload.subtitle": "検索対象にするドキュメントをアップロードします。",
  "upload.dropzone":
    "PDF・Office・テキスト・HTML・画像をここにドラッグ＆ドロップ",
  "upload.dropzoneHint":
    "複数ファイルをまとめて選択できます（最大 {size} / ファイル）。選んだファイルは下の一覧で確かめてから送ります。",
  "upload.dropzoneFiles": "ファイルをここにドラッグ＆ドロップ",
  "upload.dropzoneExtensions": "対応拡張子: {formats}（受け付ける MIME タイプは環境の設定に従います）",
  "upload.dropzoneContentTypes": "この環境で許可されている MIME タイプ: {formats}",
  "upload.dropzoneNoContentTypes": "この環境で許可されている MIME タイプはありません。",
  "upload.selection.problem.mimeNotAllowed":
    "このファイルの形式（MIME タイプ）は、この環境のアップロード設定で受け付けていません。管理者に確認してください。",
  "upload.policy.loadError": "受け付ける形式の設定を読み込めませんでした。",
  "upload.dropzoneFormats": "対応形式: {formats}",
  "upload.dropzoneUnsupported":
    "HEIC / HEIF の画像・EPUB・音声・動画のファイルは対応していません。画像は JPEG / PNG、EPUB は PDF に変換し、音声・動画は内容をテキストに書き起こしてからアップロードしてください。",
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
  "upload.progress.files": "ファイルごとの送信状況",
  "upload.progress.fileBytes": "{sent} / {total}",
  "upload.progress.state.waiting": "待機中",
  "upload.progress.state.sending": "送信中",
  "upload.progress.state.sent": "送信済み",
  "upload.error.failed": "アップロードに失敗しました。時間をおいて、もう一度お試しください。",
  "upload.error.fileTooLarge":
    "ファイルサイズが上限（{size} / ファイル）を超えるため、送信しませんでした。",
  "upload.error.requestTooLarge":
    "送信サイズが上限を超えたため、アップロードできませんでした。ファイルを分けてアップロードするか、管理者にアップロード上限の設定を確認してください。",
  "upload.duplicate": "同一内容のドキュメントが既に登録されています（重複の可能性）。",
  "upload.duplicateDetail":
    "同一内容の文書が既に登録されています。重複元: {name} / {status} / アップロード {uploadedAt}",
  "upload.duplicateForceHint":
    "内容が同じでも別文書として処理したい場合は、重複を無視して取込できます。",
  "upload.uploadAnother": "続けてアップロード",
  "upload.openFileList": "文書インデックスを開く",
  "upload.reselectFailed": "失敗した {count} 件を選び直す",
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
  "upload.batch.title": "アップロード結果",
  "upload.batch.total": "選択したファイル",
  "upload.batch.uploaded": "保存済み",
  "upload.batch.duplicates": "重複の可能性",
  "upload.batch.failed": "失敗",
  "upload.batch.failedTitle": "一部のファイルをアップロードできませんでした",
  "upload.batch.allFailedTitle": "ファイルをアップロードできませんでした",
  "upload.batch.failedDetails": "詳細",
  "upload.batch.failedStatusCode": "HTTP {status}",
  "upload.batch.open": "{name} の文書詳細を開く",
  "upload.batch.openShort": "文書詳細を開く",
  "upload.result.nextHint":
    "取込（ファイル準備・文書解析・文書分割・索引）は、文書インデックスか各文書の詳細から始めます。",
  "upload.parserNotice.short": "既定の Docling では解析できない形式です（処理レシピで Unstructured を選択）",
  "upload.parserNotice.officeConversion":
    "原本のままでは解析できない形式です（処理レシピのファイル準備で変換を選択）",
  "upload.job.status.QUEUED": "待機中",
  "upload.job.status.RUNNING": "実行中",
  "upload.job.status.SUCCEEDED": "完了",
  "upload.job.status.FAILED": "失敗",
  "upload.job.status.SKIPPED": "スキップ",
  "upload.job.status.CANCELLED": "キャンセル済み",
  "upload.storageNotice.title": "現在の保存先",
  "upload.storageNotice.unset": "未設定",
  "upload.knowledgeBases.title": "所属させるナレッジベース",
  "upload.classification.description":
    "RAG 検索の「文書の分類」での絞り込みと基準日の検索に使います（どれも任意）。この回のすべてのファイルに同じ値を設定します。後から各文書の詳細で変えられます。",
  "upload.knowledgeBases.loading": "ナレッジベースを読み込んでいます",
  "upload.knowledgeBases.loadError": "登録先のナレッジベースの候補を読み込めませんでした。",
  "upload.knowledgeBases.loadErrorHint":
    "未選択のままアップロードすると、DEFAULT へ登録されます。",
  "upload.knowledgeBases.emptyHint":
    "まだナレッジベースがありません。未選択のままアップロードすると DEFAULT へ登録されます。",
  "upload.knowledgeBases.manage": "ナレッジベース管理",
  "upload.knowledgeBases.selected": "{count} 件のナレッジベースへ登録します。",
  "upload.knowledgeBases.defaultHint": "未選択の場合は DEFAULT へ登録します。",
  "upload.knowledgeBases.requiredHint": "登録先のナレッジベースを 1 件以上選択してください。",
  "upload.knowledgeBases.requiredError": "所属させるナレッジベースを 1 件以上選択してください。",
  "upload.knowledgeBases.emptyRestrictedHint":
    "登録先にできるナレッジベースがありません。管理者にナレッジベースの利用権限を依頼してください。",
  "upload.knowledgeBases.loadErrorRequiredHint":
    "登録先のナレッジベースを選択できないため、アップロードできません。",
} as const;
