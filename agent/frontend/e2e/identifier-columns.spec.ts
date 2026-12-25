import type { Page } from "@playwright/test";

import { countIdentifiers, findIdentifierWrapViolations } from "../../../platform/packages/ui/e2e/identifier-checks";
import { MOCK_NOW, evaluationSummary, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #6299: 一覧の表の等幅の識別子（ID・ツール名・モデルの ID）は、語の途中で折らない。
// ID は 1 行に収めて省略し（全体は title とコピー）、名前として読む識別子は区切りの位置でだけ折る。
// データはすべて合成（実在の ID・名前ではない）。

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
] as const;

/** 変更の前後を見比べる撮影の出力先（指定したときだけ画面の全体を撮る）。 */
const screenshotDir = process.env.IDENTIFIER_SCREENSHOT_DIR;

async function capture(page: Page, name: string, viewport: (typeof VIEWPORTS)[number]) {
  if (!screenshotDir) return;
  await page.screenshot({ path: `${screenshotDir}/${name}-${viewport.name}.png`, animations: "disabled" });
}

/** 合成の 16 進の ID（`index` ごとに違う値）。 */
function hexId(index: number, length = 32) {
  return index.toString(16).padStart(4, "0").repeat(Math.ceil(length / 4)).slice(0, length);
}

const TOOL_NAMES = [
  "rag__rag_search",
  "nl2sql__nl2sql_generate_and_execute_sql",
  "echo",
  "inventory_mcp__lookup_stock_by_warehouse_code",
];

function seedAuditRecords(mockApi: MockApi, count: number) {
  for (let index = 1; index <= count; index += 1) {
    mockApi.state.auditRecords.push({
      run_id: `run_${hexId(index)}`,
      run_goal: `合成の実行の目標 ${index}`,
      run_status: "completed",
      run_created_at: MOCK_NOW,
      step_id: `step_${hexId(index)}`,
      tool_name: TOOL_NAMES[index % TOOL_NAMES.length],
      status: index % 5 === 0 ? "failed" : "completed",
      approval_status: null,
      policy_decision: "allow",
      permission_level: "read",
      guardrail_warnings: [],
      duration_ms: 10 * index,
      trace_id: hexId(index + 4096),
      artifact_ids: [],
      error_code: index % 5 === 0 ? "TOOL_EXECUTION_TIMEOUT" : null,
    });
  }
}

// 最後の 1 つは、列の幅の上限より長い合成のモデルの ID（省略して title で全体を見せる）。
const MODEL_IDS = [
  "",
  "xai.grok-4",
  "openai.gpt-oss-120b",
  "meta.llama-3.3-70b-instruct",
  "vendor.synthetic-model-128k-instruct-preview-v2",
];

function seedAgents(mockApi: MockApi, count: number) {
  const [template] = mockApi.state.agents;
  for (let index = 1; index <= count; index += 1) {
    mockApi.state.agents.push({
      ...structuredClone(template),
      id: `agent_${hexId(index)}`,
      // 3 件に 1 件は長い名前にして、モデルの列に残る幅を実データに近づける。
      name:
        index % 3 === 0
          ? `合成の業務 Agent ${String(index).padStart(2, "0")}（問い合わせの一次回答と担当への引き継ぎ）`
          : `合成の業務 Agent ${String(index).padStart(2, "0")}`,
      description: "合成の説明。問い合わせの内容に合わせて資料と業務データを調べる。",
      model_id: MODEL_IDS[index % MODEL_IDS.length],
      source: "custom",
    });
  }
}

