import { composerLines } from "../../../../platform/packages/ui/e2e/composer-auto-grow-scenario";

import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

const profile = {
  id: "synthetic",
  name: "プロファイル A",
  description: "",
  archived: false,
  allowed_tables: ["APP.SYNTHETIC"],
  allowed_views: [],
  allowed_table_count: 1,
  allowed_view_count: 0,
  version: 1,
};

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    route.fulfill({ json: { data: { items: [profile], total: 1, next_cursor: null } } }),
  );
  await page.route("**/api/nl2sql/profiles/*/usage-context", (route) => route.fulfill({ json: { data: profile } }));
});

test("SQL 生成の質問の欄は、最小と上限の高さを変えずに伸び縮みする (#7299)", { tag: "@responsive" }, async ({ page }) => {
  await page.goto("/query");
  const question = page.locator("#nl2sql-question-input");
  await expect(question).toBeEnabled();
  const state = () =>
    question.evaluate((element) => ({
      height: Math.round(element.getBoundingClientRect().height),
      scrolls: getComputedStyle(element).overflowY === "auto",
    }));
  // 5 行は最小の 144px に入る。8 行は 14px の余白 + 22.75px × 8、10 行からは上限の約 233px でスクロールする。
  for (const [lines, height, scrolls] of [
    [0, 144, false],
    [5, 144, false],
    [8, 196, false],
    [10, 233, true],
    [30, 233, true],
    [0, 144, false],
  ] as const) {
    await question.fill(composerLines(lines));
    await expect.poll(state).toEqual({ height, scrolls });
  }
});
