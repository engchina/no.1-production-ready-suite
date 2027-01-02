import { expect, test, type Locator, type Page, type Route } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { chooseSelectFieldOption } from "./_helpers/select-field";
import { closeListToolbarFilters, listToolbarUsesSheet, openListToolbarFilters } from "./_helpers/db-object-toolbar";
import {
  findClippedPlaceholders,
  findToolbarFieldWidthMismatch,
  findToolbarMisalignment,
  jumpToPage,
  measureHorizontalOverflow, measureMainList } from "../../../../platform/packages/ui/e2e/layout-checks";

/**
 * フィードバック管理（#968）: 履歴検索のフォーカス・数値欄のキーボード入力・Select AI feedback の登録先。
 */

function envelope(route: Route, data: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ data }) });
}

function feedbackItem(id: string, question: string) {
  return {
    id,
    question,
    profile_id: "sales",
    profile_name: "売上",
    profile_category: "販売",
    generated_sql: "SELECT TOTAL_AMOUNT FROM SALES",
    executable_sql: "SELECT TOTAL_AMOUNT FROM SALES",
    feedback_rating: "good",
    feedback_comment: "",
    admin_feedback_rating: null,
    admin_feedback_content: "",
    admin_review_etag: "v1",
    created_at: "2026-07-19T00:00:00Z",
    feedback_updated_at: "2026-07-19T00:00:00Z",
    elapsed_ms: 120,
  };
}

interface MockState {
  feedbackQueries: string[];
  feedbackRequests: URL[];
  vectorIndexPayload: unknown;
  adminReviewPayload: Record<string, unknown> | null;
  selectAiFeedbackRequests: URL[];
}

interface MockOptions {
  feedbackDelayMs?: number;
  /** 指定するとフィードバック履歴をこの一覧から limit / offset で返す（#1764 / #1891）。 */
  items?: () => Array<Record<string, unknown> & { question: string }>;
  /** フィードバック履歴の応答を待たせる（読み込み中の表示を確かめる）。 */
  feedbackGate?: () => Promise<void> | undefined;
  /** Select AI feedback の件数（limit / offset で返す。既定 0 件。#1891）。 */
  selectAiEntryCount?: number;
}

function selectAiEntry(index: number) {
  const sqlId = `sql-${String(index).padStart(3, "0")}`;
  return {
    content: `select ai showsql 確認 ${index}`,
    entry_id: `ROW-${index}`,
    sql_id: sqlId,
    sql_text: `SELECT ${index} FROM DUAL`,
    attributes: { sql_id: sqlId },
    raw_attributes: `{"sql_id":"${sqlId}"}`,
  };
}

async function mockFeedbackApi(page: Page, options: MockOptions = {}) {
  const state: MockState = {
    feedbackQueries: [],
    feedbackRequests: [],
    vectorIndexPayload: null,
    adminReviewPayload: null,
    selectAiFeedbackRequests: [],
  };
  await mockDatabaseGateReady(page);
  await page.route("**/api/nl2sql/select-ai/db-profiles**", (route) =>
    envelope(route, {
      runtime: "oracle",
      // 先頭は対象の履歴（売上）とは別の業務の profile。
      profiles: [
        { name: "NL2SQL_HR_PROFILE", owner: "APP" },
        { name: "NL2SQL_SALES_PROFILE", owner: "APP" },
      ],
      warnings: [],
    })
  );
  await page.route("**/api/nl2sql/select-ai/feedback?**", (route) => {
    const url = new URL(route.request().url());
    state.selectAiFeedbackRequests.push(url);
    const profileName = url.searchParams.get("profile_name") ?? "";
    const total = options.selectAiEntryCount ?? 0;
    const limit = Number(url.searchParams.get("limit") ?? "10");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const items = Array.from({ length: total }, (_, index) => selectAiEntry(index + 1)).slice(offset, offset + limit);
    return envelope(route, {
      runtime: "oracle",
      profile_name: profileName,
      index_name: `${profileName}_FEEDBACK_VECINDEX`,
      table_name: `${profileName}_FEEDBACK_VECINDEX$VECTAB`,
      items,
      total,
      limit,
      offset,
      has_next: offset + items.length < total,
      unfiltered_total: total,
      warnings: [],
    });
  });
  await page.route("**/api/nl2sql/select-ai/feedback/vector-index", (route) => {
    state.vectorIndexPayload = route.request().postDataJSON();
    return envelope(route, { runtime: "oracle", executed: true, status: "updated", warnings: [] });
  });
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    envelope(route, {
      items: [{ id: "sales", name: "売上", category: "販売", description: "", archived: false }],
      total: 1,
    })
  );
  await page.route(/\/api\/nl2sql\/feedback\?.*$/, async (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q") ?? "";
    state.feedbackQueries.push(q);
    state.feedbackRequests.push(url);
    if (options.feedbackDelayMs) await new Promise((resolve) => setTimeout(resolve, options.feedbackDelayMs));
    await options.feedbackGate?.();
    if (options.items) {
      const everything = options.items();
      const all = everything.filter((item) => !q || item.question.includes(q));
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const items = all.slice(offset, offset + limit);
      return envelope(route, {
        items,
        total: all.length,
        limit,
        offset,
        has_next: offset + items.length < all.length,
        unfiltered_total: everything.length,
      });
    }
    return envelope(route, {
      items: [feedbackItem("hist-sales-1", q ? `${q} の推移を確認したい` : "売上の推移を確認したい")],
      total: 1,
      limit: 100,
      offset: 0,
      has_next: false,
      unfiltered_total: 1,
    });
  });
  await page.route("**/api/nl2sql/feedback/admin-review", (route) => {
    state.adminReviewPayload = route.request().postDataJSON() as Record<string, unknown>;
    return envelope(route, {
      history_id: "hist-sales-1",
      rating: state.adminReviewPayload.rating,
      saved: true,
      feedback_content: state.adminReviewPayload.feedback_content,
      etag: "v2",
      select_ai_feedback: {
        runtime: "oracle",
        executed: true,
        status: "added",
        profile_name: "NL2SQL_SALES_PROFILE",
        index_name: "",
        table_name: "",
        sql_text: "select ai showsql 売上の推移を確認したい",
        stored_feedback_type: "NEGATIVE",
        plsql_preview: "",
        warnings: [],
        engine_meta: {},
      },
    });
  });
  return state;
}

