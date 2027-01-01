import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures/mock-api";
import { openSidebarNav } from "./fixtures/nav";

// 低い画面で、サイドナビが現在地と開いたセクションを自動で見せる（#7590。platform の共通の Sidebar）。

const navScrollTop = (sidebar: Locator) => sidebar.locator("nav").evaluate((nav) => nav.scrollTop);

/** ナビの見える範囲に、上端から下端まで入っているか。 */
const fullyVisible = (target: Locator) =>
  target.evaluate((element) => {
    const nav = element.closest("nav")!.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return rect.top >= nav.top - 1 && rect.bottom <= nav.bottom + 1;
  });

/** セクションの開閉の動き（200ms）が終わるまで待つ。 */
const settle = (sidebar: Locator) =>
  sidebar.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined))));

async function open(page: Page, path: string, height = 720) {
  await page.setViewportSize({ width: 1440, height });
  await page.goto(path);
  const sidebar = await openSidebarNav(page);
  await expect(sidebar.locator('[aria-current="page"]')).toBeVisible();
  await settle(sidebar);
  return sidebar;
}

/** `/` からの振り分けは DB の確認の後なので、その応答を止め、現在地がまだ無い間に一番下のセクションを開く。 */
async function openSectionBeforeRedirect(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/ready/database", async (route) => {
    await held;
    await route.fallback();
  });
  await page.setViewportSize({ width: 1440, height: 480 });
  await page.goto("/");
  const sidebar = page.getByRole("complementary", { name: "サイドナビゲーション" });
  await sidebar.getByRole("button", { name: "システム設定 を展開" }).click();
  await settle(sidebar);
  return { sidebar, release };
}

