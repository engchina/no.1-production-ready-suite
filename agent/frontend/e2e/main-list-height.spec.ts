import type { Page } from "@playwright/test";

import { dbUser } from "./fixtures/auth";
import { emptyUsageReport, expect, MOCK_NOW, test, type MockApi } from "./fixtures/mock-api";
import { findListsPushingContent, findShortMainLists, measureMainList } from "../../../platform/packages/ui/e2e/layout-checks";

// #7055: 主な一覧の表は、広い画面では画面の下端まで伸びてから中でスクロールする。行が少ない表は中身の高さ、
// 狭い画面は 5 行のまま。データは合成。

const number = (index: number) => String(index + 1).padStart(2, "0");

function seed(mockApi: MockApi, count: number) {
  const connection = mockApi.state.mcpConnections.connections[0];
  mockApi.state.mcpConnections.connections = [];
  for (let index = 0; index < count; index += 1) {
    const n = number(index);
    mockApi.state.automations.push({
      id: `automation-${n}`, agent_id: "default", name: `合成の自動実行 ${n}`, goal: "合成の要約", enabled: true,
      schedule: { frequency: "daily", time: "09:00", weekdays: [0], minute: 0, timezone: "Asia/Tokyo" },
      run_as_user_uuid: "local", created_by_user_uuid: "local", next_run_at: MOCK_NOW, last_run_at: null, last_run_id: null,
      last_trigger: null, last_result: null, last_message: null, created_at: MOCK_NOW, updated_at: MOCK_NOW,
    });
    mockApi.state.runs.push({
      id: `run-${n}`, goal: `合成の実行 ${n}`, agent_id: "default", runtime_id: "builtin", status: "waiting_approval",
      approvals: [{
        id: `approval-${n}`, run_id: `run-${n}`, step_id: `step-${n}`, status: "pending",
        tool_call: { name: "sample__update", arguments: {} }, reason: "合成の理由", created_at: MOCK_NOW, decided_by: null, decided_at: null,
      }],
      steps: [], events: [], artifacts: [], metadata: {}, pending_tool_calls: [], created_at: MOCK_NOW, updated_at: MOCK_NOW,
    });
    mockApi.state.mcpConnections.connections.push({ ...connection, server_id: `sample-${n}`, name: `合成の接続 ${n}` });
  }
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
  // 表の下に残すのは、実測したページ送り 1 行と、カード・本文の下の余白だけ（#7569）。
  expect(list.belowTable, "表の下の余白").toBeLessThanOrEqual(88);
  expect(list.belowTable, "表の下端が画面の中にある").toBeGreaterThanOrEqual(0);
  // 1 ページに収まる一覧は、ページ送りを出さない。
  if (list.belowPager !== null) expect(list.belowPager, "ページ送りが画面の中にある").toBeGreaterThanOrEqual(0);
}

/** 行が少ない表は中身の高さのまま（空の枠を下端まで伸ばさない）。 */
async function expectShortList(page: Page) {
  await expect.poll(async () => (await measureMainList(page)) !== null).toBe(true);
  const list = (await measureMainList(page))!;
  expect(list.contentHeight, "中でスクロールしない").toBeLessThanOrEqual(list.height);
  expect(list.belowTable, "下に余白が残る").toBeGreaterThan(200);
}

const PAGES = [
  { path: "/automations", height: 1100 },
  { path: "/approvals", height: 1100 },
  { path: "/settings/mcp-connections", height: 1100 },
];

for (const { path, height } of PAGES) {
  test(`${path} の一覧は広い画面で下端まで伸び、狭い画面は 5 行で止まる`, { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
    const narrow = testInfo.project.name === "mobile-375";
    if (!narrow) await page.setViewportSize({ width: 1440, height });
    seed(mockApi, 30);
    await page.goto(path);
    await expect(page.locator("[data-page-body] [data-pagination]")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("long.png") });
    await expectLongList(page, narrow);
  });

  test(`${path} の一覧は行が少ないとき中身の高さのまま`, async ({ page, mockApi }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
    await page.setViewportSize({ width: 1440, height });
    seed(mockApi, 3);
    await page.goto(path);
    await page.locator('[data-page-body] tr[data-row-kind="data"]').first().waitFor();
    await page.screenshot({ path: testInfo.outputPath("short.png") });
    await expectShortList(page);
  });
}

