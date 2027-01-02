import { expect, test } from "./fixtures/test";
import { findHeaderBandGaps } from "../../../platform/packages/ui/e2e/layout-checks";
import { mockAuthUser, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// 無頭ブラウザーの scrollbar 非表示を解除し、通常の scrollbar による幅変更を検出する。
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 1920, 375]) {
    test(`一覧・設定の本文は scrollbar の有無で幅が変わらない (${width}px, ${theme})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name.includes("mobile") ? width !== 375 : width === 375);
      // 画面固有の取得失敗でも AppShell の寸法を維持する。実 backend には接続しない。
      await page.route("**/api/**", (route) => route.fulfill({
        status: 404, json: { data: null, error_messages: ["検証用の取得失敗"], warning_messages: [] },
      }));
      await mockDatabaseReady(page);
      await mockLocalAuth(page);
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(({ key, theme }) => {
        localStorage.setItem(key, JSON.stringify({ state: { theme }, version: 0 }));
      }, { key: "production-ready-suite.ui", theme });
      for (const route of ["/search-answer-profiles", "/knowledge-bases", "/settings/appearance"]) {
        await page.goto(route);
        await expect(page.locator("main h1")).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const main = page.locator("#pr-main");
        const widths = await main.evaluate(async (element) => {
          const original = element.style.overflowY;
          const widths: number[] = [];
          // 画面の縦 scrollbar と、モーダル表示中のスクロール停止を切り替えて測る。
          for (const overflow of ["auto", "scroll", "hidden", "auto"]) {
            element.style.overflowY = overflow;
            await new Promise(requestAnimationFrame);
            widths.push(element.clientWidth);
          }
          element.style.overflowY = original;
          return widths;
        });
        expect(new Set(widths).size, `${route}: ${JSON.stringify(widths)}`).toBe(1);
        await page.screenshot({ path: testInfo.outputPath(`${route.replaceAll("/", "-")}-${width}-${theme}.png`) });
      }
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`表頭の帯は、スクロールバーのための溝の右端まで続く (${theme})`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.includes("mobile"), "端末の模擬ではスクロールバーが幅を取らない。狭い幅は下で確かめる");
    await mockDatabaseReady(page);
    await mockAuthUser(page, { permissions: ["menu.search", "menu.security_api_keys"] });
    await page.route("**/api/security/api-keys**", (route) => route.fulfill({
      json: { data: { keys: [{
        id: "0123456789abcdef", name: "合成のキー", token_prefix: "prak_aaaa", products: ["rag"],
        owner_user_uuid: "11111111-1111-1111-1111-111111111111", owner_display_name: "利用者 A",
        created_at: "2026-10-14T00:00:00Z", expires_at: "2027-01-12T00:00:00Z", last_used_at: null, expired: false,
      }] }, error_messages: [], warning_messages: [] },
    }));
    await page.addInitScript((value) => {
      localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
    }, theme);
    await page.goto("/settings/security/api-keys");
    const scroller = page.locator("[data-data-table]").filter({ has: page.getByRole("table", { name: "API キーの一覧" }) });
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(scroller).toBeVisible();
      await scroller.scrollIntoViewIfNeeded();
      // 溝が幅を取っていること（取らなければ検査は何も見ない）。
      expect(await scroller.evaluate((element: HTMLElement) => element.offsetWidth - element.clientWidth)).toBeGreaterThan(5);
      expect(await findHeaderBandGaps(page), `${width}px`).toEqual([]);
    }
  });
}
