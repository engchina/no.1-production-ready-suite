/**
 * 監査ログの API の代わり（3 製品の e2e が共通で使う。#7231）。値はすべて合成。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
interface MockRoute {
  request: () => { url: () => string; method: () => string; postDataJSON: () => unknown };
  fulfill: (response: { json?: unknown; body?: string; contentType?: string }) => Promise<void>;
}

const PRODUCTS = ["agent", "rag", "nl2sql"] as const;
const ACCESS = [
  ["login", "ログイン", ""],
  ["page_view", "画面の表示", "チャット"],
  ["denied", "権限による拒否", "DELETE /documents/{document_id}"],
  ["mcp", "MCP の利用", "synthetic_search"],
  ["logout", "ログアウト", ""],
] as const;
const OPERATIONS = [
  ["ユーザー管理", "ユーザーを更新", "利用者 B"],
  ["管理 SQL を実行", "管理 SQL を実行", "SYNTHETIC_TABLE"],
  ["チャット", "質問を送信", ""],
] as const;

/** 管理 SQL の行（詳細のパネルを持つ）。全文は system_admin として返す。 */
export const AUDIT_SQL_TEXT = "UPDATE SYNTHETIC_TABLE\n   SET SYNTHETIC_COLUMN = 1\n WHERE SYNTHETIC_ID BETWEEN 1 AND 1200";
const SQL_DETAIL = {
  statement_types: ["UPDATE"],
  statement_count: 1,
  success_count: 1,
  affected_rows: 1200,
  duration_ms: 340,
  outcome: "success",
  committed: true,
};
const TOOLS = [
  ["ナレッジベースの検索", "rag__search_knowledge_base"],
  ["データへの質問", "nl2sql__nl2sql_query"],
  ["合成のツール", "synthetic__tool"],
] as const;

function toolRow(index: number) {
  const failed = index % 7 === 6;
  return {
    ...row("operation", index),
    log_id: `ai-${index}`,
    category: "ai",
    action: "tool_call",
    product: "agent",
    screen: "",
    operation: TOOLS[index % TOOLS.length][0],
    target_id: `run-synthetic-${index}`,
    target_name: `業務 Agent ${String.fromCharCode(65 + (index % 3))}`,
    result: failed ? "failure" : "success",
    http_status: null,
    client_ip: "",
    detail: { duration_ms: 180 + index * 137, tool_name: TOOLS[index % TOOLS.length][1] },
    has_restricted: false,
  };
}

function row(category: string, index: number) {
  const sql = category === "operation" && index % 3 === 1;
  const access = ACCESS[index % ACCESS.length];
  const operation = OPERATIONS[index % OPERATIONS.length];
  const failed = category === "access" ? access[0] === "denied" : index % 7 === 6;
  return {
    log_id: `${category}-${index}`,
    occurred_at: new Date(Date.UTC(2026, 11, 26, 3, 0) - index * 61_000).toISOString(),
    category,
    action: category === "access" ? access[0] : sql ? "admin_sql" : "operation",
    product: sql ? "nl2sql" : PRODUCTS[index % PRODUCTS.length],
    screen: category === "access" ? "" : operation[0],
    operation: category === "access" ? access[1] : operation[1],
    target_id: !sql && index % 2 ? `synthetic-target-${index}` : "",
    target_name: category === "access" ? access[2] : operation[2],
    result: failed ? "failure" : "success",
    http_status: failed ? 403 : 200,
    login_user_id: `employee${String(index % 9).padStart(4, "0")}`,
    user_name: `利用者 ${String.fromCharCode(65 + (index % 9))}`,
    api_key_name: access[0] === "mcp" && category === "access" ? "合成のキー" : "",
    client_ip: "192.0.2.10",
    request_id: `req-${index}`,
    detail: sql ? SQL_DETAIL : {},
    has_restricted: sql,
  };
}

/** 一覧（120 件）・CSV・画面を開いた記録に答える。戻り値に、受け取った条件と開いた画面の権限を残す。 */
export async function mockAuditLogs(page: {
  route: (url: RegExp, handler: (route: MockRoute) => Promise<void>) => Promise<unknown>;
}) {
  const received = { lists: [] as URLSearchParams[], exports: [] as URLSearchParams[], pageViews: [] as string[] };
  await page.route(/\/api\/audit-logs/, async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const json = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    if (request.method() === "POST") {
      received.pageViews.push((request.postDataJSON() as { permission: string }).permission);
      await json({ recorded: true });
    } else if (pathname.endsWith("/export.csv")) {
      received.exports.push(searchParams);
      await route.fulfill({ body: "\ufeff日時\r\n", contentType: "text/csv; charset=utf-8" });
    } else if (pathname !== "/api/audit-logs") {
      const index = Number(pathname.split("-").at(-1));
      await json({ ...row("operation", index), restricted: { sql: AUDIT_SQL_TEXT, reason: "合成の理由" } });
    } else {
      received.lists.push(searchParams);
      const category = searchParams.get("category") ?? "access";
      const all = Array.from({ length: 120 }, (_, index) => (category === "ai" ? toolRow(index) : row(category, index))).filter(
        (item) => !searchParams.get("result") || item.result === searchParams.get("result")
      );
      const offset = Number(searchParams.get("offset"));
      await json({ items: all.slice(offset, offset + Number(searchParams.get("limit"))), total: all.length });
    }
  });
  return received;
}
