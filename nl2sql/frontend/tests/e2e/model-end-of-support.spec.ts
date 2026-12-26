import { mockModelEndOfSupport } from "../../../../platform/packages/ui/e2e/model-end-of-support-scenario";

import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
});

test("モデルを使っている業務プロファイルは、手動で変更する所として一覧に出る (#7235)", { tag: "@responsive" }, async ({ page }) => {
  await mockModelEndOfSupport(page, {
    usages: [
      {
        kind: "nl2sql_profile",
        kind_label: "業務プロファイル",
        id: "p1",
        name: "PROFILE_A",
        model_id: "model-b",
        registered: true,
        blocked_reason: "業務プロファイルの画面で「LLM Model」を変更してください。",
        switch_note: "",
      },
    ],
  });
  await page.goto("/settings/model");
  await expect(page.getByText("期限切れ", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "モデル B を使っている所" }).click();
  const sheet = page.getByRole("dialog", { name: "モデル B を使っている所" });
  await expect(sheet.getByRole("row", { name: /PROFILE_A/ })).toContainText("手動で変更");
  // まとめて切り替えられる所が無ければ、切り替えの操作を出さない。
  await expect(sheet.getByRole("combobox")).toHaveCount(0);
});
