/**
 * データベース設定画面の既定の文言（NL2SQL の文言。#108）。
 * key は NL2SQL の i18n key と同じにして、移設したコードをそのまま使えるようにしている。
 */
export const DATABASE_MESSAGES = {
  "settings.adb.action.refresh": "ADB の最新情報を取得",
  "settings.adb.action.start": "起動",
  "settings.adb.action.stop": "停止",
  "settings.adb.actions.label": "Autonomous Database の操作",
  "settings.adb.error.regionUnsupported": "保存済みのリージョン {region} はサポートしていません。候補から選んで保存してください。",
  "settings.adb.field.ocid": "ADB OCID",
  "settings.adb.field.region": "リージョン",
  "settings.adb.helper.ocid": "起動・停止と Wallet の取得の対象にする Autonomous Database です。",
  "settings.adb.lifecycle.AVAILABLE": "起動済み",
  "settings.adb.lifecycle.BACKUP_IN_PROGRESS": "バックアップ中",
  "settings.adb.lifecycle.FAILED": "失敗",
  "settings.adb.lifecycle.INACCESSIBLE": "アクセス不可",
  "settings.adb.lifecycle.MAINTENANCE_IN_PROGRESS": "メンテナンス中",
  "settings.adb.lifecycle.PROVISIONING": "プロビジョニング中",
  "settings.adb.lifecycle.RESTORING": "復元中",
  "settings.adb.lifecycle.ROLE_CHANGE_IN_PROGRESS": "ロール変更中",
  "settings.adb.lifecycle.STANDBY": "スタンバイ",
  "settings.adb.lifecycle.STARTING": "起動中",
  "settings.adb.lifecycle.STOPPED": "停止済み",
  "settings.adb.lifecycle.STOPPING": "停止中",
  "settings.adb.lifecycle.TERMINATED": "削除済み",
  "settings.adb.lifecycle.TERMINATING": "削除中",
  "settings.adb.lifecycle.UNAVAILABLE": "利用不可",
  "settings.adb.lifecycle.UPDATING": "更新中",
  "settings.adb.lifecycle.UPGRADING": "アップグレード中",
  "settings.adb.loading": "Autonomous Database の情報を読み込んでいます",
  "settings.adb.notify.actionFailed": "ADB の操作に失敗しました。",
  // 操作の失敗の 1 文目は失敗した操作の文（saveFailed / startFailed / stopFailed。#6215）。backend の文が
  // 無いときは、続けて確かめる点（actionHint）を出す。
  "settings.adb.notify.actionHint":
    "OCI 認証、リージョン、ADB OCID を確認して再試行してください。",
  // ADB OCID が未設定のときの警告（何が起きたか + どうするか）。設定の場所は常設の helper ではなくここに書く（#6301）。
  "settings.adb.notify.notConfigured":
    "ADB OCID が未設定です。platform/.env の PLATFORM_ORACLE_ADB_OCID に設定してください（手順は terraform/README.md「設定ファイル」）。",
  "settings.adb.notify.infoFailed":
    "ADB 情報を取得できませんでした。OCI 認証、リージョン、ADB OCID を確認して再試行してください。",
  "settings.adb.notify.saveFailed":
    "Autonomous Database の設定を保存できませんでした。",
  "settings.adb.notify.startFailed":
    "Autonomous Database を起動できませんでした。",
  "settings.adb.notify.stopFailed":
    "Autonomous Database を停止できませんでした。",
  "settings.adb.operationResult.title": "操作履歴",
  "settings.adb.operationStatus.accepted": "受付済み",
  "settings.adb.operationStatus.already_available": "起動済み",
  "settings.adb.operationStatus.already_stopped": "停止済み",
  "settings.adb.operationStatus.cannot_start": "起動できません",
  "settings.adb.operationStatus.cannot_stop": "停止できません",
  "settings.adb.operationStatus.error": "失敗",
  "settings.adb.operationStatus.not_configured": "未設定",
  "settings.adb.operationStatus.success": "成功",
  "settings.adb.operational.lifecycle": "OCI ADB",
  "settings.adb.placeholder.ocidEmpty": "未設定",
  "settings.adb.processing.save": "Autonomous Database の設定を保存し、情報と Wallet を確認しています",
  "settings.adb.processing.start": "Autonomous Database を起動しています",
  "settings.adb.processing.stop": "Autonomous Database を停止しています",
  "settings.adb.statusUnknown": "不明",
  "settings.adb.title": "Autonomous Database 管理",
  "settings.aidp.action.refresh": "AIDP の最新情報を取得",
  "settings.database.refreshed": "最新の状態に更新しました。",
  "settings.aidp.catalog.description":
    "Oracle AI Data Platform の画面（Master Catalog › Create catalog › External catalog）で、次の値と配備のときに指定した DB ユーザーのパスワードを入力します。",
  "settings.aidp.catalog.title": "External Catalog の登録に使う値",
  "settings.aidp.dbUser.checkFailed":
    "データベースに接続できないため、DB ユーザーが在るかを確かめられませんでした。接続設定と Autonomous Database の状態を確認して、「AIDP の最新情報を取得」で取り直してください。",
  "settings.aidp.dbUser.missing":
    "Autonomous Database に DB ユーザー {user} がありません。配備の手順（terraform/README.md「Oracle AI Data Platform」）で作成してください。",
  "settings.aidp.dbUser.notSet":
    "DB ユーザーの名前（PLATFORM_AIDP_DB_USER）が未設定のため、在るかを確かめられません。",
  "settings.aidp.dbUser.status.exists": "作成済み",
  "settings.aidp.dbUser.status.missing": "未作成",
  "settings.aidp.dbUser.status.unknown": "確認できません",
  "settings.aidp.dbUser.statusLabel": "DB ユーザー",
  "settings.aidp.field.dbName": "データベース名",
  "settings.aidp.field.dbUser": "ユーザー名",
  "settings.aidp.field.ocid": "OCID",
  "settings.aidp.field.region": "リージョン",
  "settings.aidp.field.serviceName": "サービス名",
  "settings.aidp.field.url": "URL",
  "settings.aidp.loadError":
    "Oracle AI Data Platform の連携の情報を取得できませんでした。",
  "settings.aidp.loading":
    "Oracle AI Data Platform の連携の情報を読み込んでいます",
  "settings.aidp.openLink": "Oracle AI Data Platform を開く（新しいタブ）",
  "settings.aidp.placeholder.notSet": "未設定",
  "settings.aidp.title": "Oracle AI Data Platform",
  "settings.aidp.warning.dbNameUnknown":
    "データベース名を接続のサービス名から読み取れませんでした。OCI コンソールで Autonomous Database の名前を確認してください。",
  "settings.aidp.warning.urlNotSet":
    "URL（PLATFORM_AIDP_URL）が未設定か、https の URL ではありません。",
  "settings.database.actions.save": "保存",
  "settings.database.actions.label": "データベース設定の操作",
  "settings.database.actions.saved": "保存しました",
  "settings.database.actions.testDb": "DB 接続テスト",
  "settings.database.actions.uploadingWallet": "アップロード中…",
  "settings.database.actions.walletUploaded":
    "Wallet ZIP をアップロードしました: {fileName}",
  "settings.database.cardTitle": "データベース設定",
  "settings.database.connectionSecurity.walletMtlS": "Wallet mTLS",
  "settings.database.connectionSecurity.walletMtlS.description":
    "mTLS 必須 ADB / private endpoint",
  "settings.database.connectionSecurity.wallet_mtls.helper": "Wallet ZIP と Wallet のサービス名で接続します。",
  "settings.database.connectionSecurity.walletlessTls": "Walletless TLS",
  "settings.database.connectionSecurity.walletlessTls.description":
    "mTLS 不要 ADB の一方向 TLS",
  "settings.database.connectionSecurity.walletless_tls.helper":
    "mTLS が不要で、ACL で接続元を許可した ADB だけで使います。",
  "settings.database.field.connectionSecurity": "接続セキュリティ",
  "settings.database.field.dbPassword": "データベースパスワード",
  "settings.database.field.dbUser": "データベースユーザー",
  "settings.database.field.directDsn": "接続 DSN",
  "settings.database.field.serviceDsn": "サービス名 / DSN",
  "settings.database.field.walletPassword": "Wallet パスワード",
  "settings.database.helper.directDsn": "ADB の TCPS 接続文字列か host:port/service_name の形で入力します。",
  "settings.database.helper.dsnServiceManual": "Wallet ZIP をアップロードすると候補から選べます。",
  "settings.database.helper.walletPassword":
    "暗号化 Wallet を使う場合のみ入力します。",
  "settings.database.loadError": "データベース設定の取得に失敗しました。",
  "settings.database.loading": "データベース設定を読み込んでいます",
  "settings.database.placeholder.dbUser": "admin",
  "settings.database.placeholder.directDsn":
    "adb.example.oraclecloud.com:1522/service_name",
  "settings.database.placeholder.secret": "更新する場合のみ入力",
  "settings.database.placeholder.serviceDsn": "DSN を選択してください",
  "settings.database.placeholder.serviceDsnManual": "ragdb_tp",
  "settings.database.saveError":
    "データベース設定の保存に失敗しました。入力値と platform/.env の書き込み権限を確認してください。",
  "settings.database.secrets.clearPassword": "保存済みパスワードを削除する",
  "settings.database.secrets.clearWalletPassword":
    "保存済み Wallet パスワードを削除する",
  "settings.database.secrets.hide": "DB パスワードを隠す",
  "settings.database.secrets.hideWalletPassword": "Wallet パスワードを隠す",
  "settings.database.secrets.notSet": "未設定",
  "settings.database.secrets.revealError":
    "保存済み DB パスワードの取得に失敗しました。入力値または保存状態を確認してください。",
  "settings.database.secrets.revealingPassword": "DB パスワードを取得中",
  "settings.database.secrets.revealingWalletPassword":
    "Wallet パスワードを取得中",
  "settings.database.secrets.saved": "保存済み",
  "settings.database.secrets.show": "DB パスワードを表示",
  "settings.database.secrets.showWalletPassword": "Wallet パスワードを表示",
  "settings.database.test.apiError":
    "{message} バックエンドとデータベースの起動状態を確認して再試行してください。",
  "settings.database.test.apiFailed":
    "DB 接続テスト API の呼び出しに失敗しました。バックエンドとデータベースの起動状態を確認して再試行してください。",
  "settings.database.test.running": "データベースへの接続を確認しています",
  "settings.database.validation.invalidWalletZip":
    "ZIP 形式の Wallet ファイルを選択してください。",
  "settings.database.validation.passwordRequired":
    "データベースパスワードを入力してください。",
  "settings.database.validation.directDsnRequired": "接続 DSN を入力してください。",
  "settings.database.validation.serviceDsnRequired": "サービス名 / DSN を入力してください。",
  "settings.database.validation.serviceDsnSelectRequired": "サービス名 / DSN を選択してください。",
  "settings.database.validation.userRequired": "データベースユーザーを入力してください。",
  "settings.database.wallet.autoDownload.error":
    "OCI から Wallet を取得できませんでした。OCI 認証、ADB OCID、IAM 権限を確認して再試行するか、Wallet ZIP を手動アップロードしてください。",
  "settings.database.wallet.autoDownload.missingOcid":
    "ADB OCID が未設定のため自動取得は行いません。ADB OCID を設定するか、Wallet ZIP を手動でアップロードしてください。",
  "settings.database.wallet.autoDownload.pending":
    "OCI から Wallet を取得し、サーバーへ安全に設定しています…",
  "settings.database.wallet.autoDownload.retry": "再試行",
  "settings.database.wallet.refetch": "OCI から Wallet を再取得",
  "settings.database.wallet.autoDownload.retryAria": "Wallet の取得を再試行",
  "settings.database.wallet.autoDownload.success":
    "Oracle Wallet を OCI から取得し、サーバーへ設定しました。",
  "settings.database.wallet.replaceCta": "Wallet ZIP を差し替える",
  "settings.database.wallet.statusConfigured": "設定済み",
  "settings.database.wallet.statusNotConfigured": "未設定",
  "settings.database.wallet.title": "Wallet（ZIP）",
  "settings.database.walletInput.aria": "Wallet ZIP ファイルを選択",
  "settings.database.walletUploadError":
    "Wallet ZIP のアップロードに失敗しました。ZIP 形式とファイルサイズを確認してください。",
  "settings.database.walletlessTls.walletSkipped":
    "Walletless TLS では Wallet を使いません。mTLS 必須の ADB では Wallet mTLS を選んでください。",
} as const;

export type DatabaseMessageKey = keyof typeof DATABASE_MESSAGES;

/** `{name}` を params の値で置き換える。 */
export function t(
  key: DatabaseMessageKey,
  params?: Record<string, string | number>,
): string {
  let value: string = DATABASE_MESSAGES[key] ?? key;
  if (params) {
    for (const [name, replacement] of Object.entries(params)) {
      value = value.replace(
        new RegExp(`\\{${name}\\}`, "g"),
        String(replacement),
      );
    }
  }
  return value;
}
