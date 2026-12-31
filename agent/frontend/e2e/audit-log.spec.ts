import { mockAuditLogs } from "../../../platform/packages/ui/e2e/audit-log-scenario";

import { dbUser } from "./fixtures/auth";
import { expect, MOCK_NOW, test } from "./fixtures/mock-api";

test("監査ログを種類と条件で絞り、CSV に出力する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const received = await mockAuditLogs(page);
  const toolbar = page.getByTestId("audit-log-toolbar");
  const table = page.getByTestId("audit-log-table");
  // 375px は絞り込みをシートに入れる。
  const withFilters = async (action: () => Promise<void>) => {
    const open = toolbar.getByRole("button", { name: /^絞り込み/ });
    const sheet = await open.isVisible();
    if (sheet) await open.click();
    await action();
    if (sheet) await page.getByTestId("audit-log-toolbar-filters-sheet").getByRole("button", { name: /を表示$/ }).click();
  };

  await page.goto("/settings/audit-logs");
  await expect(page.getByRole("heading", { name: "監査ログ", level: 1 })).toBeVisible();
  await expect(table.getByRole("row").nth(1)).toContainText("ログイン");
  await expect.poll(() => received.pageViews).toContain("menu.audit_logs");
  expect(received.lists[0].get("category")).toBe("access");
  expect(received.lists[0].get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await page.screenshot({ path: testInfo.outputPath("audit-log-access.png") });

  await page.getByTestId("audit-log-pagination").getByRole("button", { name: /次/ }).click();
  await expect.poll(() => received.lists.at(-1)?.get("offset")).toBe("100");

  await page.getByRole("tab", { name: "操作" }).click();
  await expect(table.getByRole("row").nth(1)).toContainText("ユーザーを更新");
  expect(received.lists.at(-1)?.get("offset")).toBe("0");

  await withFilters(async () => {
    await page.locator("#audit-log-result").click();
    await page.getByRole("option", { name: "失敗" }).click();
    await page.locator("#audit-log-period").click();
    await page.getByRole("option", { name: "期間を指定" }).click();
    await page.getByLabel("開始日").fill("2026-12-01");
    await page.getByLabel("終了日").fill("2026-12-02");
  });
  await expect
    .poll(() => {
      const last = received.lists.at(-1);
      return [last?.get("result"), last?.get("date_from"), last?.get("date_to")];
    })
    .toEqual(["failure", "2026-12-01", "2026-12-02"]);
  await expect(table.getByText("成功", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("audit-log-operation.png") });

  const download = page.waitForEvent("download");
  await toolbar.getByRole("button", { name: "CSV をダウンロード" }).click();
  expect((await download).suggestedFilename()).toMatch(/^audit-log-operation-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(received.exports[0].get("result")).toBe("failure");
  expect(received.exports[0].has("limit")).toBe(false);

  await withFilters(async () => {
    await page.getByLabel("開始日").fill("2026-12-03");
  });
  await expect(page.getByText("開始日が終了日より後です")).toBeVisible();
  await toolbar.getByRole("button", { name: "条件をクリア" }).click();
  await expect(table.getByText("成功", { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("「AI の実行」のツールの実行から、実行履歴の詳細へ移る", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const received = await mockAuditLogs(page);
  const runId = "run-synthetic-0";
  mockApi.state.runs.push({
    id: runId, goal: "合成の質問", agent_id: "default", runtime_id: "builtin", status: "completed",
    steps: [], events: [], approvals: [], artifacts: [], pending_tool_calls: [], metadata: {},
    created_at: MOCK_NOW, updated_at: MOCK_NOW,
  });
  await page.goto("/settings/audit-logs");
  await page.getByRole("tab", { name: "AI の実行" }).click();
  const row = page.getByTestId("audit-log-table").getByRole("row").nth(1);
  await expect(row).toContainText("ナレッジベースの検索");
  expect(received.lists.at(-1)?.get("category")).toBe("ai");
  await page.screenshot({ path: testInfo.outputPath("audit-log-ai.png") });

  await row.getByRole("link", { name: new RegExp(runId) }).click();
  await expect(page).toHaveURL(new RegExp(`/runs\\?id=${runId}$`));
  await expect(page.getByTestId("run-summary")).toContainText("合成の質問");
});

test("「実行履歴」の権限が無い監査の担当には、実行の ID をリンクにしない", async ({ page, mockApi }) => {
  await mockAuditLogs(page);
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.audit_logs", "agent.audit.view"] }));
  await page.goto("/settings/audit-logs");
  await page.getByRole("tab", { name: "AI の実行" }).click();
  const row = page.getByTestId("audit-log-table").getByRole("row").nth(1);
  await expect(row).toContainText("run-synthetic-0");
  await expect(row.getByRole("link")).toHaveCount(0);
});
