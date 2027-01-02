import { expect, test, type Page } from "./fixtures/test";
import { mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { findNarrowTableViolations, measureHorizontalOverflow } from "../../../platform/packages/ui/e2e/layout-checks";

// #6297: 一覧の表は 375px で横にスクロールせず、主な列・状態・行の操作を列で出し、ほかの列は主な列の下の補足に畳む。
// desktop は今までと同じ列。データは合成。

const envelope = <T,>(data: T) => ({ data, error_messages: [], warning_messages: [] });
const firstPage = <T,>(items: T[]) => envelope({ items, total: items.length, limit: 25, offset: 0, has_next: false });

async function mockLists(page: Page) {
  const knowledgeBases = [1, 2].map((n) => ({
    id: `kb-${n}`, name: `合成のナレッジベース ${n}`, description: "合成の説明", status: "ACTIVE",
    document_count: 12 * n, indexed_document_count: 10 * n, created_at: "2026-09-28T00:00:00Z", updated_at: "2026-09-28T00:00:00Z",
  }));
  const documents = [1, 2].map((n) => ({
    id: `doc-${n}`, file_name: `synthetic_report_${n}_with_a_long_file_name_without_spaces.pdf`, status: "INDEXED",
    category_name: null, content_type: "application/pdf", file_size_bytes: 128_000 * n, content_sha256: "a".repeat(64),
    duplicate_of_document_id: null, uploaded_at: "2026-09-28T00:00:00Z", indexed_at: "2026-09-28T00:01:00Z",
    knowledge_bases: [{ id: "kb-1", name: "合成のナレッジベース 1" }], source_profile: null,
  }));
  const profiles = [1, 2].map((n) => ({
    id: `bv-${n}`, name: `合成の検索・回答プロファイル ${n}`, description: "合成の説明", status: "ACTIVE", knowledge_base_count: n,
    created_at: "2026-09-28T00:00:00Z", updated_at: "2026-09-28T00:00:00Z", archived_at: null,
  }));
  const list = (path: string, items: unknown[], fallback: () => object) => async (route: Parameters<Parameters<Page["route"]>[1]>[0]) =>
    new URL(route.request().url()).pathname === path ? route.fulfill({ json: firstPage(items) }) : route.fulfill(fallback());
  await page.route("**/api/knowledge-bases**", list("/api/knowledge-bases", knowledgeBases, () => ({ status: 404, json: {} })));
  await page.route("**/api/documents**", list("/api/documents", documents, () => ({ json: envelope([]) })));
  await page.route("**/api/search-answer-profiles**", list("/api/search-answer-profiles", profiles, () => ({ status: 404, json: {} })));
}

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockLists(page);
});

test("一覧の表は 375px で主な列と行の操作を横スクロールなしで出し、ほかは補足に畳む", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const narrow = testInfo.project.name === "mobile";
  // 文書インデックスが全部の列を出すのは 104rem（1664px）から（#7668）。
  if (!narrow) await page.setViewportSize({ width: 1664, height: 900 });
  for (const path of ["/file-list", "/knowledge-bases", "/search-answer-profiles"]) {
    await page.goto(path);
    const table = page.locator('[data-narrow-layout="collapse"]').first();
    await expect(table, `${path} の列を畳む表`).toBeVisible();
    expect(await findNarrowTableViolations(page), `${path} の表のあふれ・行の操作`).toEqual([]);
    expect(await measureHorizontalOverflow(page), `${path} の横あふれ`).toBeLessThanOrEqual(1);
    const summary = table.locator("[data-table-narrow-summary]").first();
    if (narrow) await expect(summary, `${path} の補足`).toBeVisible();
    else await expect(summary, `${path} の補足`).toBeHidden();
  }
  // ファイル一覧: 行の操作と状態は列のまま画面の中にあり、ほかの列（サイズなど）は補足に見出しつきで出る。
  await page.goto("/file-list");
  await expect(page.getByTestId("file-list-row-actions-doc-1-trigger")).toBeInViewport();
  const row = page.getByRole("row").filter({ has: page.getByTestId("file-list-row-actions-doc-1-trigger") });
  if (narrow) await expect(row.locator("[data-table-narrow-summary]")).toContainText("サイズ 125.0 KB");
  else await expect(row.getByRole("cell", { name: "125.0 KB" })).toBeVisible();
});

test("375px のファイル一覧で、短い状態は 1 行に収まり、長い状態は印の中で折り返して表をあふれさせない（#7291）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "狭い画面の列の幅を見る");
  const statuses = ["INDEXED", "ERROR", "PREPROCESSED", "INDEXING"];
  const lines = (label: string) =>
    page.locator("tbody [data-status-variant]").filter({ hasText: label }).first().evaluate((badge) =>
      Math.round(badge.lastElementChild!.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(badge).lineHeight)));
  // 短い状態だけの一覧と、長い状態が混ざる一覧（列の幅の配分が変わる）。
  for (const shown of [["INDEXED", "ERROR"], statuses]) {
    const documents = shown.map((status, n) => ({
      id: `doc-${n}`, file_name: `synthetic_report_${n}_with_a_long_file_name_without_spaces.pdf`, status, category_name: null,
      content_type: "application/pdf", file_size_bytes: 128_000, content_sha256: "a".repeat(64), duplicate_of_document_id: null,
      uploaded_at: "2026-09-28T00:00:00Z", indexed_at: "2026-09-28T00:01:00Z", knowledge_bases: [], source_profile: null,
    }));
    await page.route("**/api/documents**", (route) =>
      route.fulfill({ json: new URL(route.request().url()).pathname === "/api/documents" ? firstPage(documents) : envelope([]) }));
    // 320px は 1 行にする幅が無いので折り返してよいが、表はあふれさせない。
    await page.goto("/file-list");
    await expect(page.getByTestId("file-list-row-actions-doc-0-trigger")).toBeVisible();
    for (const width of [320, 360, 375, 390]) {
      await page.setViewportSize({ width, height: 812 });
      await expect.poll(() => findNarrowTableViolations(page), `${width}px の表のあふれ`).toEqual([]);
      if (width < 360) continue;
      await expect.poll(() => lines("索引済み"), `${width}px の「索引済み」の行数`).toBe(1);
      await expect.poll(() => lines("エラー"), `${width}px の「エラー」の行数`).toBe(1);
    }
  }
});
