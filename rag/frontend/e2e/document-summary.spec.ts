import { emptyDocumentSections } from "./document-inspection-mocks";
import { expect, type Page, test } from "./fixtures/test";
import { documentKnowledgeBases, expectNoPageOverflow, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// Issue 4793: 文書の詳細の「文書の要約」。取込の後に 1 文書 1 回の LLM で作った説明を出し、
// まだ無い・失敗した要約は「要約を作る」「作り直す」で作れる（内容は合成）。

const DOC_ID = "doc-summary";
const SUMMARY_URL = `**/api/documents/${DOC_ID}/summary`;
const ok = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });

const READY = {
  status: "ready",
  generating: false,
  text: "架空の装置 A の点検の手順書です。月に 1 回の点検の項目と、結果の記録の方法を定めています。",
  topics: ["架空の装置 A", "点検の手順", "記録の方法"],
  input_truncated: true,
  failure_code: null,
  generated_at: "2026-11-10T03:00:00Z",
};

function recipe(indexed: boolean) {
  const status = indexed ? "SUCCEEDED" : "PENDING";
  return {
    recipe_id: "recipe-1",
    document_id: DOC_ID,
    slot_no: 1,
    status: indexed ? "INDEXED" : "UPLOADED",
    failed_phase: null,
    processing_config: {},
    effective_processing_config: {},
    preprocess_artifact: null,
    // 抽出の確認の欄は対象外なので、抽出の版は持たせない。
    active_extraction_recipe_id: null,
    active_chunk_set_id: indexed ? "chunks-1" : null,
    chunk_count: indexed ? 4 : 0,
    vector_count: indexed ? 4 : 0,
    config_revision: 1,
    materialized_revision: indexed ? 1 : null,
    searchable: indexed,
    needs_reprocessing: false,
    error_message: null,
    steps: ["PREPROCESS", "EXTRACT", "CHUNK", "INDEX"].map((phase) => ({
      phase,
      status,
      started_at: null,
      finished_at: null,
      error_message: null,
    })),
    created_at: "2026-11-10T00:00:00Z",
    updated_at: "2026-11-10T00:00:05Z",
    started_at: null,
    finished_at: null,
  };
}

const KNOWLEDGE_BASE = { id: "kb-1", name: "ナレッジベース A", status: "ACTIVE", description: null, document_count: 1 };

