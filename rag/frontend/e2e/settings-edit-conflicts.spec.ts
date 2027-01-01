import { SETTINGS_CONFLICT_CASES, exerciseSettingsConflict } from "../../../platform/packages/system-settings/e2e/settings-edit-conflicts";
import { expectNoPageOverflow, mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { expect, test } from "./fixtures/test";

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
  await mockDatabaseReady(page);
});

// 画面は 3 製品で共通。開いている間にほかの人が保存した内容を、黙って上書きしない（D-7584・#7588）。
for (const target of SETTINGS_CONFLICT_CASES) {
  test(`${target.name}: ほかの人が先に保存していたら知らせ、読み直して保存できる`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await exerciseSettingsConflict(page, expect, target, async () => {
      await expectNoPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath("edit-conflict.png") });
    });
  });
}
