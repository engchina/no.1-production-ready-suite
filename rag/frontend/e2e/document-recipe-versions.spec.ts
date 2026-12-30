import { fulfillDocumentInspection } from "./document-inspection-mocks";
import { expect, type Page, type Route, test } from "./fixtures/test";
import { mockDatabaseReady, mockLocalAuth } from "./_helpers";

// 索引の版の履歴（#4170）。版の一覧・前の版へ戻す操作・版どうしの比較と、再取込の間の案内を確かめる。

const DOC_ID = "doc-recipe-versions";
const CONFLICT = "検索に使う版が変わりました。履歴を開き直してください。";

const ok = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });

function documentDetail(status: string) {
  return {
    id: DOC_ID,
    file_name: "synthetic.txt",
    status,
    category_name: null,
    content_type: "text/plain",
    file_size_bytes: 64,
    content_sha256: "a".repeat(64),
    duplicate_of_document_id: null,
    uploaded_at: "2026-06-18T00:00:00Z",
    indexed_at: null,
    object_storage_path: "local://synthetic.txt",
    error_message: null,
    extraction: {
      raw_text: "見出し A\n本文 B",
      document_type: "文書",
      confidence: 0.98,
      warnings: [],
      pages: [{ page_number: 1, width: 612, height: 792, element_ids: ["el-0"] }],
      elements: [
        {
          kind: "text",
          text: "本文 B",
          order: 0,
          element_id: "el-0",
          content_kind: "text",
          source_parser: "local_text_structure",
          page_number: 1,
          bbox: [0, 0, 100, 40],
          section_path: [],
          confidence: 0.98,
          metadata: {},
        },
      ],
      tables: [],
    },
    knowledge_bases: [],
    source_profile: null,
  };
}

function recipeView(state: MockState) {
  const processing = state.processing && !state.indexedBeforeJobEnds;
  const extract = processing ? "RUNNING" : "SUCCEEDED";
  const rest = processing ? "PENDING" : "SUCCEEDED";
  const step = (phase: string, status: string) => ({
    phase,
    status,
    started_at: null,
    finished_at: null,
    error_message: null,
  });
  return {
    recipe_id: "recipe-1",
    document_id: DOC_ID,
    slot_no: 1 as const,
    status: processing ? "INGESTING" : "INDEXED",
    failed_phase: null,
    processing_config: {},
    effective_processing_config: {},
    preprocess_artifact: null,
    active_extraction_recipe_id: "er-1",
    active_chunk_set_id: state.active,
    candidate_chunk_set_id: state.candidate ? "cs-4" : null,
    chunk_count: 12,
    vector_count: 12,
    config_revision: 1,
    materialized_revision: 1,
    searchable: true,
    needs_reprocessing: false,
    error_message: null,
    steps: [step("PREPROCESS", "SUCCEEDED"), step("EXTRACT", extract), step("CHUNK", rest), step("INDEX", rest)],
    created_at: "2026-06-18T00:00:00Z",
    updated_at: "2026-06-18T00:00:05Z",
    started_at: null,
    finished_at: null,
  };
}

function ingestionJob(state: MockState) {
  return {
    id: "job-1",
    document_id: DOC_ID,
    recipe_id: "recipe-1",
    status: state.processing ? "RUNNING" : "SUCCEEDED",
    phase: "EXTRACT",
    parser_profile: "generic",
    attempt_count: 1,
    max_attempts: 1,
    error_message: null,
    queued_at: "2026-06-18T00:00:00Z",
    started_at: "2026-06-18T00:00:01Z",
    finished_at: state.processing ? null : "2026-06-18T00:00:05Z",
  };
}