/** フィードバック履歴の全幅の一覧（共有 ListDetailLayout の single。#5071）。検索・件数・行・ページ送りを持つ。 */
function historyList(page: Page) {
  return page.getByTestId("list-detail-feedback-management-list");
}

test("履歴検索は一覧の読み込み中もフォーカスを保ち、続けて入力できる (#968)", async ({ page }) => {
  const state = await mockFeedbackApi(page, { feedbackDelayMs: 600 });
  await page.goto("/feedback-management?tab=appFeedback");
  const rows = page.getByTestId("feedback-history-row");
  await expect(rows).toHaveCount(1);
  // 先頭の行を自動で選ばない（#2283）。
  await expect(page.getByRole("button", { name: "フィードバック保存" })).toHaveCount(0);

  const search = page.getByTestId("feedback-app-filters").getByRole("searchbox", { name: "履歴検索" });
  await search.click();
  await page.keyboard.type("売上");
  // debounce の後に一覧の読み込みが始まる。読み込み中も検索欄は操作でき、フォーカスが残る。
  await expect(page.getByTestId("app-feedback-load-processing")).toBeVisible();
  await expect(search).toBeEnabled();
  await expect(search).toBeFocused();
  // 読み込み中は一覧の行を操作させない（読み込みの後に対象の履歴が変わることがあるため）。
  await expect(rows.first()).toBeDisabled();

  await page.keyboard.type("額");
  await expect(search).toHaveValue("売上額");
  await expect(rows).toContainText("売上額 の推移を確認したい");
  await expect(search).toBeFocused();
  expect(state.feedbackQueries.at(-1)).toBe("売上額");
  await expect(rows.first()).toBeEnabled();
});

test("ベクトルインデックスと類似検索の数値欄にキーボードで値を入力できる (#968)", async ({ page }) => {
  const state = await mockFeedbackApi(page);
  await page.goto("/feedback-management?tab=vectorIndex");

  const threshold = page.getByLabel("Similarity_Threshold", { exact: true });
  await threshold.click();
  await threshold.press("ControlOrMeta+a");
  await page.keyboard.type("0.5");
  await expect(threshold).toHaveValue("0.5");

  const matchLimit = page.getByLabel("Match_Limit", { exact: true });
  await matchLimit.click();
  await matchLimit.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  // 空の間は最小値に置き換えない。
  await expect(matchLimit).toHaveValue("");
  await page.keyboard.type("4");
  await expect(matchLimit).toHaveValue("4");
  await page.getByRole("button", { name: "ベクトルインデックスを更新" }).click();
  await expect.poll(() => state.vectorIndexPayload).toEqual({
    profile_name: "NL2SQL_HR_PROFILE",
    similarity_threshold: 0.5,
    match_limit: 4,
  });

  // 範囲外の値は確定せず、欄を離れたら確定した値の表示に戻す。
  await threshold.click();
  await threshold.press("ControlOrMeta+a");
  await page.keyboard.type("3");
  await expect(threshold).toHaveValue("3");
  await matchLimit.click();
  await expect(threshold).toHaveValue("0.5");
});

test("管理者レビューからの Select AI feedback の登録先は対象の履歴の業務プロファイルで決める (#968)", async ({
  page,
}, testInfo) => {
  const state = await mockFeedbackApi(page);
  // 選んだ履歴は URL の `?feedback=` で開ける（共有のリンク・再読込。#2283）。
  await page.goto("/feedback-management?tab=appFeedback&feedback=hist-sales-1");
  await expect(page.getByTestId("app-feedback-selected-question")).toContainText("売上の推移を確認したい");

  const register = page.getByRole("checkbox", { name: "Select AI feedback に登録する" });
  await expect(register).toHaveAccessibleDescription(
    "対象の履歴の業務プロファイルに登録します。"
  );
  await register.check();
  await register.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("feedback-register-select-ai.png") });
  await page.getByRole("button", { name: "フィードバック保存" }).click();
  await expect(page.getByText("管理者レビューを保存し、Select AI feedback に登録しました。")).toBeVisible();
  // 「Select AI feedback」タブで選んでいる profile（先頭の NL2SQL_HR_PROFILE）を送らない。
  expect(state.adminReviewPayload).toMatchObject({
    history_id: "hist-sales-1",
    register_select_ai_feedback: true,
    select_ai_profile_name: "",
  });
});

const LONG_QUESTIONS = [
  "selected_profile の売上を月別・地域別に集計して前年同月比も出してください",
  "sales テーブルの今月の上位 10 顧客を金額の降順で確認したい",
  "対象テーブル：部署情報を管理するテーブル 抽出項目：部署名と社員数",
];

function manyFeedbackItems(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...feedbackItem(`hist-${String(index + 1).padStart(2, "0")}`, `${index + 1}: ${LONG_QUESTIONS[index % LONG_QUESTIONS.length]}`),
    feedback_rating: index % 3 === 0 ? "bad" : "good",
    feedback_comment: index % 3 === 0 ? "集計条件が違います" : "",
    admin_feedback_rating: index % 4 === 0 ? "good" : null,
  }));
}

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  expect(value).not.toBeNull();
  return value!;
}

test("評価の無い履歴の日時は、実行の日時と分かる（#7693）", { tag: "@responsive" }, async ({ page }) => {
  await mockFeedbackApi(page, {
    items: () => manyFeedbackItems(2).map((item, index) => (index === 0 ? { ...item, feedback_rating: null, feedback_updated_at: null } : item)),
  });
  await page.goto("/feedback-management?tab=appFeedback");
  const list = page.getByTestId("feedback-history-list");
  await expect(list.getByText(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}（実行）$/).filter({ visible: true })).toHaveCount(1);
  await page.getByTestId("feedback-history-row").first().click();
  await expect(page.getByText("実行日時", { exact: true })).toBeVisible();
  await expect(page.getByText("フィードバック日時", { exact: true })).toHaveCount(0);
});

