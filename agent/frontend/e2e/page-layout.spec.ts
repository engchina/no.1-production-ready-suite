import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/mock-api";

import { APP_ROUTES, AUTH_ROUTE_PATHS } from "../src/lib/routes";
import { findObscuredFocus, readDocumentTitle } from "../../../platform/packages/ui/e2e/focus-checks";
import { findEscapedAbsoluteElements, measureShellHiddenOverflow } from "../../../platform/packages/ui/e2e/layout-checks";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";
import { mockSql } from "./fixtures/nl2sql-api";
import { mockRag } from "./fixtures/rag-api";

const CONTENT_MAX_WIDTH = 1440;

// 全 route に RAG と NL2SQL の画面（#7518・#7519）を含む。
test.beforeEach(async ({ page }) => {
  await mockRag(page);
  await mockSql(page);
});

/** PageHeader の計測枠と、その直後の PageBody の位置・幅を返す。 */
async function measureLayout(page: Page) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return page.evaluate(() => {
    const header = document.querySelector("main header");
    const headerMeasure = header?.firstElementChild;
    const body = header?.nextElementSibling;
    const main = document.querySelector("main");
    if (!headerMeasure || !body || !main) {
      throw new Error("PageHeader / PageBody が見つかりません");
    }
    const h = headerMeasure.getBoundingClientRect();
    const b = body.getBoundingClientRect();
    return {
      headerLeft: Math.round(h.left),
      headerWidth: Math.round(h.width),
      bodyLeft: Math.round(b.left),
      bodyWidth: Math.round(b.width),
      mainWidth: main.clientWidth,
      documentOverflow: document.documentElement.scrollHeight - window.innerHeight,
    };
  });
}

/** document の <title> は「画面の見出し - 製品の名前」（WCAG 2.4.2。共有の PageHeader が付ける。#6303）。 */
async function expectDocumentTitle(page: Page, route: string) {
  await expect
    .poll(
      async () => {
        const { title, heading } = await readDocumentTitle(page);
        return heading ? title === `${heading} - Production Ready Agent` : `見出しがありません（${title}）`;
      },
      { message: `${route} の <title>` }
    )
    .toBe(true);
}

// 全 route で、ページ全体（documentElement と main）が横にあふれない（#4806）。desktop と 375px の project で回す。
// 同じ全 route で、document の <title> が画面の見出しと製品の名前であることも確かめる（#6303）。
test.describe("全画面の横あふれ", { tag: "@responsive" }, () => {
  test("AppShell の中の全画面が横にあふれない", async ({ page }) => {
    test.setTimeout(120_000);
    for (const route of Object.values(APP_ROUTES).filter((path) => !AUTH_ROUTE_PATHS.includes(path))) {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await expectNoPageHorizontalOverflow(page, `${route} の横あふれ`);
      await expectDocumentTitle(page, route);
    }
  });

  // ログインとパスワード変更の画面は auth-login.spec.ts が desktop と 375px で横あふれを測る。
  // 権限なしの画面は見出しがカードの h2 なので、見出しの段を問わずに待つ。
  test("権限なしの画面も横にあふれない", async ({ page }) => {
    await page.goto(APP_ROUTES.forbidden);
    await expect(page.getByRole("heading").first()).toBeVisible();
    await expectNoPageHorizontalOverflow(page, `${APP_ROUTES.forbidden} の横あふれ`);
  });
});

// Agent の全画面は画面幅いっぱい（共有 PageHeader / PageBody が常に全幅）で統一する（#28・#7507）。
test.describe("画面幅（PageHeader / PageBody）", { tag: "@responsive" }, () => {
  for (const { width, height } of [
    { width: 1920, height: 1080 },
    { width: 2560, height: 1200 },
  ]) {
    test(`${width}px で全画面の本文が 1440px を超えて広がり、タイトルと本文の左端がそろう`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height });

      // ログイン・パスワード変更・権限なしは AppShell の外の画面なので対象外（#215）。
      for (const route of Object.values(APP_ROUTES).filter((path) => !AUTH_ROUTE_PATHS.includes(path))) {
        await page.goto(route);
        const layout = await measureLayout(page);
        const label = `${route} ${JSON.stringify(layout)}`;

        expect(layout.headerLeft, label).toBe(layout.bodyLeft);
        expect(layout.headerWidth, label).toBe(layout.bodyWidth);
        expect(layout.bodyWidth, label).toBe(layout.mainWidth);
        expect(layout.bodyWidth, label).toBeGreaterThan(CONTENT_MAX_WIDTH);
        expect(layout.documentOverflow, label).toBeLessThanOrEqual(1);
        // AppShell の外枠に隠れたあふれが無い（本文の sr-only などが外枠を包含ブロックにすると、外枠ごとずれて
        // 本文の下端が画面の外に切れる。#2064）。
        const shell = await measureShellHiddenOverflow(page);
        expect(shell.vertical, `${route} 外枠の縦の隠れたあふれ`).toBeLessThanOrEqual(1);
        expect(shell.horizontal, `${route} 外枠の横の隠れたあふれ`).toBeLessThanOrEqual(1);
        // スクロール領域から抜け出した absolute の要素（sr-only など）が本文の末尾に空白を作らない（#2064）。
        expect(await findEscapedAbsoluteElements(page), `${route} スクロール領域から抜け出した absolute の要素`).toEqual([]);
      }
    });
  }
});