function versionHistory(state: MockState) {
  const quality = { risk_level: "low", page_count: 3, failed_segment_count: 0, low_confidence_count: 1 };
  const row = (version_no: number, chunk_count: number, text_chars: number) => {
    const chunk_set_id = `cs-${version_no}`;
    const serving = chunk_set_id === state.active;
    return {
      version_no,
      chunk_set_id,
      state: serving ? "serving" : "retained",
      operation: "REPROCESS",
      activated_at: "2026-06-18T00:00:00Z",
      restorable_until: serving ? null : "2026-06-25T00:00:00Z",
      chunk_count,
      text_chars,
      quality,
    };
  };
  return {
    versions: [
      ...(state.candidate
        ? [
            {
              ...row(4, 5, 500),
              state: "candidate",
              operation: null,
              activated_at: null,
              restorable_until: null,
              issues: ["text_decreased", "failed_segments", "high_risk"],
            },
          ]
        : []),
      ...(state.active === "cs-4" ? [row(4, 5, 500)] : []),
      row(3, 12, 1200),
      row(2, 15, 1500),
      {
        ...row(1, 10, 0),
        state: "expired",
        operation: "INITIAL",
        restorable_until: null,
        text_chars: null,
        quality: null,
      },
    ],
    active_chunk_set_id: state.active,
    switch_blocked_reason: state.processing ? "processing" : null,
    retention_days: 7,
    retained_versions: 1,
    discards_unpublished_result: state.discardsUnpublished,
  };
}

interface MockState {
  active: string;
  processing: boolean;
  conflict: boolean;
  /** 切替でレシピが索引済みになり、job だけがまだ RUNNING の間。 */
  indexedBeforeJobEnds: boolean;
  discardsUnpublished: boolean;
  /** 切り替えの確認を待つ版 4 がある。 */
  candidate: boolean;
  comparable: boolean;
  discards: string[];
  diffs: string[];
  activations: { path: string; body: unknown }[];
  searches: { query: string; filters: Record<string, string>; retrieval_only: boolean }[];
}

function newState(overrides: Partial<MockState> = {}): MockState {
  return { active: "cs-3", processing: false, conflict: false, indexedBeforeJobEnds: false, discardsUnpublished: false, candidate: false, comparable: true, discards: [], diffs: [], activations: [], searches: [], ...overrides };
}

async function mockWorkspace(page: Page, state: MockState) {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/knowledge-bases**", (route) =>
    route.fulfill(ok({ items: [], total: 0, limit: 100, offset: 0, has_next: false })),
  );
  await page.route("**/api/search", async (route) => {
    const body = route.request().postDataJSON();
    state.searches.push(body);
    const chunkSetId = body.filters.chunk_set_id;
    return route.fulfill(
      ok({
        answer: "",
        citations: [
          {
            document_id: DOC_ID,
            chunk_id: `${chunkSetId}:0`,
            text: `${chunkSetId} の本文`,
            score: 0.9,
            rerank_score: 0.9,
            file_name: "synthetic.txt",
            category_name: null,
            metadata: {},
          },
        ],
        trace_id: "trace",
        guardrail_warnings: [],
        elapsed_ms: 1,
        diagnostics: {},
      }),
    );
  });
  await page.route(`**/api/documents/${DOC_ID}**`, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/versions")) return route.fulfill(ok(versionHistory(state)));
    if (path.endsWith("/chunk-set-diff")) {
      const query = new URL(route.request().url()).searchParams;
      state.diffs.push(`${query.get("base_chunk_set_id")}→${query.get("target_chunk_set_id")}`);
      return route.fulfill(ok({ added: 1, removed: 8, unchanged: 4, comparable: state.comparable }));
    }
    if (route.request().method() === "DELETE") {
      state.discards.push(path);
      if (state.conflict) {
        return route.fulfill({
          status: 404,
          json: { data: null, error_messages: ["指定の版が見つかりません。"], warning_messages: [] },
        });
      }
      state.candidate = false;
      return route.fulfill(ok(recipeView(state)));
    }
    if (path.endsWith("/activate")) {
      state.activations.push({ path, body: route.request().postDataJSON() });
      if (state.conflict) {
        return route.fulfill({
          status: 409,
          json: { data: null, error_messages: [CONFLICT], warning_messages: [] },
        });
      }
      state.active = path.split("/").at(-2) as string;
      state.candidate = false;
      return route.fulfill(ok(recipeView(state)));
    }
    if (path.endsWith("/recipes")) return route.fulfill(ok([recipeView(state)]));
    if (path.endsWith("/ingestion-jobs")) return route.fulfill(ok([ingestionJob(state)]));
    if (/\/(ingestion-jobs|ingestion-segments|chunk-sets|chunks|knowledge-bases)$/.test(path)) {
      return route.fulfill(ok([]));
    }
    if (path.endsWith(`/documents/${DOC_ID}`)) return route.fulfill(ok(documentDetail("INDEXED")));
    if (path.endsWith("/extraction-view")) {
      return fulfillDocumentInspection(route, ok(documentDetail("INDEXED").extraction));
    }
    return route.fulfill({ status: 404, json: { data: null, error_messages: ["not found"], warning_messages: [] } });
  });
}