test("フィードバック履歴は全幅の表で、desktop は質問・評価・日時の列、狭い画面は質問の下に補足を並べ、質問を切り詰めずに読める (#1764・#5071)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockFeedbackApi(page, { items: () => manyFeedbackItems(3) });
  await page.goto("/feedback-management?tab=appFeedback");
  const rows = page.getByTestId("feedback-history-row");
  await expect(rows).toHaveCount(3);
  const wide = (page.viewportSize()?.width ?? 0) >= 1024;
  const table = page.getByRole("table", { name: "フィードバック履歴" });
  await expect(table.getByRole("columnheader", { name: "評価", exact: true })).toHaveCount(wide ? 1 : 0);
  await expect(table.getByRole("columnheader", { name: "日時", exact: true })).toHaveCount(wide ? 1 : 0);
  // ユーザー管理と同じく、xl 以上でも分割しない（一覧は全幅、詳細は行を選んでから全幅）。
  await expect(page.getByTestId("list-detail-feedback-management")).toHaveAttribute("data-list-detail-layout", "single");
  await expect(page.getByTestId("list-detail-feedback-management-detail")).toBeHidden();

  for (const index of [0, 1, 2]) {
    const row = rows.nth(index);
    const question = row.getByTestId("feedback-history-question");
    // 質問は 1 行目に列の全幅で出し（2 行まで折り返す）。狭い画面は評価のバッジを質問の下の補足の行に並べる。
    await expect(question.locator("xpath=..")).toHaveCSS("-webkit-line-clamp", "2");
    const questionBox = await box(question.locator("xpath=.."));
    const rowBox = await box(row);
    expect(questionBox.width).toBeGreaterThanOrEqual(rowBox.width - 1);
    if (!wide) {
      const badge = row.getByText(/^利用者評価: /);
      expect((await box(badge)).y).toBeGreaterThanOrEqual(questionBox.y + questionBox.height - 1);
    }
    // 質問は 1〜2 文字に切り詰めず、2 行まで（2 行に収まるなら全文）見える。
    const lines = await question.locator("xpath=..").evaluate((node) => {
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight);
      return { visible: node.clientHeight / lineHeight, full: node.scrollHeight / lineHeight };
    });
    expect(lines.visible).toBeGreaterThanOrEqual(Math.min(lines.full, 2) - 0.1);
  }
  // コメント・処理時間は一覧の行に出さず、選んだ詳細で読む。
  await expect(rows.first()).not.toContainText("集計条件が違います");
  await rows.first().click();
  await expect(page.getByTestId("list-detail-feedback-management-list")).toBeHidden();
  await expect(page.getByTestId("app-feedback-detail-back")).toBeVisible();
  await expect(page.getByTestId("app-feedback-selected-elapsed")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "利用者コメント" })).toHaveValue("集計条件が違います");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("feedback-history-rows.png"), fullPage: true });
});

test("フィードバック履歴は 101 件以上で 100 件ずつのページを一覧の直下で移り、ページを作業状態に残す (#1764)", { tag: "@responsive" }, async ({ page }) => {
  const state = await mockFeedbackApi(page, { items: () => manyFeedbackItems(102) });
  await page.goto("/feedback-management?tab=appFeedback");
  const pane = historyList(page);
  const rows = pane.getByTestId("feedback-history-row");
  const pagination = pane.getByTestId("app-feedback-pagination");
  await expect(rows).toHaveCount(100);
  expect(state.feedbackRequests[0]?.searchParams.get("limit")).toBe("100");
  await expect(pagination).toContainText("1–100 / 102 件");
  await expect(pagination).toContainText("1 / 2 ページ");
  // ページ送りは一覧の表の直下。
  const surface = await box(pane.getByTestId("feedback-history-list"));
  const pager = await box(pagination);
  expect(pager.y).toBeGreaterThanOrEqual(surface.y + surface.height - 1);
  expect(pager.y - (surface.y + surface.height)).toBeLessThanOrEqual(24);

  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(rows).toHaveCount(2);
  await expect(pagination).toContainText("101–102 / 102 件");
  // 先頭の行を自動で選ばない（#2283）。
  await expect(rows.first()).not.toHaveAttribute("aria-current", /.*/);
  await rows.first().click();
  await expect(page.getByTestId("app-feedback-selected-question")).toContainText("101:");
  await page.getByTestId("app-feedback-detail-back").click();

  await page.reload();
  await expect(rows).toHaveCount(2);
  await expect(pagination).toContainText("2 / 2 ページ");
  expect(state.feedbackRequests.at(-1)?.searchParams.get("offset")).toBe("100");
  // 件数は一覧のツールバーの右の 1 か所（ListCount。#1891）。
  await expect(pane.getByTestId("app-feedback-list-count")).toHaveText("全 102 件");

  // ページ番号を入れて移る（#1891）。
  await jumpToPage(pagination, 1);
  await expect(rows).toHaveCount(100);
  await expect(pagination).toContainText("1–100 / 102 件");
  expect(state.feedbackRequests.at(-1)?.searchParams.get("offset")).toBe("0");

  // 絞り込みを変えたら先頭のページへ戻り、件数は「N 件（全 M 件）」。
  await pane.getByRole("searchbox", { name: "履歴検索" }).fill("101:");
  await expect(rows).toHaveCount(1);
  // 1 件でもページ送りは残る（D-7513）。
  await expect(pagination).toContainText("1–1 / 1 件");
  await expect(pane.getByTestId("app-feedback-list-count")).toHaveText("1 件（全 102 件）");
  expect(state.feedbackRequests.at(-1)?.searchParams.get("offset")).toBe("0");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  expect(await findClippedPlaceholders(page)).toEqual([]);
});

