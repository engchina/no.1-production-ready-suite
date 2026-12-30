import { expect, test, type Page, type Route } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { findObscuredFocus, readDocumentTitle } from "../../../../platform/packages/ui/e2e/focus-checks";
import {
  findClippedPlaceholders,
  findFieldsOffWidthScale,
  jumpToPage,
  measureHorizontalOverflow,
} from "../../../../platform/packages/ui/e2e/layout-checks";

/**
 * 用語・同義語 / 共通ルールの一覧（#1891）: 件数はツールバーの ListCount 1 か所、ページ送りは共通の advanced の
 * Pagination（表示件数 10 / 25 / 50 / 100・ページ番号の入力）で、ページと表示件数は作業状態に残す。
 */

function envelope(route: Route, data: unknown) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data, error_messages: [], warning_messages: [] }),
  });
}

const TERM_COUNT = 337;
const RULE_COUNT = 284;

async function mockMaterial(page: Page) {
  await mockDatabaseGateReady(page);
  await page.route("**/api/nl2sql/legacy-learning-material", (route) =>
    envelope(route, {
      glossary: Object.fromEntries(
        Array.from({ length: TERM_COUNT }, (_, index) => [`用語${index + 1}`, `TABLE_${index + 1}.COLUMN`])
      ),
      rules: Array.from({ length: RULE_COUNT }, (_, index) => `ルール${index + 1}: 集計は確定済みの行だけを使う`),
    })
  );
}

const LISTS = [
  {
    path: "/glossary-rules",
    total: TERM_COUNT,
    toolbar: "glossary-terms-toolbar",
    pagination: "glossary-terms-pagination",
    rowNumber: "glossary-terms-row-number",
  },
  {
    path: "/global-rules",
    total: RULE_COUNT,
    toolbar: "global-rules-toolbar",
    pagination: "global-rules-pagination",
    rowNumber: "global-rules-row-number",
  },
] as const;

// WCAG 2.2 の 2.4.11（#6303）: 見出し（PageHeader）が上端に貼り付く幅で、本文の最初から Tab、最後から Shift+Tab で
// 行を往復しても、フォーカスした部品が貼り付いた見出し・表頭の下に入らない。<title> は画面の見出しと製品の名前（2.4.2）。
test("/glossary-rules は Tab で進めた行の操作が貼り付いた見出し・表頭に隠れない (desktop)", async ({ page }) => {
  // キーを 80 回押して毎回測るので、既定の 30 秒より長く待つ。
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 760 });
  await mockMaterial(page);
  await page.goto("/glossary-rules");
  await expect(page.getByTestId("glossary-terms-pagination")).toBeVisible();
  const { title, heading } = await readDocumentTitle(page);
  expect(title).toBe(`${heading} - Production Ready NL2SQL`);
  expect(await findObscuredFocus(page, { steps: 40 })).toEqual([]);
});

for (const list of LISTS) {
  test(`${list.path} は件数を ListCount に出し、ページ番号の入力・表示件数で移り、作業状態に残す`, async ({ page }) => {
    await mockMaterial(page);
    await page.goto(list.path);

    await expect(page.getByText(/取り込み、登録内容をすべて置き換えます/)).toBeVisible();
    const toolbar = page.getByTestId(list.toolbar);
    const pagination = page.getByTestId(list.pagination);
    await expect(toolbar.getByRole("status")).toHaveText(`全 ${list.total} 件`);
    await expect(pagination).toContainText(`1–100 / ${list.total} 件`);
    await expect(page.getByTestId(list.rowNumber).first()).toHaveText("1");

    // ページ番号を入れて移る（行番号は全体の通し番号）。
    await jumpToPage(pagination, 3);
    await expect(pagination).toContainText(`3 / ${Math.ceil(list.total / 100)} ページ`);
    await expect(page.getByTestId(list.rowNumber).first()).toHaveText("201");

    // 再読込のあとも同じページに戻る（作業状態）。
    await page.reload();
    await expect(pagination).toContainText(`3 / ${Math.ceil(list.total / 100)} ページ`);
    await expect(page.getByTestId(list.rowNumber).first()).toHaveText("201");

    // 表示件数を変えると 1 ページ目へ戻る。
    const pageSize = pagination.getByRole("combobox", { name: "表示件数" });
    await pageSize.click();
    await page.getByRole("option", { name: "50 件" }).click();
    await expect(pagination).toContainText(`1–50 / ${list.total} 件`);
    await expect(pagination).toContainText(`1 / ${Math.ceil(list.total / 50)} ページ`);
    await expect(page.getByTestId(list.rowNumber)).toHaveCount(50);
    await jumpToPage(pagination, 2);
    await expect(page.getByTestId(list.rowNumber).first()).toHaveText("51");

    // 表示件数も作業状態に残る。
    await page.reload();
    await expect(pagination).toContainText(`51–100 / ${list.total} 件`);
    expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  });
}

