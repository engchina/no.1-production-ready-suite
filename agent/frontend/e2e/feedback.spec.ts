import type { Page } from "@playwright/test";

import { findFieldLoadFailureViolations } from "../../../platform/packages/ui/e2e/field-load-failure";
import { dbUser } from "./fixtures/auth";
import { withListFilters } from "./fixtures/select-field";
import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";
import { DATABASE_READ_FAILED_MESSAGE, failDatabaseReads } from "./fixtures/read-failure";
import { measureMainList } from "../../../platform/packages/ui/e2e/layout-checks";

// #774: チャットの回答への評価と、フィードバックの集計の画面。

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
];

async function useTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
  }, theme);
}

/** フィードバックの「利用者の評価」の見方を開く（既定の見方は「確かめるべき実行」。#1822）。 */
async function openRatings(page: Page) {
  await page.goto("/feedback");
  await page.getByRole("tab", { name: "利用者の評価" }).click();
}

function item(runId: string, overrides: Record<string, unknown> = {}) {
  return {
    run_id: runId,
    thread_id: null,
    agent_id: "default",
    agent_name: "RAG チャット＋データアシスタント",
    user_uuid: "u-1",
    display_name: "山田 太郎",
    question: `${runId} の質問：今月の契約件数は？`,
    answer: "今月の契約件数は 12 件です。",
    feedback: rating("helpful"),
    admin_review: null,
    reviewer_display_name: "",
    updated_at: MOCK_NOW,
    ...overrides,
  };
}

function rating(value: "helpful" | "not_helpful", reason: string | null = null, comment = "") {
  return { rating: value, reason, comment, user_uuid: "u-1", updated_at: MOCK_NOW };
}

function seedReport(mockApi: MockApi) {
  mockApi.state.feedbackReport = {
    days: 30,
    since: MOCK_NOW,
    until: MOCK_NOW,
    summary: {
      rated_runs: 10,
      total: 10,
      helpful: 6,
      not_helpful: 4,
      helpful_rate: 0.6,
      reason_counts: [
        { reason: "incomplete", count: 3 },
        { reason: "wrong_action", count: 1 },
      ],
      admin_reviewed: 3,
      admin_not_helpful: 1,
    },
    previous: {
      rated_runs: 8,
      total: 8,
      helpful: 4,
      not_helpful: 4,
      helpful_rate: 0.5,
      reason_counts: [],
      admin_reviewed: 0,
      admin_not_helpful: 0,
    },
    items: [
      item("run-a", { answer: "**確認結果**\n\nA は 1200、B は 900 です。\n\n| 項目 | 値 |\n| --- | --- |\n| A | 1200 |", feedback: rating("not_helpful", "incomplete", "先月との比較が無い。") }),
      item("run-b"),
    ],
    total: 2,
  };
}

