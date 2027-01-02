// 開いている製品と配信の前置きを、共通の要求の処理へ渡す。
import "./base-path";
import {
  type GuardrailSettingsData,
  type GuardrailSettingsUpdate,
  type TraceRecordingSettingsData,
  type TrustedCaCertificate,
  type TrustedCaUploadResult,
  SYSTEM_TABLES_INITIALIZE_TIMEOUT_MS,
  type DatabaseStatusData as SharedDatabaseStatusData,
  type AdbInfoData,
  type AdbSettingsUpdate,
  type AidpIntegrationData,
  type DatabaseConnectionTestResult,
  type DatabasePasswordRevealData,
  type DatabaseSettingsData,
  type DatabaseSettingsUpdate,
  type DatabaseWalletDownloadData,
  type SystemTableColumnRef,
  type ModelSettingsData,
  type ModelSettingsPayload,
  type ModelSettingsTestRequest,
  type ModelSettingsTestResult,
  type ModelUsagesData,
  type ModelUsageSwitchPayload,
  type ModelUsageSwitchResult,
  type OciConfigReadData,
  type OciConfigReadRequest,
  type OciConfigTestResult,
  type OciObjectStorageNamespaceData,
  type OciObjectStorageNamespaceRequest,
  type OciObjectStorageSettingsUpdate,
  type OciPrivateKeyUploadData,
  type OciSettingsData,
  type OciSettingsUpdate,
  type AnswerNoticeSettingsData,
  type AnswerNoticeSettingsUpdate,
  type UploadStorageCheckResult,
  type UploadStorageSettingsData,
  type UploadStorageSettingsUpdate,
} from "@production-ready/system-settings";
import {
  downloadFilename,
} from "./download";
import {
  apiFetch,
  parseJson,
  readSuccessEnvelope,
  type ApiRequestOptions,
  requestSignal,
  type ApiProblem,
  type ApiEnvelope,
  decodeApiProblem,
  ApiError,
} from "@production-ready/system-settings/sql-screens/lib/api";

export {
  type ApiFieldProblem,
  type ApiProblem,
  type ApiErrorDetails,
  type ApiRequestOptions,
  apiFetch,
  apiGet,
  apiGetWithMetadata,
  apiPost,
  ApiError,
  decodeApiProblem,
} from "@production-ready/system-settings/sql-screens/lib/api";


// OCI 認証 API の型は platform の共有パッケージが正本（#100）。
// モデル設定の API 型は3製品共通（platform の共有パッケージ。#103）。
// データベース設定の API 型は3製品共通（platform の共有パッケージ。#108）。
export type {
  AdbInfoData,
  AdbOperationStatus,
  AdbSettingsUpdate,
  DatabaseConnectionSecurity,
  DatabaseConnectionTestResult,
  DatabaseConnectionTestStatus,
  DatabasePasswordRevealData,
  DatabaseSettingsData,
  DatabaseSettingsUpdate,
  DatabaseWalletDownloadData,
} from "@production-ready/system-settings";

export type {
  EnterpriseAiConfiguredModel,
  EnterpriseAiModelSettings,
  GenerativeAiModelSettings,
  ModelSettingsData,
  ModelSettingsPayload,
  ModelSettingsSecretSource,
  ModelSettingsTestRequest,
  ModelSettingsTestResult,
  ModelSettingsTestStatus,
  ModelSettingsTestTargetType,
} from "@production-ready/system-settings";

export type {
  OciConfigField,
  OciConfigReadData,
  OciConfigReadRequest,
  OciConfigTestResult,
  OciConfigTestStage,
  OciConfigTestStageKey,
  OciConfigTestStageStatus,
  OciConfigTestStatus,
  OciObjectStorageNamespaceData,
  OciObjectStorageNamespaceRequest,
  OciObjectStorageSettingsUpdate,
  OciPrivateKeyUploadData,
  OciSettingsData,
  OciSettingsUpdate,
} from "@production-ready/system-settings";


// アップロード保存先 API の型は platform の共有パッケージが正本（#97）。
export type {
  UploadStorageBackend,
  UploadStorageCheckResult,
  UploadStorageSettingsData,
  UploadStorageSettingsUpdate,
} from "@production-ready/system-settings";


