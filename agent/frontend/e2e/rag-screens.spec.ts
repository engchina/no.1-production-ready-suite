import type { Page } from "@playwright/test";

import { dbUser } from "./fixtures/auth";
import { expect, test } from "./fixtures/mock-api";
import { openSidebarNav } from "./fixtures/nav";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";
import { mockRag } from "./fixtures/rag-api";

/**
 * 「AI 活用」の RAG の 4 画面を Agent の中で開く（#7518。D-7516）。画面の細かい動きは RAG の e2e（同じ部品）が確かめる。
 * ここは、製品が変わらないこと・RAG の API（`/rag/api`）だけを呼ぶこと・権限・停止・管理画面の案内を確かめる。
 */

async function runSearch(page: Page) {
  await page.goto("/search");
  await page.getByRole("button", { name: /検索・回答プロファイル/ }).click();
  await page.getByRole("option", { name: /検索設定 A/ }).click();
  const answer = page.getByRole("switch", { name: "LLM で回答を生成する" });
  if ((await answer.getAttribute("aria-checked")) !== "true") await answer.click();
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("合成の質問");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.getByTestId("answer-text")).toBeVisible();
}

test("「AI 活用」の RAG の 4 画面は、Agent の中で開き、製品が変わらない", { tag: "@responsive" }, async ({ page }) => {
  const calls = await mockRag(page);
  await page.goto("/question-templates");
  const origin = new URL(page.url()).origin;
  for (const [name, path] of [["RAG 検索", "/search"], ["Wiki 検索", "/wiki-search"], ["Graph 検索", "/graph-search"], ["個人用の資料", "/personal-documents"]]) {
    await (await openSidebarNav(page)).getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(`${origin}${path}`);
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expectNoPageHorizontalOverflow(page);
    const sidebar = await openSidebarNav(page);
    await expect(sidebar.getByTestId("sidebar-product")).toContainText("Agent");
    await expect(sidebar.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
  }
  await page.getByRole("link", { name: "合成のメモ A.txt" }).click();
  await expect(page).toHaveURL(`${origin}/personal-documents/p-1`);
  await expect(page.getByRole("heading", { level: 1, name: "合成のメモ A.txt" })).toBeVisible();
  expect(calls).toContain("/personal-documents/p-1");
});

test("RAG 検索の回答の「原文を開く」は、同じ画面の中で該当のページを出す", { tag: "@responsive" }, async ({ page }) => {
  await mockRag(page);
  await runSearch(page);
  const open = page.getByRole("button", { name: "「合成の手引き A.pdf」の「第2章」（p.2）の原文を開く" });
  await open.click();
  const sheet = page.getByTestId("section-source-sheet");
  await expect(sheet.locator('img[src*="/rag/api/documents/doc-1/"][src*="/preview-pages/2"]').first()).toBeVisible();
  await expect(page).toHaveURL(/\/search$/);
  await expectNoPageHorizontalOverflow(page);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(open).toBeFocused();
});

test("「原文を開く」は、RAG 検索の権限だけの利用者にも、表を記録に変換した文書の本文を出す", async ({ page, mockApi }) => {
  await mockRag(page, { records: true });
  mockApi.state.auth.currentUser = dbUser({ permissions: ["menu.search"] });
  await runSearch(page);
  await page.getByRole("button", { name: /の原文を開く$/ }).click();
  await expect(page.getByTestId("section-source-sheet").getByText("合成の記録 A")).toBeVisible();
  await expect(page).toHaveURL(/\/search$/);
});

test("使える検索・回答プロファイルが無ければ、どの製品のどの画面で作るかを文で案内する", async ({ page }) => {
  await mockRag(page, { profiles: false });
  for (const path of ["/search", "/wiki-search", "/graph-search"]) {
    await page.goto(path);
    await expect(page.getByText(/Production Ready RAG の「検索・回答プロファイル」で作成してください。/)).toBeVisible();
    await expect(page.locator("#pr-main").getByRole("link")).toHaveCount(0);
  }
});

test("RAG が止まっていても、Agent のその画面だけに失敗と再試行を出す", async ({ page }) => {
  await page.route("**/rag/api/**", (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<html></html>" }));
  await page.goto("/personal-documents");
  await expect(page.locator("#pr-main").getByRole("button", { name: "再試行" }).first()).toBeVisible({ timeout: 15_000 });
  await (await openSidebarNav(page)).getByRole("link", { name: "質問テンプレート", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "質問テンプレート" })).toBeVisible();
});

test("RAG の画面の権限が無い利用者には、項目を出さず、URL でも開かせない", async ({ page, mockApi }) => {
  const calls = await mockRag(page);
  mockApi.state.auth.currentUser = dbUser({ permissions: ["menu.chat", "menu.search"] });
  await page.goto("/search");
  await expect(page.getByRole("heading", { level: 1, name: "RAG 検索" })).toBeVisible();
  await expect.poll(() => calls).toContain("/search-answer-profiles"); // 前の画面の呼び出しが届いてから数え始める
  calls.length = 0;
  for (const path of ["/wiki-search", "/graph-search", "/personal-documents", "/personal-documents/p-1"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/forbidden$/);
  }
  expect(calls).toEqual([]);
});
