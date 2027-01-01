/** データベース設定 API の型（backend の pr_system_settings.database と同じ形。#108）。 */
export type DatabaseConnectionSecurity = "wallet_mtls" | "walletless_tls";
export type DatabaseConnectionTestStatus = "success" | "failed";
export type AdbOperationStatus =
  | "success"
  | "not_configured"
  | "error"
  | "accepted"
  | "already_available"
  | "already_stopped"
  | "cannot_start"
  | "cannot_stop";

export interface DatabaseSettingsData {
  user: string;
  dsn: string;
  driver_mode: "thin" | "thick";
  connection_security: DatabaseConnectionSecurity;
  client_lib_dir: string;
  wallet_dir: string;
  wallet_uploaded: boolean;
  available_services: string[];
  has_password: boolean;
  has_wallet_password: boolean;
  readiness: string;
  embedding_dimension: number;
  vector_column: string;
  adb_ocid: string;
  region: string;
  /** Oracle AI Data Platform の OCID が設定されているか（区画を出すかを決める。#5931）。 */
  aidp_configured?: boolean;
  config_source: "runtime";
  /** 接続設定の編集の版。保存のときに `If-Match` で送る（#7588）。 */
  etag: string;
  /** ADB 管理の区画（リージョン）の編集の版。 */
  adb_etag: string;
}

export interface DatabaseSettingsUpdate {
  user: string;
  dsn: string;
  connection_security?: DatabaseConnectionSecurity;
  wallet_dir: string;
  password?: string;
  wallet_password?: string;
  clear_password?: boolean;
  clear_wallet_password?: boolean;
}

export interface DatabasePasswordRevealData {
  password: string;
}

export interface DatabaseWalletDownloadData {
  status: "downloaded" | "already_configured";
  settings: DatabaseSettingsData;
}

export interface DatabaseConnectionTestResult {
  status: DatabaseConnectionTestStatus;
  readiness: string;
  message: string;
  elapsed_ms: number;
  troubleshooting: string[];
  details: Record<string, string | number | boolean | null>;
  checked_at: string;
  error_type: string | null;
}

export interface AdbSettingsUpdate {
  adb_ocid: string;
  region: string;
}

export interface AdbInfoData {
  status: AdbOperationStatus;
  message: string;
  error_code?: string | null;
  id?: string | null;
  display_name?: string | null;
  lifecycle_state?: string | null;
  db_name?: string | null;
  cpu_core_count?: number | null;
  data_storage_size_in_tbs?: number | null;
  region?: string | null;
  /** ADB の設定を保存した応答だけ: 保存した後の編集の版。 */
  settings_etag?: string | null;
}

export type AidpDbUserStatus = "exists" | "missing" | "unknown";

/** Oracle AI Data Platform の連携の情報（読み取り専用。パスワードの項目は無い。#5931）。 */
export interface AidpIntegrationData {
  /** false なら未設定（ほかの項目は空。画面は区画を出さない）。 */
  configured: boolean;
  url: string;
  ocid: string;
  region: string;
  /** 接続のサービス名から読めた ADB の DB 名（読めなければ空）。 */
  adb_db_name: string;
  adb_service_name: string;
  db_user: string;
  db_user_status: AidpDbUserStatus;
}

/** 製品側の API 関数（fetch wrapper・認証・エラー形式は製品ごとに異なるため注入する）。 */
export interface DatabaseSettingsApi {
  getDatabaseSettings: (options?: {
    signal?: AbortSignal;
  }) => Promise<DatabaseSettingsData>;
  /** `version` は `If-Match` で送る（`updateAdbSettings` も同じ）。 */
  updateDatabaseSettings: (
    version: string,
    payload: DatabaseSettingsUpdate,
  ) => Promise<DatabaseSettingsData>;
  uploadDatabaseWallet: (file: File) => Promise<DatabaseSettingsData>;
  /**
   * OCI から Wallet を取得してサーバーへ設置する。既定では使える Wallet があれば取得しない。
   * `force` は取り直して置き換える（「OCI から Wallet を再取得」。#6257）。
   */
  downloadDatabaseWallet: (options?: {
    force?: boolean;
  }) => Promise<DatabaseWalletDownloadData>;
  /** 保存済み DB パスワードの表示（backend で有効な製品だけ渡す）。 */
  revealDatabasePassword?: () => Promise<DatabasePasswordRevealData>;
  testDatabaseSettings: (
    payload: DatabaseSettingsUpdate,
  ) => Promise<DatabaseConnectionTestResult>;
  getAdbInfo: (options?: { signal?: AbortSignal }) => Promise<AdbInfoData>;
  updateAdbSettings: (
    version: string,
    payload: AdbSettingsUpdate,
  ) => Promise<AdbInfoData>;
  startAdb: () => Promise<AdbInfoData>;
  stopAdb: () => Promise<AdbInfoData>;
  /** Oracle AI Data Platform の連携の情報（`aidp_configured` のときだけ呼ぶ。#5931）。 */
  getAidpIntegration: (options?: {
    signal?: AbortSignal;
  }) => Promise<AidpIntegrationData>;
}

/** 3製品で共通の React Query key（各製品の queries.ts と同じ）。 */
export const DATABASE_SETTINGS_QUERY_KEY = ["settings", "database"] as const;
export const ADB_INFO_QUERY_KEY = ["settings", "database", "adb"] as const;
export const AIDP_INTEGRATION_QUERY_KEY = [
  "settings",
  "database",
  "aidp",
] as const;
