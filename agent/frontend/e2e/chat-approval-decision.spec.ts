import type { Page } from "@playwright/test";

import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// チャットの承認の判断は、返った承認の状態で結果を案内する（実行履歴・承認の画面と同じ。#1119）。
// backend はほかの操作者が先に判断した承認を、状態を変えずに 200 で返す。押した判断が自分の判断として
// 残ったときだけ「承認しました」「却下しました」と案内し、それ以外は現在の状態の確認を促す。

const THREAD_ID = `thread_${"c".repeat(32)}`;
const CHANGED_DURING_REVIEW = "この承認の状態が変わりました。最新の内容を確認してください。";

function seedWaitingThread(mockApi: MockApi) {
  const approval: Record<string, unknown> = {
    id: "approval-chat-decision",
    run_id: "run-chat-decision",
    step_id: "step-update",
    tool_call: { name: "erp__update_order", arguments: { order_id: "A-1" } },
    status: "pending",
    reason: "承認が必要です。",
    created_at: MOCK_NOW,
    decided_by: null,
    decided_at: null,
  };
  const run: Record<string, unknown> = {
    id: "run-chat-decision",
    goal: "受注を更新して",
    agent_id: "default",
    runtime_id: "builtin",
    status: "waiting_approval",
    steps: [
      {
        id: "step-update",
        run_id: "run-chat-decision",
        kind: "tool",
        status: "waiting_approval",
        tool_call: { name: "erp__update_order", arguments: { order_id: "A-1" } },
        approval_id: "approval-chat-decision",
      },
    ],
    events: [],
    approvals: [approval],
    artifacts: [],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "local",
    thread_id: THREAD_ID,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  };
  mockApi.state.runs.push(run);
  return { run, approval };
}

async function openThread(page: Page) {
  await page.goto("/chat");
  const viewport = page.viewportSize();
  await page.getByTestId("chat-history-toggle").click();
  if (viewport && viewport.width >= 1024) {
    await page.getByTestId("chat-history").getByRole("button", { name: /^受注を更新して/ }).click();
  } else {
    await page.getByRole("dialog", { name: "会話の履歴" }).getByText("受注を更新して").click();
  }
}

test("ほかの操作者が先に却下した承認を承認しても、「承認しました」と案内しない", async ({ page, mockApi }) => {
  const { run, approval } = seedWaitingThread(mockApi);
  // 判断を送った後、backend に届く前にほかの操作者が却下した。backend は却下のままの Run を 200 で返す。
  await page.route("**/api/approvals/approval-chat-decision/decision", async (route) => {
    Object.assign(approval, { status: "rejected", decided_by: "another.reviewer", decided_at: MOCK_NOW });
    Object.assign(run, { status: "failed" });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: run, error_messages: [], warning_messages: [] }),
    });
  });
  await openThread(page);

  const turn = page.getByTestId("chat-turn-run-chat-decision");
  await turn.getByRole("button", { name: "承認して実行" }).click();

  await expect(page.getByText(CHANGED_DURING_REVIEW, { exact: true })).toBeVisible();
  await expect(page.getByText("承認しました", { exact: true })).toHaveCount(0);
  await expect(page.getByText("却下しました", { exact: true })).toHaveCount(0);
  // 会話を取り直し、判断を待つ表示を外す。
  await expect(turn.getByRole("button", { name: "承認して実行" })).toHaveCount(0);
});

// #6214: 承認・却下を送れなかった失敗は、通知ではなく、押したボタンのある承認の枠の直下の固定の面に出す
// （同じ回答の「確認への回答」の失敗と同じ ApiErrorBanner。押し直せるように残す）。
test("承認の判断を送れなかったら、承認の枠の直下に操作の文と理由・詳細を出し、押し直せる（#6214）", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedWaitingThread(mockApi);
  let fail = true;
  await page.route("**/api/approvals/approval-chat-decision/decision", (route) =>
    fail
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ data: null, error_messages: ["判断を保存できませんでした。"], warning_messages: [] }),
        })
      : route.fallback(),
  );
  await openThread(page);

  const turn = page.getByTestId("chat-turn-run-chat-decision");
  const approve = turn.getByRole("button", { name: "承認して実行" });
  await approve.click();

  const failure = turn.getByTestId("chat-approval-error-run-chat-decision");
  // 見出しは失敗した操作、本文は backend の理由。HTTP ステータスは開いた「詳細」に出す。
  await expect(failure.getByRole("alert")).toContainText("承認の判断を送れませんでした");
  await expect(failure.getByRole("alert")).toContainText("判断を保存できませんでした。");
  await expect(failure.locator("details")).toHaveAttribute("open", "");
  await expect(failure.locator("details")).toContainText("503");
  // 通知には出さない（同じ失敗を重ねない）。
  await expect(page.getByRole("region", { name: "通知", exact: true }).getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("操作を完了できませんでした", { exact: false })).toHaveCount(0);
  // 起点（承認・却下のボタンのある枠）の直下に出す。
  await failure.scrollIntoViewIfNeeded();
  const frameBox = (await turn.getByTestId("chat-approvals-run-chat-decision").boundingBox())!;
  const approveBox = (await approve.boundingBox())!;
  const failureBox = (await failure.boundingBox())!;
  expect(failureBox.y).toBeGreaterThanOrEqual(approveBox.y + approveBox.height);
  expect(failureBox.y).toBeGreaterThanOrEqual(frameBox.y + frameBox.height);
  expect(failureBox.y - (frameBox.y + frameBox.height)).toBeLessThanOrEqual(24);
  await expectNoPageHorizontalOverflow(page);
  await turn.screenshot({ path: testInfo.outputPath("chat-approval-failed.png") });

  // 押し直して通れば、失敗を消して結果を知らせる。
  fail = false;
  await approve.click();
  await expect(page.getByText("承認しました", { exact: true })).toBeVisible();
  await expect(failure).toHaveCount(0);
});

test("自分の判断が通ったときは「却下しました」と案内する", async ({ page, mockApi }) => {
  seedWaitingThread(mockApi);
  await openThread(page);

  const turn = page.getByTestId("chat-turn-run-chat-decision");
  await turn.getByRole("button", { name: "却下", exact: true }).click();

  await expect(page.getByText("却下しました", { exact: true })).toBeVisible();
  await expect(page.getByText(CHANGED_DURING_REVIEW, { exact: true })).toHaveCount(0);
  expect(mockApi.lastRequest("POST", "/api/approvals/approval-chat-decision/decision")?.body).toEqual({
    approved: false,
  });
});
