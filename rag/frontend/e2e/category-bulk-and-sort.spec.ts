import { expect, type Page, test } from "./fixtures/test";
import {
  apiEnvelope, chooseCategories, expectNoPageOverflow, mockCategories, mockDatabaseReady, mockLocalAuth, selectSearchAnswerProfile,
} from "./_helpers";

// #7271: 文書の一覧の並べ替え・「分類」「更新日時」の列・分類の一括の変更と、RAG 検索の分類の複数選択（D-7271）。

type Row = { id: string; file_name: string; classification: Record<string, string> | null; updated_at: string };
const row = (id: string, name: string, large: string | null, middle: string | null, day: number): Row & Record<string, unknown> => ({
  id, file_name: name, status: "INDEXED", category_name: null, content_type: "text/plain", file_size_bytes: 1024 * day,
  content_sha256: null, duplicate_of_document_id: null, uploaded_at: "2026-06-01T09:00:00Z", indexed_at: "2026-06-01T09:05:00Z",
  updated_at: `2026-06-${String(day).padStart(2, "0")}T09:00:00Z`, knowledge_bases: [], source_profile: null,
  classification: large ? { large_category: large, ...(middle ? { middle_category: middle } : {}) } : null,
});

async function mockList(page: Page, rows: Row[], reject: string[] = []) {
  const lists: URLSearchParams[] = [];
  const changes: Record<string, unknown>[] = [];
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockCategories(page);
  await page.route("**/api/knowledge-bases**", (route) => route.fulfill({ json: apiEnvelope({ items: [], total: 0, limit: 100, offset: 0, has_next: false }) }));
  await page.route("**/api/documents**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/classifications/bulk")) {
      const body = route.request().postDataJSON() as { document_ids: string[]; large_category: string; middle_category: string };
      changes.push(body);
      const items = body.document_ids.map((id) => reject.includes(id)
        ? { document_id: id, updated: false, reason: "not_found", message: "ドキュメントが見つかりません。" }
        : { document_id: id, updated: true, reason: null, message: null });
      for (const item of rows) {
        if (body.document_ids.includes(item.id) && !reject.includes(item.id)) {
          item.classification = { large_category: body.large_category, middle_category: body.middle_category };
        }
      }
      const rejected = items.filter((item) => !item.updated).length;
      return route.fulfill({ json: apiEnvelope({ updated_count: items.length - rejected, rejected_count: rejected, items }) });
    }
    if (url.pathname !== "/api/documents") return route.fallback();
    lists.push(url.searchParams);
    return route.fulfill({ json: apiEnvelope({ items: rows, total: rows.length, limit: 100, offset: 0, has_next: false }) });
  });
  return { lists, changes };
}
const ROWS = () => [row("d1", "手引き A.txt", "経理", "申請", 3), row("d2", "手引き B.txt", null, null, 2), row("d3", "手引き C.txt", "人事", null, 1)];

test("並べ替えると、全件の並べ替えをサーバーに頼み、開き直しても残る", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { lists } = await mockList(page, ROWS());
  const heading = page.getByRole("columnheader", { name: /^更新日時/ });
  // 狭い画面は列を補足に畳むので、表の上の「並べ替え」で選ぶ。
  const select = page.getByRole("combobox", { name: "並べ替え" });
  const sortBy = async (order: "asc" | "desc") => {
    if (isMobile) {
      await select.click();
      await page.getByRole("option", { name: order === "asc" ? /^更新日時.*昇順/ : /^更新日時.*降順/ }).click();
    } else await heading.getByRole("button").click();
    await expect.poll(() => [lists.at(-1)?.get("sort"), lists.at(-1)?.get("order")]).toEqual(["updated_at", order]);
  };
  await page.goto("/file-list");
  await expect(page.getByRole("row", { name: /手引き A/ })).toContainText("経理 > 申請");
  expect(Object.fromEntries(lists[0])).toMatchObject({ sort: "file_name", order: "asc", offset: "0" });
  await sortBy("asc");
  await sortBy("desc");
  await page.reload();
  if (isMobile) await expect(select).toContainText("更新日時");
  else await expect(heading).toHaveAttribute("aria-sort", "descending");
  expect([lists.at(-1)?.get("sort"), lists.at(-1)?.get("order")]).toEqual(["updated_at", "desc"]);
  await expectNoPageOverflow(page);
});

test("選んだ文書の分類をまとめて変え、変えられなかった文書だけ選択に残す", async ({ page }) => {
  const { changes } = await mockList(page, ROWS(), ["d3"]);
  await page.goto("/file-list");
  await expect(page.getByText("手引き C.txt").filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("checkbox", { name: "すべて選択" }).check();
  await page.getByTestId("file-list-bulk-category").click();
  const sheet = page.getByRole("dialog", { name: "分類を変更" });
  await expect(sheet.getByRole("button", { name: "3 件の分類を外す" })).toBeVisible();
  for (const [label, name] of [["大分類", "経理"], ["中分類", "規程"]]) {
    await sheet.getByRole("button", { name: new RegExp(`^${label}`) }).click();
    await page.getByRole("option", { name, exact: true }).click();
  }
  await expectNoPageOverflow(page);
  await sheet.getByRole("button", { name: "3 件の分類を変更" }).click();
  await expect(sheet).toHaveCount(0);
  expect(changes).toEqual([{ document_ids: ["d1", "d2", "d3"], large_category: "経理", middle_category: "規程", small_category: "" }]);
  const result = page.getByTestId("file-list-bulk-category-result");
  await expect(result).toContainText("2 件の分類を変更し、1 件は変更できませんでした。");
  await expect(result).toContainText("ドキュメントが見つかりません。");
  await expect(page.getByRole("row", { name: /手引き B/ })).toContainText("経理 > 規程");
  await expect(page.getByTestId("file-list-bulk-category")).toHaveText("分類を変更 (1)");
  await expectNoPageOverflow(page);
});

test("RAG 検索で同じ段の分類を複数選び、上の段を外すと下の段も外れる", { tag: "@responsive" }, async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockCategories(page);
  await page.route("**/api/search-answer-profiles**", (route) => route.fulfill({ json: apiEnvelope({ items: [
    { id: "p", name: "プロファイル A", description: null, status: "ACTIVE", knowledge_base_count: 1, created_at: "2026-06-01T00:00:00Z", updated_at: "2026-06-01T00:00:00Z", archived_at: null },
  ], total: 1, limit: 50, offset: 0, has_next: false }) }));
  const bodies: { filters?: Record<string, string> }[] = [];
  await page.route("**/api/search/stream", (route) => {
    bodies.push(route.request().postDataJSON() as { filters?: Record<string, string> });
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `event: done\ndata: ${JSON.stringify({ trace_id: "t" })}\n\n` });
  });
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /プロファイル A/);
  await page.getByTestId("search-advanced-toggle").click();
  await page.getByTestId("search-classification-toggle").click();
  const area = page.getByTestId("search-classification");
  await chooseCategories(area, "大分類", "経理", "人事");
  await chooseCategories(area, "中分類", "経理 > 申請", "人事 > 申請");
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("合成の質問");
  const run = page.getByRole("button", { name: "送信", exact: true });
  await run.click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].filters).toMatchObject({ large_category: '[["経理"],["人事"]]', middle_category: '[["経理","申請"],["人事","申請"]]' });
  await expectNoPageOverflow(page);
  // 「人事」を外すと、その下の「申請」だけが外れる。
  await chooseCategories(area, "大分類", "人事");
  await run.click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].filters).toMatchObject({ large_category: "経理", middle_category: '[["経理","申請"]]' });
});
