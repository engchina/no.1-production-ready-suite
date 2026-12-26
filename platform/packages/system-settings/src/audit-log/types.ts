/**
 * 監査ログの API 契約（backend は `pr_system_settings.audit_log`。3 製品で 1 つの記録。#7231）。
 * 通信（認証 cookie・CSRF・エラー形式）は製品の API client が持ち、この型を満たす `api` を画面へ渡す。
 */
export const AUDIT_LOG_CATEGORIES = ["access", "operation", "ai"] as const;
export type AuditLogCategory = (typeof AUDIT_LOG_CATEGORIES)[number];
export const AUDIT_LOG_PRODUCTS = ["agent", "rag", "nl2sql"] as const;
export type AuditLogProduct = (typeof AUDIT_LOG_PRODUCTS)[number];
export const AUDIT_LOG_ACCESS_ACTIONS = ["login", "logout", "page_view", "denied", "mcp"] as const;
export type AuditLogAction = (typeof AUDIT_LOG_ACCESS_ACTIONS)[number] | "operation" | "admin_sql" | "tool_call";
export type AuditLogResult = "success" | "failure";

/** 詳しい行の項目（管理 SQL と、AI のツールの実行。#7232）。 */
export interface AuditLogDetailFields {
  statement_types?: string[];
  statement_count?: number;
  success_count?: number;
  affected_rows?: number;
  duration_ms?: number;
  /** ツールの内部名（`operation` が表示名のとき）。 */
  tool_name?: string;
  outcome?: "success" | "partial" | "failure" | "blocked";
  committed?: boolean;
  rolled_back?: boolean;
}

export interface AuditLogItem {
  log_id: string;
  occurred_at: string;
  category: AuditLogCategory;
  action: AuditLogAction;
  product: AuditLogProduct;
  screen: string;
  operation: string;
  target_id: string;
  target_name: string;
  result: AuditLogResult;
  http_status: number | null;
  /** その時点の写し（利用者を後で削除・改名しても変わらない）。 */
  login_user_id: string;
  user_name: string;
  /** そのときの所属（CSV で登録したユーザーだけ。#7233）。 */
  user_affiliation?: string;
  api_key_name: string;
  client_ip: string;
  request_id: string;
  detail: AuditLogDetailFields;
  /** システム管理者だけが読める内容（SQL の全文など）があるか。 */
  has_restricted: boolean;
}

/** 1 件の詳細。`restricted` はシステム管理者のときだけ入る。 */
export interface AuditLogDetail extends AuditLogItem {
  restricted: { sql?: string; reason?: string; error_message?: string } | null;
}

export interface AuditLogPage {
  items: AuditLogItem[];
  total: number;
}

export interface AuditLogFilters {
  category: AuditLogCategory;
  /** システムの時間帯の日付（`YYYY-MM-DD`。両端を含む）。 */
  date_from?: string;
  date_to?: string;
  product?: AuditLogProduct;
  action?: AuditLogAction;
  result?: AuditLogResult;
  keyword?: string;
}

export interface AuditLogApi {
  /** `path` は base の無い API の path（query つき）。 */
  list: (path: string, options: { signal?: AbortSignal }) => Promise<AuditLogPage>;
  /** 1 件の詳細（`path` は `/api/audit-logs/{log_id}`）。 */
  get: (path: string, options: { signal?: AbortSignal }) => Promise<AuditLogDetail>;
  exportCsv: (path: string) => Promise<Blob>;
}

export const AUDIT_LOG_QUERY_KEY = ["platform", "audit-logs"] as const;

/** 条件を付けた API の path（空の条件は付けない）。 */
export function auditLogPath(path: string, params: Readonly<Record<string, string | number | undefined>>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(name, String(value));
  }
  return `/api/audit-logs${path}?${query}`;
}
