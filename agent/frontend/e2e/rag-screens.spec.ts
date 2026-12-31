import type { Page } from "@playwright/test";

import { dbUser } from "./fixtures/auth";
import { expect, test } from "./fixtures/mock-api";
import { openSidebarNav } from "./fixtures/nav";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

/**
 * 「AI 活用」の RAG の 4 画面を Agent の中で開く（#7518。D-7516）。画面の細かい動きは RAG の e2e（同じ部品）が確かめる。
 * ここは、製品が変わらないこと・RAG の API（`/rag/api`）だけを呼ぶこと・権限・停止・管理画面の案内を確かめる。
 */

const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
const list = (items: unknown[]) => envelope({ items, total: items.length, limit: 100, offset: 0, has_next: false });
const TIME = "2026-06-01T09:00:00Z";
const DOCUMENT = {
  id: "doc-1", file_name: "合成の手引き A.pdf", status: "INDEXED", category_name: null, content_type: "application/pdf",
  file_size_bytes: 20480, content_sha256: null, duplicate_of_document_id: null, uploaded_at: TIME, indexed_at: TIME, updated_at: TIME,
  knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A" }], source_profile: null, layers_rebuild_required: false,
  classification: null, object_storage_path: "documents/doc-1", error_message: null, duplicate_source: null,
};
const PERSONAL_DOCUMENT = { ...DOCUMENT, id: "p-1", file_name: "合成のメモ A.txt", content_type: "text/plain", knowledge_bases: [], personal: true, owned: true, owner_display_name: "", owner_deleted: false, queue_wait: null };
/** 表を記録に変換した文書（Excel など）の処理後のファイル。 */
const RECORDS = { object_storage_path: "prepared/a.jsonl", content_type: "application/vnd.production-ready.structured-records+jsonl", file_name: "a.jsonl", profile: "records", converted: true };
const UNREAD_LINE = "「合成の手引き A.pdf」の「第2章」（p.2）は、読み込み量の上限に達したため未反映です。";
const ANSWER = `回答は合成の本文です。\n\n回答に未反映の関連章節\n・${UNREAD_LINE}`;

/** RAG の API の合成の応答。呼んだ path を返す。 */
async function mockRag(page: Page, options: { profiles?: boolean; records?: boolean } = {}) {
  const calls: string[] = [];
  await page.route("**/rag/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/rag\/api/, "");
    calls.push(path);
    if (path === "/search-answer-profiles") {
      return route.fulfill(list(options.profiles === false ? [] : [{ id: "p-A", name: "検索設定 A", description: null, status: "ACTIVE", knowledge_base_count: 1, created_at: TIME, updated_at: TIME, archived_at: null }]));
    }
    if (path === "/search/stream") {
      const events: [string, unknown][] = [
        ["metadata", { trace_id: "trace-a", elapsed_ms: 10, guardrail_warnings: [], diagnostics: { answer: { section_expansion: { unread: [{ document_id: "doc-1", section_id: "s2", label: "「合成の手引き A.pdf」の「第2章」（p.2）", page: 2, line: UNREAD_LINE }] } } } }],
        ["delta", { text: ANSWER }],
        ["citations", []],
        ["done", { trace_id: "trace-a" }],
      ];
      return route.fulfill({ headers: { "content-type": "text/event-stream" }, body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("") });
    }
    if (path === "/search/file-scope") return route.fulfill(envelope({ selection_limit: 50 }));
    if (path === "/feedback/current") return route.fulfill(envelope([]));
    if (path === "/documents") return route.fulfill(list([DOCUMENT]));
    if (path === "/documents/doc-1") return route.fulfill(envelope(DOCUMENT));
    if (path.endsWith("/recipes")) return route.fulfill(envelope([{ recipe_id: "recipe-1", document_id: "doc-1", slot_no: 1, status: "INDEXED", preprocess_artifact: options.records ? RECORDS : null, active_extraction_recipe_id: "e1", active_chunk_set_id: "c1", steps: [] }]));
    if (path === "/documents/doc-1/recipes/recipe-1/reader") {
      return route.fulfill(envelope({ revision: "e1", anchor_status: "element", section_path: [], blocks: [{ id: "r1", text: "合成の記録 A", offset: 0, highlights: [], cited: false }], previous_cursor: null, next_cursor: null, outline: [], scope: "paragraph" }));
    }
    if (path.endsWith("/summary")) return route.fulfill(envelope({ enabled: true, summary: null }));
    if (path.endsWith("/preview-pages")) return route.fulfill(envelope({ page_count: 3, pages: [1, 2, 3].map((page_number) => ({ page_number, width: 595, height: 842 })) }));
    if (path.includes("/preview-pages/")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="595" height="842"/>' });
    if (path === "/personal-documents/usage") return route.fulfill(envelope({ files: 1, total_bytes: 20480, searchable_files: 1, max_files: 200, max_bytes: 2 * 1024 ** 3 }));
    if (path === "/personal-documents") return route.fulfill(list([PERSONAL_DOCUMENT]));
    if (path === "/personal-documents/p-1") return route.fulfill(envelope(PERSONAL_DOCUMENT));
    if (path.endsWith("/scope")) return route.fulfill(envelope({ knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A" }], file_limit: 50 }));
    return route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"], warning_messages: [] } });
  });
  return calls;
}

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
  calls.length = 0;
  for (const path of ["/wiki-search", "/graph-search", "/personal-documents", "/personal-documents/p-1"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/forbidden$/);
  }
  expect(calls).toEqual([]);
});
