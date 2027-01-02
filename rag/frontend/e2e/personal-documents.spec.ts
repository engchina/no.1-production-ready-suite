import {
  apiEnvelope, expectNoPageOverflow, expandSidebarSections, mockAuthUser, mockDatabaseReady, openSearchAnswer, openSidebarNav, selectSearchAnswerProfile,
} from "./_helpers";
import { expect, type Page, test } from "./fixtures/test";
import { mockUploadPolicy } from "./_upload-policy";

// #7274: 利用者が自分だけの資料を登録し、検索とチャットに使う（D-7274）。

const PERSONAL = "menu.personal_documents";
const TIME = "2026-06-01T09:00:00Z";
export type Row = { id: string; file_name: string; status: string; owned: boolean; [key: string]: unknown };

export const personalRow = (index: number, status: string, extra: Record<string, unknown> = {}): Row => ({
  id: `p-${index}`, file_name: `メモ ${String.fromCharCode(64 + index)}.txt`, status, category_name: null, content_type: "text/plain",
  file_size_bytes: 2048 * index, content_sha256: null, duplicate_of_document_id: null, uploaded_at: TIME, indexed_at: null, updated_at: TIME,
  knowledge_bases: [], source_profile: null, personal: true, owned: true, owner_display_name: "", owner_deleted: false, queue_wait: null, ...extra,
});

const page1 = (items: unknown[], limit: number) => apiEnvelope({ items, total: items.length, limit, offset: 0, has_next: false });

/** 個人用の資料の API。登録すると一覧に入り、取り込み中になる。 */
export async function mockPersonal(page: Page, rows: Row[], options: { maxFiles?: number; maxBytes?: number; searchable?: number; admin?: boolean; permissions?: string[]; duplicateOf?: string } = {}) {
  const calls: string[] = [];
  const lists: URLSearchParams[] = [];
  await mockDatabaseReady(page);
  await mockAuthUser(page, { permissions: options.permissions ?? [PERSONAL], is_system_admin: options.admin ?? false });
  await mockUploadPolicy(page);
  await page.route("**/api/personal-documents**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^.*\/personal-documents/, "");
    if (request.method() !== "GET") calls.push(`${request.method()} ${path}`);
    if (path === "/usage") {
      const usage = {
        files: rows.filter((item) => item.owned).length, total_bytes: rows.filter((item) => item.owned).reduce((sum, item) => sum + Number(item.file_size_bytes), 0),
        searchable_files: options.searchable ?? rows.filter((item) => item.status === "INDEXED").length,
        max_files: options.maxFiles ?? 200, max_bytes: options.maxBytes ?? 2 * 1024 ** 3,
      };
      return route.fulfill({ json: apiEnvelope(usage) });
    }
    if (path === "" && request.method() === "POST") {
      const duplicate = options.duplicateOf ?? null;
      const added = personalRow(rows.length + 1, duplicate ? "UPLOADED" : "PREPROCESSING", { file_name: "新しいメモ.txt", duplicate_of_document_id: duplicate });
      rows.push(added);
      return route.fulfill({ json: apiEnvelope({ items: [added], failed_items: [], uploaded_count: 1, failed_count: 0, duplicate_count: duplicate ? 1 : 0, not_started_count: 0 }) });
    }
    if (path === "") {
      lists.push(url.searchParams);
      const q = url.searchParams.get("q") ?? "";
      const deleted = url.searchParams.get("owner") === "deleted";
      const found = rows.filter((item) => item.file_name.includes(q) && (!deleted || item.owner_deleted));
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return route.fulfill({ json: apiEnvelope({ items: found.slice(offset, offset + limit), total: found.length, limit, offset, has_next: offset + limit < found.length }) });
    }
    const id = path.split("/")[1];
    const index = rows.findIndex((item) => item.id === id);
    if (index < 0) return route.fulfill({ status: 404, json: { data: null, error_messages: ["ドキュメントが見つかりません。"], warning_messages: [] } });
    if (request.method() === "DELETE") {
      rows.splice(index, 1);
      return route.fulfill({ json: apiEnvelope({ deleted_id: id, deleted: true }) });
    }
    if (request.method() === "POST") {
      rows[index] = { ...rows[index], status: "PREPROCESSING" };
      return route.fulfill({ json: apiEnvelope({ id: "job-1", document_id: id, status: "QUEUED", phase: "PREPROCESS" }) });
    }
    const source = rows.find((item) => item.id === rows[index].duplicate_of_document_id);
    return route.fulfill({ json: apiEnvelope({
      ...rows[index], error_message: rows[index].status === "ERROR" ? "ファイルを読み取れませんでした。" : null,
      duplicate_source: source ? { id: source.id, file_name: source.file_name, status: source.status, uploaded_at: source.uploaded_at, indexed_at: source.indexed_at } : null,
    }) });
  });
  return { calls, lists };
}

