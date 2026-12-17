import { expect, test, type Page } from "./fixtures/test";
import { LOCAL_AUTH_ME, mockAuthUser, expandSidebarSections, openSidebarNav } from "./_helpers";

async function mockApi(page: Page) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/me") {
      await route.fulfill({ json: LOCAL_AUTH_ME });
      return;
    }
    await route.fulfill({ json: { data: null, error_messages: [], warning_messages: [] } });
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 667 },
]) {
  test(`RAG から管理者が開けるのは認証情報の設定だけ ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockApi(page);
    await page.goto("/settings/appearance");

    const sidebar = await openSidebarNav(page);
    // 既定では「AI 活用」と今のページのセクションだけが開いている（#1563）。すべて開いて項目を確かめる。
    await expandSidebarSections(sidebar);
    await expect(sidebar).toContainText("ナレッジ構築");
    await expect(sidebar).toContainText("取込・検索・回答設定");
    await expect(sidebar.getByRole("link", { name: "RAG 検索" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "検索・回答プロファイル" })).toBeVisible();
    const credential = sidebar.getByRole("link", { name: /Select AI Credential/ });
    await expect(credential).toBeVisible();
    await expect(credential).toHaveAttribute("target", "_blank");
    await expect(credential).toHaveAttribute("rel", "noopener noreferrer");
    await expect(credential).toHaveAttribute("href", new URL("/nl2sql/settings/select-ai-credential", page.url()).href);
    await expect(sidebar.locator('a[href*="/nl2sql/"]')).toHaveCount(1);
    await expect(sidebar.getByRole("link", { name: /SQL コンソール|SQL 生成/ })).toHaveCount(0);
  });
}

test("運用設定を開ける一般利用者には別製品へのリンクを出さない", async ({ page }) => {
  await mockApi(page);
  await mockAuthUser(page, { permissions: ["menu.settings_huggingface", "menu.settings_answer_notice"] });
  await page.goto("/settings/huggingface");
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await expect(sidebar.getByRole("link", { name: "回答の注意書き" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /HuggingFace/ })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /Select AI/ })).toHaveCount(0);
});
