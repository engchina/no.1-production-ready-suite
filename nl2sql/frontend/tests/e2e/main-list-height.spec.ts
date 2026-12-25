import { expect, test, type Page } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { measureMainList } from "../../../../platform/packages/ui/e2e/layout-checks";

// #7055: 主な一覧の表は、広い画面では画面の下端まで伸びてから中でスクロールする。行が少ない表は中身の高さ、
// 狭い画面は 5 行のまま。データは合成。

const json = (data: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ data, error_messages: status === 200 ? [] : ["e2e unmocked"], warning_messages: [] }),
});

async function seed(page: Page, count: number) {
  await page.route("**/api/**", (route) => route.fulfill(json(null, 404)));
  await mockDatabaseGateReady(page);
  const numbers = Array.from({ length: count }, (_, index) => String(index + 1).padStart(2, "0"));
  const profiles = numbers.map((n) => ({
    id: `p-${n}`, name: `SYNTHETIC_PROFILE_${n}`, category: "合成のカテゴリ", description: "", archived: false,
    allowed_table_count: 3, allowed_view_count: 1, glossary_count: 0, few_shot_count: 0, version: 1, etag: `e${n}`,
    updated_at: "2026-07-11T00:00:00Z",
  }));
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    route.fulfill(json({ items: profiles, next_cursor: null, total: count, change_token: 1 }))
  );
  await page.route("**/api/nl2sql/select-ai/db-profiles**", (route) =>
    route.fulfill(json({ runtime: "deterministic", profiles: [], warnings: [] }))
  );
  const keys = numbers.map((n) => ({
    id: `key-${n}`, name: `合成のキー ${n}`, token_prefix: `prak_example_${n}`, products: ["nl2sql"], owner_user_uuid: "u-1",
    owner_display_name: "利用者 A", created_at: "2026-10-14T00:00:00Z", expires_at: null, last_used_at: null, expired: false,
  }));
  await page.route("**/api/security/api-keys**", (route) => route.fulfill(json({ keys })));
  const history = numbers.map((n) => ({
    id: `history-${n}`, question: `合成の質問 ${n}`, engine: "enterprise_ai_direct", generated_sql: "SELECT 1 FROM DUAL",
    executable_sql: "SELECT 1 FROM DUAL", created_at: new Date().toISOString(), elapsed_ms: 250, profile_id: "p-01",
    profile_name: "SYNTHETIC_PROFILE_01", safety_is_safe: true, result_row_count: 1, executed_by_me: true, owned_by_me: true,
    executor_display_name: "利用者 A", kind: "chat",
  }));
  await page.route("**/api/nl2sql/history?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get("offset") ?? 0);
    const limit = Number(query.get("limit") ?? 100);
    return route.fulfill(
      json({ items: history.slice(offset, offset + limit), total: count, limit, offset, has_next: offset + limit < count, unfiltered_total: count, others_visible: false, hidden_evaluation_total: 0 })
    );
  });
}

/** 広い画面は下端まで伸びて中でスクロールし、狭い画面は 5 行のまま。どちらもページ送りが表の下にある。 */
async function expectLongList(page: Page, narrow: boolean) {
  await expect.poll(async () => (await measureMainList(page))?.contentHeight ?? 0).toBeGreaterThan(400);
  const list = (await measureMainList(page))!;
  expect(list.contentHeight, "表の中でスクロールする").toBeGreaterThan(list.height);
  if (narrow) {
    expect(Math.abs(list.height - list.fiveRowsHeight), "狭い画面は 5 行").toBeLessThanOrEqual(2);
    return;
  }
  // 表の下に残すのは、ページ送り（4.5rem）と本文の下の余白（1.5rem）の分だけ（ルートは 14px）。
  expect(list.belowTable, "表の下の余白").toBeLessThanOrEqual(6 * 14 + 2);
  expect(list.belowTable, "表の下端が画面の中にある").toBeGreaterThanOrEqual(0);
  if (list.belowPager !== null) expect(list.belowPager, "ページ送りが画面の中にある").toBeGreaterThanOrEqual(0);
}

/** 行が少ない表は中身の高さのまま（空の枠を下端まで伸ばさない）。 */
async function expectShortList(page: Page) {
  await expect.poll(async () => (await measureMainList(page)) !== null).toBe(true);
  const list = (await measureMainList(page))!;
  expect(list.contentHeight, "中でスクロールしない").toBeLessThanOrEqual(list.height);
  expect(list.belowTable, "下に余白が残る").toBeGreaterThan(200);
}

for (const path of ["/history", "/profiles", "/settings/security/api-keys"]) {
  test(`${path} の一覧は広い画面で下端まで伸び、狭い画面は 5 行で止まる`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    const narrow = testInfo.project.name === "mobile-375";
    if (!narrow) await page.setViewportSize({ width: 1440, height: 1100 });
    await seed(page, 30);
    await page.goto(path);
    await page.locator('[data-page-body] tr[data-row-kind="data"]').first().waitFor();
    await page.screenshot({ path: testInfo.outputPath("long.png") });
    await expectLongList(page, narrow);
  });

  test(`${path} の一覧は行が少ないとき中身の高さのまま`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
    await page.setViewportSize({ width: 1440, height: 1100 });
    await seed(page, 3);
    await page.goto(path);
    await page.locator('[data-page-body] tr[data-row-kind="data"]').first().waitFor();
    await page.screenshot({ path: testInfo.outputPath("short.png") });
    await expectShortList(page);
  });
}