test("フィードバック履歴は見出しで全件を並べ替え、1 ページ目に戻り、並べ替えを作業状態に残す (#7461)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const state = await mockFeedbackApi(page, { items: () => manyFeedbackItems(102) });
  await page.goto("/feedback-management?tab=appFeedback");
  const pane = historyList(page);
  const pagination = pane.getByTestId("app-feedback-pagination");
  await expect(pagination).toContainText("1 / 2 ページ");
  const lastSort = () => {
    const params = state.feedbackRequests.at(-1)?.searchParams;
    return [params?.get("sort") ?? null, params?.get("order") ?? null, params?.get("offset") ?? null];
  };
  // 既定（実行日時の新しい順）では並べ替えを送らない。
  expect(lastSort()).toEqual([null, null, "0"]);
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(pagination).toContainText("2 / 2 ページ");

  const wide = (page.viewportSize()?.width ?? 0) >= 1024;
  await expect(pane.getByRole("combobox", { name: "並べ替え" })).toHaveCount(0);
  const question = pane.getByRole("columnheader", { name: "対象履歴" });
  const sortKey = wide ? "rated_at" : "question";
  const ratedAt = pane.getByRole("columnheader", { name: "日時" });
  if (wide) {
    await expect(question).toHaveAttribute("aria-sort", "none");
    await expect(ratedAt).toHaveAttribute("aria-sort", "none");
    await ratedAt.getByRole("button").click();
    await expect(ratedAt).toHaveAttribute("aria-sort", "ascending");
  } else {
    // 狭い画面で並べ替えられるのは、見出しが見えている「対象履歴」だけ。
    await expect(ratedAt).toHaveCount(0);
    await question.getByRole("button").click();
  }
  await expect(pagination).toContainText("1 / 2 ページ");
  expect(lastSort()).toEqual([sortKey, "asc", "0"]);

  // ページ送り・再読み込みでも同じ並び。
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(pagination).toContainText("2 / 2 ページ");
  expect(lastSort()).toEqual([sortKey, "asc", "100"]);
  await page.reload();
  await expect(pagination).toContainText("2 / 2 ページ");
  expect(lastSort()).toEqual([sortKey, "asc", "100"]);
  if (wide) {
    await expect(ratedAt).toHaveAttribute("aria-sort", "ascending");
    // 読み込みの間も見出しは無効にしない（キーボードで続けて向きを切り替えられる）。
    await ratedAt.getByRole("button").focus();
    await page.keyboard.press("Enter");
    await expect(ratedAt).toHaveAttribute("aria-sort", "descending");
    expect(lastSort()).toEqual(["rated_at", "desc", "0"]);
    await expect(ratedAt.getByRole("button")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(ratedAt).toHaveAttribute("aria-sort", "ascending");
  } else {
    await expect(question).toHaveAttribute("aria-sort", "ascending");
  }
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("feedback-sort.png") });
});

test("利用者評価「違う」は、一覧と詳細のどちらでも警告の種類で出す (#7467)", { tag: "@responsive" }, async ({ page }) => {
  // manyFeedbackItems は 1 件目が「違う」、2 件目が「良い」。
  await mockFeedbackApi(page, { items: () => manyFeedbackItems(2) });
  await page.goto("/feedback-management?tab=appFeedback");
  const rows = page.getByTestId("feedback-history-row");
  await expect(rows).toHaveCount(2);
  const badge = (text: string) => historyList(page).locator("[data-status-variant]:visible").filter({ hasText: text });
  await expect(badge("利用者評価: 違う")).toHaveAttribute("data-status-variant", "warning");
  await expect(badge("利用者評価: 良い")).toHaveAttribute("data-status-variant", "success");

  await rows.first().click();
  const detail = page.getByTestId("list-detail-feedback-management-detail");
  await expect(detail.locator("[data-status-variant]").filter({ hasText: /^違う$/ })).toHaveAttribute("data-status-variant", "warning");
});

test("フィードバック履歴は応答を待つ間に続けて変えた並べ替えと絞り込みを、どちらも残す (#7461)", async ({ page, isMobile }) => {
  test.skip(isMobile, "見出しは広い画面だけに出る");
  let release: (() => void) | undefined;
  const gate: { pending?: Promise<void> } = {};
  const state = await mockFeedbackApi(page, { items: () => manyFeedbackItems(3), feedbackGate: () => gate.pending });
  await page.goto("/feedback-management?tab=appFeedback");
  await expect(page.getByTestId("feedback-history-row")).toHaveCount(3);
  gate.pending = new Promise<void>((resolve) => { release = resolve; });

  const rating = historyList(page).getByRole("columnheader", { name: "評価", exact: true });
  await rating.getByRole("button").click();
  await expect(rating).toHaveAttribute("aria-sort", "ascending");
  await rating.getByRole("button").click();
  await expect(rating).toHaveAttribute("aria-sort", "descending");
  await historyList(page).getByRole("searchbox", { name: "履歴検索" }).fill("売上");
  await expect.poll(() => state.feedbackRequests.at(-1)?.searchParams.get("q")).toBe("売上");
  const last = state.feedbackRequests.at(-1)?.searchParams;
  expect([last?.get("sort"), last?.get("order")]).toEqual(["rating", "desc"]);
  release?.();
  await expect(page.getByTestId("app-feedback-load-processing")).toHaveCount(0);
  await expect(rating).toHaveAttribute("aria-sort", "descending");
});

test("Select AI feedback はサーバー側で 100 件ずつのページを取り、ページと表示件数を作業状態に残す (#1891)", { tag: "@responsive" }, async ({ page }) => {
  const state = await mockFeedbackApi(page, { selectAiEntryCount: 102 });
  await page.goto("/feedback-management?tab=entries");
  const table = page.getByTestId("feedback-management-entries-scroll-region");
  const rows = table.locator("tbody tr");
  const pagination = page.getByTestId("feedback-management-entries-pagination");
  await expect(rows).toHaveCount(100);
  // API には 1 ページ分だけを求める（以前は先頭の 50 件を取り、画面の中でページを送っていた）。既定は 100 件。
  const first = state.selectAiFeedbackRequests.at(-1);
  expect(first?.searchParams.get("limit")).toBe("100");
  expect(first?.searchParams.get("offset")).toBe("0");
  // 件数は API の総数（全件）を一覧の上の 1 か所に出す。
  await expect(page.getByTestId("feedback-management-entry-count")).toHaveText("全 102 件");
  await expect(pagination).toContainText("1–100 / 102 件");
  await expect(pagination).toContainText("1 / 2 ページ");

  // ページ番号を入れて移ると、そのページを API から取る。
  await jumpToPage(pagination, 2);
  await expect(rows).toHaveCount(2);
  await expect(pagination).toContainText("101–102 / 102 件");
  expect(state.selectAiFeedbackRequests.at(-1)?.searchParams.get("offset")).toBe("100");
  await expect(rows.first()).toContainText("select ai showsql 確認 101");

  // 再読込のあとも同じページに戻る（作業状態）。
  await page.reload();
  await expect(rows).toHaveCount(2);
  await expect(pagination).toContainText("2 / 2 ページ");
  expect(state.selectAiFeedbackRequests.at(-1)?.searchParams.get("offset")).toBe("100");

  // 表示件数を変えると 1 ページ目へ戻り、件数を API に渡す。
  await chooseSelectFieldOption(pagination.getByRole("combobox", { name: "表示件数" }), "10");
  await expect(rows).toHaveCount(10);
  await expect(pagination).toContainText("1–10 / 102 件");
  expect(state.selectAiFeedbackRequests.at(-1)?.searchParams.get("limit")).toBe("10");
  expect(state.selectAiFeedbackRequests.at(-1)?.searchParams.get("offset")).toBe("0");
  await jumpToPage(pagination, 11);
  await expect(rows).toHaveCount(2);
  await page.reload();
  await expect(rows).toHaveCount(2);
  await expect(pagination).toContainText("101–102 / 102 件");
  expect(state.selectAiFeedbackRequests.at(-1)?.searchParams.get("limit")).toBe("10");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
});