test.describe("操作前の案内", { tag: "@responsive" }, () => {
  test("MCP 接続の未設定は、ツールを取得できない理由として関連付ける", async ({ page }) => {
    await page.goto("/settings/mcp-connections?id=rag");

    const hint = page.getByText("接続を設定するとツールを取得できます。");
    await expect(hint).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "接続を設定すると" })).toHaveCount(0);

    const fetchTools = page.getByRole("button", { name: "ツールを取得" });
    await expect(fetchTools).toBeDisabled();
    await expect(fetchTools).toHaveAccessibleDescription("接続を設定するとツールを取得できます。");
  });
});

// WCAG 2.2 の 2.4.11（#6303）: 見出し（PageHeader）が上端に貼り付く幅（lg 以上）で、本文の最初から Tab、最後から Shift+Tab で
// 進めても、フォーカスした部品が貼り付いた見出し・表頭の下に入らない。変更前に隠れていた画面（欄の多い設定・タブの画面）を測る。
test.describe("フォーカスが固定の帯に隠れない", () => {
  for (const route of ["/settings/model", "/settings/database", "/account"]) {
    test(`${route} は Tab で進めた部品が貼り付いた見出しに隠れない (desktop)`, async ({ page }) => {
      // キーを 50 回押して毎回測るので、既定の 30 秒より長く待つ。
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1280, height: 760 });
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      expect(await findObscuredFocus(page, { steps: 25 })).toEqual([]);
    });
  }
});

test("フォーカスの検査は、見える範囲より背の高い部品だけを外し、収まる部品は見つける（#7515）", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "検査そのものを確かめる");
  await page.setViewportSize({ width: 800, height: 600 });
  const elements = async () => (await findObscuredFocus(page, { steps: 3 })).map((item) => item.element);
  // 見える範囲は、見出しの 100px を除いた 500px。
  await page.setContent(`
    <style>body { margin: 0 }</style>
    <main id="pr-main" style="height:600px;overflow-y:auto">
      <header style="position:sticky;top:0;z-index:1;height:100px;background:#fff">固定の見出し</header>
      <div style="height:900px"></div>
      <div id="fits" tabindex="0" style="height:480px">収まる部品</div>
      <div id="tall" tabindex="0" style="height:900px">背の高い部品</div>
      <button id="last">最後</button>
    </main>`);
  const found = await elements();
  expect(found.some((element) => element.startsWith("div#fits"))).toBe(true);
  expect(found.some((element) => element.startsWith("div#tall"))).toBe(false);

  // 内側の低いスクロール領域の中でも、外側を送れば収まる部品は見つける。
  await page.setContent(`
    <style>body { margin: 0 }</style>
    <main id="pr-main" style="height:600px;overflow-y:auto">
      <header style="position:sticky;top:0;z-index:1;height:100px;background:#fff">固定の見出し</header>
      <div style="height:900px"></div>
      <div style="height:490px;overflow-y:auto"><div id="inner" tabindex="0" style="height:480px">内側の部品</div><div style="height:300px"></div></div>
      <div style="height:900px"></div>
      <button id="last">最後</button>
    </main>`);
  expect((await elements()).some((element) => element.startsWith("div#inner"))).toBe(true);

  // 画面を覆う固定の帯の下に隠れた小さい部品は、今までどおり見つける。
  await page.setContent(`
    <main id="pr-main"><button id="covered">隠れたボタン</button></main>
    <div style="position:fixed;inset:0;z-index:1;background:#fff"></div>`);
  expect((await elements()).some((element) => element.startsWith("button#covered"))).toBe(true);
});
