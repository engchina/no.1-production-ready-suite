import type { Page } from "@playwright/test";

import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7699: 業務 Agent の削除。一覧の行の「…」と詳細の「その他の操作」から消し、使っているものがあれば理由を出して断る。

function seedAgent(mockApi: MockApi) {
  mockApi.state.agents.push({
    id: "agent-7699",
    name: "業務 Agent A",
    description: "",
    instructions: "",
    skill_ids: [],
    model_id: "",
    enabled: true,
    source: "runtime",
    versioned: true,
    versions: [{ version: 1, name: "業務 Agent A" }],
    published_version: 1,
    unpublished_changes: false,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

function seedRun(mockApi: MockApi, status: string) {
  mockApi.state.runs.push({
    id: "run-7699",
    goal: "合成の質問 A",
    agent_id: "agent-7699",
    runtime_id: "builtin",
    status,
    steps: [],
    events: [],
    approvals: [],
    artifacts: [],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "local",
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

async function confirmDelete(page: Page) {
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog).toContainText("「業務 Agent A」を削除しますか?");
  await expect(dialog).toContainText("会話と実行の記録は残りますが、質問と評価はできなくなり");
  await dialog.getByRole("button", { name: "削除", exact: true }).click();
}

test("一覧の行から、確かめて削除できる", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedAgent(mockApi);
  await page.goto("/agents");
  await page.getByTestId("agent-row-actions-agent-7699").click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await confirmDelete(page);
  await expect(page.getByText("業務 Agent を削除しました")).toBeVisible();
  await expect(page.getByTestId("agent-row-actions-agent-7699")).toHaveCount(0);
  await expectNoPageHorizontalOverflow(page);
});

test("詳細から削除すると一覧へ戻り、実行の詳細は「削除した業務 Agent」を出す", async ({ page, mockApi }) => {
  seedAgent(mockApi);
  seedRun(mockApi, "completed");
  await page.goto("/agents?id=agent-7699");
  await page.getByTestId("agent-object-actions-more").click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await confirmDelete(page);
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByRole("heading", { name: "業務 Agent 一覧" })).toBeVisible();

  await page.goto("/runs?id=run-7699");
  await expect(page.getByText("削除した業務 Agent", { exact: true })).toBeVisible();
  await expect(page.getByText("agent-7699", { exact: true })).toHaveCount(0);
});

test("終わっていない実行があれば理由を出して断り、業務 Agent を残す", async ({ page, mockApi }) => {
  seedAgent(mockApi);
  seedRun(mockApi, "waiting_approval");
  await page.goto("/agents");
  await page.getByTestId("agent-row-actions-agent-7699").click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await confirmDelete(page);
  await expect(
    page.getByText("この業務 Agent には終わっていない実行が 1 件あります。実行が終わるか、取り消してから削除してください。")
  ).toBeVisible();
  await expect(page.getByTestId("agent-row-actions-agent-7699")).toBeVisible();
});

test("組み込みの業務 Agent には「削除」を出さない", async ({ page }) => {
  await page.goto("/agents");
  await page.getByTestId("agent-row-actions-default").click();
  await expect(page.getByRole("menuitem", { name: "無効にする" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "削除" })).toHaveCount(0);
});

test("業務 Agent を削除した評価セットは、別の業務 Agent を選んで評価できる", async ({ page, mockApi }) => {
  mockApi.state.evaluationSets.push({
    id: "set-7699",
    agent_id: "agent-7699",
    name: "評価セット A",
    description: "",
    cases: [{ id: "case-1", question: "合成の質問 A", expected: "合成の回答 A", expected_tools: [] }],
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
  await page.goto("/evaluation?id=set-7699");
  await expect(page.getByText("業務 Agent: 削除した業務 Agent")).toBeVisible();
  await expect(page.locator("#evaluation-set-evaluated-agent")).toContainText("業務 Agent を選ぶ");
});