function seedEvaluation(mockApi: MockApi) {
  const cases = [
    { id: "case-search", question: "合成の質問 1（資料を調べる）", expected: "合成の要点 1", expected_tools: ["rag_search"] },
    { id: "case-data", question: "合成の質問 2（業務データを集計する）", expected: "合成の要点 2", expected_tools: ["nl2sql_query"] },
    { id: "case-both", question: "合成の質問 3（資料と業務データの両方）", expected: "合成の要点 3", expected_tools: [] },
  ];
  mockApi.state.evaluationSets.push({
    id: "evset-identifier",
    agent_id: "default",
    name: "合成の評価セット",
    description: "",
    cases,
    created_by_user_uuid: "local",
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
  const toolCalls = [
    ["rag__rag_search"],
    ["nl2sql__nl2sql_generate_and_execute_sql", "nl2sql__nl2sql_describe_profile_objects"],
    ["rag__rag_search", "inventory_mcp__lookup_stock_by_warehouse_code", "nl2sql__nl2sql_generate_and_execute_sql", "echo"],
  ];
  const results = cases.map((item, index) => ({
    case: item,
    status: "judged",
    run_id: `run_${hexId(index + 1)}`,
    answer: "合成の回答。",
    judgement: { verdict: index === 1 ? "incorrect" : "correct", score: index === 1 ? 0.2 : 1, summary: "合成の判定。", missing_points: [] },
    tool_calls: toolCalls[index],
    tool_selection_correct: index === 0 ? true : index === 1 ? false : null,
    blocked_tool_calls: index === 2 ? ["inventory_mcp__update_stock_by_warehouse_code"] : [],
    error: null,
    duration_ms: 3200,
  }));
  mockApi.state.evaluations.push({
    id: "eval-identifier",
    agent_id: "default",
    agent_name: "RAG チャット＋データアシスタント",
    set_id: "evset-identifier",
    set_name: "合成の評価セット",
    status: "completed",
    created_by_user_uuid: "local",
    results,
    error: null,
    summary: evaluationSummary(results),
    created_at: MOCK_NOW,
    started_at: MOCK_NOW,
    finished_at: MOCK_NOW,
    agent_version: 1,
    previous_job_id: null,
    previous_summary: null,
    previous_agent_version: null,
    previous_created_at: null,
  });
}

/** 表の行の中の、1 行に収める識別子（`truncate`）の高さが 1 行分か。 */
async function expectSingleLine(page: Page, selector: string) {
  // 狭い画面で畳んだ列（display: none）のセルは数えない（#6297）。
  const heights = await page.locator(selector).evaluateAll((elements) =>
    elements.filter((element) => element.getClientRects().length > 0).map((element) => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      return Math.round(element.getBoundingClientRect().height / lineHeight);
    })
  );
  expect(heights.length).toBeGreaterThan(0);
  expect(heights.filter((lines) => lines !== 1)).toEqual([]);
}

for (const viewport of VIEWPORTS) {
  test.describe(`識別子の列 (${viewport.name})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
    });

    test("監査ログの実行 ID・トレース ID は 1 行に収め、ツール名は語の途中で折らない", async ({ page, mockApi }) => {
      seedAuditRecords(mockApi, 130);
      await page.goto("/audit");
      const table = page.getByRole("table", { name: "監査レコード" });
      await expect(table.getByRole("row")).toHaveCount(101);
      await capture(page, "agent-audit", viewport);

      // ID は 1 行で、省略しても全体が title にあり、コピーできる。
      await expectSingleLine(page, 'table[aria-label="監査レコード"] [data-identifier="truncate"]');
      const firstRow = table.getByRole("row").nth(1);
      const runId = `run_${hexId(1)}`;
      await expect(firstRow.locator(`[data-identifier="truncate"][title="${runId}"]`)).toHaveText(runId);
      await expect(firstRow.getByRole("button", { name: "実行 ID をコピー" })).toBeVisible();
      await expect(firstRow.getByRole("button", { name: "トレース ID をコピー" })).toBeVisible();
      // ツール名・エラーコードは区切りの位置でだけ折る。
      expect(await countIdentifiers(page, 'table[aria-label="監査レコード"]')).toBeGreaterThanOrEqual(300);
      expect(await findIdentifierWrapViolations(page, 'table[aria-label="監査レコード"]')).toEqual([]);
      await expectNoPageHorizontalOverflow(page);
    });

    test("業務 Agent の一覧のモデルの ID は 1 行に収め、最後の行が枠で切れない", async ({ page, mockApi }) => {
      seedAgents(mockApi, 130);
      await page.goto("/agents");
      const table = page.getByRole("table", { name: "業務 Agent 一覧" });
      await expect(table.getByRole("row")).toHaveCount(101);
      await capture(page, "agent-agents", viewport);

      // 表の中を下端までスクロールすると、最後の行の全体が枠の中に見える。
      const scroll = page.getByTestId("agents-scroll-region");
      await scroll.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
      const clipped = await scroll.evaluate((element) => {
        const last = element.querySelector("tbody tr:last-child");
        if (!last) return null;
        const box = element.getBoundingClientRect();
        return Math.round(last.getBoundingClientRect().bottom - (box.top + element.clientTop + element.clientHeight));
      });
      await capture(page, "agent-agents-bottom", viewport);
      expect(clipped).not.toBeNull();
      expect(clipped).toBeLessThanOrEqual(1);

      const longModel = MODEL_IDS[MODEL_IDS.length - 1];
      if (viewport.width >= 768) {
        await expectSingleLine(page, 'table[aria-label="業務 Agent 一覧"] [data-identifier="truncate"]');
        await expect(table.locator(`[data-identifier="truncate"][title="${longModel}"]`).first()).toHaveText(longModel);
      } else {
        // 375px はモデルの列を名前の下の補足に畳み、ID を省略せずに出す（#6297）。
        await expect(table.locator("[data-table-narrow-summary]").filter({ hasText: longModel }).first()).toBeVisible();
      }
      expect(await findIdentifierWrapViolations(page, 'table[aria-label="業務 Agent 一覧"]')).toEqual([]);
      await expectNoPageHorizontalOverflow(page);
    });

    test("品質評価のケース別結果のツール名は語の途中で折らない", async ({ page, mockApi }) => {
      seedEvaluation(mockApi);
      await page.goto("/evaluation");
      const table = page.getByRole("table", { name: "ケース別結果" });
      await expect(table.getByRole("row")).toHaveCount(4);
      await table.scrollIntoViewIfNeeded();
      await capture(page, "agent-evaluation", viewport);

      expect(await countIdentifiers(page, 'table[aria-label="ケース別結果"]')).toBeGreaterThanOrEqual(7);
      expect(await findIdentifierWrapViolations(page, 'table[aria-label="ケース別結果"]')).toEqual([]);
      await expectNoPageHorizontalOverflow(page);
    });
  });
}