test("API キーの管理の一覧は広い画面で下端まで伸びる", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
  const keys = Array.from({ length: 30 }, (_, index) => ({
    id: `key-${number(index)}`, name: `合成のキー ${number(index)}`, token_prefix: "prak_example", products: ["agent"],
    owner_user_uuid: "user-a", owner_display_name: "利用者 A", created_at: "2026-01-01T00:00:00Z", expires_at: null,
    last_used_at: null, expired: false, resource_scopes: {},
  }));
  await page.route("**/api/security/api-keys**", (route) => route.fulfill({ json: { data: { keys } } }));
  await page.setViewportSize({ width: 1440, height: 1100 });
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.security_api_keys"] }));
  await page.goto("/settings/security/api-keys");
  await expect(page.locator("[data-page-body] [data-pagination]")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("long.png") });
  await expectLongList(page, false);
});

test("タブの中の一覧も広い画面で下端まで伸び、伸びないときは共通の検査が見つける（#7524）", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
  await page.setViewportSize({ width: 1440, height: 1200 });
  // 合計が 0 件の期間は、内訳の代わりに空の表示になる。
  const usage = emptyUsageReport(30) as Record<string, unknown> & { totals: Record<string, number> };
  mockApi.state.usageReports["30"] = { ...usage, totals: { ...usage.totals, runs: 1, runs_with_usage: 1, requests: 1, input_tokens: 10, total_tokens: 10 } };
  await page.goto("/usage");
  await page.getByRole("tab", { name: "日ごと" }).click();
  await page.locator('[data-page-body] tr[data-row-kind="data"]').first().waitFor();
  await page.screenshot({ path: testInfo.outputPath("long.png") });
  await expectLongList(page, false);
  expect(await findShortMainLists(page)).toEqual([]);
  // 指定が無いときの表（10 行の高さで止まる）と同じにする。
  await page.locator("[data-page-body] [data-table-height]").evaluate((node) => {
    node.setAttribute("data-table-height", "rows");
    (node as HTMLElement).style.maxHeight = "432px";
  });
  expect(await findShortMainLists(page)).toHaveLength(1);
  // テストの終わりの共通の検査（main-list-height-fixture.ts）に、この書き換えを見せない。
  await page.locator("[data-page-body] [data-table-height]").evaluate((node) => node.setAttribute("data-table-height", "viewport"));
});

test("共通の検査は、伸びない主な一覧だけを見つける", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "途中で狭い画面へ変える");
  await page.setViewportSize({ width: 1440, height: 1100 });
  // 行が少なくても、指定が無いことを見つける。
  seed(mockApi, 3);
  await page.goto("/automations");
  const scroller = page.locator("[data-page-body] [data-table-height]");
  await expect(scroller).toHaveAttribute("data-table-height", "viewport");
  expect(await findShortMainLists(page)).toEqual([]);

  await scroller.evaluate((node) => node.setAttribute("data-table-height", "rows"));
  expect(await findShortMainLists(page)).toHaveLength(1);
  // 表の後ろに操作がある画面は対象外（伸ばすと操作が画面の外に出る）。
  await scroller.evaluate((node) => {
    const button = Object.assign(document.createElement("button"), { textContent: "保存", id: "after-list" });
    node.closest("[data-page-body]")!.append(button);
  });
  expect(await findShortMainLists(page)).toEqual([]);
  await page.evaluate(() => document.getElementById("after-list")!.remove());
  // SideSheet の最後の表も、固定の footer の有無に関わらず見る（#7430・#7462）。
  await scroller.evaluate((node) => {
    const sheet = Object.assign(document.createElement("div"), { id: "sample-sheet", role: "dialog" });
    sheet.dataset.state = "open";
    sheet.style.cssText = "position:fixed;inset:0 0 0 auto;width:800px;display:flex;flex-direction:column";
    sheet.innerHTML = '<div data-side-sheet-body style="flex:1"></div><div id="sample-footer" data-side-sheet-footer>操作</div><div role="menu">行のメニュー</div>';
    const copy = node.cloneNode(true) as HTMLElement;
    copy.setAttribute("data-table-height", "rows");
    sheet.firstElementChild!.append(copy);
    document.body.append(sheet);
    node.setAttribute("data-table-height", "viewport");
  });
  expect(await findShortMainLists(page)).toHaveLength(1);
  await page.evaluate(() => document.getElementById("sample-footer")!.remove());
  expect(await findShortMainLists(page)).toHaveLength(1);
  await page.evaluate(() => document.getElementById("sample-sheet")!.remove());
  await scroller.evaluate((node) => node.setAttribute("data-table-height", "rows"));
  // 狭い画面は 5 行のままなので見ない。
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await findShortMainLists(page)).toEqual([]);
  // 終わりの共通の検査のため、書き換えた印を戻す。
  await scroller.evaluate((node) => node.setAttribute("data-table-height", "viewport"));
});