test("フィードバック履歴は表示件数を変えると 1 ページ目に戻り、件数を作業状態に残す (#1891)", { tag: "@responsive" }, async ({ page }) => {
  const state = await mockFeedbackApi(page, { items: () => manyFeedbackItems(210) });
  await page.goto("/feedback-management?tab=appFeedback");
  const pane = historyList(page);
  const rows = pane.getByTestId("feedback-history-row");
  const pagination = pane.getByTestId("app-feedback-pagination");
  await expect(rows).toHaveCount(100);
  await jumpToPage(pagination, 3);
  await expect(pagination).toContainText("201–210 / 210 件");
  await chooseSelectFieldOption(pagination.getByRole("combobox", { name: "表示件数" }), "50");
  await expect(rows).toHaveCount(50);
  await expect(pagination).toContainText("1–50 / 210 件");
  expect(state.feedbackRequests.at(-1)?.searchParams.get("limit")).toBe("50");
  expect(state.feedbackRequests.at(-1)?.searchParams.get("offset")).toBe("0");
  await page.reload();
  await expect(rows).toHaveCount(50);
  await expect(pagination).toContainText("1 / 5 ページ");
});

test("フィードバック履歴はページ送りの取得の間、前のページを出したまま処理中を示す (#1764)", { tag: "@responsive" }, async ({ page }) => {
  let release: (() => void) | undefined;
  const gate: { pending?: Promise<void> } = {};
  await mockFeedbackApi(page, { items: () => manyFeedbackItems(101), feedbackGate: () => gate.pending });
  await page.goto("/feedback-management?tab=appFeedback");
  const rows = page.getByTestId("feedback-history-row");
  await expect(rows).toHaveCount(100);

  gate.pending = new Promise<void>((resolve) => { release = resolve; });
  const pagination = page.getByTestId("app-feedback-pagination");
  await pagination.getByRole("button", { name: "次へ" }).click();
  const processing = page.getByTestId("app-feedback-load-processing");
  await expect(processing).toBeVisible();
  await expect(processing).toContainText("フィードバック履歴を読み込んでいます");
  await expect(rows).toHaveCount(100);
  await expect(rows.first()).toBeDisabled();
  release?.();
  await expect(rows).toHaveCount(1);
  await expect(processing).toHaveCount(0);
});

test("フィードバック履歴が 0 件なら空の状態を出し、ページ送りを出さない (#1764)", { tag: "@responsive" }, async ({ page }) => {
  await mockFeedbackApi(page, { items: () => [] });
  await page.goto("/feedback-management?tab=appFeedback");
  const pane = historyList(page);
  await expect(pane.getByText("フィードバックはまだありません")).toBeVisible();
  await expect(pane.getByTestId("feedback-history-row")).toHaveCount(0);
  await expect(pane.getByTestId("app-feedback-pagination")).toHaveCount(0);

  await pane.getByRole("searchbox", { name: "履歴検索" }).fill("一致しない");
  await expect(pane.getByText("一致する履歴がありません")).toBeVisible();
});

test("履歴の絞り込みは FilterSelect で 1 行にそろい、狭い画面はシート、条件をクリアで既定に戻す (#1933)", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const state = await mockFeedbackApi(page);
  const widths = isMobile ? [375] : [1280, 1920];
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/feedback-management?tab=appFeedback");
      const toolbar = page.getByTestId("feedback-app-filters");
      await expect(toolbar.getByRole("searchbox", { name: "履歴検索" })).toBeVisible();
      await expect(page.getByTestId("feedback-history-row")).toHaveCount(1);
      // 検索・利用者評価・業務プロファイルの 3 つ。全幅の一覧（#5071）なので、広い画面はツールバーに並べ、
      // 狭い画面（ツールバーが 28rem 未満）はシートにまとめる。
      expect(await listToolbarUsesSheet(toolbar), `${width}px`).toBe(width < 768);
      expect(await findToolbarMisalignment(page), `${width}px・${theme}`).toEqual([]);
      expect(await findToolbarFieldWidthMismatch(page), `${width}px・${theme}`).toEqual([]);
      expect(await findClippedPlaceholders(page), `${width}px・${theme}`).toEqual([]);
      expect(await measureHorizontalOverflow(page), `${width}px・${theme}`).toBeLessThanOrEqual(1);
    }
  }

  // 条件の操作と「絞り込み（N）」の表示はシートの幅で確かめる。
  await page.setViewportSize({ width: 375, height: 900 });
  const toolbar = page.getByTestId("feedback-app-filters");
  const clear =toolbar.getByRole("button", { name: "条件をクリア", exact: true });
  await expect(clear).toHaveCount(0);
  const filters = await openListToolbarFilters(toolbar);
  const rating = filters.getByRole("combobox", { name: "利用者評価", exact: true });
  await expect(rating).toContainText(/利用者評価:\s*すべて/);
  await expect(filters.getByRole("button", { name: /^業務プロファイル(?:\s|$)/ })).toContainText(/業務プロファイル:\s*すべて/);
  await chooseSelectFieldOption(rating, "bad");
  await expect.poll(() => state.feedbackRequests.at(-1)?.searchParams.get("rating")).toBe("bad");
  // 既定以外を選ぶと値を強調する（`FilterSelect` の外枠の data-filter-active）。
  await expect(rating.locator("xpath=ancestor::*[@data-filter-active][1]")).toHaveAttribute("data-filter-active", "true");
  await closeListToolbarFilters(page);
  await expect(toolbar.getByRole("button", { name: "絞り込み（1）", exact: true })).toBeVisible();

  // 絞り込みは作業状態に残す（再読込の後も同じ条件）。
  await page.reload();
  await expect.poll(() => state.feedbackRequests.at(-1)?.searchParams.get("rating")).toBe("bad");
  await clear.click();
  await expect.poll(() => state.feedbackRequests.at(-1)?.searchParams.get("rating")).toBe("all");
  await expect(clear).toHaveCount(0);
});

