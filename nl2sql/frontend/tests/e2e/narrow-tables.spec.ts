import { expect, test } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { findNarrowTableViolations, measureHorizontalOverflow } from "../../../../platform/packages/ui/e2e/layout-checks";

// #6297: 一覧の表は 375px で横にスクロールせず、主な列・状態・行の操作を列で出し、ほかの列は主な列の下の補足に畳む。
// desktop は今までと同じ列。データは合成。

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data, error_messages: [], warning_messages: [] }),
});

test.beforeEach(async ({ page }) => {
  // 一覧のほかの API は使わないので 404 にする（各画面は一覧以外の領域を読み込みの失敗として出す）。
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ data: null, error_messages: ["e2e unmocked"], warning_messages: [] }) })
  );
  await mockDatabaseGateReady(page);
  const items = [1, 2].map((n) => ({
    id: `p-${n}`, name: `SYNTHETIC_PROFILE_${n}`, category: `合成のカテゴリ ${n}`, description: "", archived: false,
    allowed_table_count: 3 * n, allowed_view_count: n, glossary_count: 0, few_shot_count: 0, version: 1, etag: `e${n}`,
    updated_at: "2026-07-11T00:00:00Z",
  }));
  await page.route("**/api/nl2sql/profiles/search**", (route) => route.fulfill(json({ items, next_cursor: null, total: items.length, change_token: 1 })));
  const keys = [1, 2].map((n) => ({
    id: `key-${n}`, name: `合成のキー ${n}`, token_prefix: `prak_example_${n}`, products: ["nl2sql", "rag"], owner_user_uuid: "u-1",
    owner_display_name: `利用者 ${n}`, created_at: "2026-10-14T00:00:00Z", expires_at: null, last_used_at: null, expired: false,
  }));
  await page.route("**/api/security/api-keys**", (route) => route.fulfill(json({ keys })));
});

test("一覧の表は 375px で主な列と行の操作を横スクロールなしで出し、ほかは補足に畳む", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const narrow = testInfo.project.name === "mobile-375";
  for (const path of ["/profiles", "/settings/security/api-keys"]) {
    await page.goto(path);
    const table = page.locator('[data-narrow-layout="collapse"]').first();
    await expect(table, `${path} の列を畳む表`).toBeVisible();
    expect(await findNarrowTableViolations(page), `${path} の表のあふれ・行の操作`).toEqual([]);
    expect(await measureHorizontalOverflow(page), `${path} の横あふれ`).toBeLessThanOrEqual(1);
    const summary = table.locator("[data-table-narrow-summary]").first();
    if (narrow) await expect(summary, `${path} の補足`).toBeVisible();
    else await expect(summary, `${path} の補足`).toBeHidden();
  }
  // API キー: 行の操作は画面の中にあり、利用者・使える製品は名前の下の補足に出る。
  await expect(page.getByTestId("api-key-row-actions-key-1-trigger")).toBeInViewport();
  if (narrow) await expect(page.locator("[data-table-narrow-summary]").first()).toContainText("利用者 1");
  else await expect(page.getByRole("columnheader", { name: "利用者" })).toBeVisible();
});