/** 狭い画面では、操作の段を増やさないように履歴を「その他の操作」に入れる。 */
async function clickHistory(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 640) {
    await expect(page.getByRole("button", { name: "索引の版の履歴" })).toHaveCount(0);
    await page.getByTestId("document-recipe-actions-more").click();
    await page.getByRole("menuitem", { name: "索引の版の履歴" }).click();
    return;
  }
  await page.getByRole("button", { name: "索引の版の履歴" }).click();
}

async function openHistory(page: Page) {
  await page.goto(`/documents/${DOC_ID}`);
  await clickHistory(page);
  const sheet = page.getByRole("dialog", { name: "索引の版の履歴" });
  await expect(sheet).toBeVisible();
  return sheet;
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return dialog ? dialog.scrollWidth - dialog.clientWidth : 0;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function chooseVersionAction(page: Page, version: number, name: string) {
  await page.getByTestId(`recipe-version-actions-${version}`).getByRole("button").click();
  await page.getByRole("menuitem", { name }).click();
}

test.describe("索引の版の履歴", { tag: "@responsive" }, () => {
  test("使用中・戻せる版・期限を過ぎた版を区別し、戻せない理由を示す", async ({ page }) => {
    await mockWorkspace(page, newState());
    const sheet = await openHistory(page);
    const rows = sheet.getByRole("row");
    await expect(rows.filter({ hasText: "版 3" })).toContainText("検索に使用中");
    await expect(rows.filter({ hasText: "版 2" })).toContainText("戻せます");
    await expect(rows.filter({ hasText: "版 1" })).toContainText("期限切れ");
    await expect(sheet.getByTestId("recipe-version-actions-1")).toHaveCount(0);
    await expect(sheet.getByTestId("recipe-version-actions-3")).toHaveCount(0);
    await expect(sheet).toContainText("直前の 1 版に、7 日以内なら戻せます。");
    // 狭い幅の補足は、項目の途中で折り返さない（1 項目 = 1 行の矩形）。表も横にはみ出さない。
    const brokenItems = await sheet
      .locator("[data-table-narrow-summary-item] > .tnum")
      .evaluateAll((items) => items.filter((item) => item.getClientRects().length > 1).length);
    expect(brokenItems).toBe(0);
    const table = await sheet.getByRole("table").evaluate((element) => {
      const scroller = element.parentElement!;
      return scroller.scrollWidth - scroller.clientWidth;
    });
    expect(table).toBeLessThanOrEqual(1);
    await expectNoHorizontalOverflow(page);
    // 閉じたら、履歴を開いた操作へフォーカスを戻す。
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("document-recipe-actions").locator(":focus")).toHaveCount(1);
    // もう一度開ける（閉じた sheet は画面の外に残り、試験の終わりの表の検査に掛かるので、開いた状態で終える）。
    await clickHistory(page);
    await expect(sheet.getByTestId("recipe-version-scroll-region")).toBeInViewport({ ratio: 1 });
  });

  test("版が多いとき、一覧はシートの下端まで伸び、比較を開くと比較の場所を空ける", async ({ page }, testInfo) => {
    const state = newState();
    await mockWorkspace(page, state);
    await page.route("**/recipes/recipe-1/versions", (route) => {
      const history = versionHistory(state);
      const expired = history.versions.at(-1)!;
      const older = Array.from({ length: 60 }, (_, index) => ({ ...expired, chunk_set_id: `cs-old-${index}`, version_no: -index }));
      return route.fulfill(ok({ ...history, versions: [...history.versions, ...older] }));
    });
    const sheet = await openHistory(page);
    const list = sheet.getByTestId("recipe-version-scroll-region");
    const pager = sheet.locator("nav[data-pagination]");
    await expect(pager).toContainText("63 件");
    const below = async () => {
      const [box, end] = [await sheet.boundingBox(), await pager.boundingBox()];
      return Math.round(box!.y + box!.height - end!.y - end!.height);
    };
    const tall = (await list.boundingBox())!.height;
    if (testInfo.project.name === "desktop") {
      await expect.poll(below).toBeLessThanOrEqual(24);
      expect(await below()).toBeGreaterThanOrEqual(0);
    }
    await page.screenshot({ path: testInfo.outputPath("versions-full.png") });
    await chooseVersionAction(page, 2, "使用中の版と比べる");
    await expect(sheet.getByTestId("recipe-version-comparison")).toBeVisible();
    if (testInfo.project.name === "desktop") {
      await expect.poll(async () => (await list.boundingBox())!.height).toBeLessThan(tall);
    }
  });

  test("確認の後に、見ていた版を添えて前の版に戻す", async ({ page }) => {
    const state = newState();
    await mockWorkspace(page, state);
    const sheet = await openHistory(page);
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await page.getByRole("menuitem", { name: "この版に戻す" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("検索に使う版がすぐに切り替わります。");
    expect(state.activations).toEqual([]);
    await dialog.getByRole("button", { name: "この版に戻す" }).click();

    await expect(sheet.getByRole("row").filter({ hasText: "版 2" })).toContainText("検索に使用中");
    await expect(sheet.getByRole("row").filter({ hasText: "版 3" })).toContainText("戻せます");
    expect(state.activations).toEqual([
      {
        path: `/api/documents/${DOC_ID}/recipes/recipe-1/versions/cs-2/activate`,
        body: { expected_active_chunk_set_id: "cs-3" },
      },
    ]);
  });

  test("ほかの切り替えが先に入った失敗を履歴の中に示す", async ({ page }) => {
    await mockWorkspace(page, newState({ conflict: true }));
    const sheet = await openHistory(page);
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await page.getByRole("menuitem", { name: "この版に戻す" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "この版に戻す" }).click();
    await expect(sheet.getByRole("alert")).toContainText("検索に使う版が変わりました");
  });

  test("2 つの版の件数と、同じ質問の検索結果を横に並べる", async ({ page }) => {
    const state = newState();
    await mockWorkspace(page, state);
    const sheet = await openHistory(page);
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await page.getByRole("menuitem", { name: "使用中の版と比べる" }).click();

    const comparison = sheet.getByTestId("recipe-version-comparison");
    await expect(comparison.getByRole("row").filter({ hasText: "Chunk 数" })).toContainText("12（−3）");
    await expect(comparison.getByRole("row").filter({ hasText: "本文の文字数" })).toContainText("1,200（−300）");
    await comparison.getByLabel("比較する質問").fill("見出しの説明は何ですか？");
    await comparison.getByRole("button", { name: "比較", exact: true }).click();
    await expect(comparison).toContainText("cs-2 の本文");
    await expect(comparison).toContainText("cs-3 の本文");
    expect(state.searches.map((search) => search.filters.chunk_set_id).sort()).toEqual(["cs-2", "cs-3"]);
    expect(state.searches.every((search) => search.retrieval_only)).toBe(true);
    await expectNoHorizontalOverflow(page);
  });

  test("再取込の間は使用中の版と作成中の版を示し、戻す操作を止める", async ({ page }) => {
    await mockWorkspace(page, newState({ processing: true }));
    await page.goto(`/documents/${DOC_ID}`);
    const notice = page.getByTestId("recipe-version-in-progress");
    await expect(notice).toContainText("検索に使用中: 版 3（Chunk 12 件）");
    await expect(notice).toContainText("作成中: 新しい版（抽出を処理中）");

    await clickHistory(page);
    const sheet = page.getByRole("dialog", { name: "索引の版の履歴" });
    await expect(sheet).toContainText("取込の処理が終わるまで切り替えられません");
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await expect(page.getByRole("menuitem", { name: "この版に戻す" })).toBeDisabled();
  });

  test("履歴を開いたまま再取込が終わると、使用中の版と戻す操作が今の状態になる", async ({ page }) => {
    const state = newState({ active: "cs-2", processing: true });
    await mockWorkspace(page, state);
    const sheet = await openHistory(page);
    await expect(sheet).toContainText("取込の処理が終わるまで切り替えられません");
    await expect(sheet.getByRole("row").filter({ hasText: "版 2" })).toContainText("検索に使用中");

    // レシピは切替で先に索引済みになり、job の完了は少し後に書かれる。
    const versionReads: number[] = [];
    page.on("response", (response) => {
      if (response.url().endsWith("/versions")) versionReads.push(response.status());
    });
    state.active = "cs-3";
    state.indexedBeforeJobEnds = true;
    await expect(sheet.getByRole("row").filter({ hasText: "版 3" })).toContainText("検索に使用中");
    await expect(sheet).toContainText("取込の処理が終わるまで切り替えられません");
    state.processing = false;
    await expect(sheet).not.toContainText("取込の処理が終わるまで切り替えられません");
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await expect(page.getByRole("menuitem", { name: "この版に戻す" })).toBeEnabled();
    // 状態が変わったときだけ読み直す（一定の間隔では読まない）。
    expect(versionReads.length).toBeLessThanOrEqual(4);
  });

  test("比べた結果を出したまま戻しても、使用中の表示が今の版に付く", async ({ page }) => {
    await mockWorkspace(page, newState());
    const sheet = await openHistory(page);
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await page.getByRole("menuitem", { name: "使用中の版と比べる" }).click();
    const comparison = sheet.getByTestId("recipe-version-comparison");
    await comparison.getByLabel("比較する質問").fill("見出しの説明は何ですか？");
    await comparison.getByRole("button", { name: "比較", exact: true }).click();
    await expect(comparison.getByRole("heading", { name: "版 3（検索に使用中）", exact: true })).toBeVisible();

    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await page.getByRole("menuitem", { name: "この版に戻す" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "この版に戻す" }).click();

    await expect(comparison.getByRole("heading", { name: "版 2（検索に使用中）", exact: true })).toBeVisible();
    await expect(comparison.getByRole("heading", { name: "版 3", exact: true })).toBeVisible();
    await expect(comparison).toContainText("cs-3 の本文");
  });

  test("未公開の結果を使わなくなるときだけ、戻す確認で知らせる", async ({ page }) => {
    const state = newState();
    await mockWorkspace(page, state);
    const note = "作成中の版は破棄され、元に戻せません";
    const sheet = await openHistory(page);
    const openConfirm = async () => {
      await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
      await page.getByRole("menuitem", { name: "この版に戻す" }).click();
      return page.getByRole("alertdialog");
    };
    let dialog = await openConfirm();
    await expect(dialog).toContainText("検索に使う版がすぐに切り替わります");
    await expect(dialog).not.toContainText(note);
    await dialog.getByRole("button", { name: "キャンセル" }).click();

    state.discardsUnpublished = true;
    await page.reload();
    await clickHistory(page);
    dialog = await openConfirm();
    await expect(dialog).toContainText(note);
  });

  test("確認待ちの版と検査の問題を示し、確認の後に切り替える", async ({ page }) => {
    const state = newState({ candidate: true });
    await mockWorkspace(page, state);
    await page.goto(`/documents/${DOC_ID}`);
    const notice = page.getByTestId("recipe-version-in-progress");
    await expect(notice).toContainText("検索に使用中: 版 3（Chunk 12 件）");
    await expect(notice).toContainText("確認待ち: 版 4（Chunk 5 件）");
    await expect(notice).toContainText("本文が大幅に減少、失敗した区間あり、品質のリスクが高い");
    // 問題の語句の途中で折り返さない。
    expect(
      await notice
        .locator(".whitespace-nowrap")
        .evaluateAll((items) => items.filter((item) => item.getClientRects().length > 1).length),
    ).toBe(0);

    await notice.getByRole("button", { name: "版を確認" }).click();
    const sheet = page.getByRole("dialog", { name: "索引の版の履歴" });
    const row = sheet.getByRole("row").filter({ hasText: "版 4" });
    await expect(row).toContainText("確認待ち");
    await expect(row).toContainText("本文が大幅に減少");
    await expect(sheet).toContainText("確認待ちの版があるため戻せません。");
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await expect(page.getByRole("menuitem", { name: "この版に戻す" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expectNoHorizontalOverflow(page);

    await chooseVersionAction(page, 4, "この版に切り替える");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("版 4 に切り替えますか？");
    await expect(dialog).toContainText("検索に使う版がすぐに切り替わります。");
    expect(state.activations).toEqual([]);
    await dialog.getByRole("button", { name: "この版に切り替える" }).click();
    await expect(row).toContainText("検索に使用中");
    expect(state.activations).toEqual([
      {
        path: `/api/documents/${DOC_ID}/recipes/recipe-1/versions/cs-4/activate`,
        body: { expected_active_chunk_set_id: "cs-3" },
      },
    ]);
    await expect(sheet).not.toContainText("確認待ち");
    // 開いたボタンは無くなるので、フォーカスはレシピの操作へ戻る。
    await sheet.getByRole("button", { name: "閉じる" }).first().click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("document-recipe-actions").locator(":focus")).toHaveCount(1);
    await clickHistory(page);
    await expect(sheet.getByTestId("recipe-version-scroll-region")).toBeInViewport({ ratio: 1 });
  });

  test("確認待ちの版を、確認の後に破棄する", async ({ page }) => {
    const state = newState({ candidate: true });
    await mockWorkspace(page, state);
    const sheet = await openHistory(page);
    await chooseVersionAction(page, 4, "この版を破棄");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("版 4 を破棄しますか？");
    await expect(dialog).toContainText("元に戻せません。");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    expect(state.discards).toEqual([]);

    await chooseVersionAction(page, 4, "この版を破棄");
    await dialog.getByRole("button", { name: "この版を破棄" }).click();
    await expect(sheet.getByRole("row").filter({ hasText: "版 4" })).toHaveCount(0);
    expect(state.discards).toEqual([`/api/documents/${DOC_ID}/recipes/recipe-1/versions/cs-4`]);
    await sheet.getByTestId("recipe-version-actions-2").getByRole("button").click();
    await expect(page.getByRole("menuitem", { name: "この版に戻す" })).toBeEnabled();
  });

  test("切り替えと破棄の失敗を履歴の中に示す", async ({ page }) => {
    await mockWorkspace(page, newState({ candidate: true, conflict: true }));
    const sheet = await openHistory(page);
    await chooseVersionAction(page, 4, "この版に切り替える");
    await page.getByRole("alertdialog").getByRole("button", { name: "この版に切り替える" }).click();
    await expect(sheet.getByRole("alert")).toContainText("検索に使う版が変わりました");
    await chooseVersionAction(page, 4, "この版を破棄");
    await page.getByRole("alertdialog").getByRole("button", { name: "この版を破棄" }).click();
    // 前の操作の失敗は残さない。
    await expect(sheet.getByRole("alert")).toHaveCount(1);
    await expect(sheet.getByRole("alert")).toContainText("指定の版が見つかりません。");
  });

  test("再取込の間は確認待ちの版へ切り替えず、破棄はできる", async ({ page }) => {
    await mockWorkspace(page, newState({ candidate: true, processing: true }));
    await page.goto(`/documents/${DOC_ID}`);
    const notice = page.getByTestId("recipe-version-in-progress");
    await expect(notice).toContainText("確認待ち: 版 4（Chunk 5 件）");
    await expect(notice).toContainText("作成中: 新しい版（抽出を処理中）");
    await clickHistory(page);
    await page.getByTestId("recipe-version-actions-4").getByRole("button").click();
    await expect(page.getByRole("menuitem", { name: "この版に切り替える" })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "この版を破棄" })).toBeEnabled();
  });

  test("確認待ちの版と使用中の版の、増えた・消えた・同じ Chunk の数を比べる", async ({ page }) => {
    const state = newState({ candidate: true });
    await mockWorkspace(page, state);
    const sheet = await openHistory(page);
    await chooseVersionAction(page, 4, "使用中の版と比べる");
    const comparison = sheet.getByTestId("recipe-version-comparison");
    const value = (label: string) =>
      comparison.getByRole("row").filter({ hasText: label }).getByRole("cell").last();
    await expect(value("増えた Chunk")).toHaveText("1");
    await expect(value("消えた Chunk")).toHaveText("8");
    await expect(value("同じ Chunk")).toHaveText("4");
    expect(state.diffs).toEqual(["cs-3→cs-4"]);
    await comparison.getByLabel("比較する質問").fill("見出しの説明は何ですか？");
    await comparison.getByRole("button", { name: "比較", exact: true }).click();
    await expect(comparison.getByRole("heading", { name: "版 4（確認待ち）", exact: true })).toBeVisible();
    await expect(comparison).toContainText("cs-4 の本文");
    await expectNoHorizontalOverflow(page);
  });

  test("本文の記録が無い版では、Chunk の差を記録なしにする", async ({ page }) => {
    await mockWorkspace(page, newState({ candidate: true, comparable: false }));
    const sheet = await openHistory(page);
    await chooseVersionAction(page, 4, "使用中の版と比べる");
    const row = sheet.getByRole("row").filter({ hasText: "増えた Chunk" });
    await expect(row).toContainText("記録なし");
  });
});
