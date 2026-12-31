import type { Page } from "@playwright/test";

const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
const TIME = "2026-06-01T09:00:00Z";
export const SQL = "SELECT ITEM_NAME, AMOUNT FROM APP.SYNTHETIC_ORDERS";
const TABLE = {
  table_name: "SYNTHETIC_ORDERS", logical_name: "合成の注文", owner: "APP", table_type: "TABLE", comment: "合成の注文", row_count: 2, constraints: [],
  columns: [
    { column_name: "ITEM_NAME", logical_name: "品目", data_type: "VARCHAR2(120)", nullable: false, comment: "品目", sample_values: [] },
    { column_name: "AMOUNT", logical_name: "金額", data_type: "NUMBER", nullable: false, comment: "金額", sample_values: [] },
  ],
};
const PROFILE = { id: "profile-1", name: "業務プロファイル A", category: "", description: "", archived: false, version: 1 };
const HEAD = { catalog_version: 1, schema_fingerprint: "f", refreshed_at: TIME, object_count: 1, column_count: 2, change_token: 1, etag: "e" };
const RESULTS = { columns: ["ITEM_NAME", "AMOUNT"], rows: [{ ITEM_NAME: "合成の品目 A", AMOUNT: 1200 }], total: 1 };
const STAGES = ["prepare_context", "generate_sql", "safety_check", "execute_sql", "format_results"];

export interface SqlApiMock {
  calls: string[];
  /** SQL の生成の job を終わらせる（`holdJob` のとき）。 */
  finishJob: () => void;
}

/** NL2SQL の API の合成の応答。呼んだ `メソッド path` を記録する。 */
export async function mockSql(page: Page, options: { profiles?: boolean; holdJob?: boolean } = {}): Promise<SqlApiMock> {
  const calls: string[] = [];
  let done = !options.holdJob;
  let question = "";
  const profiles = options.profiles === false ? [] : [PROFILE];
  await page.route("**/nl2sql/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/nl2sql\/api/, "");
    calls.push(`${request.method()} ${path}`);
    if (path === "/ready/database") return route.fulfill(envelope({ status: "ok", check: "ok", detail: null, context_id: "db-A" }));
    if (path === "/schema/refresh-jobs/active") return route.fulfill(envelope({ active_job: null }));
    if (path === "/schema/catalog/head") return route.fulfill(envelope(HEAD));
    if (path === "/schema/catalog") return route.fulfill(envelope({ refreshed_at: TIME, tables: [TABLE] }));
    if (path === "/schema/objects") {
      const item = { owner: TABLE.owner, object_name: TABLE.table_name, object_type: "TABLE", logical_name: TABLE.logical_name, comment: TABLE.comment, row_count: 2, column_count: 2, last_ddl_at: "" };
      return route.fulfill(envelope({ items: [item], next_cursor: null, total: 1, catalog_version: 1 }));
    }
    if (path.startsWith("/schema/objects/")) return route.fulfill(envelope({ table: TABLE, dependencies: [], catalog_version: 1, etag: "e" }));
    if (path === "/nl2sql/select-ai/credential-readiness") return route.fulfill(envelope({ credential_required: true, credential_name: "SYNTHETIC_CRED", credential_exists: true }));
    if (path === "/nl2sql/profiles/search") {
      const items = profiles.map((profile) => ({ ...profile, allowed_table_count: 1, allowed_view_count: 0, glossary_count: 0, few_shot_count: 0, etag: "e", updated_at: TIME }));
      return route.fulfill(envelope({ items, next_cursor: null, total: items.length }));
    }
    if (path === "/nl2sql/profiles") return route.fulfill(envelope(profiles));
    if (path.endsWith("/usage-context")) return route.fulfill(envelope({ ...PROFILE, allowed_tables: ["APP.SYNTHETIC_ORDERS"], allowed_views: [], object_scope_version: 1 }));
    if (path === "/nl2sql/history") return route.fulfill(envelope({ items: [], total: 0, limit: 100, offset: 0, has_next: false, unfiltered_total: 0 }));
    if (path === "/nl2sql/execute") return route.fulfill(envelope(RESULTS));
    if (path === "/nl2sql/reverse" || path === "/nl2sql/reverse/deep") {
      return route.fulfill(envelope({ question: "合成の質問の候補", explanation: "", logical_structure: "", referenced_tables: [], logical_steps: [], source: "deterministic", warnings: [] }));
    }
    if (path === "/nl2sql/jobs") {
      question = String((request.postDataJSON() as { question?: string }).question ?? "");
      return route.fulfill(envelope({ job_id: "job-1", status: "running", created_at: TIME, steps: [] }));
    }
    if (path === "/nl2sql/jobs/job-1") {
      const steps = STAGES.map((stage) => ({ stage, status: done ? "done" : "pending", elapsed_ms: done ? 5 : null }));
      const result = {
        history_id: "history-1", engine_meta: {}, original_question: question, rewritten_question: question, generated_sql: SQL, executable_sql: SQL, explanation: "",
        safety: { is_safe: true, reasons: [], warnings: [], referenced_tables: ["APP.SYNTHETIC_ORDERS"], statement_type: "SELECT" },
        recommendations: [], repaired_sql: "", optimization_hints: [], results: RESULTS, timing: null,
      };
      return route.fulfill(envelope({ job_id: "job-1", status: done ? "done" : "running", created_at: TIME, started_at: TIME, finished_at: done ? TIME : null, elapsed_ms: 25, error_message: null, steps, timing: null, result: done ? result : null }));
    }
    return route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"], warning_messages: [] } });
  });
  return { calls, finishJob: () => { done = true; } };
}