// 応答が届かなかった API 呼び出し（timeout・通信断）の利用者向けの失敗は3製品共通（platform の共有パッケージ。#900 / #906）。
export {
  ApiTransportError,
  isAbortError,
  isTimeoutError,
  isTransportError,
  type ApiTransportFailureKind,
} from "@production-ready/ui";


/** ファイルの応答（CSV など）を Blob で受け取る。エラーは JSON の応答と同じ `ApiError` にする。 */
export async function apiGetBlob(path: string): Promise<Blob> {
  const response = await apiFetch(path);
  if (!response.ok) return parseJson<never>(response);
  return response.blob();
}


/** ファイルと、応答の `Content-Disposition` の名前（無ければ `fallbackName`）。 */
export async function apiDownload(path: string, fallbackName: string): Promise<{ blob: Blob; fileName: string }> {
  const response = await apiFetch(path);
  if (!response.ok) return parseJson<never>(response);
  return { blob: await response.blob(), fileName: downloadFilename(response, fallbackName) };
}


export async function apiPostForm<T>(
  path: string,
  body: FormData,
  options: ApiRequestOptions = {},
): Promise<T> {
  const response = await apiFetch(path, {
    method: "POST",
    body,
    signal: requestSignal(options),
  });
  return parseJson<T>(response);
}


export async function apiPatch<T>(
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  options: ApiRequestOptions = {},
): Promise<T> {
  const response = await apiFetch(path, {
    method: "PATCH",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: requestSignal(options),
  });
  return parseJson<T>(response);
}


export async function apiPut<T>(
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  options: ApiRequestOptions = {},
): Promise<T> {
  const response = await apiFetch(path, {
    method: "PUT",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: requestSignal(options),
  });
  return parseJson<T>(response);
}


export async function apiDelete<T>(
  path: string,
  headers: Record<string, string> = {},
  options: ApiRequestOptions = {},
): Promise<T> {
  const response = await apiFetch(path, {
    method: "DELETE",
    headers: { Accept: "application/json", ...headers },
    signal: requestSignal(options),
  });
  return parseJson<T>(response);
}


/**
 * `fetch` の形で受ける通信の関数（platform の `createSecurityApis` に渡す。#7779）。送る header は `apiPost` などと同じで、
 * POST・PATCH・PUT には、本文が無くても（FormData は除く）JSON の `Content-Type` を付ける。
 */
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (["POST", "PATCH", "PUT"].includes(init.method ?? "GET") && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  return parseJson<T>(await apiFetch(path, { ...init, headers }));
}


export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };


/** DB の状態 API（`GET /api/ready/database`）の応答。契約は3製品共通（#325）。 */
export type DatabaseStatusData = SharedDatabaseStatusData;


export interface PersistenceStatusData {
  mode: "memory" | "oracle";
  ready: boolean;
  durable: boolean;
  writable: boolean;
  snapshot_loaded: boolean;
  reason_code: string | null;
  checked_at: string;
  state_backend?: "incremental" | "snapshot";
  circuit_state?: "closed" | "open" | "half_open";
  retry_after_seconds?: number;
}


export interface SettingsApiResponse<T> {
  data: T | null;
  error_messages: string[];
  warning_messages: string[];
  error_code?: string;
  problem?: ApiProblem;
  request_id?: string;
}


export type SelectAiCredentialOperation =
  "created" | "recreated" | "already_exists";


export interface SelectAiCredentialData {
  credential_name: "NL2SQL_OCI_CRED";
  schema_name: string;
  exists: boolean;
  oci_auth_ready: boolean;
  missing_fields: string[];
  operation: SelectAiCredentialOperation | null;
}


export interface SelectAiCredentialCreateRequest {
  confirmation: string;
  recreate: boolean;
}


export type SystemTableSchemaStatus =
  "missing" | "partial" | "outdated" | "ready";

export type SystemTableOperationStatus = "idle" | "running" | "stale" | "failed";

export type SystemTableOperationResult =
  "no_op" | "initialized" | "migrated" | "recreated";


export interface SystemTableMissingObject {
  name: string;
  object_type: "TABLE" | "INDEX" | "SEQUENCE" | "PACKAGE" | "PACKAGE BODY";
}


export interface SystemTableMetadata {
  name: string;
  exists: boolean;
  estimated_rows: number | null;
  created_at: string | null;
  last_analyzed_at: string | null;
}


