import { expect, type Page, test } from "./_helpers/test";

import { APP_ROUTES } from "../../src/lib/routes";
import {
  findEscapedAbsoluteElements,
  measureHorizontalOverflow,
  measureShellHiddenOverflow,
} from "../../../../platform/packages/ui/e2e/layout-checks";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { readDocumentTitle } from "../../../../platform/packages/ui/e2e/focus-checks";
import { openSidebarNav } from "./_helpers/sidebar-nav";

// NL2SQL は全画面が画面幅いっぱい（#566）。タイトルと本文の左端がそろう。
// 本文の幅が変わるのは main が 1440px + ガターより広いときだけなので、広い画面で計測する。
// ログイン・パスワード変更・権限なし（AppShell 外）と、別ルートへ転送するだけの旧 URL は対象外。
// 同じ全画面で、document の <title> が画面の見出しと製品の名前であることも確かめる（WCAG 2.4.2。#6303）。
const NON_PAGE_ROUTES = new Set<string>([
  APP_ROUTES.login,
  APP_ROUTES.passwordChange,
  APP_ROUTES.forbidden,
  APP_ROUTES.home,
  APP_ROUTES.learning,
  APP_ROUTES.questionLearning,
  APP_ROUTES.legacyNl2sqlModelLearning,
]);
const PAGE_ROUTES = Object.values(APP_ROUTES).filter((route) => !NON_PAGE_ROUTES.has(route));

async function measure(page: Page) {
  return page.evaluate(() => {
    const header = document.querySelector("main header")!;
    const content = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        left: Math.round(rect.left + parseFloat(style.paddingLeft)),
        right: Math.round(rect.right - parseFloat(style.paddingRight)),
        width: Math.round(rect.width),
      };
    };
    // PageBody は常に `[&>*]:min-w-0` を持つ（計測コンテナの目印）。
    const bodies = Array.from(document.querySelectorAll("main *")).filter(
      (element) => !header.contains(element) && element.classList.contains("[&>*]:min-w-0")
    );
    return { header: content(header.firstElementChild!), bodies: bodies.map(content) };
  });
}

async function openPage(page: Page, route: string) {
  await page.goto(route);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
}

/** document の <title> は「画面の見出し - 製品の名前」（WCAG 2.4.2。共有の PageHeader が付ける。#6303）。 */
async function expectDocumentTitle(page: Page, route: string) {
  await expect
    .poll(
      async () => {
        const { title, heading } = await readDocumentTitle(page);
        return heading ? title === `${heading} - Production Ready NL2SQL` : `見出しがありません（${title}）`;
      },
      { message: `${route} の <title>` }
    )
    .toBe(true);
}

test.describe("本文幅", { tag: "@responsive" }, () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/api/**", (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ data: null, error_messages: ["e2e unmocked"], warning_messages: [] }) })
    );
    await mockDatabaseGateReady(page);
  });

  for (const width of [1920, 2560]) {
    test(`${width}px で全画面が全幅になり、タイトルと本文の左端・右端がそろい、横にあふれない`, async ({ page, isMobile }) => {
      test.skip(isMobile, "広い画面の計測");
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height: 1000 });
      for (const route of PAGE_ROUTES) {
        await openPage(page, route);
        const metrics = await measure(page);
        expect(metrics.bodies.length, `${route} に PageBody がある`).toBeGreaterThan(0);
        expect(metrics.header.width, `${route} のヘッダーは全幅`).toBeGreaterThan(1440);
        for (const body of metrics.bodies) {
          expect(body.left, `${route} のタイトルと本文の左端`).toBe(metrics.header.left);
          expect(body.right, `${route} のタイトルと本文の右端`).toBe(metrics.header.right);
          expect(body.width, `${route} は全幅`).toBeGreaterThan(1440);
        }
        // AppShell の外枠に隠れたあふれが無く、スクロール領域から抜け出した absolute の要素（sr-only など）が無い
        // （外枠ごとずれて本文の下端が切れる・本文の末尾に空白ができる。#2064）。
        const shell = await measureShellHiddenOverflow(page);
        expect(Math.max(shell.vertical, shell.horizontal), `${route} 外枠の隠れたあふれ`).toBeLessThanOrEqual(1);
        // 全 route で、ページ全体（documentElement と main）が横にあふれない（#4806）。
        await expect.poll(() => measureHorizontalOverflow(page), { message: `${route} の横あふれ`, timeout: 2000 }).toBeLessThanOrEqual(1);
        expect(await findEscapedAbsoluteElements(page), `${route} スクロール領域から抜け出した absolute の要素`).toEqual([]);
        await expectDocumentTitle(page, route);
      }
    });
  }

  test("常時マウントの画面をサイドナビで行き来しても、<title> は見えている画面の見出しになる", async ({ page }) => {
    // SQL 生成・SELECT SQL 実行は開いた画面を消さずに hidden で隠す（KeepAlivePages）。後から開いた画面が隠れても、
    // その見出しを <title> に残さない（WCAG 2.4.2。#6303）。
    await openPage(page, APP_ROUTES.query);
    await expectDocumentTitle(page, APP_ROUTES.query);
    for (const [name, route] of [
      ["SELECT SQL を実行", APP_ROUTES.directSql],
      [/SQL 生成/, APP_ROUTES.query],
      ["SELECT SQL を実行", APP_ROUTES.directSql],
    ] as const) {
      await (await openSidebarNav(page)).getByRole("link", { name }).first().click();
      await expect(page).toHaveURL(new RegExp(`${route}$`));
      await expectDocumentTitle(page, route);
    }
  });

  test("375px でも全画面のタイトルと本文の左端がそろい、横にあふれない", async ({ page, isMobile }) => {
    test.skip(!isMobile, "モバイル幅の計測");
    test.setTimeout(180_000);
    for (const route of PAGE_ROUTES) {
      await openPage(page, route);
      const metrics = await measure(page);
      expect(metrics.bodies.length, `${route} に PageBody がある`).toBeGreaterThan(0);
      for (const body of metrics.bodies) expect(body.left, `${route} のタイトルと本文の左端`).toBe(metrics.header.left);
      // 全 route で、375px でもページ全体（documentElement と main）が横にあふれない（#4806）。
      await expect.poll(() => measureHorizontalOverflow(page), { message: `${route} の横あふれ`, timeout: 2000 }).toBeLessThanOrEqual(1);
      await expectDocumentTitle(page, route);
    }
  });
});

test("回答前の確認の未入力案内は補助テキストで、無効なボタンに関連付ける", { tag: "@responsive" }, async ({ page }) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ data: null, error_messages: ["e2e unmocked"], warning_messages: [] }) })
  );
  await mockDatabaseGateReady(page);
  await page.goto(APP_ROUTES.query);
  const hint = page.locator("#nl2sql-guided-query-required");
  await expect(hint).toBeVisible();
  await expect(hint).not.toHaveAttribute("role", "alert");
  // 未モックの API の 404 は読み取りの失敗として alert になる。案内の文は alert にしない。
  await expect(page.getByRole("alert").filter({ hasText: "回答前の確認を始めるには" })).toHaveCount(0);
  const button = page.getByRole("button", { name: "回答前の確認", exact: true });
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription("回答前の確認を始めるには質問を入力してください。");
  const colors = await hint.evaluate((node) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-fg-muted)";
    document.body.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    return { hint: getComputedStyle(node).color, muted };
  });
  expect(colors.hint).toBe(colors.muted);
});
