import type { Page } from "@playwright/test";

import { progressCardLayout } from "../../../platform/packages/ui/e2e/progress-card-checks";
import { ProgressLog } from "./fixtures/chat-progress-events";
import { expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7266: 業務 Agent が書いた手順の一覧を「処理の経過」の上に出す。状態は書かれたとおりに進み、終わった Run に残った
// 手順は「未完了」にする。書いていない Run では何も出さない。値は合成。

const RUN_ID = "run-task-steps";
const THREAD_ID = `thread_${"c".repeat(32)}`;
const TITLES = [
  "備品の貸出の期限と延長の条件を、二つの手順書から調べる",
  "二つの手順書で違う点を比べる",
  "比べた結果を表にまとめる",
];

const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

function update(id: string, ...statuses: string[]) {
  return {
    id,
    run_id: RUN_ID,
    kind: "tool",
    status: "completed",
    tool_call: {
      name: "task_steps_update",
      arguments: { steps: statuses.map((status, index) => ({ title: TITLES[index], status })) },
      trace_id: `call-${id}`,
    },
    tool_result: { name: "task_steps_update", success: true, output: { remaining: 1 } },
    started_at: at(-2_000),
    completed_at: at(-1_900),
  };
}

function seedRun(mockApi: MockApi, status: string, steps: unknown[]) {
  const startedAt = at(-4_000);
  const progress = new ProgressLog(RUN_ID, undefined, startedAt).step("chat-1", "done", { startedAt, kind: "plan" });
  if (status === "running") progress.step("tool:synthetic_tool", "running", { params: { tool: "synthetic_tool", title: "合成の資料の検索" } });
  else progress.terminal(status === "completed" ? "done" : status === "failed" ? "failed" : "cancelled");
  mockApi.state.runs.push({
    id: RUN_ID,
    goal: "合成の手順書を比べて",
    agent_id: "default",
    runtime_id: "builtin",
    status,
    steps,
    events:
      status === "failed"
        ? [{ id: "end", run_id: RUN_ID, type: "runtime.failed", message: "合成の失敗です。", payload: { error_code: "test.unavailable" }, created_at: at(0) }]
        : [],
    approvals: [],
    artifacts: status === "completed" ? [{ id: "answer-1", kind: "answer", name: "回答", content: { text: "合成の回答です。" } }] : [],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "local",
    thread_id: THREAD_ID,
    created_at: startedAt,
    updated_at: startedAt,
    progress_events: progress.events,
  });
  return mockApi.state.runs.at(-1) as Record<string, unknown>;
}

const openChat = (page: Page) => page.goto(`/chat?agent_id=default&thread_id=${THREAD_ID}`);
const card = (page: Page) => page.getByTestId("task-steps");
const rows = (page: Page) => card(page).getByRole("listitem");

async function expectStatuses(page: Page, ...labels: string[]) {
  await expect(rows(page)).toHaveText(labels.map((label, index) => new RegExp(`^${TITLES[index]}${label}$`)));
}

test("手順の一覧を処理の経過の上に出し、状態が進み、終わったら閉じる", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const run = seedRun(mockApi, "running", [update("s1", "in_progress", "pending", "pending")]);
  await openChat(page);

  await expect(page.getByTestId("task-steps-summary")).toHaveText("手順（0 / 3 完了）");
  await expectStatuses(page, "実行中", "未着手", "未着手");
  // 回るスピナーは処理の経過の今の段だけ（messaging.md §3.7）。
  await expect(card(page).locator(".animate-spin")).toHaveCount(0);
  // 処理の経過には、一覧の更新を行として重ねない。
  await expect(page.getByTestId("chat-progress")).not.toContainText("手順の一覧");
  const progress = page.getByTestId("chat-progress");
  const [above, below] = [await card(page).boundingBox(), await progress.boundingBox()];
  expect(above!.y + above!.height).toBeLessThan(below!.y);
  expect([above!.x, above!.width]).toEqual([below!.x, below!.width]);
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("running.png") });

  run.steps = [...(run.steps as unknown[]), update("s2", "completed", "in_progress", "pending")];
  await expect(page.getByTestId("task-steps-summary")).toHaveText("手順（1 / 3 完了）");
  await expectStatuses(page, "完了", "実行中", "未着手");

  run.steps = [...(run.steps as unknown[]), update("s3", "completed", "completed", "completed")];
  run.status = "completed";
  run.artifacts = [{ id: "answer-1", kind: "answer", name: "回答", content: { text: "合成の回答です。" } }];
  run.progress_events = new ProgressLog(RUN_ID).step("chat-1", "done", { kind: "respond" }).terminal("done").events;
  await expect(page.getByText("合成の回答です。")).toBeVisible();
  await expect(page.getByTestId("task-steps-summary")).toHaveText("手順（3 / 3 完了）");
  await expect(rows(page).first()).toBeHidden();
  await page.getByTestId("task-steps-summary").focus();
  await page.keyboard.press("Enter");
  await expectStatuses(page, "完了", "完了", "完了");
});

for (const [status, label] of [["cancelled", "停止した"], ["failed", "失敗した"], ["completed", "一覧を直さずに回答した"]] as const) {
  test(`${label}実行に残った手順は「未完了」で出す（チャットと実行の詳細）`, { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
    seedRun(mockApi, status, [update("s1", "completed", "in_progress", "pending")]);
    await openChat(page);
    for (const surface of ["chat", "detail"]) {
      if (surface === "detail") await page.goto(`/runs?id=${RUN_ID}`);
      await expect(page.getByTestId("task-steps-summary")).toHaveText("手順（1 / 3 完了）");
      // 失敗は開いたまま、停止と完了は閉じる（処理の経過と同じ）。
      if (status !== "failed") {
        await expect(rows(page).first()).toBeHidden();
        await page.getByTestId("task-steps-summary").click();
      }
      await expectStatuses(page, "完了", "未完了", "未完了");
      await expectNoPageHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`${surface}.png`) });
    }
  });
}

test("手順を書いていない実行では、一覧を出さない", async ({ page, mockApi }) => {
  seedRun(mockApi, "completed", []);
  await openChat(page);
  await expect(page.getByText("合成の回答です。")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(() => progressCardLayout(page.getByTestId("chat-progress"))).toMatchObject({ card: true, separateFromAnswer: true });
  await page.goto(`/runs?id=${RUN_ID}`);
  await expect(page.getByTestId("run-timeline-section")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});