test("一覧の下に続く 1 行の操作は画面の中に残り、高い内容は共通の検査が見つける（#7541・#7569）", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
  await page.setViewportSize({ width: 1440, height: 1100 });
  seed(mockApi, 30);
  await page.goto("/automations");
  await expect(page.locator("[data-page-body] [data-table-height]")).toHaveAttribute("data-table-height", "viewport");
  await expectLongList(page, false);
  // ページ送りだけなら違反にしない。
  expect(await findListsPushingContent(page)).toEqual([]);
  const before = (await measureMainList(page))!;
  await page.locator("[data-page-body]").evaluate((body) =>
    body.append(Object.assign(document.createElement("button"), { textContent: "保存", id: "after-list" }))
  );
  // 表が縮んで、足した操作の高さを残す。呼び出し側は何も指定しない。
  await expect.poll(async () => (await measureMainList(page))!.height).toBeLessThan(before.height);
  await expect(page.locator("#after-list")).toBeInViewport({ ratio: 1 });
  expect(await findListsPushingContent(page)).toEqual([]);
  await page.evaluate(() => Object.assign(document.getElementById("after-list")!.style, { height: "200px" }));
  expect(await findListsPushingContent(page)).toMatchObject([{ content: "保存" }]);
  // 低い要素がいくつも続くときも、合計の高さで見つける。
  await page.evaluate(() => {
    const row = document.getElementById("after-list")!;
    row.style.height = "40px";
    const text = Object.assign(document.createElement("p"), { textContent: "説明", id: "after-list-2" });
    text.style.height = "40px";
    row.after(text);
  });
  expect(await findListsPushingContent(page)).toMatchObject([{ content: "保存 / 説明" }]);
  await page.evaluate(() => document.querySelectorAll("#after-list, #after-list-2").forEach((node) => node.remove()));
  await expect.poll(async () => (await measureMainList(page))!.height).toBeGreaterThanOrEqual(before.height - 1);
  // 残りの高さが 1px だけ減っても、表は大きいまま残らない（本文がはみ出してスクロールバーが出る）。
  await page.setViewportSize({ width: 1440, height: 1099 });
  await expect.poll(async () => (await measureMainList(page))!.height).toBeLessThanOrEqual(before.height - 1);
});

test("表の上に後から出た内容で押し下げられても、ページ送りは画面の中に残る", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
  await page.setViewportSize({ width: 1440, height: 1100 });
  seed(mockApi, 30);
  await page.goto("/automations");
  await expect(page.locator("[data-page-body] [data-pagination]")).toBeVisible();
  await expectLongList(page, false);
  const before = (await measureMainList(page))!;

  await page.locator("[data-page-body]").evaluate((body) => {
    const notice = Object.assign(document.createElement("div"), { id: "late-notice" });
    notice.style.height = "120px";
    body.prepend(notice);
  });
  await expect.poll(async () => (await measureMainList(page))!.height).toBeLessThan(before.height - 100);
  await expectLongList(page, false);

  // 消えたら元の高さへ戻る。
  await page.evaluate(() => document.getElementById("late-notice")!.remove());
  await expect.poll(async () => (await measureMainList(page))!.height).toBe(before.height);
});