test.describe("サイドナビの自動スクロール (#7590)", { tag: "@responsive" }, () => {
  test("下の方の画面を直接開くと、現在地まで動く。本文の位置とフォーカスは変えない", async ({ page }) => {
    const sidebar = await open(page, "/settings/appearance");
    await expect.poll(() => fullyVisible(sidebar.locator('[aria-current="page"]'))).toBe(true);
    expect(await navScrollTop(sidebar)).toBeGreaterThan(0);
    expect(await page.locator("#pr-main").evaluate((main) => main.scrollTop)).toBe(0);
    expect(await sidebar.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  });

  test("動きを減らす設定でも、現在地まで動く", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const sidebar = await open(page, "/settings/appearance");
    await expect.poll(() => fullyVisible(sidebar.locator('[aria-current="page"]'))).toBe(true);
  });

  test("見えている項目へ移ったときと、利用者がスクロールした後は動かない", async ({ page }) => {
    const sidebar = await open(page, "/settings/appearance");
    await expect.poll(() => navScrollTop(sidebar)).toBeGreaterThan(0);
    const before = await navScrollTop(sidebar);
    const database = sidebar.locator('a[href="/settings/database"]');
    await database.click();
    await expect(database).toHaveAttribute("aria-current", "page");
    expect(await navScrollTop(sidebar)).toBe(before);

    await sidebar.locator("nav").hover();
    await page.mouse.wheel(0, -2000);
    await expect.poll(() => navScrollTop(sidebar)).toBe(0);
    // 画面の大きさを変えても戻さない。
    await page.setViewportSize({ width: 1400, height: 720 });
    await page.waitForTimeout(300);
    expect(await navScrollTop(sidebar)).toBe(0);
  });

  test("セクションを開くと、中の項目が全部見える。入りきらないときは見出しが上端に来る", async ({ page }) => {
    const sidebar = await open(page, "/chat");
    const toggle = sidebar.getByRole("button", { name: "システム設定 を展開" });
    await toggle.click();
    await settle(sidebar);
    const region = sidebar.locator("#" + (await sidebar.getByRole("button", { name: "システム設定 を折りたたむ" }).getAttribute("aria-controls")));
    await expect.poll(() => fullyVisible(region)).toBe(true);
    await expect(sidebar.getByRole("button", { name: "システム設定 を折りたたむ" })).toBeFocused();

    await sidebar.getByRole("button", { name: "システム設定 を折りたたむ" }).click();
    await settle(sidebar);
    await page.setViewportSize({ width: 1440, height: 380 });
    const tall = sidebar.getByRole("button", { name: "運用設定 を展開" });
    await tall.scrollIntoViewIfNeeded();
    await tall.click();
    await settle(sidebar);
    await expect
      .poll(() =>
        sidebar.getByRole("button", { name: "運用設定 を折りたたむ" }).evaluate((heading) =>
          Math.round(Math.abs(heading.getBoundingClientRect().top - heading.closest("nav")!.getBoundingClientRect().top))
        )
      )
      .toBeLessThanOrEqual(1);
  });

  test("最初の画面へ振り分ける前に開いたセクションは、現在地が決まっても見せたままにする (#7636)", async ({ page }) => {
    const { sidebar, release } = await openSectionBeforeRedirect(page);
    const last = sidebar.locator('a[href="/settings/appearance"]');
    await expect.poll(() => fullyVisible(last)).toBe(true);
    await expect(sidebar.locator('[aria-current="page"]')).toHaveCount(0);
    // 中の項目へ Tab で進んでも、見せたままにする。
    await page.keyboard.press("Tab");

    release();
    const current = sidebar.locator('[aria-current="page"]');
    await expect(current).toHaveAttribute("href", "/chat");
    await settle(sidebar);
    await page.waitForTimeout(300);
    expect(await fullyVisible(last)).toBe(true);

    // その後に別の画面へ移ったときは、今までどおり現在地を見せる。
    await last.click();
    await expect(current).toHaveAttribute("href", "/settings/appearance");
    await page.goBack();
    await expect(current).toHaveAttribute("href", "/chat");
    await expect.poll(() => fullyVisible(current)).toBe(true);
  });

  for (const [name, scrollToTop] of [
    ["ホイール", async (page: Page, sidebar: Locator) => {
      await sidebar.locator("nav").hover();
      await page.mouse.wheel(0, -2000);
    }],
    ["Home キー", (page: Page) => page.keyboard.press("Home")],
  ] as const) {
    test(`最初の画面へ振り分ける前に開いても、${name}で戻した後は、開いたセクションへ引き戻さない (#7636)`, async ({ page }) => {
      const { sidebar, release } = await openSectionBeforeRedirect(page);
      await expect.poll(() => navScrollTop(sidebar)).toBeGreaterThan(0);
      await scrollToTop(page, sidebar);
      await expect.poll(() => navScrollTop(sidebar)).toBe(0);
      release();
      await expect(sidebar.locator('[aria-current="page"]')).toHaveAttribute("href", "/chat");
      await settle(sidebar);
      await page.waitForTimeout(300);
      expect(await navScrollTop(sidebar)).toBe(0);
    });
  }

  test("現在地の無い画面でセクションを開いた後に、自分で移った画面の現在地は見せる (#7636)", async ({ page }) => {
    // アカウントの画面はナビに項目が無い。
    await page.setViewportSize({ width: 1440, height: 480 });
    await page.goto("/account");
    const sidebar = page.getByRole("complementary", { name: "サイドナビゲーション" });
    await sidebar.getByRole("button", { name: "システム設定 を展開" }).click();
    await settle(sidebar);
    await expect.poll(() => navScrollTop(sidebar)).toBeGreaterThan(0);
    const chat = sidebar.locator('a[href="/chat"]');
    await chat.click();
    await expect(chat).toHaveAttribute("aria-current", "page");
    await settle(sidebar);
    await page.waitForTimeout(300);
    expect(await fullyVisible(chat)).toBe(true);
  });

  test("閉じたセクションの中に現在地があるときは、開かずに見出しを見せる", async ({ page }) => {
    const first = await open(page, "/settings/appearance");
    await first.getByRole("button", { name: "システム設定 を折りたたむ" }).click();
    await settle(first);
    await page.setViewportSize({ width: 1440, height: 480 });
    await page.reload();
    const sidebar = await openSidebarNav(page);
    const heading = sidebar.getByRole("button", { name: /^システム設定 を展開/ });
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => fullyVisible(heading)).toBe(true);
    expect(await navScrollTop(sidebar)).toBeGreaterThan(0);
  });

  test("アイコンだけに折りたたんでも、広げても、現在地が見える", async ({ page }) => {
    const sidebar = await open(page, "/settings/appearance", 600);
    const current = sidebar.locator('[aria-current="page"]');
    await sidebar.getByRole("button", { name: "サイドバーを折りたたむ" }).click();
    await settle(sidebar);
    await expect.poll(() => fullyVisible(current)).toBe(true);
    await sidebar.getByRole("button", { name: "サイドバーを展開" }).click();
    await settle(sidebar);
    await expect.poll(() => fullyVisible(current)).toBe(true);
  });

  test("多くのセクションを開いたまま折りたたんでも、途中の現在地が見える", async ({ page }) => {
    // 折りたたむと、閉じていた上のセクションも広がる。ブラウザの自動の位置合わせ（scroll anchoring）が効くと、
    // 現在地が上に隠れる開始位置（直す前は 440・480・520 で再現した）。
    const sidebar = await open(page, "/feedback");
    for (const title of ["ユーザーとロール", "運用設定", "システム設定"]) {
      await sidebar.getByRole("button", { name: `${title} を展開` }).click();
      await settle(sidebar);
    }
    for (const start of [440, 480, 520]) {
      await sidebar.locator("nav").evaluate((nav, top) => nav.scrollTo({ top }), start);
      await sidebar.getByRole("button", { name: "サイドバーを折りたたむ" }).click();
      await settle(sidebar);
      expect(await fullyVisible(sidebar.locator('[aria-current="page"]')), `${start} から折りたたむ`).toBe(true);
      await sidebar.getByRole("button", { name: "サイドバーを展開" }).click();
      await settle(sidebar);
    }
  });

  test("スマートフォンの幅では、ドロワーを開くたびに現在地が見える", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/settings/appearance");
    const sidebar = await openSidebarNav(page);
    await settle(sidebar);
    const current = sidebar.locator('[aria-current="page"]');
    await expect.poll(() => fullyVisible(current)).toBe(true);
    await sidebar.locator("nav").evaluate((nav) => nav.scrollTo({ top: 0 }));
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("nav-drawer")).toHaveAttribute("data-state", "closed");
    await openSidebarNav(page);
    await expect.poll(() => fullyVisible(current)).toBe(true);
  });
});
