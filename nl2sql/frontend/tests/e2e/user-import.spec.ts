import { mockUserImport } from "../../../../platform/packages/ui/e2e/user-import-scenario";

import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
});

test("CSV からユーザーを取り込み、一時パスワードを発行する", async ({ page }) => {
  const received = await mockUserImport(page);
  await page.goto("/settings/security/users?user=import");
  await page.locator('input[type="file"]').setInputFiles({
    name: "users.csv", mimeType: "text/csv", buffer: Buffer.from("合成の CSV"),
  });
  await page.getByRole("radio", { name: "一般利用" }).check();
  await page.getByTestId("user-import-check").click();
  await page.locator("#user-import-confirmation").fill("ADMIN_EXECUTE");
  await page.getByTestId("user-import-apply").click();
  await expect(page.getByTestId("security-users-count")).toContainText("1,500");
  expect(received.applied[0]).toContain("synthetic-digest");

  await page.getByRole("checkbox", { name: "利用者 0003 を選択" }).check();
  await page.getByTestId("password-issue-submit").click();
  await page.getByRole("button", { name: "実行", exact: true }).click();
  await expect(page.getByTestId("password-issue-result")).toContainText("1 人に発行しました");
  expect(received.issued).toEqual([["user-3"]]);
});
