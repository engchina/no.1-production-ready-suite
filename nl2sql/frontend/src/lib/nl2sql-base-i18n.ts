/**
 * NL2SQL の日本語基底文言。文言はハードコードせずここを経由する。
 */
export const ja = {
  // 共通メッセージ機構・ボタン（platform/docs/ux-contracts/messaging.md / buttons.md）
  "common.confirm": "実行",
  "common.cancel": "キャンセル",
  "common.dismiss": "閉じる",
  "common.notifications": "通知",
  "common.action.refresh": "最新情報を取得",
  "common.action.schemaRefresh": "DB 構造を再取得",
  "common.schemaRefreshedAt": "DB 構造の最終取得: {date}",
  "common.action.refreshed": "最新の状態に更新しました。",
  "common.action.schemaRefreshed": "DB 構造を再取得しました。",
  "common.action.downloaded": "ファイルをダウンロードしました。",
  "common.action.downloadFailed": "ファイルをダウンロードできませんでした。ブラウザのダウンロード設定を確認して再試行してください。",
  // DB ゲート（3製品共通の部品。#325）。既定の文言は platform が持ち、製品名の入る文言だけを上書きする（#820）。
  "dbGate.notConfigured.message": "NL2SQL を使うには、まずデータベースの接続情報を設定してください。設定すると、この画面は自動で使えるようになります。",
  "dbGate.recovering": "保存済みの業務データを復元しています…",
  "dbGate.persistenceFailed.title": "保存済みの業務データを復元できません",
  "dbGate.persistenceFailed.message":
    "データベース接続は正常ですが、NL2SQL の保存領域を利用できません。再試行しても解消しない場合は、システムテーブルとバックエンドログを確認してください。",
  "dbGate.check.invalid_configuration":
    "Oracle Deep Data Security は python-oracledb の Thin mode でだけ使えます。NL2SQL_ORACLE_DEEPSEC_ENABLED=true の場合は PLATFORM_ORACLE_DRIVER_MODE=thin にしてください。",
  "persistence.memoryWarning.title": "非永続モードで実行中です",
  "persistence.memoryWarning.message":
    "業務プロファイル、タスク、履歴、フィードバック、評価はメモリだけに保存され、バックエンドの再起動で失われます。",
  "common.delete": "削除",
  "common.retry": "再試行",
  "common.skipToMain": "本文へスキップ",
  "settings.testResult.elapsed": "所要時間",
  "settings.testResult.checkedAt": "確認時刻",
  "settings.testResult.troubleshooting": "確認ポイント",
  "settings.testResult.errorType": "エラー種別",

  // ページタイトルは AGENTS.md 準拠の正式名を維持し、サイドバー表示のみ短縮形(*.sidebar)。
  "nav.settingsOci": "OCI 認証設定",
  "nav.settingsOci.sidebar": "OCI 認証",
  "nav.settingsUploadStorage": "アップロード保存先",
  "nav.settingsModel": "モデル設定",
  "nav.settingsModel.sidebar": "モデル",
  "nav.settingsDatabase": "データベース設定",
  "nav.settingsDatabase.sidebar": "データベース",
  "nav.settingsSystemTables": "システムテーブル管理",
  "nav.settingsSystemTables.sidebar": "システムテーブル",
  "nav.settingsSelectAiCredential": "Select AI Credential 管理",
  "nav.settingsSelectAiCredential.sidebar": "Select AI Credential",
  "command.count": "{count} 件",

  "settings.selectAiCredential.subtitle": "Select AI 用の OCI 認証情報を管理します。",
  "settings.database.loading": "データベース設定を読み込んでいます",
  "settings.database.selectAiCredential.title": "Select AI Credential",
  "settings.database.selectAiCredential.field.region": "Select AI 既定リージョン",
  "settings.database.selectAiCredential.field.regionHelper": "新しい業務プロファイルの初期値です。Credential の作成には使いません。",
  "settings.database.selectAiCredential.progress.creating": "Select AI の Credential を作成しています",
  "settings.database.selectAiCredential.progress.recreating": "Select AI の Credential を再作成しています",
  "settings.database.selectAiCredential.success":
    "Select AI Credential を作成し、既定リージョンを保存しました。",

  "knowledgeBasePicker.selectAll": "すべて選択",
  "knowledgeBasePicker.clear": "選択をすべて解除",
} as const;

export type I18nKey = keyof typeof ja;

/** 文言を取得する。`{name}` 形式のプレースホルダを params で置換する。 */
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const template = ja[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in params ? String(params[name]) : `{${name}}`
  );
}
