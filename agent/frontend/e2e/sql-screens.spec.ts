import type { Page } from "@playwright/test";

import { dbUser } from "./fixtures/auth";
import { expect, MOCK_NOW, test } from "./fixtures/mock-api";
import { openSidebarNav } from "./fixtures/nav";
import { mockSql, SQL } from "./fixtures/nl2sql-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

/**
 * 「AI 活用」の NL2SQL の 3 画面を Agent の中で開く（#7519。D-7516）。画面の細かい動きは NL2SQL の e2e（同じ部品）が確かめる。
 * ここは、製品が変わらないこと・NL2SQL の API（`/nl2sql/api`）だけを呼ぶこと・状態の保持・権限・停止・管理画面の案内を確かめる。
 */

const SCREENS = [["SQL 生成", "/query"], ["SELECT SQL を実行", "/direct-sql"], ["SQL から質問を生成", "/sql-to-question"]] as const;
const main = (page: Page) => page.locator("#pr-main");

async function openFromNav(page: Page, name: string) {
  await (await openSidebarNav(page)).getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
}

test("「AI 活用」の NL2SQL の 3 画面は、Agent の中で開き、製品が変わらない", { tag: "@responsive" }, async ({ page }) => {
  await mockSql(page);
  await page.goto("/question-templates");
  const origin = new URL(page.url()).origin;
  for (const [name, path] of SCREENS) {
    await openFromNav(page, name);
    await expect(page).toHaveURL(`${origin}${path}`);
    await expect(main(page).locator("a[href]:visible")).toHaveCount(0);
    await expectNoPageHorizontalOverflow(page);
    const sidebar = await openSidebarNav(page);
    await expect(sidebar.getByTestId("sidebar-product")).toContainText("Agent");
    await expect(sidebar.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
  }
});

test("SQL 生成は NL2SQL の API で実行し、ほかの画面へ移っても入力と実行中の処理が残る", async ({ page }) => {
  const api = await mockSql(page, { holdJob: true });
  await page.goto("/query");
  await page.getByRole("button", { name: /業務プロファイル/ }).first().click();
  await page.getByRole("option", { name: /業務プロファイル A/ }).click();
  await page.locator("#nl2sql-question-input").fill("合成の質問");
  await page.getByRole("button", { name: "SQL を生成して実行" }).click();
  await expect.poll(() => api.calls).toContain("GET /nl2sql/jobs/job-1");
  await openFromNav(page, "質問テンプレート");
  api.finishJob();
  await openFromNav(page, "SQL 生成");
  await expect(page.locator("#nl2sql-question-input")).toHaveValue("合成の質問");
  await expect(main(page).getByText("合成の品目 A").first()).toBeVisible();
  expect(api.calls.filter((call) => call === "POST /nl2sql/jobs")).toHaveLength(1);
});

test("書きかけの SQL は、同じタブで開き直しても残り、ログアウトで消える", async ({ page, mockApi }) => {
  await mockSql(page);
  await page.goto("/direct-sql");
  await page.locator("#direct-sql-input").fill(SQL);
  await page.reload();
  await expect(page.locator("#direct-sql-input")).toHaveValue(SQL);
  const drafts = () => page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith("production-ready-nl2sql.draft")));
  // 区切りは NL2SQL の `context_id`（NL2SQL の画面で開いたときと同じ）。
  expect((await drafts()).some((key) => key.includes("db-A"))).toBe(true);
  mockApi.setCurrentUser(null);
  await page.goto("/chat");
  await expect(page).toHaveURL(/\/login/);
  expect(await drafts()).toEqual([]);
});