test("再読込の失敗の「再試行」は案内を残したまま押したボタンだけを回し、取り直せたら案内を消す (#2034)", async ({ page }, testInfo) => {
  await mockFeedbackApi(page);
  let mode: "ok" | "fail" | "gate" = "ok";
  let releaseRetry: () => void = () => undefined;
  const retryGate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  await page.route("**/api/nl2sql/profiles/search**", async (route) => {
    if (mode === "fail") {
      mode = "gate";
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "一時的に読み込めません。" }),
      });
      return;
    }
    if (mode === "gate") await retryGate;
    await route.fallback();
  });
  await page.goto("/feedback-management");
  const header = page.getByTestId("feedback-management-actions");
  const headerRefresh = header.getByRole("button", { name: "最新情報を取得" });
  await page.getByRole("tab", { name: "Select AI feedback" }).click();
  await expect(page.getByTestId("feedback-management-entries-workspace")).toBeVisible();
  mode = "fail";
  if (await headerRefresh.isVisible()) {
    await headerRefresh.click();
  } else {
    await header.getByRole("button", { name: "その他の操作" }).click();
    await page.getByRole("menuitem", { name: "最新情報を取得" }).click();
  }
  const retry = page.getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("page-read-failure.png") });
  await retry.click();
  // 取り直す間も失敗の案内を保ち、共有の再試行ボタンだけを処理中にする。
  await expect(retry).toBeVisible();
  await expect(retry).toHaveAttribute("aria-busy", "true");
  releaseRetry();
  await expect(retry).toHaveCount(0);
});

test("読み取りに失敗したら「フィードバックはまだありません」と出さない (#4217)", async ({ page }) => {
  await mockFeedbackApi(page);
  await page.route(/\/api\/nl2sql\/feedback\?.*$/, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ data: null, error_messages: ["読み取れませんでした。"] }),
    })
  );

  await page.goto("/feedback-management?tab=appFeedback");

  await expect(page.getByTestId("app-feedback-load-failed")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("読み取れませんでした。")).toBeVisible();
  await expect(page.getByText("フィードバックはまだありません")).toHaveCount(0);
});

test("Select AI feedback の削除が成功し、その後の取り直しだけが失敗しても、削除の失敗として出さない（Issue 6237）", async ({ page }) => {
  await mockFeedbackApi(page, { selectAiEntryCount: 3 });
  // 削除（POST）は成功させ、その後の一覧の取り直し（GET）だけを失敗させる。
  let deleted = false;
  await page.route("**/api/nl2sql/select-ai/feedback/delete", (route) => {
    deleted = true;
    return envelope(route, { runtime: "oracle", executed: true, status: "deleted", warnings: [] });
  });
  await page.route("**/api/nl2sql/select-ai/feedback?**", (route) =>
    deleted
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ data: null, error_messages: ["合成の失敗: 一覧を取得できません。"] }),
        })
      : route.fallback()
  );
  await page.goto("/feedback-management?tab=entries");
  const detail = page.getByTestId("feedback-management-entry-detail");
  await expect(page.getByTestId("feedback-management-entries-scroll-region").locator("tbody tr")).toHaveCount(3);
  await page.getByRole("button", { name: "select ai showsql 確認 1 の feedback を選択" }).click();
  await expect(detail).toContainText("select ai showsql 確認 1");

  await page.getByTestId("feedback-selected-sql-actions").getByRole("button", { name: "その他の操作" }).click();
  await page.getByRole("menuitem", { name: "選択したフィードバックを削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "選択したフィードバックを削除" }).click();

  // 削除は成功している。一覧へ戻り、取り直しの失敗は一覧の読み込みの失敗として一覧の上に出す
  // （以前は詳細に削除の失敗として出て、もう一度削除を促す形になっていた）。
  await expect(page.getByText("Select AI feedback を削除しました。")).toBeVisible();
  await expect(page.getByText("合成の失敗: 一覧を取得できません。")).toBeVisible();
  await expect(detail).toBeHidden();
  await expect(page).not.toHaveURL(/entry=/);
  await expect(page.getByText("Select AI feedback の削除に失敗しました。")).toHaveCount(0);
});

// #7524: タブの中の一覧も、後ろにページ送りしか無ければ画面の下端まで伸びる。
for (const tab of ["アプリ内フィードバック", "Select AI feedback"]) {
  test(`「${tab}」の一覧は広い画面で下端まで伸びる`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
    await page.setViewportSize({ width: 1440, height: 1100 });
    const items = Array.from({ length: 40 }, (_, index) => feedbackItem(`hist-${index}`, `合成の質問 ${index}`));
    await mockFeedbackApi(page, { items: () => items, selectAiEntryCount: 40 });
    await page.goto("/feedback-management");
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await page.locator('[data-page-body] tr[data-row-kind="data"]').first().waitFor();
    await page.screenshot({ path: testInfo.outputPath("long.png") });
    await expect.poll(async () => (await measureMainList(page))?.contentHeight ?? 0).toBeGreaterThan(400);
    const list = (await measureMainList(page))!;
    expect(list.contentHeight, "表の中でスクロールする").toBeGreaterThan(list.height);
    // 表の下に残すのは、実測したページ送り 1 行と、カード・本文の下の余白だけ（#7569）。
    expect(list.belowTable, "表の下の余白").toBeLessThanOrEqual(88);
    expect(list.belowPager, "ページ送りが画面の中にある").toBeGreaterThanOrEqual(0);
    expect(await page.locator("#pr-main").evaluate((main) => main.scrollHeight - main.clientHeight), "本文がはみ出さない").toBeLessThanOrEqual(1);
  });
}