test("用語・同義語は見出しで全件を並べ替え、番号は取り込んだ順のまま、並べ替えを作業状態に残す (#7461)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockMaterial(page);
  await page.goto("/glossary-rules");
  const pagination = page.getByTestId("glossary-terms-pagination");
  const numbers = page.getByTestId("glossary-terms-row-number");
  const terms = page.getByTestId("glossary-term-preview-cell");
  const number = page.getByRole("columnheader", { name: "No." });
  const term = page.getByRole("columnheader", { name: "TERM" });
  // 既定は取り込んだファイルの順（番号の昇順）。
  await expect(number).toHaveAttribute("aria-sort", "ascending");
  await jumpToPage(pagination, 2);
  await expect(numbers.first()).toHaveText("101");

  // 用語の降順: 数字は数値の順で比べ、1 ページ目に戻る。番号はファイルの順の位置のまま。
  await term.getByRole("button").click();
  await expect(term).toHaveAttribute("aria-sort", "ascending");
  await term.getByRole("button").click();
  await expect(term).toHaveAttribute("aria-sort", "descending");
  await expect(pagination).toContainText(`1–100 / ${TERM_COUNT} 件`);
  await expect(terms.first()).toHaveText(`用語${TERM_COUNT}`);
  await expect(numbers.first()).toHaveText(String(TERM_COUNT));
  await page.reload();
  await expect(term).toHaveAttribute("aria-sort", "descending");
  await expect(terms.first()).toHaveText(`用語${TERM_COUNT}`);

  // 壊れた・知らない列の並べ替えは、既定の並びに戻す。
  await page.evaluate(() => {
    for (const key of Object.keys(sessionStorage)) {
      const value = sessionStorage.getItem(key) ?? "";
      sessionStorage.setItem(key, value.replaceAll('"key":"term"', '"key":"unknown"'));
    }
  });
  await page.reload();
  await expect(number).toHaveAttribute("aria-sort", "ascending");
  await expect(numbers.first()).toHaveText("1");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("glossary-sort.png") });
});

test("用語・同義語 / 共通ルールの一覧は 1280 / 1920 / 375px・ライト / ダークで崩れない", { tag: "@responsive" }, async ({ page }) => {
  // 2 画面 × 幅 × 配色を 1 つの test で見る（画面の移動が多いので時間を延ばす）。
  test.slow();
  await mockMaterial(page);
  const widths = test.info().project.name === "mobile-375" ? [375] : [1280, 1920];
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      for (const list of LISTS) {
        await page.goto(list.path);
        await expect(page.getByTestId(list.toolbar).getByRole("status")).toHaveText(`全 ${list.total} 件`);
        await expect(page.getByTestId(list.pagination)).toBeVisible();
        const label = `${list.path} ${width}px ${colorScheme}`;
        expect(await measureHorizontalOverflow(page), label).toBeLessThanOrEqual(1);
        expect(await findClippedPlaceholders(page), label).toEqual([]);
        if (width >= 640) expect(await findFieldsOffWidthScale(page), label).toEqual([]);
      }
    }
  }
});