test("資料の登録・取り込みの状態・やり直し・削除を 1 つの画面で行える", { tag: "@responsive" }, async ({ page }) => {
  const rows = [personalRow(1, "INDEXED"), personalRow(2, "ERROR"), personalRow(3, "PREPROCESSING")];
  const { calls } = await mockPersonal(page, rows);
  await page.goto("/personal-documents");
  await expect(page.getByTestId("personal-documents-usage")).toContainText("3 / 200 件");
  // 持ち主の列・絞り込みは SYSTEM_ADMIN だけに出す。
  await expect(page.getByRole("columnheader", { name: "利用者" })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /メモ A/ })).toContainText("索引済み");
  await expectNoPageOverflow(page);
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await expect(sidebar.getByRole("navigation").getByRole("link")).toHaveText(["個人用の資料"]);
  await page.keyboard.press("Escape");

  await page.locator('input[type="file"]').setInputFiles({ name: "新しいメモ.txt", mimeType: "text/plain", buffer: Buffer.from("合成") });
  await page.getByRole("button", { name: /アップロードを開始|登録/ }).first().click();
  await expect(page.getByRole("row", { name: /新しいメモ/ })).toBeVisible();
  await expect(page.getByTestId("personal-documents-usage")).toContainText("4 / 200 件");

  await page.getByTestId("personal-documents-row-actions-p-2-trigger").click();
  await page.getByRole("menuitem", { name: "もう一度取り込む" }).click();
  await expect(page.getByRole("row", { name: /メモ B/ })).not.toContainText("失敗");
  // 索引済みの資料の操作は、削除だけ。
  await page.getByTestId("personal-documents-row-actions-p-1-trigger").click();
  await expect(page.getByRole("menuitem")).toHaveText(["削除"]);
  await page.getByRole("menuitem", { name: "削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  await expect(page.getByRole("row", { name: /メモ A/ })).toHaveCount(0);
  expect(calls).toEqual(["POST ", "POST /p-2/ingestion", "DELETE /p-1"]);
});

// #7728: 同じ内容の資料は取り込まない。始めたとは言わず、理由と重複元を出す。
test("同じ内容の資料を登録すると、取り込んでいない理由と重複元が分かる", { tag: "@responsive" }, async ({ page }) => {
  await mockPersonal(page, [personalRow(1, "INDEXED")], { duplicateOf: "p-1" });
  await page.route("**/api/documents/p-*/**", (route) => route.fulfill({ json: apiEnvelope([]) }));
  await page.goto("/personal-documents");
  await page.locator('input[type="file"]').setInputFiles({ name: "新しいメモ.txt", mimeType: "text/plain", buffer: Buffer.from("合成") });
  await page.getByRole("button", { name: /アップロードを開始|登録/ }).first().click();
  const row = page.getByRole("row", { name: /新しいメモ/ });
  await expect(row).toContainText("重複");
  await expect(page.getByText("1 件は、同じ内容の資料があるため取り込んでいません。")).toBeVisible();
  await expect(page.getByText(/取り込みを始めました/)).toHaveCount(0);
  await expect(page.getByRole("row", { name: /メモ A/ })).not.toContainText("重複");
  await expectNoPageOverflow(page);
  // 押しても取り込まない操作は出さない。
  await page.getByTestId("personal-documents-row-actions-p-2-trigger").click();
  await expect(page.getByRole("menuitem")).toHaveText(["削除"]);
  await page.keyboard.press("Escape");

  await row.getByRole("link", { name: "新しいメモ.txt" }).click();
  await expect(page.getByText("同じ内容の資料があるため、取り込んでいません")).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByRole("link", { name: "メモ A.txt" }).click();
  await expect(page).toHaveURL(/\/personal-documents\/p-1$/);
  await expect(page.getByText("同じ内容の資料があるため、取り込んでいません")).toHaveCount(0);
});

test("取り込みを飛ばした資料は、始めたと知らせず理由を出す", async ({ page }) => {
  await mockPersonal(page, [personalRow(1, "UPLOADED")]);
  await page.route("**/api/personal-documents/p-1/ingestion", (route) =>
    route.fulfill({ json: apiEnvelope({ id: "job-1", document_id: "p-1", status: "SKIPPED", phase: "PREPROCESS", skip_reason: "duplicate_content" }) }));
  await page.goto("/personal-documents");
  await page.getByTestId("personal-documents-row-actions-p-1-trigger").click();
  await page.getByRole("menuitem", { name: "取り込む" }).click();
  await expect(page.getByText("「メモ A.txt」は取り込んでいません。")).toBeVisible();
  await expect(page.getByText("同一内容の文書が既に登録されています。")).toBeVisible();
  await expect(page.getByText(/取り込みを始めました/)).toHaveCount(0);
});