/** `recipesReady` / `knowledgeBasesReady` を渡すと、解決するまで処理レシピ / ナレッジベースの候補の応答を返さない。 */
async function gotoDocument(
  page: Page,
  { indexed = true, recipesReady, knowledgeBasesReady, recipes = [recipe(indexed)] }: {
    indexed?: boolean;
    recipesReady?: Promise<void>;
    knowledgeBasesReady?: Promise<void>;
    recipes?: ReturnType<typeof recipe>[];
  } = {}
) {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/knowledge-bases**", async (route) => {
    await knowledgeBasesReady;
    await route.fulfill(ok({ items: [KNOWLEDGE_BASE], total: 1, limit: 200, offset: 0, has_next: false }));
  });
  await page.route(`**/api/documents/${DOC_ID}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/summary")) return route.fallback();
    if (path.endsWith("/chunk-window")) {
      return route.fulfill(ok({
        items: [], total: 0, offset: 0, limit: 25, complete: true, scope_status: "exact",
        document_total: 0, derived_items: [], derived_total: 0, derived_offset: 0,
      }));
    }
    if (path.endsWith("/knowledge-bases")) return route.fulfill(ok(documentKnowledgeBases([KNOWLEDGE_BASE])));
    if (path.endsWith("/sections")) return route.fulfill(ok(emptyDocumentSections(DOC_ID)));
    if (path.endsWith("/recipes")) {
      await recipesReady;
      return route.fulfill(ok(recipes));
    }
    if (path.includes("/content")) {
      return route.fulfill({ status: 200, contentType: "text/plain", body: "合成の本文" });
    }
    return route.fulfill(ok([]));
  });
  await page.route(`**/api/documents/${DOC_ID}`, (route) =>
    route.fulfill(
      ok({
        id: DOC_ID,
        file_name: "sample-procedure.txt",
        status: indexed ? "INDEXED" : "UPLOADED",
        category_name: null,
        content_type: "text/plain",
        file_size_bytes: 64,
        content_sha256: "a".repeat(64),
        duplicate_of_document_id: null,
        uploaded_at: "2026-11-10T00:00:00Z",
        indexed_at: indexed ? "2026-11-10T00:00:05Z" : null,
        object_storage_path: "local://sample-procedure.txt",
        error_message: null,
        knowledge_bases: [KNOWLEDGE_BASE],
        source_profile: null,
      })
    )
  );
  await page.goto(`/documents/${DOC_ID}`);
}

async function openDocument(page: Page, options?: Parameters<typeof gotoDocument>[1]) {
  await gotoDocument(page, options);
  await page.locator("#inspector-tab-derived").click();
  return page.getByTestId("document-derived-chunks").getByTestId("document-summary");
}

test("作成済みの要約は、文・話題の語・作成日時・切り詰めの注記を出す", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await page.route(SUMMARY_URL, (route) => route.fulfill(ok({ enabled: true, summary: READY })));
  const panel = await openDocument(page);

  await expect(panel.getByRole("heading", { name: "文書の要約", exact: true })).toBeVisible();
  await expect(panel.getByText("原文ではありません", { exact: false })).toBeVisible();
  await expect(panel.getByTestId("document-summary-text")).toHaveText(READY.text);
  await expect(panel.getByRole("list", { name: "主な話題", exact: true }).getByRole("listitem")).toHaveText(READY.topics);
  await expect(panel.getByText("長い文書のため、先頭の本文と見出しの一覧から作りました。", { exact: false })).toBeVisible();
  await expect(panel.getByRole("button", { name: "作り直す", exact: true })).toBeEnabled();
  await expectNoPageOverflow(page);
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: testInfo.outputPath(`document-summary-ready-${testInfo.project.name}.png`) });
});

test("読み込み中はタブを出さず、出した後はタブの位置を動かさない（#7089）", { tag: "@responsive" }, async ({ page }) => {
  let releaseRecipes: () => void = () => {};
  let releaseKnowledgeBases: () => void = () => {};
  await page.route(SUMMARY_URL, (route) => route.fulfill(ok({ enabled: true, summary: READY })));
  await gotoDocument(page, {
    recipesReady: new Promise<void>((resolve) => (releaseRecipes = resolve)),
    knowledgeBasesReady: new Promise<void>((resolve) => (releaseKnowledgeBases = resolve)),
  });
  const tab = page.locator("#inspector-tab-derived");
  await expect(page.getByTestId("document-detail-loading")).toBeVisible();
  await expect(page.getByRole("heading", { name: "sample-procedure.txt" })).toHaveCount(0);
  await expect(tab).toHaveCount(0);

  releaseRecipes();
  await expect(page.getByTestId("knowledge-base-scope-loading")).toBeVisible();
  await tab.hover();
  const before = await tab.boundingBox();
  await page.mouse.down();
  releaseKnowledgeBases();
  await expect(page.getByTestId("knowledge-base-scope-loading")).toHaveCount(0);
  await expect(page.getByTestId("knowledge-base-scope-picker").getByRole("listitem")).toHaveText([KNOWLEDGE_BASE.name]);
  // 「必須」の印でラベルの行が 2px 高くなる分だけは許す。
  expect(Math.abs((await tab.boundingBox())!.y - before!.y)).toBeLessThanOrEqual(2);
  await page.mouse.up();
  await expect(tab).toHaveAttribute("aria-selected", "true");
});

test("処理レシピの取得に失敗した画面で選んだ「要約」は、再試行で読み込んだ後も選んだまま（#7070）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await page.route(SUMMARY_URL, (route) => route.fulfill(ok({ enabled: true, summary: READY })));
  const second = { ...recipe(true), recipe_id: "recipe-2", slot_no: 2, active_chunk_set_id: "chunks-2" };
  await gotoDocument(page, { recipes: [recipe(true), second] });
  // 後から足した route が先に当たる。404 は自動で再試行しないので、失敗の表示がすぐ出る。
  const recipesUrl = `**/api/documents/${DOC_ID}/recipes`;
  await page.route(recipesUrl, (route) =>
    route.fulfill({ status: 404, json: { data: null, error_messages: ["レシピを取得できません。"], warning_messages: [] } })
  );
  await page.reload();
  const tab = page.locator("#inspector-tab-derived");
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");

  await page.unroute(recipesUrl);
  await page.getByRole("button", { name: "再試行", exact: true }).click();
  const panel = page.getByTestId("document-derived-chunks").getByTestId("document-summary");
  await expect(page).toHaveURL(/[?&]recipe=recipe-1/);
  await expect(panel.getByTestId("document-summary-text")).toHaveText(READY.text);
  await expect(tab).toHaveAttribute("aria-selected", "true");

  // 別のレシピへ切り替えたときは、今までどおり「チャンク」に戻る。
  if (testInfo.project.name === "mobile") {
    await page.getByRole("combobox", { name: "表示するレシピ" }).click();
    await page.getByRole("option", { name: /^レシピ2/ }).click();
  } else {
    await page.getByRole("button", { name: /^レシピ2/ }).click();
  }
  await expect(page).toHaveURL(/[?&]recipe=recipe-2/);
  await expect(page.locator("#inspector-tab-chunks")).toHaveAttribute("aria-selected", "true");
});

test("まだ無い要約は「要約を作る」で作り、作成中と結果を同じ節に出す", { tag: "@responsive" }, async ({ page }) => {
  let state: Record<string, unknown> = { enabled: true, summary: null };
  let release: () => void = () => {};
  const posted: string[] = [];
  await page.route(SUMMARY_URL, async (route) => {
    if (route.request().method() === "POST") {
      posted.push(route.request().url());
      await new Promise<void>((resolve) => (release = resolve));
      state = { enabled: true, summary: { ...READY, input_truncated: false } };
    }
    await route.fulfill(ok(state));
  });
  const panel = await openDocument(page);

  await expect(panel.getByTestId("document-summary-empty")).toHaveText(
    "要約はありません。「要約を作る」で作成できます。"
  );
  await panel.getByRole("button", { name: "要約を作る", exact: true }).click();
  // 作成中は節の中に 1 つだけ進行を出し、ボタンは押せない。まだ無い旨の文は消す。
  await expect(panel.getByTestId("document-summary-generating")).toBeVisible();
  await expect(panel.getByTestId("document-summary-empty")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "要約を作る", exact: true })).toBeDisabled();
  await expectNoPageOverflow(page);
  release();
  await expect(panel.getByTestId("document-summary-text")).toHaveText(READY.text);
  await expect(panel.getByTestId("document-summary-generating")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "作り直す", exact: true })).toBeEnabled();
  expect(posted).toHaveLength(1);
});

test("一文が入力上限を超えた要約は理由を表示する", { tag: "@responsive" }, async ({ page }) => {
  await page.route(SUMMARY_URL, (route) => route.fulfill(ok({
    enabled: true,
    summary: { ...READY, status: "failed", text: null, topics: [], failure_code: "input_too_large" },
  })));
  const panel = await openDocument(page);
  await expect(panel.getByText("本文の一文が要約の入力上限を超えています。")).toBeVisible();
});

test("失敗した要約は理由と作り直しを示し、作成中は読み直して結果に替わる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let state: Record<string, unknown> = {
    enabled: true,
    summary: { ...READY, status: "failed", text: null, topics: [], input_truncated: false, failure_code: "timeout", generated_at: null },
  };
  await page.route(SUMMARY_URL, async (route) => {
    if (route.request().method() === "POST") {
      // 作り直しは受け付け、結果は読み直しで届く（別の画面・取込の後段が作っている途中と同じ状態）。
      state = { enabled: true, summary: { ...READY, status: "pending", generating: true, text: null, topics: [], generated_at: null } };
      await route.fulfill(ok(state));
      state = { enabled: true, summary: READY };
      return;
    }
    await route.fulfill(ok(state));
  });
  const panel = await openDocument(page);

  const failure = panel.getByRole("status").or(panel.getByRole("alert")).filter({ hasText: "文書の要約を作成できませんでした" });
  await expect(failure).toContainText("時間の上限までに作成が終わりませんでした。");
  await expect(failure).toContainText("取込は完了しました。「作り直す」で再試行できます。");
  await panel.screenshot({ path: testInfo.outputPath(`document-summary-failed-${testInfo.project.name}.png`) });
  await panel.getByRole("button", { name: "作り直す", exact: true }).click();
  // 作成中の応答の後は、定期の読み直しで結果に替わる。
  await expect(panel.getByTestId("document-summary-text")).toHaveText(READY.text, { timeout: 10_000 });
  await expect(failure).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("無効の設定と取込の前の文書では、作る操作を出さずに理由を示す", async ({ page }) => {
  await page.route(SUMMARY_URL, (route) => route.fulfill(ok({ enabled: false, summary: null })));
  let panel = await openDocument(page);
  await expect(panel.getByTestId("document-summary-empty")).toContainText("文書の要約は無効です。");
  await expect(panel.getByRole("button")).toHaveCount(0);

  await page.unroute(SUMMARY_URL);
  await page.route(SUMMARY_URL, (route) => route.fulfill(ok({ enabled: true, summary: null })));
  panel = await openDocument(page, { indexed: false });
  await expect(panel.getByTestId("document-summary-empty")).toHaveText(
    "取込後に要約を作成します。"
  );
  await expect(panel.getByRole("button")).toHaveCount(0);
});

test("要約を読み込めないときは、節の中で失敗と再試行を出す", async ({ page }) => {
  let fail = true;
  await page.route(SUMMARY_URL, (route) =>
    fail
      ? route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の読み込みの失敗"], warning_messages: [] } })
      : route.fulfill(ok({ enabled: true, summary: READY }))
  );
  const panel = await openDocument(page);
  const retry = panel.getByRole("button", { name: "再試行", exact: true });
  await expect(retry).toBeVisible({ timeout: 15_000 });
  fail = false;
  await retry.click();
  await expect(panel.getByTestId("document-summary-text")).toHaveText(READY.text);
});
