/**
 * 一覧を列見出しで並べ替える（#7461）。
 *
 * - 見出しのボタンで並べ替える。狭い画面（375px）で並べ替えられるのは見出しが見えている列だけで、選択欄は置かない。
 * - クライアント側の一覧は全件を並べてからページに分け、サーバー側でページングする一覧は `sort` / `order` を送る。
 * - 並べ替えると 1 ページ目に戻り、作業状態に残る。壊れた値・知らない列は既定の並びに戻す。
 */
import type { Locator } from "@playwright/test";

import { evaluationSummary, expect, MOCK_NOW, test, type MockApi } from "./fixtures/mock-api";
import { measureHorizontalOverflow } from "../../../platform/packages/ui/e2e/layout-checks";

const SORT_STORAGE = "production-ready-agent.workspace.v1:listSort.";

test.beforeEach(({ page: _page }, testInfo) => {
  testInfo.annotations.push({ type: "issue", description: "#7461" });
});

/** 見出しで並べ替える。`direction` は、並べ替えた後の向き。 */
async function sortBy(scope: Locator, header: string, direction: "昇順" | "降順") {
  const heading = scope.getByRole("columnheader", { name: header, exact: true });
  await heading.getByRole("button").click();
  await expect(heading).toHaveAttribute("aria-sort", direction === "昇順" ? "ascending" : "descending");
}

const sortQuery = (mockApi: MockApi, path: string) => {
  const query = mockApi.lastRequest("GET", path)?.searchParams;
  return [query?.get("sort") ?? null, query?.get("order") ?? null, query?.get("offset") || "0"];
};

function seedAgents(mockApi: MockApi) {
  const base = mockApi.state.agents[0];
  mockApi.state.agents.splice(
    0,
    mockApi.state.agents.length,
    base,
    ...Array.from({ length: 149 }, (_, index) => ({
      ...base,
      id: `agent-${index + 1}`,
      name: `検証 Agent ${index + 1}`,
      source: "runtime",
      skill_ids: Array.from({ length: index === 148 ? 9 : 2 }, (_, skill) => `skill-${skill}`),
    }))
  );
}

test("業務 Agent は全件を並べ替えて 1 ページ目に戻り、再読込しても同じ並びにする", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const wide = page.viewportSize()!.width >= 768;
  seedAgents(mockApi);
  await page.goto("/agents");
  const main = page.getByRole("main");
  const rows = page.locator('[data-testid^="agent-row-agent-"]:not([data-testid*="actions"])');
  await expect(rows.first()).toBeVisible();
  const pager = page.getByTestId("agent-list-pagination");
  await pager.getByRole("button", { name: "次へ" }).click();
  await expect(pager).toContainText("101–150 / 150 件");

  // 2 ページ目の行も含めて並べる（スキルの数が最も多い行は最後の Agent）。
  if (!wide) {
    // 狭い画面で並べ替えられるのは、見出しが見えている「名前」と「状態」だけ。選択欄は置かない。
    await expect(main.getByRole("columnheader").getByRole("button")).toHaveText(["名前", "状態"]);
    await expect(main.getByRole("combobox", { name: "並べ替え" })).toHaveCount(0);
    await sortBy(main, "名前", "降順");
    await expect(pager).toContainText("1–100 / 150 件");
    await expect(rows.first()).toHaveAttribute("data-testid", "agent-row-agent-149");
    expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(0);
    return;
  }
  await sortBy(main, "スキル数", "昇順");
  await expect(pager).toContainText("1–100 / 150 件");
  await sortBy(main, "スキル数", "降順");
  await expect(rows.first()).toHaveAttribute("data-testid", "agent-row-agent-149");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath("agents-sorted.png") });

  await page.reload();
  await expect(rows.first()).toHaveAttribute("data-testid", "agent-row-agent-149");

  // 今の一覧に無い列は既定の並び（名前の昇順）に戻す。
  await page.evaluate((key) => {
    window.sessionStorage.setItem(
      key,
      JSON.stringify({ value: { key: "unknown", direction: "desc" }, expiresAt: Date.now() + 60_000 })
    );
  }, `${SORT_STORAGE}agents`);
  await page.reload();
  await expect(rows.first()).toHaveAttribute("data-testid", "agent-row-agent-1");
});

function feedbackItem(index: number) {
  return {
    run_id: `run-${index}`,
    thread_id: null,
    agent_id: "default",
    agent_name: "合成の業務 Agent",
    user_uuid: "u-1",
    display_name: "利用者 A",
    question: `合成の質問 ${index}`,
    answer: "合成の回答",
    status: "completed",
    signals: ["tool_failed"],
    answer_outcome: null,
    tool_failures: 1,
    approvals_rejected: 0,
    data_tool_calls: 0,
    feedback: { rating: "helpful", reason: null, comment: "", user_uuid: "u-1", updated_at: MOCK_NOW },
    admin_review: null,
    reviewer_display_name: "",
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  };
}