// D-7570: 「Select AI feedback」も、ほかのフィードバックの一覧と同じ全幅の一覧 → 全幅の詳細。
test("Select AI feedback は全幅の一覧から詳細を開き、URL・戻る・前後の移動・再読み込みで同じ行に戻る（D-7570）", { tag: "@responsive" }, async ({ page }) => {
  await mockFeedbackApi(page, { selectAiEntryCount: 3 });
  await page.goto("/feedback-management?tab=entries");
  const list = page.getByTestId("feedback-management-entries-scroll-region");
  const detail = page.getByTestId("feedback-management-entry-detail");
  const row = (index: number) => page.getByRole("button", { name: `select ai showsql 確認 ${index} の feedback を選択` });
  // 先頭の行を自動で選ばない。
  await expect(row(1)).toBeVisible();
  await expect(detail).toBeHidden();

  await row(2).click();
  await expect(page).toHaveURL(/entry=NL2SQL_HR_PROFILE%3AROW-2/);
  await expect(detail).toContainText("SELECT 2 FROM DUAL");
  await expect(list).toBeHidden();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(detail).toContainText("SELECT 3 FROM DUAL");
  await page.reload();
  await expect(detail).toContainText("SELECT 3 FROM DUAL");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);

  // 「一覧へ戻る」で、開いていた行にフォーカスが戻る。
  await page.getByTestId("feedback-entry-detail-back").click();
  await expect(page).not.toHaveURL(/entry=/);
  await expect(row(3)).toBeFocused();
  // ブラウザの「戻る」でも一覧へ戻る。
  await row(1).click();
  await expect(detail).toContainText("SELECT 1 FROM DUAL");
  await page.goBack();
  await expect(row(1)).toBeVisible();
  await expect(detail).toBeHidden();
});

test("Select AI feedback の行が今のページに無ければ、別の行に置き換えずに知らせる（D-7570）", async ({ page }) => {
  await mockFeedbackApi(page, { selectAiEntryCount: 3 });
  await page.goto("/feedback-management?tab=entries&entry=NL2SQL_HR_PROFILE%3AROW-99");
  const detail = page.getByTestId("feedback-management-entry-detail");
  await expect(detail).toContainText("選んだフィードバックは今の一覧にありません");
  await expect(page.getByTestId("feedback-selected-sql-actions")).toHaveCount(0);

  // 業務プロファイルは一覧で変える。前のプロファイルの行の選択は残らない。
  await page.getByTestId("feedback-entry-detail-back").click();
  await expect(page.getByTestId("feedback-management-entries-toolbar")).toBeVisible();
  await expect(page).not.toHaveURL(/entry=/);
});

test("Select AI feedback の削除は、できなければ詳細に理由を出し、できたら一覧へ戻る（D-7570）", async ({ page }) => {
  await mockFeedbackApi(page, { selectAiEntryCount: 3 });
  let executed = false;
  await page.route("**/api/nl2sql/select-ai/feedback/delete", (route) =>
    envelope(route, executed
      ? { runtime: "oracle", executed: true, status: "deleted", warnings: [] }
      : { runtime: "oracle", executed: false, status: "error", warnings: ["合成の失敗: 削除できません。"] })
  );
  await page.goto("/feedback-management?tab=entries&entry=NL2SQL_HR_PROFILE%3AROW-2");
  const detail = page.getByTestId("feedback-management-entry-detail");
  const remove = async () => {
    await page.getByTestId("feedback-selected-sql-actions").getByRole("button", { name: "その他の操作" }).click();
    await page.getByRole("menuitem", { name: "選択したフィードバックを削除" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "選択したフィードバックを削除" }).click();
  };
  await expect(detail).toContainText("SELECT 2 FROM DUAL");
  await remove();
  await expect(detail).toContainText("合成の失敗: 削除できません。");
  await expect(page).toHaveURL(/entry=NL2SQL_HR_PROFILE%3AROW-2/);
  // 別の行に、前の行の失敗を残さない。
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(detail).toContainText("SELECT 3 FROM DUAL");
  await expect(detail).not.toContainText("合成の失敗: 削除できません。");
  await page.getByRole("button", { name: "前へ" }).click();
  await expect(detail).toContainText("SELECT 2 FROM DUAL");

  executed = true;
  await remove();
  await expect(page.getByText("Select AI feedback を削除しました。")).toBeVisible();
  await expect(page).not.toHaveURL(/entry=/);
  await expect(page.getByTestId("feedback-management-entries-scroll-region")).toBeVisible();
});

test("先頭でない業務プロファイルの Select AI feedback も、再読み込みと画面の移動の後に同じ行を開く（D-7570）", async ({ page }) => {
  const state = await mockFeedbackApi(page, { selectAiEntryCount: 3 });
  // メニューから開き、タブを押す（URL に最初から `?tab=` は無い）。
  await page.goto("/feedback-management");
  await page.getByRole("tab", { name: "Select AI feedback" }).click();
  await chooseSelectFieldOption(page.getByRole("button", { name: /^業務プロファイル/ }), "NL2SQL_SALES_PROFILE");
  await page.getByRole("button", { name: "select ai showsql 確認 2 の feedback を選択" }).click();
  const detail = page.getByTestId("feedback-management-entry-detail");
  await expect(detail).toContainText("SELECT 2 FROM DUAL");
  await page.reload();
  await expect(detail).toContainText("SELECT 2 FROM DUAL");
  await expect(detail).toContainText("NL2SQL_SALES_PROFILE");
  expect(state.selectAiFeedbackRequests.at(-1)?.searchParams.get("profile_name")).toBe("NL2SQL_SALES_PROFILE");

  await page.goto("/history");
  await page.goto("/feedback-management");
  await page.getByRole("tab", { name: "Select AI feedback" }).click();
  await expect(detail).toContainText("SELECT 2 FROM DUAL");
  await expect(detail).toContainText("NL2SQL_SALES_PROFILE");
});