test("チャットの「SELECT SQL を実行で開く」は、Agent の中の画面を SQL を入れて開く", { tag: "@responsive" }, async ({ page, mockApi }) => {
  await mockSql(page);
  mockApi.state.runs.push({
    id: "run-sql", goal: "合成の質問", agent_id: "default", runtime_id: "builtin", status: "completed",
    steps: [{
      id: "s-1", index: 0, status: "completed", kind: "tool", title: "", started_at: MOCK_NOW, completed_at: MOCK_NOW,
      tool_call: { id: "c-1", name: "nl2sql__nl2sql_query", arguments: { question: "合成の質問" } },
      tool_result: { tool_call_id: "c-1", tool_name: "nl2sql__nl2sql_query", success: true, output: { status: "error", generated_sql: SQL, is_safe: true }, error: null, started_at: MOCK_NOW, completed_at: MOCK_NOW, duration_ms: 1, policy_decision: "allow", approval_required: false, guardrail_warnings: [], audit_metadata: {} },
    }],
    events: [], approvals: [], artifacts: [{ id: "answer", name: "回答", kind: "answer", content: { text: "合成の回答" }, created_at: MOCK_NOW }],
    pending_tool_calls: [], metadata: {}, created_by_user_uuid: "local", thread_id: "thread-sql", created_at: MOCK_NOW, updated_at: MOCK_NOW,
  });
  await page.goto("/chat");
  await page.getByTestId("chat-history-toggle").click();
  await page.getByTestId("chat-history").getByRole("button", { name: /^合成の質問/ }).click();
  const origin = new URL(page.url()).origin;
  await page.getByTestId("chat-open-direct-sql").click();
  await expect(page).toHaveURL(`${origin}/direct-sql`);
  await expect(page.locator("#direct-sql-input")).toHaveValue(SQL);
  await page.getByRole("button", { name: "SQL 実行" }).click();
  await expect(main(page).getByText("合成の品目 A").first()).toBeVisible();
});

test("使える業務プロファイルが無ければ、どの製品のどの画面で作るかを文で案内する", async ({ page }) => {
  await mockSql(page, { profiles: false });
  await page.goto("/query");
  await expect(main(page).getByText(/Production Ready NL2SQL の「業務プロファイル」で作成してください。/)).toBeVisible();
  await expect(main(page).getByRole("button", { name: "業務プロファイルを作成" })).toHaveCount(0);
  await expect(main(page).getByRole("link")).toHaveCount(0);
});

test("NL2SQL が止まっていても、Agent のその画面だけに失敗と再試行を出す", async ({ page }) => {
  await page.route("**/nl2sql/api/**", (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<html></html>" }));
  await page.goto("/query");
  await expect(main(page).getByRole("button", { name: "再試行" }).first()).toBeVisible({ timeout: 20_000 });
  await openFromNav(page, "質問テンプレート");
});

test("NL2SQL の DB だけが使えなくても、Agent のほかの画面を DB の案内で塞がない", async ({ page }) => {
  await page.route("**/nl2sql/api/**", (route) =>
    new URL(route.request().url()).pathname.endsWith("/ready/database")
      ? route.fulfill({ json: { data: { status: "setup_required", check: "migration", detail: null }, error_messages: [], warning_messages: [] } })
      : route.fulfill({ status: 503, json: { data: null, error_messages: ["NL2SQL の準備ができていません。"], warning_messages: [] } })
  );
  await page.goto("/query");
  await expect(main(page).getByRole("button", { name: "再試行" }).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1, name: "SQL 生成" })).toBeVisible();
  await openFromNav(page, "質問テンプレート");
});

test("接続先を一度読めなくても、タブに戻ったときに書きかけの SQL を消さない", async ({ page }) => {
  await mockSql(page);
  let failing = true;
  let reads = 0;
  await page.route("**/nl2sql/api/ready/database", (route) => {
    reads += 1;
    return failing ? route.fulfill({ status: 502, contentType: "text/html", body: "<html></html>" }) : route.fallback();
  });
  await page.goto("/direct-sql");
  await page.locator("#direct-sql-input").fill(SQL, { timeout: 20_000 });
  failing = false;
  const before = reads;
  // 別のタブから戻る（TanStack Query の取り直しのきっかけ）。
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await openFromNav(page, "質問テンプレート");
  await openFromNav(page, "SELECT SQL を実行");
  await expect(page.locator("#direct-sql-input")).toHaveValue(SQL);
  expect(reads).toBe(before);
});

test("NL2SQL の画面の権限が無い利用者には、項目を出さず、URL でも開かせない", async ({ page, mockApi }) => {
  const api = await mockSql(page);
  mockApi.state.auth.currentUser = dbUser({ permissions: ["menu.chat", "menu.direct_sql"] });
  await page.goto("/direct-sql");
  await expect(page.getByRole("heading", { level: 1, name: "SELECT SQL を実行" })).toBeVisible();
  api.calls.length = 0;
  for (const path of ["/query", "/sql-to-question"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/forbidden$/);
  }
  expect(api.calls).toEqual([]);
});
