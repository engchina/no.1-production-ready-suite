import { expect, type Page, test } from "./fixtures/test";
import { apiEnvelope, expandSidebarSections, expectNoPageOverflow, mockAuthUser, mockDatabaseReady, openSidebarNav } from "./_helpers";

// #7272: 「文書の閲覧」だけの利用者は、文書を読めるが、変える操作は画面に出ない（D-7272）。

export const VIEW_ONLY = ["rag.documents.view"];
const NAMES = ["手引き A.docx", "手引き B.txt", "手引き C.pdf", "手引き D.xlsx"];
const TEXT = "第 1 章 申請の流れ\n申請は、担当者が内容を確かめてから受け付けます。\n\n第 2 章 記録の保存\n記録は、受け付けた順に保存します。";

export function viewDocument(index: number) {
  const name = NAMES[index % NAMES.length];
  return {
    id: `doc-${index + 1}`, file_name: name, status: "INDEXED", category_name: null, content_type: null,
    file_size_bytes: 20480 * (index + 1), content_sha256: null, duplicate_of_document_id: null,
    uploaded_at: "2026-06-01T09:00:00Z", indexed_at: "2026-06-01T09:05:00Z", updated_at: "2026-06-02T09:00:00Z",
    knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A" }], source_profile: null, layers_rebuild_required: index === 0,
    classification: { large_category: "手引き", middle_category: "申請", small_category: null, effective_from: "2026-04-01", effective_to: null },
    object_storage_path: `documents/doc-${index + 1}`, error_message: null, duplicate_source: null,
  };
}

/** 閲覧の API だけを返す。ほかの API を呼んだら 403 にして記録する（呼び出しが 0 件であることを確かめる）。 */
export async function mockDocumentView(page: Page, permissions = VIEW_ONLY, pageImage: string | Buffer = '<svg xmlns="http://www.w3.org/2000/svg" width="595" height="842"/>') {
  const denied: string[] = [];
  const views: string[] = [];
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*?\/api/, "");
    if (path === "/audit-logs/page-views") {
      views.push((request.postDataJSON() as { permission: string }).permission);
      return route.fulfill({ json: apiEnvelope({ recorded: true }) });
    }
    const [, resource, id, ...rest] = path.split("/");
    const detail = rest[0] === "recipes" && rest.length > 1 ? rest.slice(2) : rest;
    const document = NAMES.map((_, index) => viewDocument(index)).find((item) => item.id === id);
    if (request.method() === "GET" && path === "/knowledge-bases") {
      return route.fulfill({ json: apiEnvelope({ items: [{ id: "kb-1", name: "ナレッジベース A", status: "ACTIVE", document_count: 4 }], total: 1, limit: 200, offset: 0, has_next: false }) });
    }
    if (request.method() === "GET" && path === "/documents") {
      return route.fulfill({ json: apiEnvelope({ items: NAMES.map((_, index) => viewDocument(index)), total: NAMES.length, limit: 100, offset: 0, has_next: false }) });
    }
    if (resource === "documents" && !document) {
      return route.fulfill({ status: 404, json: { data: null, error_messages: ["ドキュメントが見つかりません。"], warning_messages: [] } });
    }
    if (document && request.method() === "GET") {
      const name = document.file_name;
      if (!detail.length && !rest.length) return route.fulfill({ json: apiEnvelope(document) });
      if (rest.join("/") === "recipes") {
        const artifact = name.endsWith(".docx")
          ? { object_storage_path: "prepared/a.pdf", content_type: "application/pdf", file_name: "a.pdf", profile: "office_to_pdf", converted: true }
          : null;
        return route.fulfill({ json: apiEnvelope([{ recipe_id: "recipe-1", document_id: id, slot_no: 1, status: "INDEXED", preprocess_artifact: artifact, active_extraction_recipe_id: "e1", active_chunk_set_id: "c1", steps: [] }]) });
      }
      if (detail[0] === "summary") {
        const summary = id === "doc-1"
          ? { status: "ready", generating: false, text: "申請の流れと、記録の保存の方法をまとめた手引きです。", topics: ["申請", "記録"], input_truncated: false, failure_code: null, generated_at: "2026-06-01T09:06:00Z" }
          : null;
        return route.fulfill({ json: apiEnvelope({ enabled: true, summary }) });
      }
      if (detail.join("/") === "preview-pages") {
        return route.fulfill({ json: apiEnvelope({ page_count: 3, pages: [1, 2, 3].map((page_number) => ({ page_number, width: 595, height: 842 })) }) });
      }
      if (detail[0] === "preview-pages") return route.fulfill({ contentType: typeof pageImage === "string" ? "image/svg+xml" : "image/png", body: pageImage });
      if (detail[0] === "content") return route.fulfill({ contentType: "application/octet-stream", body: "synthetic" });
    }
    if (document && detail[0] === "text-window") {
      return route.fulfill({ json: apiEnvelope({ text: TEXT, offset: 0, limit: 8192, total: TEXT.length, revision: "r1", previous_offset: null, next_offset: null, scope_status: "exact" }) });
    }
    denied.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 403, json: { data: null, error_messages: ["この機能を利用する権限がありません。"], warning_messages: [] } });
  });
  await mockDatabaseReady(page);
  await mockAuthUser(page, { permissions });
  return { denied, views };
}

