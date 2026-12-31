import { AUDIT_SQL_TEXT, mockAuditLogs } from "../../../../platform/packages/ui/e2e/audit-log-scenario";

import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
});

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

test("管理 SQL の詳細を開き、SQL の全文を確かめる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockAuditLogs(page);
  await page.goto("/settings/audit-logs?tab=operation");
  const open = page.getByRole("button", { name: "管理 SQL を実行の詳細を開く" }).first();
  await open.click();
  const sheet = page.getByRole("dialog", { name: "操作の詳細" });
  await expect(sheet.getByText("1,200 行")).toBeVisible();
  await expect(sheet.getByTestId("audit-log-detail-sql")).toHaveText(AUDIT_SQL_TEXT);
  await page.screenshot({ path: testInfo.outputPath("audit-log-sql-detail.png") });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(open).toBeFocused();

  // AI の実行は NL2SQL から Agent へ移るリンクを作らない（実行の ID だけ）。
  await page.getByRole("tab", { name: "AI の実行" }).click();
  const table = page.getByTestId("audit-log-table");
  // 折り返しの見た目と、読み上げ用の写しの 2 つがある。
  await expect(table.getByText("run-synthetic-0").filter({ visible: true }).first()).toBeVisible();
  await expect(table.getByRole("link")).toHaveCount(0);
});