test("2 つのタブで詳細を開いても選択は混ざらず、未保存のレビューも残る（D-7570）", async ({ page }) => {
  await mockFeedbackApi(page, { selectAiEntryCount: 3 });
  await page.goto("/feedback-management");
  await page.getByRole("button", { name: /売上の推移を確認したい/ }).first().click();
  const comment = page.getByTestId("app-feedback-editor-pane").locator("textarea:not([readonly])").first();
  await comment.fill("合成の未保存のコメント");

  const tab = (name: string) => page.getByRole("tab", { name });
  const entryDetail = page.getByTestId("feedback-management-entry-detail");
  await tab("Select AI feedback").click();
  await expect(page).not.toHaveURL(/feedback=/);
  await page.getByRole("button", { name: "select ai showsql 確認 2 の feedback を選択" }).click();
  await expect(entryDetail).toContainText("SELECT 2 FROM DUAL");
  // 別のタブの編集を理由に、破棄の確認を出さない。
  await page.getByTestId("feedback-entry-detail-back").click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByTestId("feedback-management-entries-scroll-region")).toBeVisible();
  await page.getByRole("button", { name: "select ai showsql 確認 3 の feedback を選択" }).click();

  await tab("アプリ内フィードバック").click();
  await expect(page).not.toHaveURL(/entry=/);
  await expect(comment).toHaveValue("合成の未保存のコメント");
  // 1 回で一覧へ戻る。もう一方のタブの選択は残る。
  await page.getByTestId("app-feedback-detail-back").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "破棄して移動" }).click();
  await expect(page).not.toHaveURL(/feedback=/);
  await expect(page.getByTestId("app-feedback-detail-back")).toHaveCount(0);
  await tab("Select AI feedback").click();
  await expect(entryDetail).toContainText("SELECT 3 FROM DUAL");

  // ほかのタブで業務プロファイルを変えると、前のプロファイルの行の選択は残らない。
  await tab("Select AI ベクトルインデックス").click();
  await chooseSelectFieldOption(page.getByRole("button", { name: /^業務プロファイル/ }), "NL2SQL_SALES_PROFILE");
  await tab("Select AI feedback").click();
  await expect(page.getByTestId("feedback-management-entries-scroll-region")).toBeVisible();
  await expect(page).not.toHaveURL(/entry=/);
});

test("Select AI feedback を読み取れなければ、詳細でも「一覧にない」と言わずに理由を出す（D-7570）", async ({ page }) => {
  await mockFeedbackApi(page);
  await page.route("**/api/nl2sql/select-ai/feedback?**", (route) =>
    envelope(route, {
      runtime: "oracle", profile_name: "NL2SQL_HR_PROFILE", index_name: "", table_name: "", items: [], total: 0,
      limit: 100, offset: 0, has_next: false, unfiltered_total: 0, read_failed: true, warnings: ["合成の失敗: 表を読めません。"],
    })
  );
  await page.goto("/feedback-management?tab=entries&entry=NL2SQL_HR_PROFILE%3AROW-2");
  const failed = page.getByTestId("feedback-entry-detail-load-failed");
  await expect(failed).toContainText("合成の失敗: 表を読めません。");
  await expect(page.getByText("選んだフィードバックは今の一覧にありません")).toHaveCount(0);
});

test("Select AI feedback の削除に失敗し、続く取り直しも読めないときは、両方の理由を出す（D-7570）", async ({ page }) => {
  await mockFeedbackApi(page, { selectAiEntryCount: 3 });
  let failed = false;
  await page.route("**/api/nl2sql/select-ai/feedback/delete", (route) => {
    failed = true;
    return envelope(route, { runtime: "oracle", executed: false, status: "error", warnings: ["合成の失敗: 削除できません。"] });
  });
  await page.route("**/api/nl2sql/select-ai/feedback?**", (route) =>
    failed
      ? envelope(route, {
          runtime: "oracle", profile_name: "NL2SQL_HR_PROFILE", index_name: "", table_name: "", items: [], total: 0,
          limit: 100, offset: 0, has_next: false, unfiltered_total: 0, read_failed: true, warnings: ["合成の失敗: 表を読めません。"],
        })
      : route.fallback()
  );
  await page.goto("/feedback-management?tab=entries&entry=NL2SQL_HR_PROFILE%3AROW-2");
  await page.getByTestId("feedback-selected-sql-actions").getByRole("button", { name: "その他の操作" }).click();
  await page.getByRole("menuitem", { name: "選択したフィードバックを削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "選択したフィードバックを削除" }).click();
  const detail = page.getByTestId("feedback-entry-detail-load-failed");
  await expect(detail).toContainText("合成の失敗: 削除できません。");
  await expect(detail).toContainText("合成の失敗: 表を読めません。");
});

test("ほかの管理者が先に保存していたら、レビューを上書きせず入力を残して知らせ、最新を読み込んで保存できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let content = "最初のレビュー";
  await mockFeedbackApi(page, {
    items: () => [
      { ...feedbackItem("hist-sales-1", "売上の推移を確認したい"), admin_feedback_rating: "bad", admin_feedback_content: content, admin_review_etag: encodeURIComponent(content) },
    ],
  });
  await page.route("**/api/nl2sql/feedback/admin-review", (route) => {
    if (route.request().headers()["if-match"] !== `"${encodeURIComponent(content)}"`) {
      return route.fulfill({
        status: 409,
        json: { data: null, error_code: "EDIT_CONFLICT", error_messages: ["ほかの操作で変更されています。最新の内容を読み込んでください。"], warning_messages: [] },
      });
    }
    content = String((route.request().postDataJSON() as Record<string, unknown>).feedback_content);
    return envelope(route, { history_id: "hist-sales-1", rating: "bad", saved: true, feedback_content: content, etag: encodeURIComponent(content), select_ai_feedback: null });
  });
  await page.goto("/feedback-management?tab=appFeedback&feedback=hist-sales-1");
  const comment = page.getByLabel("管理者レビューコメント");
  const save = page.getByRole("button", { name: "フィードバック保存", exact: true });
  await expect(comment).toHaveValue("最初のレビュー");
  await comment.fill("後の人のレビュー");
  content = "先の人のレビュー";
  await save.click();

  const banner = page.getByTestId("app-feedback-save-error");
  await expect(banner.getByRole("alert")).toContainText("ほかの操作で変更されています。最新の内容を読み込んでください。");
  await expect(comment).toHaveValue("後の人のレビュー");
  expect(content).toBe("先の人のレビュー");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("edit-conflict.png") });

  await banner.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" }).click();
  await expect(banner).toHaveCount(0);
  await expect(comment).toHaveValue("先の人のレビュー");
  // 読み直した後は、続けて保存できる。
  for (const text of ["読み直した後のレビュー", "続けて直したレビュー"]) {
    await comment.fill(text);
    await save.click();
    await expect.poll(() => content).toBe(text);
    await expect(comment).toBeEnabled();
  }
  await expect(banner).toHaveCount(0);
});