test("閲覧だけの利用者は、一覧から詳細・プレビュー・ダウンロードまで使え、変更の操作は出ない", { tag: "@responsive" }, async ({ page }) => {
  const { denied, views } = await mockDocumentView(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/file-list$/);
  await expect(page.getByRole("link", { name: "手引き A.docx" })).toBeVisible();
  // 選択・一括操作・行の操作・「作り直しが必要」を出さない。
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByTestId("file-list-bulk-actions")).toHaveCount(0);
  for (const name of ["操作", "言語資源の使用版"]) {
    await expect(page.getByRole("columnheader", { name, exact: true })).toHaveCount(0);
  }
  await expect(page.locator('[data-testid^="file-list-row-actions-"], [data-testid^="file-list-rebuild-"]')).toHaveCount(0);
  await expectNoPageOverflow(page);
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await expect(sidebar.getByRole("navigation").getByRole("link")).toHaveText(["文書インデックス"]);
  await page.keyboard.press("Escape");

  // Office の文書は、変換した PDF のページを出す。
  await page.goto("/documents/doc-1?page=2");
  const view = page.getByTestId("document-read-only");
  await expect(view).toContainText("ナレッジベース A");
  await expect(view).toContainText("手引き / 申請");
  await expect(view.getByTestId("document-summary-text")).toContainText("申請の流れ");
  await expect(view.locator('img[src*="/preview-pages/2"][src*="variant=prepared"]').first()).toBeVisible();
  const download = view.getByTestId("source-download");
  await expect(download).toHaveAttribute("href", /\/api\/documents\/doc-1\/recipes\/recipe-1\/content\?disposition=attachment$/);
  // 本文の操作は、ダウンロード・要約のコピー・プレビューの見方の切り替えだけ。
  for (const name of [/作り直す/, /要約を作る/, /保存/, /削除/, /再処理/, /実行/, /承認/, /追加/]) {
    await expect(page.locator("#pr-main").getByRole("button", { name })).toHaveCount(0);
  }
  for (const testId of ["document-inspector-pane", "document-version"]) await expect(page.getByTestId(testId)).toHaveCount(0);
  await expectNoPageOverflow(page);

  // 文字の文書は本文を出す。要約が無い文書に「作る」案内を出さない。
  await page.goto("/documents/doc-2");
  await expect(view).toContainText("申請は、担当者が内容を確かめてから受け付けます。");
  await expect(view.getByTestId("document-summary")).toHaveCount(0);
  await expectNoPageOverflow(page);

  // 変更の権限が要る API は 1 つも呼ばない。画面の表示は「文書の閲覧」で記録する。
  expect(denied).toEqual([]);
  await expect.poll(() => new Set(views)).toEqual(new Set(VIEW_ONLY));
});

test("閲覧だけの利用者に、範囲の外の文書は無い文書として見せ、ほかの画面は開かせない", async ({ page }) => {
  await mockDocumentView(page);
  await page.goto("/documents/doc-other");
  await expect(page.getByText("対象が見つかりません")).toBeVisible();
  for (const path of ["/upload", "/document-categories", "/knowledge-bases"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/forbidden$/);
  }
});

test("閲覧だけの利用者の画面は、レシピの失敗を再試行でき、再処理のための絞り込みの URL を無視する", async ({ page }) => {
  await mockDocumentView(page);
  let fail = true;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/documents/doc-1/recipes", async (route) => {
    if (fail) return route.fulfill({ status: 503, json: { data: null, error_messages: ["データベースに接続できません。"], warning_messages: [] } });
    await held;
    return route.fallback();
  });
  await page.goto("/documents/doc-1");
  const pane = page.getByTestId("document-preview-pane");
  await expect(pane.getByRole("button", { name: "再試行" })).toBeVisible({ timeout: 15_000 });
  const unsupported = pane.getByText("このファイル形式はプレビューに対応していません。");
  await expect(unsupported).toHaveCount(0);
  await expect(pane.getByTestId("source-download")).toBeVisible();
  fail = false;
  await pane.getByRole("button", { name: "再試行" }).click();
  // 再試行を待つ間も、非対応の形式とは見せない。
  await expect(pane.getByRole("button", { name: "再試行" })).toHaveCount(0);
  await expect(unsupported).toHaveCount(0);
  release();
  await expect(pane.locator('img[src*="/preview-pages/1"]').first()).toBeVisible();

  const lists: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/documents") lists.push(url.search);
  });
  await page.goto("/file-list?language_pack_status=different&current_release_id=old");
  await expect(page.getByRole("link", { name: "手引き A.docx" })).toBeVisible();
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.filter((search) => /language_pack_status|current_release_id/.test(search))).toEqual([]);
});

test("文書インデックスの権限があれば、閲覧の権限を足しても操作は今までどおり出る", async ({ page }) => {
  const { views } = await mockDocumentView(page, [...VIEW_ONLY, "menu.file_list"]);
  await page.goto("/file-list");
  await expect(page.getByTestId("file-list-row-actions-doc-1")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "すべて選択" })).toBeVisible();
  await expect(page.getByTestId("file-list-bulk-actions")).toBeVisible();
  await expect.poll(() => views).toEqual(["menu.file_list"]);
});
