import type { Page } from "@playwright/test";

import { dbUser } from "./fixtures/auth";
import { MOCK_NOW, emptyUsageReport, evaluationSummary, expect, test, type MockApi } from "./fixtures/mock-api";
import { findNarrowTableViolations, measureHorizontalOverflow } from "../../../platform/packages/ui/e2e/layout-checks";

// #6297: 一覧の表は 375px で横にスクロールせず、主な列・状態・行の操作を列で出し、ほかの列は主な列の下の補足に畳む。
// desktop は今までと同じ列。データは合成。

function totals(runs: number, input: number, output: number) {
  return { runs, runs_with_usage: runs, requests: runs * 2, input_tokens: input, output_tokens: output, total_tokens: input + output };
}

function seed(mockApi: MockApi) {
  const report = emptyUsageReport(30) as Record<string, unknown>;
  report.totals = totals(12, 90_000, 10_000);
  report.by_agent = [{ agent_id: "a", agent_name: "合成の業務 Agent A", ...totals(7, 70_000, 5_000) }];
  report.by_user = [{ user_uuid: "u-1", display_name: "利用者 A", ...totals(9, 80_000, 8_000) }];
  report.by_model = [{ model: "synthetic.model-1", ...totals(11, 90_000, 10_000) }];
  mockApi.state.usageReports["30"] = report;
  const cases = [{ id: "case-1", question: "合成の質問 1", expected: "合成の答え", expected_tools: ["rag_search"] }];
  mockApi.state.evaluationSets.push({
    id: "evset-1", agent_id: "default", name: "合成の評価セット", description: "合成の説明", cases,
    created_by_user_uuid: "local", created_at: MOCK_NOW, updated_at: MOCK_NOW,
  });
  const results = cases.map((item) => ({
    case: item, status: "judged", run_id: "run-1", answer: "合成の回答",
    judgement: { verdict: "correct", score: 1, summary: "合成の判定", missing_points: [] },
    tool_calls: ["rag__rag_search"], tool_selection_correct: true, error: null, duration_ms: 3200,
  }));
  mockApi.state.evaluations.push({
    id: "eval-1", agent_id: "default", agent_name: "合成の業務 Agent", set_id: "evset-1", set_name: "合成の評価セット",
    status: "completed", created_by_user_uuid: "local", results, error: null, summary: evaluationSummary(results),
    created_at: MOCK_NOW, started_at: MOCK_NOW, finished_at: MOCK_NOW, agent_version: 1, previous_job_id: null,
    previous_summary: null, previous_agent_version: null, previous_created_at: null,
  });
}

async function expectNarrowTables(page: Page, narrow: boolean, label: string) {
  const tables = page.locator('[data-narrow-layout="collapse"]');
  await expect(tables.first(), `${label} の列を畳む表`).toBeVisible();
  expect(await findNarrowTableViolations(page), `${label} の表のあふれ・行の操作`).toEqual([]);
  expect(await measureHorizontalOverflow(page), `${label} の横あふれ`).toBeLessThanOrEqual(1);
  const summary = tables.first().locator("[data-table-narrow-summary]").first();
  if (narrow) await expect(summary, `${label} の補足`).toBeVisible();
  else await expect(summary, `${label} の補足`).toBeHidden();
}

test("一覧の表は 375px で主な列と行の操作を横スクロールなしで出し、ほかは補足に畳む", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  test.setTimeout(120_000);
  const narrow = testInfo.project.name === "mobile-375";
  seed(mockApi);
  const keys = [
    { id: "key-a", name: "合成のキー A", token_prefix: "prak_example", products: ["agent"], owner_user_uuid: "user-a",
      owner_display_name: "利用者 A", created_at: "2026-01-01T00:00:00Z", expires_at: null, last_used_at: null, expired: false, resource_scopes: {} },
  ];
  await page.route("**/api/security/api-keys**", (route) => route.fulfill({ json: { data: { keys } } }));

  await page.goto("/agents");
  await expectNarrowTables(page, narrow, "業務 Agent");
  const agents = page.getByRole("table", { name: "業務 Agent 一覧" });
  await expect(agents.getByRole("columnheader", { name: "状態" })).toBeVisible();
  await expect(agents.getByRole("columnheader", { name: "スキル数" })).toBeVisible({ visible: !narrow });
  await expect(page.getByTestId("agent-row-actions-default-trigger")).toBeInViewport();

  for (const path of ["/skills", "/settings/mcp-connections", "/settings/tool-policy", "/usage"]) {
    await page.goto(path);
    await expectNarrowTables(page, narrow, path);
  }
  await page.goto("/evaluation?job=eval-1");
  await expect(page.getByRole("table", { name: "ケース別結果" })).toBeVisible();
  await expectNarrowTables(page, narrow, "/evaluation");

  mockApi.setCurrentUser(dbUser({ permissions: ["menu.security_api_keys"] }));
  await page.goto("/settings/security/api-keys");
  await expectNarrowTables(page, narrow, "API キー");
  await expect(page.getByTestId("api-key-row-actions-key-a-trigger")).toBeInViewport();
});
