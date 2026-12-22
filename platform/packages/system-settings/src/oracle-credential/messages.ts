/** Oracle の中の OCI 資格証明のカードの文言。`{label}` は製品での呼び名（Select AI Credential・Graph Credential）。 */
export const ORACLE_CREDENTIAL_MESSAGES = {
  loading: "{label} の状態を読み込んでいます",
  created: "作成済み",
  notCreated: "未作成",
  name: "Credential 名",
  schema: "Oracle schema",
  ociReady: "サーバーの OCI 認証材料を利用できます。",
  ociMissing:
    "OCI 認証材料を準備できません（不足・要修正: {fields}）。OCI 認証設定を直してから、状態を再取得してください。",
  missingConfigFile: "OCI config",
  missingUser: "User OCID",
  missingTenancy: "Tenancy OCID",
  missingFingerprint: "Fingerprint",
  missingCompartment: "コンパートメント OCID（PLATFORM_OCI_COMPARTMENT_ID）",
  missingKeyFile: "秘密鍵ファイル",
  missingKeyPermissions: "秘密鍵のファイル権限 (0600)",
  missingKeyEncrypted: "非暗号化の秘密鍵",
  missingKeyInvalid: "有効な PEM 秘密鍵",
  missingUnknown: "OCI 認証設定",
  retry: "再試行",
  refresh: "最新情報を取得",
  refreshed: "最新の状態に更新しました。",
  create: "Credential を作成",
  recreate: "Credential を再作成",
  creating: "{label} を作成しています",
  recreating: "{label} を再作成しています",
  createHelper: "作成するには確認語 {phrase} を入力してください。",
  recreateHelper: "再作成するには確認語 {phrase} を入力してください。既存 Credential は置き換えられます。",
  success: "{label} を作成しました。",
  loadError: "{label} の状態を取得できませんでした。データベース接続を確認して再試行してください。",
  changeError: "{label} を変更できませんでした。OCI 認証設定とデータベース権限を確認してください。",
};

export type OracleCredentialMessages = typeof ORACLE_CREDENTIAL_MESSAGES;

/** backend の `missing_fields` → 文言の key。 */
export const ORACLE_CREDENTIAL_MISSING_FIELDS: Record<string, keyof OracleCredentialMessages> = {
  config_file: "missingConfigFile",
  user: "missingUser",
  tenancy: "missingTenancy",
  fingerprint: "missingFingerprint",
  compartment: "missingCompartment",
  key_file: "missingKeyFile",
  key_file_permissions: "missingKeyPermissions",
  private_key_encrypted: "missingKeyEncrypted",
  private_key: "missingKeyInvalid",
};
