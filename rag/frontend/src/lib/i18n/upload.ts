/**
 * 日本語文言: `upload.*`（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const uploadJa = {
  "upload.error.fileTooLarge":
    "1 ファイルの上限（{size}）を超えたため送信しませんでした。",
  "upload.duplicate": "同一内容のドキュメントが既に登録されています（重複の可能性）。",
  "upload.duplicateDetail":
    "同一内容の文書が既に登録されています。重複元: {name} / {status} / アップロード {uploadedAt}",
  "upload.duplicateForceHint":
    "同じ内容を別文書として取り込むには、重複を無視してください。",
  "upload.uploadAnother": "続けてアップロード",
  "upload.openFileList": "文書インデックスを開く",
  "upload.reselectFailed": "失敗した {count} 件を選び直す",
  "upload.leaveNote": "ほかの画面へ移っても送信は続きます。タブを閉じるか再読み込みすると止まります。",
  "upload.cancelled": "送信を中止しました。送り終えたファイルはありません。選んだファイルは残しています。",
  "upload.cancelled.notSent": "送信を中止したため、送っていません。",
  "upload.away.failed": "{count} 件をアップロードできませんでした。",
  "upload.away.done": "{count} 件をアップロードしました。",
  "upload.away.counts": "保存済み {saved} 件・重複の可能性 {duplicates} 件・失敗 {failed} 件",
  "upload.away.open": "結果を見る",
  "upload.batch.title": "アップロード結果",
  "upload.batch.total": "選択したファイル",
  "upload.batch.uploaded": "保存済み",
  "upload.batch.duplicates": "重複の可能性",
  "upload.batch.failed": "失敗",
  "upload.batch.open": "{name} の文書詳細を開く",
  "upload.batch.openShort": "文書詳細を開く",
  "upload.result.nextHint":
    "取込は、文書インデックスか文書の詳細から始めます。",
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
    "今回の全ファイルに、RAG 検索で絞り込むための分類を設定します。",
  "upload.knowledgeBases.loading": "ナレッジベースを読み込んでいます",
  "upload.knowledgeBases.loadError": "登録先のナレッジベースの候補を読み込めませんでした。",
  "upload.knowledgeBases.loadErrorHint":
    "未選択のままアップロードすると、DEFAULT へ登録されます。",
  "upload.knowledgeBases.emptyHint":
    "まだナレッジベースがありません。未選択でアップロードすると DEFAULT に登録されます。",
  "upload.knowledgeBases.manage": "ナレッジベース管理",
  "upload.knowledgeBases.selected": "{count} 件のナレッジベースへ登録します。",
  "upload.knowledgeBases.defaultHint": "未選択の場合は DEFAULT へ登録します。",
  "upload.knowledgeBases.requiredHint": "登録先のナレッジベースを 1 件以上選択してください。",
  "upload.knowledgeBases.requiredError": "所属させるナレッジベースを 1 件以上選択してください。",
  "upload.knowledgeBases.emptyRestrictedHint":
    "登録先がありません。管理者にナレッジベースの利用権限を確認してください。",
  "upload.knowledgeBases.loadErrorRequiredHint":
    "登録先のナレッジベースを選択できないため、アップロードできません。",
} as const;
