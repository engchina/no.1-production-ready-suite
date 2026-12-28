import { expect, test, type Page } from "./fixtures/test";
import { LOCAL_AUTH_ME, openSidebarNav } from "./_helpers";

// 製品の切り替え（#7351。D-7348）。ローカルの配信では製品ごとの port、配備では /agent/ などへ移る。
async function mockApi(page: Page) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({ json: url.pathname === "/api/auth/me" ? LOCAL_AUTH_ME : { data: null, error_messages: [], warning_messages: [] } });
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`製品名のボタンから 3 製品へ移れる ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockApi(page);
    await page.goto("/settings/appearance");
    const sidebar = await openSidebarNav(page);

    const trigger = sidebar.getByTestId("sidebar-product");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const items = page.getByRole("menuitem");
    await expect(items).toHaveText(["Production Ready Agent", "Production Ready RAG", "Production Ready NL2SQL"]);
    await expect(page.getByRole("menuitem", { name: "Production Ready RAG" })).toHaveAttribute("aria-current", "true");
    await expect(items.first()).toBeFocused();
    // 今の製品はリンクにしない（閉じるだけ）。
    const others = page.locator('a[role="menuitem"]');
    expect(await others.evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).port))).toEqual(["3002", "3001"]);
    // ドロワーは滑り込むので、止まった位置で確かめる。
    await expect(async () => {
      const menu = await page.getByRole("menu").boundingBox();
      expect(menu!.x).toBeGreaterThanOrEqual(0);
      expect(menu!.x + menu!.width).toBeLessThanOrEqual(viewport.width);
    }).toPass();
    // 製品名を省略記号で切らない。
    expect(await items.evaluateAll((links) => links.filter((link) => [link, ...link.querySelectorAll("*")].some((node) => node.scrollWidth > node.clientWidth && node.clientWidth > 0)).length)).toBe(0);

    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}