function seedFeedback(mockApi: MockApi) {
  const items = Array.from({ length: 150 }, (_, index) => feedbackItem(index));
  const period = { days: 30, since: MOCK_NOW, until: MOCK_NOW, items, total: items.length };
  const kinds = { runs: 150, flagged: 150, flagged_rate: 1, counts: [{ kind: "tool_failed", count: 150 }] };
  mockApi.state.signalReport = { ...period, kind: null, summary: kinds, previous: kinds };
  const ratings = {
    rated_runs: 150, total: 150, helpful: 150, not_helpful: 0, helpful_rate: 1, reason_counts: [], admin_reviewed: 0, admin_not_helpful: 0,
  };
  mockApi.state.feedbackReport = { ...period, summary: ratings, previous: ratings };
}

test("フィードバックの 2 つの一覧は、並べ替えを API に送って 1 ページ目から読み直す", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedFeedback(mockApi);
  await page.goto("/feedback");
  const signals = page.getByTestId("list-detail-feedback-signals");
  await expect(page.getByTestId("signals-row-run-0")).toBeVisible();
  // 既定の並び（新しい順）は送らない。
  expect(sortQuery(mockApi, "/api/feedback/signals")).toEqual([null, null, "0"]);
  await page.getByTestId("signals-pagination").getByRole("button", { name: "次へ" }).click();
  await expect(page.getByTestId("signals-pagination")).toContainText("101–150 / 150 件");
  await sortBy(signals, "質問", "昇順");
  await expect(page.getByTestId("signals-pagination")).toContainText("1–100 / 150 件");
  expect(sortQuery(mockApi, "/api/feedback/signals")).toEqual(["question", "asc", "0"]);
  await page.screenshot({ path: testInfo.outputPath("signals-sorted.png") });

  // 「評価」の見出しは広い画面だけに出る。
  if (page.viewportSize()!.width < 1024) return;
  await page.getByRole("tab", { name: "利用者の評価" }).click();
  const ratings = page.getByTestId("list-detail-feedback-ratings");
  await expect(page.getByTestId("feedback-row-run-0")).toBeVisible();
  expect(sortQuery(mockApi, "/api/feedback")).toEqual([null, null, "0"]);
  await sortBy(ratings, "評価", "昇順");
  await sortBy(ratings, "評価", "降順");
  await expect.poll(() => sortQuery(mockApi, "/api/feedback")).toEqual(["ratings", "desc", "0"]);
  await page.screenshot({ path: testInfo.outputPath("ratings-sorted.png") });
  // 並べ替えは一覧ごとに残す。
  await page.reload();
  await expect(page.getByTestId("feedback-row-run-0")).toBeVisible();
  expect(sortQuery(mockApi, "/api/feedback")).toEqual(["ratings", "desc", "0"]);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(0);
});

function seedEvaluations(mockApi: MockApi) {
  const results = [
    { id: "case-1", question: "合成の質問 1", score: 0.5, duration_ms: 3000 },
    { id: "case-2", question: "合成の質問 2", score: 0.9, duration_ms: 1000 },
    { id: "case-3", question: "合成の質問 3", score: 0.1, duration_ms: 2000 },
  ].map(({ id, question, score, duration_ms }) => ({
    case: { id, question, expected: "合成の答え", expected_tools: [] },
    status: "judged",
    run_id: `run-${id}`,
    answer: "合成の回答",
    judgement: { verdict: score > 0.4 ? "correct" : "incorrect", score, summary: "合成の判定", missing_points: [] },
    tool_calls: [],
    tool_selection_correct: null,
    error: null,
    duration_ms,
  }));
  mockApi.state.evaluations.push({
    id: "eval-1", agent_id: "default", agent_name: "合成の業務 Agent", set_id: "evset-1", set_name: "合成の評価セット",
    status: "completed", created_by_user_uuid: "local", results, error: null, summary: evaluationSummary(results),
    created_at: MOCK_NOW, started_at: MOCK_NOW, finished_at: MOCK_NOW, agent_version: 1, previous_job_id: null,
    previous_summary: null, previous_agent_version: null, previous_created_at: null,
  });
}

test("品質評価は結果を並べ替えた順に「次へ」で進み、過去の評価は並べ替えを API に送る", async ({ page, mockApi }, testInfo) => {
  test.skip(page.viewportSize()!.width < 768, "スコアと合格率の見出しは広い画面だけに出る");
  seedEvaluations(mockApi);
  await page.goto("/evaluation?job=eval-1");
  const results = page.getByRole("table", { name: "ケース別結果" });
  await expect(results).toBeVisible();
  const questions = results.getByRole("button", { name: /合成の質問/ });
  await sortBy(results, "スコア", "昇順");
  await expect(questions).toContainText(["合成の質問 3", "合成の質問 1", "合成の質問 2"]);
  await results.screenshot({ path: testInfo.outputPath("evaluation-results-sorted.png") });
  await questions.first().click();
  const detail = page.getByRole("dialog", { name: "ケースの詳細" });
  await expect(detail).toContainText("合成の質問 3");
  await expect(page.getByTestId("evaluation-case-pager-previous")).toBeDisabled();
  await page.getByTestId("evaluation-case-pager-next").click();
  await expect(detail).toContainText("合成の質問 1");
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();

  await sortBy(page.getByRole("table", { name: "過去の評価", exact: true }), "合格率", "昇順");
  await expect.poll(() => sortQuery(mockApi, "/api/evaluations")).toEqual(["pass_rate", "asc", "0"]);
  // 表示する評価（最新の評価）は、一覧の並べ替えで変えない。
  await expect(page.getByTestId("evaluation-summary")).toBeVisible();
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(0);
});