for (const viewport of VIEWPORTS) {
  test(`チャットの回答を評価し、解決しなかった理由とコメントに付け直せる (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/chat");
    const composer = page.getByRole("textbox", { name: "質問" });
    await composer.fill("今月の契約件数は？");
    await composer.press("Enter");
    const conversation = page.getByTestId("chat-conversation");
    await expect(conversation.getByText("「今月の契約件数は？」への回答です。")).toBeVisible();
    const runId = String(mockApi.state.runs.at(-1)?.id ?? mockApi.state.runs[0].id);
    const feedback = page.getByTestId(`chat-feedback-${runId}`);

    // 問いの下に、文字つきの 2 つのボタンを出す（RAG を使った回答の評価と同じ見た目。#5969）。
    const question = feedback.getByText("この回答で質問は解決しましたか？", { exact: true });
    const helpful = feedback.getByRole("button", { name: "解決した", exact: true });
    await expect(helpful).toHaveText("解決した");
    await expect(feedback.getByRole("button", { name: "解決しなかった", exact: true })).toHaveText("解決しなかった");
    const [questionBox, helpfulBox] = await Promise.all([question.boundingBox(), helpful.boundingBox()]);
    expect(helpfulBox!.y).toBeGreaterThanOrEqual(questionBox!.y + questionBox!.height - 1);

    // 👍 はすぐ保存する。
    await feedback.getByRole("button", { name: "解決した" }).click();
    await expect(page.getByText("フィードバックを保存しました。")).toBeVisible();
    await expect(feedback.getByRole("status")).toHaveText("保存済み・変更できます");
    await expect(feedback.getByRole("button", { name: "解決した" })).toHaveAttribute("aria-pressed", "true");
    expect(mockApi.lastRequest("PUT", `/api/runs/${runId}/feedback`)?.body).toEqual({ rating: "helpful" });

    // 👎 は理由（必須）とコメントを開く。理由を選ぶまで保存できない。
    await feedback.getByRole("button", { name: "解決しなかった" }).click();
    const save = feedback.getByRole("button", { name: "フィードバックを保存" });
    await expect(save).toBeDisabled();
    await feedback.getByRole("button", { name: "情報が足りない" }).click();
    await feedback.getByLabel("コメント").fill("  先月との比較も欲しい  ");
    await expect(feedback.getByText("14/1000 文字")).toBeVisible();
    await feedback.screenshot({ path: testInfo.outputPath(`chat-feedback-${viewport.name}.png`) });
    await save.click();
    await expect(feedback.getByRole("button", { name: "解決しなかった" })).toHaveAttribute("aria-pressed", "true");
    expect(mockApi.lastRequest("PUT", `/api/runs/${runId}/feedback`)?.body).toEqual({
      rating: "not_helpful",
      reason: "incomplete",
      comment: "先月との比較も欲しい",
    });
    await expect(save).toHaveCount(0);
    await expectNoPageHorizontalOverflow(page);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`フィードバックの集計・理由・一覧と詳細を出す (${viewport.name}, ${theme})`, { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await useTheme(page, theme);
      seedReport(mockApi);
      await openRatings(page);

      await expect(page.getByRole("heading", { name: "フィードバック", level: 1 })).toBeVisible();
      const summary = page.getByTestId("feedback-summary");
      await expect(summary).toContainText("有効な評価");
      await expect(summary).toContainText("60%");
      await expect(summary).toContainText("前の期間から +10 ポイント");
      await expect(summary).toContainText("前の期間から +2");
      const reasons = page.getByTestId("feedback-reasons");
      await expect(reasons).toContainText("情報が足りない");
      await expect(reasons).toContainText("3 / 75%");
      await expect(page.getByTestId("feedback-admin-summary")).toHaveText(
        "管理者の評価: 3 件（うち解決しなかった 1 件）"
      )

      // 一覧の行は質問・評価（本人と管理者）・評価日時。理由・利用者は詳細で見る（#5071）。
      const table = page.getByRole("table", { name: "フィードバックの一覧" });
      const bad = table.getByRole("row", { name: /run-a/ });
      await expect(bad).toContainText("解決しなかった");
      await expect(bad).not.toContainText("山田 太郎");

      await expectNoPageHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`feedback-${viewport.name}-${theme}.png`), fullPage: true });

      // 行から詳細（質問・回答・理由・コメント）を全幅の詳細で開く（モーダルにしない）。
      await bad.getByRole("button", { name: /run-a の質問/ }).click();
      await expect(page).toHaveURL(/feedback=run-a/);
      const detail = page.getByRole("region", { name: "フィードバックの詳細" });
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(detail.locator("strong").filter({ hasText: "確認結果" })).toBeVisible();
      await expect(detail.getByRole("table", { name: "回答の表", exact: true }).getByRole("cell", { name: "1200", exact: true })).toBeVisible();
      await expect(detail).toContainText("先月との比較が無い。");
      await expect(detail).toContainText("情報が足りない");
      await expect(detail).toContainText("山田 太郎");
      await expect(detail.getByRole("heading", { name: "フィードバックの詳細" })).toBeInViewport();
      await expectNoPageHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`feedback-detail-${viewport.name}-${theme}.png`) });
    });
  }
}

for (const viewport of VIEWPORTS) {
  test(`365 日までの期間を選び、一覧はサーバー側でページングする (${viewport.name})`, async ({ page, mockApi }) => {
    // #794: 90 日を超える期間は保存した Run の履歴で集計し、一覧は offset / limit で取得する。
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedReport(mockApi);
    const report = mockApi.state.feedbackReport as Record<string, unknown>;
    report.source = "history";
    report.items = Array.from({ length: 203 }, (_, index) => item(`run-${String(index).padStart(3, "0")}`));
    report.total = 203;
    await openRatings(page);

    // 履歴（データベース）を集計するときは集計元の説明を出さない（#6268。D-6264）。
    await expect(page.getByTestId("report-source")).toHaveCount(0);
    const table = page.getByRole("table", { name: "フィードバックの一覧" });
    await expect(table.getByRole("row", { name: /run-000/ })).toBeVisible();
    const pager = page.getByTestId("feedback-pagination");
    await expect(pager).toContainText("1–100 / 203 件");
    await pager.getByRole("button", { name: "次へ" }).click();
    await expect(table.getByRole("row", { name: /run-100/ })).toBeVisible();
    await expect(pager).toContainText("101–200 / 203 件");
    let request = mockApi.lastRequest("GET", "/api/feedback");
    expect([request?.searchParams.get("offset"), request?.searchParams.get("limit")]).toEqual(["100", "100"]);

    // ページは作業状態に残す（再読込しても 2 ページ目）。
    await page.reload();
    await expect(page.getByTestId("feedback-pagination")).toContainText("101–200 / 203 件");

    // 期間を変えると 1 ページ目から読み直す。
    await withListFilters(page.getByTestId("feedback-filters"), async (filters) => {
      await filters.locator("#feedback-period").click();
      await page.getByRole("option", { name: "直近 365 日" }).click();
    });
    await expect(page.getByTestId("feedback-pagination")).toContainText("1–100 / 203 件");
    request = mockApi.lastRequest("GET", "/api/feedback");
    expect(request?.searchParams.get("days")).toBe("365");
    expect(request?.searchParams.get("offset")).toBeNull();
    await expectNoPageHorizontalOverflow(page);
  });
}

test("すべての幅で全幅の一覧 → 全幅の詳細: 先頭を自動で選ばず、選択を URL の ?feedback= に持ち、前へ / 次へで移り、「一覧へ戻る」とブラウザの「戻る」で選んだ行へ戻る", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedReport(mockApi);
  await openRatings(page);
  const layout = page.getByTestId("list-detail-feedback-ratings");
  const list = page.getByTestId("list-detail-feedback-ratings-list");
  const detail = page.getByTestId("list-detail-feedback-ratings-detail");
  const summary = page.getByTestId("feedback-summary");
  // ユーザー管理・確かめるべき実行と同じく、xl 以上でも分割しない（#5071）。
  await expect(layout).toHaveAttribute("data-list-detail-layout", "single");
  await expect(list).toBeVisible();
  await expect(detail).toBeHidden();
  await expect(page).not.toHaveURL(/feedback=/);
  await expect(page.getByTestId("feedback-detail-back")).toHaveCount(0);
  // 件数は一覧の見出しの右の 1 か所（期間・業務 Agent の評価の全件。#1891）。
  await expect(list.getByTestId("feedback-list-count")).toContainText("全 10 件");
  // desktop は質問・評価・評価日時の列。狭い画面は質問の下に評価と日時をまとめる。
  const table = page.getByRole("table", { name: "フィードバックの一覧" });
  const wide = (page.viewportSize()?.width ?? 0) >= 1024;
  await expect(table.getByRole("columnheader", { name: "評価", exact: true })).toHaveCount(wide ? 1 : 0);
  await expect(table.getByRole("columnheader", { name: "評価日時", exact: true })).toHaveCount(wide ? 1 : 0);
  const [listBox, layoutBox] = await Promise.all([list.boundingBox(), layout.boundingBox()]);
  expect(listBox!.width).toBeCloseTo(layoutBox!.width, 0);

  const first = page.getByRole("button", { name: "run-a の質問：今月の契約件数は？ の詳細を表示" });
  await first.click();
  await expect(page).toHaveURL(/feedback=run-a/);
  await expect(list).toBeHidden();
  await expect(summary).toBeHidden();
  await expect(page.getByTestId("feedback-filters")).toBeHidden();
  await expect(detail).toBeVisible();
  await expect(detail).toBeFocused();
  await expect(detail).toContainText("先月との比較が無い。");
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath(`feedback-single-detail-${testInfo.project.name}.png`), fullPage: true });
  // 再読込しても URL から同じ評価を開く。
  await page.reload();
  await expect(detail).toContainText("先月との比較が無い。");
  // 前へ / 次へ（詳細の上端の行）は一覧の今の並びの前後へ移る。
  await expect(page.getByTestId("feedback-detail-pager-previous")).toBeDisabled();
  await page.getByTestId("feedback-detail-pager-next").click();
  await expect(page).toHaveURL(/feedback=run-b/);
  await expect(page.getByTestId("feedback-detail-pager-next")).toBeDisabled();

  await page.getByTestId("feedback-detail-back").click();
  await expect(page).not.toHaveURL(/feedback=/);
  await expect(list).toBeVisible();
  await expect(summary).toBeVisible();
  await expect(page.getByRole("button", { name: "run-b の質問：今月の契約件数は？ の詳細を表示" })).toBeFocused();

  // ブラウザの「戻る」でも一覧へ戻る（一覧から入るときは履歴に積む）。
  await first.click();
  await expect(detail).toBeVisible();
  await page.goBack();
  await expect(list).toBeVisible();
  await expect(page).not.toHaveURL(/feedback=/);
  await expect(first).toBeFocused();
  await expectNoPageHorizontalOverflow(page);
});

test("評価・理由で絞り込み、合う評価が無ければ絞り込みをクリアできる", async ({ page, mockApi }) => {
  seedReport(mockApi);
  await openRatings(page);
  await expect(page.getByRole("table", { name: "フィードバックの一覧" })).toBeVisible();

  // 条件に合う評価が無い応答。
  mockApi.state.feedbackReport = { ...mockApi.state.feedbackReport, items: [], total: 0 };
  await withListFilters(page.getByTestId("feedback-filters"), async (filters) => {
    await filters.locator("#feedback-rating").click();
    await page.getByRole("option", { name: "解決しなかった" }).click();
  });
  await expect(page.getByText("条件に合う評価はありません")).toBeVisible();
  // 0 件でも見出しの右に全件数を出し、ページ送りは出さない（#7513）。
  await expect(page.getByTestId("feedback-list-count")).toHaveText("0 件（全 10 件）");
  await expect(page.getByRole("navigation", { name: "フィードバックの一覧のページ" })).toHaveCount(0);
  expect(mockApi.lastRequest("GET", "/api/feedback")?.searchParams.get("rating")).toBe("not_helpful");

  await page.getByRole("button", { name: "絞り込みをクリア" }).click();
  await withListFilters(page.getByTestId("feedback-filters"), async (filters) => {
    await expect(filters.locator("#feedback-rating")).toContainText("すべて");
  });
  expect(mockApi.lastRequest("GET", "/api/feedback")?.searchParams.get("rating")).toBeNull();
});

test("評価が無い期間は空の状態を出し、読み込み中は経過時間を出す", async ({ page }) => {
  await page.route("**/api/feedback?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.fallback();
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await openRatings(page);
  await expect(page.getByTestId("feedback-loading")).toContainText("フィードバックを読み込んでいます");
  await expect(page.getByText("この期間のフィードバックはありません")).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
});

for (const viewport of VIEWPORTS) {
  test(`業務 Agent の絞り込みの候補を読み取れないときは「すべて」だけを候補なしと見せず、ツールバーの直下に失敗と再試行を出す (#4222, ${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    seedReport(mockApi);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    let agentsFail = true;
    // 後から登録した route が先に呼ばれる（fixture の成功の応答を上書きする）。
    await page.route("**/api/agents", (route) =>
      agentsFail
        ? route.fulfill({
            status: 500,
            json: {
              data: null,
              error_messages: ["業務 Agent の一覧を読み取れませんでした。"],
              warning_messages: [],
              error_code: "database_read_failed",
            },
          })
        : route.fallback()
    );
    await openRatings(page);

    const failure = page.getByTestId("feedback-agent-filter-load-failed");
    await expect(failure).toBeVisible({ timeout: 15_000 });
    // 見出しは欄ごとの文。backend の文は畳んだ「詳細」に入れる（#4817）。
    await expect(failure.getByRole("alert")).toHaveText("絞り込みに使う業務 Agent を読み込めませんでした。");
    await expect(failure.getByText("業務 Agent の一覧を読み取れませんでした。")).toBeHidden();
    expect(await findFieldLoadFailureViolations(page, { expectCount: 1 })).toEqual([]);
    // 一覧は読めるのでそのまま出す。失敗の表示はツールバーの直下。
    const toolbarBox = await page.getByTestId("feedback-filters").boundingBox();
    const failureBox = await failure.boundingBox();
    expect(toolbarBox !== null && failureBox !== null && failureBox.y >= toolbarBox.y + toolbarBox.height).toBe(true);
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`feedback-agent-filter-load-failed-${viewport.name}.png`) });

    agentsFail = false;
    await failure.getByRole("button", { name: "再試行" }).click();
    await expect(failure).toHaveCount(0);
  });
}