export type SystemObjectType =
  "TABLE" | "INDEX" | "SEQUENCE" | "PACKAGE" | "PACKAGE BODY";


export interface SystemObjectMetadata {
  name: string;
  /** 接続ユーザーの schema と所有者付き名前。旧 backend では未返却。 */
  owner?: string;
  qualified_name?: string;
  object_type: SystemObjectType;
  exists: boolean;
  estimated_rows: number | null;
  created_at: string | null;
  last_analyzed_at: string | null;
}


export interface SystemTableOperationState {
  status: SystemTableOperationStatus;
  operation_kind: "initialize" | "recreate" | null;
  lease_expires_at: string | null;
  /** 操作の開始時刻（running / stale のときだけ。#5278）。 */
  started_at?: string | null;
  last_error_code: string | null;
  schema_epoch: number;
  updated_at: string | null;
}


export interface SystemTableDestructiveMigration {
  name: string;
  description: string;
}


export interface SystemTablesStatusData {
  status: SystemTableSchemaStatus;
  schema_head: number;
  applied_versions: number[];
  pending_versions: number[];
  expected_object_count: number;
  existing_object_count: number;
  expected_table_count: number;
  existing_table_count: number;
  missing_objects: SystemTableMissingObject[];
  /** 既存の表に無い正本の列（台帳が適用済みでも欠けた列。#2458）。 */
  missing_columns?: SystemTableColumnRef[];
  /** 適用に承認が要る、データを消す未適用の migration（D-619）。 */
  pending_destructive_migrations?: SystemTableDestructiveMigration[];
  tables: SystemTableMetadata[];
  objects?: SystemObjectMetadata[];
  operation_state: SystemTableOperationState;
}


export interface SystemTablesInitializeRequest {
  recreate: boolean;
  confirmation?: string;
  allow_destructive?: boolean;
}


export type DatabaseWalletDownloadStatus = "downloaded" | "already_configured";


export interface SchemaOwnersData {
  current_owner: string;
  owners: Array<{
    owner: string;
    is_current: boolean;
    table_count: number;
    view_count: number;
  }>;
  excluded_oracle_maintained_count: number;
}


async function parseSettingsEnvelope<T>(
  response: Response,
): Promise<SettingsApiResponse<T>> {
  type Payload = Partial<SettingsApiResponse<T>> & Partial<ApiEnvelope<T>> & { detail?: unknown };
  // 成功の応答の読めない本文は、空の成功にせず失敗にする（#7961）。失敗の応答は状態コードの文に任せる。
  const success = response.ok ? ((await readSuccessEnvelope(response)) as Payload | null) : null;
  if (response.ok && !success) return { data: null, error_messages: [], warning_messages: [] };
  try {
    const payload = success ?? ((await response.json()) as Payload);
    const errorMessages =
      payload.error_messages ??
      (payload.error
        ? [payload.error]
        : payload.detail
          ? [String(payload.detail)]
          : []);
    return {
      data: payload.data ?? null,
      error_messages: errorMessages,
      warning_messages: payload.warning_messages ?? [],
      error_code: payload.error_code,
      problem: decodeApiProblem(payload.problem),
      request_id: payload.request_id,
    };
  } catch {
    return { data: null, error_messages: [], warning_messages: [] };
  }
}


export async function settingsRequest<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await apiFetch(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...init?.headers,
    },
  });
  const envelope = await parseSettingsEnvelope<T>(response);
  if (!response.ok) {
    const requestId =
      envelope.problem?.request_id ||
      response.headers.get("X-Request-ID") ||
      envelope.request_id;
    throw new ApiError(
      response.status,
      // 空のときの代用の文は ApiError が作る（理由の無い応答かを ApiError が持つ。#6223）。
      envelope.error_messages,
      envelope.error_code,
      undefined,
      envelope.problem,
      requestId,
    );
  }
  return envelope.data as T;
}


function jsonBody(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}


