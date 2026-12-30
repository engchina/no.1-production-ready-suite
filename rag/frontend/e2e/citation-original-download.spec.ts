import { expect, type Page, test } from "./fixtures/test";
import { apiEnvelope, expectNoPageOverflow, mockDatabaseReady, mockLocalAuth, selectSearchAnswerProfile } from "./_helpers";

// #7271: 根拠の原文の画面では、どの形式の表示でも、同じ位置・同じ見た目で原本をダウンロードできる。

const FORMATS = ["pdf", "png", "docx", "pptx", "xlsx", "txt", "md"];
const citation = (format: string) => ({
  document_id: `doc-${format}`, chunk_id: `doc-${format}:cs-1:1`, text: "合成の抜粋。", score: 0.5, rerank_score: 0.7,
  file_name: `資料 A.${format}`, category_name: null,
  metadata: { context_role: "evidence", vector_rank: 1, content_kind: "text", recipe_id: "r1", chunk_set_id: "cs-1", page_start: 1, page_end: 1 },
});

async function search(page: Page) {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/search-answer-profiles**", (route) => route.fulfill({ json: apiEnvelope({ items: [
    { id: "p", name: "プロファイル A", description: null, status: "ACTIVE", knowledge_base_count: 1, created_at: "2026-06-01T00:00:00Z", updated_at: "2026-06-01T00:00:00Z", archived_at: null },
  ], total: 1, limit: 50, offset: 0, has_next: false }) }));
  await page.route("**/api/search/stream", (route) => route.fulfill({
    status: 200, headers: { "content-type": "text/event-stream" },
    body: `event: citations\ndata: ${JSON.stringify(FORMATS.map(citation))}\n\nevent: done\ndata: ${JSON.stringify({ trace_id: "t" })}\n\n`,
  }));
  await page.route(/\/api\/documents\/doc-/, (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/preview-source")) {
      return route.fulfill({ json: apiEnvelope({ file_name: "converted.pdf", content_type: "application/pdf", is_pdf: true, is_structured_records: false }) });
    }
    if (path.endsWith("/preview-pages")) return route.fulfill({ json: apiEnvelope({ page_count: 1, pages: [{ page_number: 1, width: 612, height: 792 }] }) });
    if (path.endsWith("/reader")) {
      return route.fulfill({ json: { data: { revision: "v1", anchor_status: "exact", section_path: ["章 A"], scope: "paragraph", previous_cursor: null, next_cursor: null, outline: [],
        blocks: [{ id: "anchor", text: "合成の抜粋。", offset: 0, highlights: [[0, 6]], cited: true }] } } });
    }
    return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792"><rect width="612" height="792" fill="#fff"/></svg>' });
  });
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /プロファイル A/);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("合成の質問");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.getByTestId("evidence-card")).toHaveCount(FORMATS.length);
}

test("どの形式の根拠でも、同じ位置から原本をダウンロードできる", { tag: "@responsive" }, async ({ page }) => {
  await search(page);
  const sheet = page.getByRole("dialog", { name: "検索で見つかった箇所" });
  const places: { right: number; top: number }[] = [];
  for (const format of FORMATS) {
    await page.getByRole("button", { name: `資料 A.${format} の根拠を表示` }).click();
    const preview = sheet.getByTestId("evidence-source-preview");
    const link = preview.getByRole("link", { name: "原本をダウンロード" });
    await expect(link, format).toHaveCount(1);
    await expect(link).toBeInViewport();
    await expect(preview.getByRole("link", { name: "ファイルをダウンロード" })).toHaveCount(0);
    // 変換した PDF ではなく原本を渡す。
    await expect(link).toHaveAttribute("href", `/api/documents/doc-${format}/content?disposition=attachment`);
    // パネルが滑って入る間も、2 つを同じ時点で測る。
    places.push(await link.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const area = element.closest('[data-testid="evidence-source-preview"]')!.getBoundingClientRect();
      return { right: Math.round(area.right - box.right), top: Math.round(box.top - area.top) };
    }));
    const downloading = page.waitForEvent("download");
    await link.click();
    expect((await downloading).url()).toContain(`/api/documents/doc-${format}/content?disposition=attachment`);
    await expectNoPageOverflow(page);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  }
  expect(new Set(places.map((place) => JSON.stringify(place))).size, JSON.stringify(places)).toBe(1);
});