// #4222: backend は保存した実行の履歴を読めないとき、手元の実行だけの集計を 200 で返さず、失敗として返す。
for (const viewport of VIEWPORTS) {
  test(`評価の集計を読み取れないときは 0 件の集計を出さず、失敗を出して再試行で回復する (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    seedReport(mockApi);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const reads = await failDatabaseReads(page, "/api/feedback");
    await openRatings(page);

    // 自動の再試行（1・2 秒）の後に失敗を出す。
    const failure = page.locator('[data-failure-kind="other"]');
    await expect(failure.getByRole("alert")).toContainText(DATABASE_READ_FAILED_MESSAGE, { timeout: 15_000 });
    await expect(page.getByTestId("feedback-summary")).toHaveCount(0);
    await expect(page.getByText("この期間のフィードバックはありません")).toHaveCount(0);
    // 絞り込みは読めているのでそのまま出す。
    await expect(page.getByTestId("feedback-filters")).toBeVisible();
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`feedback-read-failed-${viewport.name}.png`) });

    reads.recover();
    await failure.getByRole("button", { name: "再試行", exact: true }).click();
    await expect(failure).toHaveCount(0);
    await expect(page.getByTestId("feedback-summary")).toBeVisible();
  });
}

function seedRatedRun(mockApi: MockApi) {
  mockApi.state.runs.push({
    id: "run-admin-774",
    goal: "今月の契約件数は？",
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [],
    events: [],
    approvals: [],
    artifacts: [
      { id: "answer-1", name: "回答", kind: "answer", content: { text: "今月は 12 件です。" }, created_at: MOCK_NOW },
    ],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "u-2",
    feedback: rating("helpful"),
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

test("管理者はだれの回答にも評価を付けられ、本人の評価とは別に残る", async ({ page, mockApi }) => {
  seedRatedRun(mockApi);
  await openRatings(page);
  await page
    .getByRole("table", { name: "フィードバックの一覧" })
    .getByRole("button", { name: /今月の契約件数は？/ })
    .click();
  const detail = page.getByRole("region", { name: "フィードバックの詳細" });
  await expect(detail.getByTestId("feedback-detail-owner")).toContainText("解決した");
  await expect(detail.getByTestId("feedback-detail-admin")).toContainText("まだ評価していません。");

  const review = detail.getByTestId("admin-review-run-admin-774");
  await expect(review).toContainText("管理者の評価");
  await review.getByRole("button", { name: "解決しなかった" }).click();
  await review.getByRole("button", { name: "内容が正しくない" }).click();
  await review.getByLabel("コメント").fill("件数は 15 件が正しい");
  await review.getByRole("button", { name: "フィードバックを保存" }).click();
  await expect(page.getByText("フィードバックを保存しました。")).toBeVisible();
  expect(mockApi.lastRequest("PUT", "/api/runs/run-admin-774/admin-review")?.body).toEqual({
    rating: "not_helpful",
    reason: "incorrect",
    comment: "件数は 15 件が正しい",
  });
  await expect(detail.getByTestId("feedback-detail-admin")).toContainText("内容が正しくない");
  // 本人の評価はそのまま。
  await expect(detail.getByTestId("feedback-detail-owner")).toContainText("解決した");
  expect(mockApi.lastRequest("PUT", "/api/runs/run-admin-774/feedback")).toBeUndefined();

  // Run の詳細でも管理者の評価を付け直せる（付けた評価が選ばれている）。
  await page.keyboard.press("Escape");
  await page.goto("/runs?id=run-admin-774");
  const runReview = page.getByTestId("admin-review-run-admin-774");
  await expect(runReview.getByRole("button", { name: "解決しなかった" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
});

test("Agent 管理の権限が無い利用者には管理者の評価の操作を出さない", async ({ page, mockApi }) => {
  seedRatedRun(mockApi);
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.feedback"] }));
  await openRatings(page);
  await page
    .getByRole("table", { name: "フィードバックの一覧" })
    .getByRole("button", { name: /今月の契約件数は？/ })
    .click();
  const detail = page.getByRole("region", { name: "フィードバックの詳細" });
  await expect(detail.getByTestId("feedback-detail-admin")).toContainText("まだ評価していません。");
  await expect(detail.getByTestId("admin-review-run-admin-774")).toHaveCount(0);
});

// ---- #810: 解決しなかった回答を評価ケースに追加する -------------------------------------------------

const DISLIKED_QUESTION = "先月の契約件数は？";

function seedDislikedRun(mockApi: MockApi, { comment = "件数は 15 件が正しい" }: { comment?: string } = {}) {
  mockApi.state.runs.push({
    id: "run-dislike-810",
    goal: DISLIKED_QUESTION,
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [
      { id: "step-1", run_id: "run-dislike-810", kind: "tool", status: "completed", tool_call: { name: "nl2sql__nl2sql_query", arguments: {} } },
      { id: "step-2", run_id: "run-dislike-810", kind: "tool", status: "completed", tool_call: { name: "rag__rag_search", arguments: {} } },
    ],
    events: [],
    approvals: [],
    artifacts: [
      { id: "answer-810", name: "回答", kind: "answer", content: { text: "先月は 12 件です。" }, created_at: MOCK_NOW },
    ],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "u-2",
    feedback: rating("not_helpful", "incorrect", "件数が違う"),
    admin_review: comment ? rating("not_helpful", "incorrect", comment) : null,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

function seedEvaluationSets(mockApi: MockApi) {
  const base = { agent_id: "default", description: "", created_by_user_uuid: "local", created_at: MOCK_NOW, updated_at: MOCK_NOW };
  mockApi.state.evaluationSets.push(
    {
      ...base,
      id: "evset-dup",
      name: "契約の評価",
      cases: [{ id: "case-1", question: DISLIKED_QUESTION, expected: "15 件", expected_tools: [], source_run_id: null }],
    },
    {
      ...base,
      id: "evset-open",
      name: "月次の評価",
      cases: [{ id: "case-1", question: "今月の売上は？", expected: "300 万円", expected_tools: [], source_run_id: null }],
    }
  );
}

async function openDislikedDetail(page: Page) {
  await openRatings(page);
  await page
    .getByRole("table", { name: "フィードバックの一覧" })
    .getByRole("button", { name: new RegExp(DISLIKED_QUESTION) })
    .click();
  return page.getByRole("region", { name: "フィードバックの詳細" });
}

for (const viewport of VIEWPORTS) {
  for (const theme of ["light", "dark"] as const) {
    test(`解決しなかった回答を既存の評価セットに追加する (${viewport.name}, ${theme})`, async ({ page, mockApi }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await useTheme(page, theme);
      seedDislikedRun(mockApi);
      seedEvaluationSets(mockApi);
      const detail = await openDislikedDetail(page);

      await detail.getByTestId("feedback-add-case-toggle").click();
      const form = detail.getByTestId("feedback-add-case-form");
      // 質問・管理者のコメント・呼んだツールが入り、同じ質問を持たない評価セットが既定の追加先。
      await expect(form.getByLabel("質問")).toHaveValue(DISLIKED_QUESTION);
      await expect(form.getByLabel("期待する回答の要点")).toHaveValue("件数は 15 件が正しい");
      await expect(form.getByLabel("期待するツール")).toHaveValue("nl2sql__nl2sql_query, rag__rag_search");
      const set = form.locator("#feedback-add-case-set");
      await expect(set).toContainText("月次の評価（1 件）");

      // 同じ質問を持つ評価セットを選ぶと、その場で知らせて追加しない。
      await set.click();
      await page.getByRole("option", { name: "契約の評価（1 件）" }).click();
      await expect(form.getByText("同じ質問のケースが既にあります")).toBeVisible();
      await form.getByRole("button", { name: "評価ケースに追加" }).click();
      expect(mockApi.lastRequest("POST", "/api/evaluation-sets/evset-dup/cases")).toBeUndefined();

      await form.getByLabel("期待するツール").fill("nl2sql_query");
      await set.click();
      await page.getByRole("option", { name: "月次の評価（1 件）" }).click();
      await expect(set).not.toHaveAttribute("aria-invalid", "true");
      await expect(form.getByText("同じ質問のケースが既にあります")).toHaveCount(0);
      await expect(form.getByRole("button", { name: "評価ケースに追加" })).toBeInViewport();
      await expectNoPageHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`feedback-add-case-${viewport.name}-${theme}.png`) });
      await form.getByRole("button", { name: "評価ケースに追加" }).click();

      await expect(page.getByText("「月次の評価」に評価ケースを追加しました")).toBeVisible();
      expect(mockApi.lastRequest("POST", "/api/evaluation-sets/evset-open/cases")?.body).toEqual({
        question: DISLIKED_QUESTION,
        expected: "件数は 15 件が正しい",
        expected_tools: ["nl2sql_query"],
        source_run_id: "run-dislike-810",
      });
      // 追加したら閉じる。
      await expect(detail.getByTestId("feedback-add-case-form")).toHaveCount(0);
    });
  }
}

test("評価セットが無ければ新しい評価セットを作り、期待する回答の要点は必須にする", async ({ page, mockApi }) => {
  seedDislikedRun(mockApi, { comment: "" });
  const detail = await openDislikedDetail(page);
  await detail.getByTestId("feedback-add-case-toggle").click();
  const form = detail.getByTestId("feedback-add-case-form");
  await expect(form.locator("#feedback-add-case-set")).toContainText("新しい評価セットを作る");
  await expect(form.getByLabel("新しい評価セットの名前")).toHaveValue("RAG チャット＋データアシスタント のフィードバック");
  await expect(form.getByLabel("期待する回答の要点")).toHaveValue("");

  await form.getByRole("button", { name: "評価ケースに追加" }).click();
  await expect(form.getByText("期待する回答の要点を入力してください。")).toBeVisible();
  await expect(form.getByLabel("期待する回答の要点")).toBeFocused();
  expect(mockApi.lastRequest("POST", "/api/evaluation-sets")).toBeUndefined();

  await form.getByLabel("期待する回答の要点").fill("15 件");
  await form.getByRole("button", { name: "評価ケースに追加" }).click();
  await expect(page.getByText("「RAG チャット＋データアシスタント のフィードバック」に評価ケースを追加しました")).toBeVisible();
  expect(mockApi.lastRequest("POST", "/api/evaluation-sets")?.body).toEqual({
    agent_id: "default",
    name: "RAG チャット＋データアシスタント のフィードバック",
    description: "",
    cases: [
      {
        question: DISLIKED_QUESTION,
        expected: "15 件",
        expected_tools: ["nl2sql__nl2sql_query", "rag__rag_search"],
        source_run_id: "run-dislike-810",
      },
    ],
  });
});

test("評価ケースの下書きの読み込み中と失敗を出し、再試行できる", async ({ page, mockApi }) => {
  seedDislikedRun(mockApi);
  let failures = 1;
  await page.route("**/api/runs/run-dislike-810/evaluation-case", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    if (failures > 0) {
      failures -= 1;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ data: null, error_messages: ["一時的に下書きを作れませんでした。"], warning_messages: [] }),
      });
      return;
    }
    await route.fallback();
  });
  await page.setViewportSize({ width: 375, height: 812 });
  const detail = await openDislikedDetail(page);
  await detail.getByTestId("feedback-add-case-toggle").click();
  await expect(detail.getByTestId("feedback-add-case-loading")).toContainText("評価ケースの下書きを作っています");
  await expect(detail.getByText("一時的に下書きを作れませんでした。")).toBeVisible();
  await detail.getByRole("button", { name: "再試行" }).click();
  await expect(detail.getByTestId("feedback-add-case-form").getByLabel("質問")).toHaveValue(DISLIKED_QUESTION);
  await expectNoPageHorizontalOverflow(page);
});

test("品質評価の権限が無い利用者と、解決した回答には評価ケースへの追加を出さない", async ({ page, mockApi }) => {
  seedDislikedRun(mockApi);
  seedRatedRun(mockApi);
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.feedback"] }));
  const detail = await openDislikedDetail(page);
  await expect(detail.getByTestId("feedback-detail-owner")).toContainText("解決しなかった");
  await expect(detail.getByTestId("feedback-add-case-toggle")).toHaveCount(0);
});

test("解決した回答の詳細には評価ケースへの追加を出さない", async ({ page, mockApi }) => {
  seedRatedRun(mockApi);
  await openRatings(page);
  await page
    .getByRole("table", { name: "フィードバックの一覧" })
    .getByRole("button", { name: /今月の契約件数は？/ })
    .click();
  const detail = page.getByRole("region", { name: "フィードバックの詳細" });
  await expect(detail.getByTestId("feedback-detail-owner")).toContainText("解決した");
  await expect(detail.getByTestId("feedback-add-case-toggle")).toHaveCount(0);
});

test("Run の詳細の管理者の評価の下から評価ケースに追加でき、通知は自動で消える", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedDislikedRun(mockApi);
  seedEvaluationSets(mockApi);
  await page.goto("/runs?id=run-dislike-810");
  await page.getByTestId("run-add-case-toggle").click();
  const form = page.getByTestId("run-add-case-form");
  await expect(form.getByLabel("質問")).toHaveValue(DISLIKED_QUESTION);
  await page.clock.install();
  await form.getByRole("button", { name: "評価ケースに追加" }).click();
  await expect(page.getByText("「月次の評価」に評価ケースを追加しました")).toBeVisible();
  expect(mockApi.lastRequest("POST", "/api/evaluation-sets/evset-open/cases")?.body).toMatchObject({
    source_run_id: "run-dislike-810",
  });
  await page.mouse.move(0, 0);
  await page.screenshot({ path: testInfo.outputPath("evaluation-added-before-dismiss.png") });
  await page.clock.runFor(4001);
  await expect(page.getByText("「月次の評価」に評価ケースを追加しました")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("evaluation-added-after-dismiss.png") });
});


test("管理者のみの評価を一覧の件数に含め、両方の評価を二重に数えない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRatedRun(mockApi);
  const template = mockApi.state.runs.at(-1)!;
  mockApi.state.runs = [
    { ...template, id: "owner-only", goal: "確認用の質問 A", feedback: rating("helpful"), admin_review: null },
    { ...template, id: "admin-only", goal: "確認用の質問 B", feedback: null, admin_review: rating("not_helpful", "incorrect") },
    { ...template, id: "both", goal: "確認用の質問 C", feedback: rating("helpful"), admin_review: rating("not_helpful", "incorrect") },
  ];
  await openRatings(page);
  await expect(page.getByTestId("feedback-list-count")).toContainText("全 3 件");
  await withListFilters(page.getByTestId("feedback-filters"), async (filters) => {
    await filters.locator("#feedback-rating").click();
    await page.getByRole("option", { name: "解決しなかった", exact: true }).click();
  });
  await expect(page.getByTestId("feedback-list-count")).toContainText("2 件（全 3 件）");
});


test("評価の詳細 URL を開くと保存した見方に関わらず評価のタブを出す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedReport(mockApi);
  await page.goto("/feedback");
  await page.goto("/feedback?feedback=run-a");
  await expect(page.getByRole("tab", { name: "利用者の評価", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("feedback-detail")).toBeVisible();
  if (await page.getByTestId("feedback-detail-back").isVisible()) await page.getByTestId("feedback-detail-back").click();
  await expect(page.getByRole("tab", { name: "利用者の評価", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "確かめるべき実行", exact: true }).click();
  await expect(page).not.toHaveURL(/feedback=/);
  await expect(page.getByRole("tab", { name: "確かめるべき実行", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("削除済みの利用者と評価者は、作成者の記録が無い実行と分けて出す (#7684)", async ({ page, mockApi }) => {
  seedReport(mockApi);
  const report = mockApi.state.feedbackReport as { items: unknown[] };
  report.items = [
    item("run-deleted", { display_name: "", admin_review: rating("helpful") }),
    item("run-none", { display_name: "", user_uuid: null }),
  ];
  await page.goto("/feedback?feedback=run-deleted");
  const user = page.locator("dt", { hasText: /^利用者$/ }).locator("xpath=following-sibling::dd[1]");
  await expect(user).toHaveText("（削除済みのユーザー）");
  await expect(page.getByTestId("feedback-detail-admin")).toContainText("（削除済みのユーザー）");
  await page.goto("/feedback?feedback=run-none");
  await expect(user).toHaveText("作成者の記録なし");
});

test("評価の詳細から最初のクリックでシグナルへ切り替わる", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedReport(mockApi);
  await page.goto("/feedback?feedback=run-a");
  await expect(page.getByTestId("feedback-detail")).toBeVisible();
  const signals = page.getByRole("tab", { name: "確かめるべき実行", exact: true });
  await signals.click();
  await expect(signals).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "確かめるべき実行", exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/feedback=/);
});

for (const resize of [false, true]) {
  test(`評価ケース追加の通知を閉じずに一覧へ戻れる (${resize ? "縮小後" : "最初から375px"})`, { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width: resize ? 1440 : 375, height: 900 });
    await useTheme(page, resize ? "dark" : "light");
    seedDislikedRun(mockApi);
    const detail = await openDislikedDetail(page);
    await detail.getByTestId("feedback-add-case-toggle").click();
    const form = detail.getByTestId("feedback-add-case-form");
    await form.locator("#feedback-add-case-new-set-name").fill("架空の検証用・長い名前を持つフィードバック確認の評価セット");
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await form.getByTestId("feedback-add-case-submit").click();
    const notification = page.getByRole("region", { name: "通知", exact: true });
    await expect(notification).toContainText("評価ケースを追加しました");
    if (resize) await page.setViewportSize({ width: 375, height: 900 });
    const back = page.getByTestId("feedback-detail-back");
    await expect(back).toBeVisible();
    await back.scrollIntoViewIfNeeded();
    await expect.poll(async () => {
      const [toastBox, backBox] = await Promise.all([notification.boundingBox(), back.boundingBox()]);
      return toastBox && backBox ? backBox.y - toastBox.y - toastBox.height : -1;
    }).toBeGreaterThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath(`toast-back-${resize}.png`) });
    await back.click();
    await expect(page.getByTestId("list-detail-feedback-ratings-list")).toBeVisible();
    await expect(notification.getByRole("button", { name: "評価セットを開く", exact: true })).toBeVisible();
    if (resize) {
      await notification.getByRole("button", { name: "評価セットを開く", exact: true }).click();
      await expect(page).toHaveURL(/\/evaluation\?id=/);
    } else {
      await notification.getByRole("button", { name: "閉じる", exact: true }).click();
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--toast-top-clearance"))).toBe("");
    await expect(notification).not.toContainText("評価ケースを追加しました");
  });
}

test("「利用者の評価」の一覧は広い画面で下端まで伸びる（#7524）", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
  await page.setViewportSize({ width: 1440, height: 1500 });
  seedReport(mockApi);
  mockApi.state.feedbackReport = {
    ...mockApi.state.feedbackReport, items: Array.from({ length: 40 }, (_, index) => item(`run-${index}`)), total: 40,
  };
  await openRatings(page);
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