export const api = {
  getDatabaseStatus: (options: ApiRequestOptions = {}) =>
    settingsRequest<DatabaseStatusData>("/api/ready/database", {
      signal: options.signal,
    }),
  getPersistenceStatus: (options: ApiRequestOptions = {}) =>
    settingsRequest<PersistenceStatusData>("/api/nl2sql/persistence", {
      signal: options.signal,
    }),
  recoverPersistence: () =>
    settingsRequest<PersistenceStatusData>("/api/nl2sql/persistence/recover", {
      method: "POST",
    }),
  getModelSettings: (options: ApiRequestOptions = {}) =>
    settingsRequest<ModelSettingsData>("/api/settings/model", {
      signal: options.signal,
    }),
  updateModelSettings: (body: ModelSettingsPayload) =>
    settingsRequest<ModelSettingsData>("/api/settings/model", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  testModelSettings: (body: ModelSettingsTestRequest) =>
    settingsRequest<ModelSettingsTestResult>(
      "/api/settings/model/test",
      jsonBody(body),
    ),
  listModelUsages: (modelId: string, options: ApiRequestOptions = {}) =>
    settingsRequest<ModelUsagesData>(
      `/api/settings/model/usages?model_id=${encodeURIComponent(modelId)}`,
      { signal: options.signal },
    ),
  switchModelUsages: (body: ModelUsageSwitchPayload) =>
    settingsRequest<{ results: ModelUsageSwitchResult[] }>(
      "/api/settings/model/usages/switch",
      jsonBody(body),
    ),

  getDatabaseSettings: (options: ApiRequestOptions = {}) =>
    settingsRequest<DatabaseSettingsData>("/api/settings/database", {
      signal: options.signal,
    }),
  getSelectAiCredential: (options: ApiRequestOptions = {}) =>
    settingsRequest<SelectAiCredentialData>(
      "/api/settings/database/select-ai-credential",
      { signal: options.signal },
    ),
  createSelectAiCredential: (body: SelectAiCredentialCreateRequest) =>
    settingsRequest<SelectAiCredentialData>(
      "/api/settings/database/select-ai-credential",
      jsonBody(body),
    ),
  getSystemTablesStatus: (options: ApiRequestOptions = {}) =>
    settingsRequest<SystemTablesStatusData>(
      "/api/settings/database/system-tables",
      {
        signal: options.signal,
      },
    ),
  // 後台の操作を始める（202 と開始した時点の状態。#5278）。この要求だけ時間の上限を 60 秒にする。
  initializeSystemTables: (body: SystemTablesInitializeRequest) =>
    settingsRequest<SystemTablesStatusData>(
      "/api/settings/database/system-tables/initialize",
      {
        ...jsonBody(body),
        signal: requestSignal({ timeoutMs: SYSTEM_TABLES_INITIALIZE_TIMEOUT_MS }),
      },
    ),
  getSchemaOwners: (options: ApiRequestOptions = {}) =>
    settingsRequest<SchemaOwnersData>("/api/schema/owners", {
      signal: options.signal,
    }),
  updateDatabaseSettings: (version: string, body: DatabaseSettingsUpdate) =>
    settingsRequest<DatabaseSettingsData>("/api/settings/database", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  uploadDatabaseWallet: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return settingsRequest<DatabaseSettingsData>(
      "/api/settings/database/wallet",
      {
        method: "POST",
        body: form,
      },
    );
  },
  downloadDatabaseWallet: (options?: { force?: boolean }) =>
    settingsRequest<DatabaseWalletDownloadData>(
      `/api/settings/database/wallet/download${options?.force ? "?force=true" : ""}`,
      { method: "POST" },
    ),
  revealDatabasePassword: () =>
    settingsRequest<DatabasePasswordRevealData>(
      "/api/settings/database/password/reveal",
      { method: "POST" },
    ),
  testDatabaseSettings: (body: DatabaseSettingsUpdate) =>
    settingsRequest<DatabaseConnectionTestResult>(
      "/api/settings/database/test",
      jsonBody(body),
    ),

  getAdbInfo: (options: ApiRequestOptions = {}) =>
    settingsRequest<AdbInfoData>("/api/settings/database/adb", {
      signal: options.signal,
    }),
  updateAdbSettings: (version: string, body: AdbSettingsUpdate) =>
    settingsRequest<AdbInfoData>(
      "/api/settings/database/adb/settings",
      {
      method: "POST",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    },
    ),
  startAdb: () =>
    settingsRequest<AdbInfoData>("/api/settings/database/adb/start", {
      method: "POST",
    }),
  stopAdb: () =>
    settingsRequest<AdbInfoData>("/api/settings/database/adb/stop", {
      method: "POST",
    }),
  // 設定: Oracle AI Data Platform の連携の情報（読み取り専用。#5931）
  getAidpIntegration: (options: ApiRequestOptions = {}) =>
    settingsRequest<AidpIntegrationData>("/api/settings/database/aidp", {
      signal: options.signal,
    }),

  // 回答の注意書き（設定は製品ごと。#2405・#2449）
  getGuardrailSettings: (options: ApiRequestOptions = {}) =>
    settingsRequest<GuardrailSettingsData>("/api/settings/guardrail", { signal: options.signal }),
  updateGuardrailSettings: (version: string, body: GuardrailSettingsUpdate) =>
    settingsRequest<GuardrailSettingsData>("/api/settings/guardrail", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  getTraceRecordingSettings: (options: ApiRequestOptions = {}) =>
    settingsRequest<TraceRecordingSettingsData>("/api/settings/trace-recording", { signal: options.signal }),
  updateTraceRecordingSettings: (body: { enabled: boolean }) =>
    settingsRequest<TraceRecordingSettingsData>("/api/settings/trace-recording", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getAnswerNoticeSettings: (options: ApiRequestOptions = {}) =>
    settingsRequest<AnswerNoticeSettingsData>("/api/settings/answer-notice", { signal: options.signal }),
  updateAnswerNoticeSettings: (version: string, body: AnswerNoticeSettingsUpdate) =>
    settingsRequest<AnswerNoticeSettingsData>("/api/settings/answer-notice", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),

  getUploadStorageSettings: (options: ApiRequestOptions = {}) =>
    settingsRequest<UploadStorageSettingsData>("/api/settings/upload-storage", {
      signal: options.signal,
    }),
  updateUploadStorageSettings: (version: string, body: UploadStorageSettingsUpdate) =>
    settingsRequest<UploadStorageSettingsData>("/api/settings/upload-storage", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  // 入力中の値で OCI Object Storage の bucket と権限を確かめる（保存しない。#2101）。
  testUploadStorageSettings: (body: UploadStorageSettingsUpdate) =>
    settingsRequest<UploadStorageCheckResult>("/api/settings/upload-storage/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getOciSettings: (options: ApiRequestOptions = {}) =>
    settingsRequest<OciSettingsData>("/api/settings/oci", {
      signal: options.signal,
    }),
  updateOciSettings: (version: string, body: OciSettingsUpdate) =>
    settingsRequest<OciSettingsData>("/api/settings/oci", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  updateOciObjectStorageSettings: (version: string, body: OciObjectStorageSettingsUpdate) =>
    settingsRequest<UploadStorageSettingsData>(
      "/api/settings/oci/object-storage",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
        body: JSON.stringify(body),
      },
    ),
  readOciConfig: (body: OciConfigReadRequest) =>
    settingsRequest<OciConfigReadData>(
      "/api/settings/oci/config/read",
      jsonBody(body),
    ),
  testOciConfig: () =>
    settingsRequest<OciConfigTestResult>("/api/settings/oci/config/test", {
      method: "POST",
    }),
  readOciObjectStorageNamespace: (body: OciObjectStorageNamespaceRequest) =>
    settingsRequest<OciObjectStorageNamespaceData>(
      "/api/settings/oci/object-storage/namespace",
      jsonBody(body),
    ),
  uploadOciPrivateKey: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return settingsRequest<OciPrivateKeyUploadData>(
      "/api/settings/oci/key-file",
      {
        method: "POST",
        body: form,
      },
    );
  },
  // 信頼する CA 証明書（3 製品で 1 つの登録。system_admin だけ。#6469）。
  listTrustedCa: ({ signal }: { signal?: AbortSignal } = {}) =>
    settingsRequest<TrustedCaCertificate[]>("/api/settings/trusted-ca", { signal }),
  uploadTrustedCa: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return settingsRequest<TrustedCaUploadResult>("/api/settings/trusted-ca", { method: "POST", body: form });
  },
  deleteTrustedCa: (fingerprint: string) =>
    settingsRequest<null>(`/api/settings/trusted-ca/${encodeURIComponent(fingerprint)}`, { method: "DELETE" }),
};