test("資料が無いときと、上限に達したとき", { tag: "@responsive" }, async ({ page }) => {
  await mockPersonal(page, []);
  await page.goto("/personal-documents");
  await expect(page.getByText("個人用の資料はまだありません。")).toBeVisible();
  await expectNoPageOverflow(page);

  await mockPersonal(page, [personalRow(1, "INDEXED"), personalRow(2, "INDEXED")], { maxFiles: 2 });
  await page.reload();
  await expect(page.getByText("個人用の資料の上限に達しています。使わない資料を削除してください。")).toBeVisible();
  await expect(page.locator('input[type="file"]')).toBeDisabled();
});

test("残りの件数を超えて選ぶと、送る前に止まる", async ({ page }) => {
  const { calls } = await mockPersonal(page, [personalRow(1, "INDEXED")], { maxFiles: 2 });
  await page.goto("/personal-documents");
  await page.locator('input[type="file"]').setInputFiles(["a.txt", "b.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })));
  await expect(page.getByText(/あと 1 件・/)).toBeVisible();
  await page.getByRole("button", { name: /アップロードを開始|登録/ }).first().click({ force: true });
  expect(calls).toEqual([]);
});

test("SYSTEM_ADMIN は、持ち主が削除済みの資料を見つけて削除だけできる", { tag: "@responsive" }, async ({ page }) => {
  const rows = [
    personalRow(1, "ERROR", { owned: false, owner_display_name: "利用者 1" }),
    personalRow(2, "INDEXED", { owned: false, owner_deleted: true }),
    personalRow(3, "INDEXED", { owned: false, owner_deleted: true, owner_display_name: "利用者 3（削除済み）" }),
  ];
  const { lists } = await mockPersonal(page, rows, { admin: true, searchable: 0 });
  await page.goto("/personal-documents");
  await expect(page.getByRole("row", { name: /メモ A/ })).toContainText("利用者 1");
  await expect(page.getByRole("row", { name: /メモ B/ })).toContainText("（削除済みのユーザー）");
  await expect(page.getByRole("row", { name: /メモ C/ })).toContainText("利用者 3（削除済み）");
  await expectNoPageOverflow(page);
  await page.getByTestId("personal-documents-row-actions-p-1-trigger").click();
  await expect(page.getByRole("menuitem")).toHaveText(["削除"]);
  await page.keyboard.press("Escape");
  const sheet = page.getByRole("button", { name: /^絞り込み/ });
  if (await sheet.isVisible()) await sheet.click();
  await page.getByRole("combobox", { name: "利用者" }).click();
  await page.getByRole("option", { name: "持ち主は削除済み" }).click();
  await expect.poll(() => lists.some((item) => item.get("owner") === "deleted")).toBe(true);
  await expect(page.getByRole("row", { name: /メモ A/ })).toHaveCount(0);
});

test("取り込めなかった資料は、詳細に理由を出す", { tag: "@responsive" }, async ({ page }) => {
  await mockPersonal(page, [personalRow(1, "ERROR")]);
  await page.route("**/api/documents/p-1/**", (route) => route.fulfill({ json: apiEnvelope([]) }));
  await page.goto("/personal-documents/p-1");
  await expect(page.getByText("ファイルを読み取れませんでした。 処理の設定の変更は、管理者に依頼してください。")).toBeVisible();
  await expect(page.getByTestId("document-read-only")).not.toContainText("ナレッジベース");
  await expectNoPageOverflow(page);
});

// #7679: 抽出の確認で止める理由（表頭を推定できない Excel）があっても、個人用の資料は検索できるまで進める（D-7274）。
test("表頭を推定できなかった Excel は、詳細に知らせる", { tag: "@responsive" }, async ({ page }) => {
  await mockPersonal(page, [personalRow(1, "INDEXED", { file_name: "在庫の表.xlsx" }), personalRow(2, "INDEXED", { file_name: "備品の表.xlsx" })]);
  const recipe = (warnings: string[]) => ({
    recipe_id: "r-1", document_id: "p-1", slot_no: 1, status: "INDEXED", failed_phase: null, error_message: null, steps: [],
    processing_config: {}, effective_processing_config: {}, preprocess_artifact: null, active_extraction_recipe_id: null, active_chunk_set_id: null,
    chunk_count: 0, vector_count: 0, searchable: true, needs_reprocessing: false, review_warnings: warnings, created_at: TIME, updated_at: TIME,
  });
  const serve = (id: string, warnings: string[]) =>
    page.route(`**/api/documents/${id}/**`, (route) =>
      route.fulfill({ json: apiEnvelope(new URL(route.request().url()).pathname.endsWith("/recipes") ? [recipe(warnings)] : []) }));
  await serve("p-1", ["excel_header_low_confidence:シート A", "excel_header_low_confidence:シート B"]);
  await serve("p-2", []);
  await page.goto("/personal-documents/p-1");
  await expect(page.getByText("Excel の表頭を推定できませんでした")).toBeVisible();
  await expect(page.getByText(/シート「シート A、シート B」の列の名前/)).toBeVisible();
  await expectNoPageOverflow(page);

  await page.goto("/personal-documents/p-2");
  await expect(page.getByTestId("document-read-only")).toBeVisible();
  await expect(page.getByText("Excel の表頭を推定できませんでした")).toHaveCount(0);
});

// ---- 検索の切り替え ----

const PROFILE = { id: "bv-1", name: "プロファイル A", description: "", status: "ACTIVE", knowledge_base_count: 1, created_at: TIME, updated_at: TIME };

async function mockAnswering(page: Page) {
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/search-answer-profiles**", (route) => route.fulfill({ json: page1([PROFILE], 50) }));
  await page.route("**/api/search/stream", (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: 500, json: apiEnvelope(null) });
  });
  return bodies;
}

