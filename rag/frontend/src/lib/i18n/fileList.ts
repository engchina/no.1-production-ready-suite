/**
 * 日本語文言: `fileList.*`（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const fileListJa = {
  "fileList.subtitle": "文書ごとの取込と索引の状態を確かめます。",
  "fileList.refresh": "最新情報を取得",
  "fileList.searchPlaceholder": "ファイル名・分類で検索",
  "fileList.filterAll": "すべて",
  "fileList.empty": "該当するドキュメントがありません。",
  "fileList.col.fileName": "ファイル名",
  "fileList.col.knowledgeBases": "ナレッジベース",
  "fileList.delete.confirmedAfterTransport": "再取得で文書の削除を確認しました。原本・成果物の削除状況は不明です。",
  "fileList.delete.unconfirmed": "削除結果が不明です。「最新情報を取得」で確認してください。",
  "fileList.bulkDelete.toast.unconfirmed": "削除済み {deleted} 件・失敗 {failed} 件・結果未確認 {count} 件。未確認分は選択中です。",
  "fileList.col.classification": "分類",
  "fileList.col.category": "文書種別",
  "fileList.col.status": "状態",
  "fileList.superseded": "旧版",
  "fileList.supersededTitle": "新しい版に置き換えた文書です。回答の検索の対象から外れています。",
  "fileList.layersRebuild": "作り直しが必要",
  "fileList.layersRebuildTitle":
    "項目抽出などの作成後に、項目の定義などが変わりました。文書の詳細で「再処理」すると作り直せます。",
  "fileList.col.size": "サイズ",
  "fileList.col.uploadedAt": "アップロード日時",
  "fileList.col.updatedAt": "更新日時",
  "fileList.col.actions": "操作",
  "fileList.statusFilter.label": "状態",
  "fileList.knowledgeBaseFilter.label": "ナレッジベース",
  "fileList.knowledgeBaseFilter.loadError": "絞り込みに使うナレッジベースを読み込めませんでした。",
  "fileList.knowledgeBaseFilter.all": "すべて",
  "fileList.selected": "{count} 件選択中",
  "fileList.selectionHint": "行を選ぶと、まとめて取込・削除できます。",
  // 絞り込みを変えて、新しい条件の一覧を読み込んでいる間（#2696）。前の条件の件数・行では選ばせない。
  "fileList.selectionLoading": "新しい条件の一覧を読み込んでいます。読み込み後に選択できます。",
  "fileList.bulkQueue": "一括投入",
  "fileList.bulkDelete": "一括削除",
  "fileList.bulkCategory": "分類を変更",
  "fileList.bulkCategory.hint": "選んだ文書を、同じ分類にそろえます。有効期間は変えません。",
  "fileList.bulkCategory.apply": "{count} 件の分類を変更",
  "fileList.bulkCategory.clear": "{count} 件の分類を外す",
  "fileList.bulkCategory.done": "{count} 件の分類を変更しました。",
  "fileList.bulkCategory.partial": "{updated} 件の分類を変更し、{rejected} 件は変更できませんでした。",
  "fileList.bulkCategory.failed": "分類を変更できませんでした。",
  "fileList.clearSelection": "選択解除",
  "fileList.selectAllAria": "すべて選択",
  "fileList.selectRowAria": "この行を選択",
  "fileList.bulkQueueRunning": "{total} 件のファイル準備を受け付けています…",
  // 一覧の全ページの文書を選ぶ（#2674。一括投入の上限まで）。
  "fileList.selectAllMatching": "条件に一致する {count} 件をすべて選択",
  "fileList.selectedAllMatching": "条件に一致する {count} 件をすべて選択中",
  "fileList.selectAllMatchingOverLimit":
    "条件に一致する {count} 件は、一括投入の上限（{limit} 件）を超えています。条件で絞り込むと、すべてを選んで投入できます。",
  "fileList.bulkDeleteRunning": "削除中… ({done}/{total})",
  "fileList.bulkDelete.confirm.title": "選択した {count} 件を削除しますか？",
  "fileList.bulkDelete.confirm.description":
    "原本ファイル・抽出結果・チャンク・索引・処理の記録を削除します。この操作は元に戻せません。",
  "fileList.bulkDelete.confirm.confirm": "一括削除",
  // 正本の削除で重複文書の KB から検索対象が消えることを、削除の前に示す（#303）。
  "fileList.delete.impact.duplicates":
    "この文書を正本として参照する重複文書が {count} 件あります。削除すると、重複文書が所属するナレッジベース（{knowledgeBases}）の検索対象からこの内容が消えます。",
  "fileList.delete.impact.duplicatesWithoutKnowledgeBase":
    "この文書を正本として参照する重複文書が {count} 件あります。削除すると、重複文書が所属するナレッジベースの検索対象からこの内容が消えます。",
  "fileList.bulkDelete.impact.duplicates":
    "選択した文書のうち {sources} 件は、重複文書 {count} 件の正本です。削除すると、重複文書が所属するナレッジベース（{knowledgeBases}）の検索対象からその内容が消えます。",
  "fileList.bulkDelete.impact.duplicatesWithoutKnowledgeBase":
    "選択した文書のうち {sources} 件は、重複文書 {count} 件の正本です。削除すると、重複文書が所属するナレッジベースの検索対象からその内容が消えます。",
  "fileList.delete.impact.restoreHint":
    "重複文書は残ります。検索対象に戻すには、重複文書のファイル準備を実行してください。",
  "fileList.delete.impact.moreKnowledgeBases": "{names} ほか {count} 件",
  "fileList.delete.impact.loadFailed": "削除の影響を確認できませんでした。",
  "fileList.delete.impact.loadFailedHint": "接続を確認してから、もう一度削除を実行してください。",
  "fileList.bulkDelete.toast.deleted": "{count} 件のドキュメントを削除しました。",
  "fileList.bulkDelete.toast.deletedWithWarning":
    "{count} 件を削除しましたが、{warned} 件は保存先のファイルの後始末に一部失敗しました。",
  "fileList.bulkDelete.toast.partial":
    "{deleted}/{total} 件を削除しました。削除できなかったドキュメントがあります。",
  "fileList.bulkDelete.toast.failed": "一括削除に失敗しました。",
  "fileList.bulkDelete.toast.failedHint":
    "実行中の文書処理がある場合はキャンセルしてから再試行してください。",
  "fileList.delete.action": "削除",
  "fileList.delete.aria": "{name} を削除",
  "fileList.delete.confirm.title": "このドキュメントを削除しますか？",
  "fileList.delete.confirm.description":
    "「{name}」の原本ファイル、抽出結果、チャンク、索引を削除します。この操作は元に戻せません。",
  "fileList.delete.confirm.confirm": "削除",
  "fileList.delete.toast.deleted": "「{name}」を削除しました。",
  "fileList.delete.toast.failed": "ドキュメントの削除に失敗しました。",
  "fileList.delete.toast.deletedWithWarning":
    "「{name}」を削除しましたが、保存先のファイルの後始末に一部失敗しました。",
  "fileList.loading": "文書一覧を読み込んでいます",
  "fileList.scrollLabel": "文書一覧。スクロールできます。",
  "fileList.loadError": "文書の一覧を取得できませんでした。接続を確認して再試行してください。",
  "fileList.ingest.toast.queued": "「{name}」のファイル準備を開始しました。",
  "fileList.queue.toast.statusHint": "状態は一覧に反映されます。",
  "fileList.ingest.toast.skipped": "「{name}」はファイル準備をスキップしました。",
  "fileList.ingest.toast.failed": "「{name}」のファイル準備を開始できませんでした。",
  "fileList.ingest.toast.failedHint": "文書の状態を確認してから再試行してください。",
  // 一括投入（#2674）はサーバーが受け付けた job を永続化してから結果を返す。画面を閉じても worker が処理する。
  "fileList.bulkQueue.toast.accepted": "{count} 件のファイル準備を受け付けました。",
  "fileList.bulkQueue.backgroundHint": "受け付けた文書は、画面を閉じても順に処理します。状態は一覧に反映されます。",
  "fileList.bulkQueue.result.title": "{total} 件のうち {accepted} 件のファイル準備を受け付けました。",
  "fileList.bulkQueue.result.titleNone": "選択した {total} 件のうち、受け付けた文書はありません。",
  "fileList.bulkQueue.result.counts":
    "受付済み {accepted} 件・処理中 {active} 件・スキップ {skipped} 件・受付不可 {rejected} 件",
  "fileList.bulkQueue.result.reason": "{outcome}: {label}（{count} 件）",
  "fileList.bulkQueue.result.outcome.already_active": "処理中",
  "fileList.bulkQueue.result.outcome.skipped": "スキップ",
  "fileList.bulkQueue.result.outcome.rejected": "受付不可",
  "fileList.bulkQueue.result.keptSelection":
    "受付不可の文書は選択したままにしています。理由を確かめてから、もう一度投入できます。",
  "fileList.bulkQueue.result.notSent":
    "上限（{limit} 件）を超えた {count} 件は送っていません。条件で絞り込んでから投入してください。",
  "fileList.bulkQueue.result.dismiss": "一括投入の結果を閉じる",
  "fileList.bulkQueue.error.title": "一括投入の結果を確かめられませんでした。",
  "fileList.bulkQueue.error.hint":
    "もう一度「一括投入」を実行してください。受付済みの文書は二重に登録せず、残りだけを受け付けます。",
  "fileList.bulkQueue.reason.invalid_document_id": "文書の ID の形式が正しくありません。",
  "fileList.bulkQueue.reason.not_found": "文書が見つからないか、操作する権限がありません。",
  "fileList.bulkQueue.reason.processing": "文書を処理中です。",
  "fileList.bulkQueue.reason.job_active": "取込待ちまたは取込中です。",
  "fileList.bulkQueue.reason.already_indexed": "索引済みです。",
  "fileList.bulkQueue.reason.awaiting_confirmation": "確認待ちの工程があります。文書の詳細から続けてください。",
  "fileList.bulkQueue.reason.temporary_failure": "一時的な障害で受け付けられませんでした。",
  // 一覧ごとのページ送りの名前（nav の aria-label。#1891）。
  "fileList.paginationLabel": "文書一覧のページ",
} as const;
