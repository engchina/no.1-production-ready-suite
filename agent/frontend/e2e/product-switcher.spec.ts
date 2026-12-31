import { expect, test } from "./fixtures/mock-api";
import { dbUser } from "./fixtures/auth";
import { openSidebarNav } from "./fixtures/nav";

// 製品の切り替え（#7351。D-7348）。ローカルの配信では製品ごとの port、配備では /agent/ などへ移る。
for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`製品名のボタンから 3 製品へ移れる ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/settings/appearance");
    const sidebar = await openSidebarNav(page);

    const trigger = sidebar.getByTestId("sidebar-product");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const items = page.getByRole("menuitem");
    await expect(items).toHaveText(["Production Ready Agent", "Production Ready RAG", "Production Ready NL2SQL"]);
    await expect(page.getByRole("menuitem", { name: "Production Ready Agent" })).toHaveAttribute("aria-current", "true");
    await expect(items.first()).toBeFocused();
    // 今の製品はリンクにしない（閉じるだけ）。
    const others = page.locator('a[role="menuitem"]');
    expect(await others.evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).port))).toEqual(["3000", "3001"]);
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

test("Agent の「AI 活用」に、権限のある RAG と NL2SQL の画面も出し、Agent の中で開く（#7351・#7518・#7519）", async ({ page, mockApi }) => {
  await page.goto("/settings/appearance");
  const sidebar = await openSidebarNav(page);
  const links = sidebar.getByRole("navigation").getByRole("list").first().getByRole("link");
  await expect(links).toHaveText([
    "チャット", "RAG 検索", "Wiki 検索", "Graph 検索", "個人用の資料", "SQL 生成", "SELECT SQL を実行", "SQL から質問を生成", "質問テンプレート", "実行履歴",
  ]);
  const target = async (name: string) => {
    const url = new URL(await sidebar.getByRole("link", { name, exact: true }).evaluate((link) => (link as HTMLAnchorElement).href));
    return `${url.port}${url.pathname}`;
  };
  expect(await target("Wiki 検索")).toBe(`${new URL(page.url()).port}/wiki-search`);
  expect(await target("SELECT SQL を実行")).toBe(`${new URL(page.url()).port}/direct-sql`);
  // ほかの製品へのリンクを残さない（製品が変わるのは製品名のメニューだけ。D-7516）。
  expect(await sidebar.locator("a[href]").evaluateAll((all) => all.filter((link) => (link as HTMLAnchorElement).origin !== location.origin).length)).toBe(0);

  mockApi.state.auth.currentUser = dbUser({ permissions: ["menu.chat", "menu.search"] });
  await page.goto("/chat");
  await expect((await openSidebarNav(page)).getByRole("link")).toHaveText(["チャット", "RAG 検索", "質問テンプレート"]);
});