const LABEL = "個人用の資料も検索";
const USER = [PERSONAL, "menu.chat", "menu.search"];

test("RAG 検索の根拠は、個人用の資料だけに印を付ける", { tag: "@responsive" }, async ({ page }) => {
  await mockPersonal(page, [personalRow(1, "INDEXED")], { permissions: USER });
  const citation = (id: string, name: string, personal: boolean) => ({
    chunk_id: `${id}:0`, document_id: id, text: "合成の本文です。", score: 0.9, file_name: name, metadata: personal ? { personal: true } : {},
  });
  await openSearchAnswer(page, {
    profile: PROFILE,
    answer: "合成の回答",
    citations: [citation("p-1", "メモ A.txt", true), citation("d-1", "手引き A.txt", false)],
  });
  await page.locator("summary").filter({ hasText: "AI に渡した 2 件" }).click();
  await expect(page.getByText("個人用", { exact: true })).toHaveCount(1);
  await expect(page.getByText("個人用", { exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
});

test("RAG 検索の切り替え", { tag: "@responsive" }, async ({ page }) => {
  await mockPersonal(page, [personalRow(1, "INDEXED")], { permissions: USER });
  const bodies = await mockAnswering(page);
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /プロファイル A/);
  const toggle = page.getByRole("switch", { name: LABEL });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expectNoPageOverflow(page);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("合成の質問");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect.poll(() => bodies.at(-1)?.include_personal_documents).toBe(false);
});

test("検索できる資料が無い人・権限の無い人には、切り替えを出さない", async ({ page }) => {
  await mockPersonal(page, [personalRow(1, "PREPROCESSING")], { permissions: USER });
  await mockAnswering(page);
  const usage = page.waitForResponse("**/api/personal-documents/usage");
  await page.goto("/search");
  await usage;
  await expect(page.getByTestId("search-generate-answer")).toBeVisible();
  await expect(page.getByRole("switch", { name: LABEL })).toHaveCount(0);

  await mockPersonal(page, [personalRow(1, "INDEXED")], { permissions: ["menu.search"] });
  await page.reload();
  await expect(page.getByTestId("search-generate-answer")).toBeVisible();
  await expect(page.getByRole("switch", { name: LABEL })).toHaveCount(0);
});

test("資料を開いて戻っても、再読込しても、一覧の条件とページが残る（#7865）", { tag: "@responsive" }, async ({ page }) => {
  const rows = Array.from({ length: 120 }, (_, index) => personalRow(index + 1, "INDEXED", { file_name: `メモ ${index + 1}.txt` }));
  const { lists } = await mockPersonal(page, rows);
  await page.goto("/personal-documents");
  const search = page.getByRole("searchbox");
  await search.fill("メモ");
  await expect.poll(() => lists.some((params) => params.get("q") === "メモ")).toBe(true);
  await page.getByRole("button", { name: "次へ" }).click();
  const link = page.getByRole("link", { name: "メモ 110.txt", exact: true });
  await expect(link).toBeVisible();
  const expectKept = async () => {
    await expect(search).toHaveValue("メモ");
    await expect(link).toBeVisible();
  };
  await link.click();
  await expect(page).not.toHaveURL(/\/personal-documents$/);
  await page.goBack();
  await expectKept();
  await page.getByRole("link", { name: "メモ 110.txt", exact: true }).click();
  await page.getByRole("button", { name: /一覧へ戻る/ }).first().click();
  await expectKept();
  await page.reload();
  await expectKept();
});
