import { mockChatModels } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { expectChatMenuKeyboard, expectNarrowChatLayout } from "../../../platform/packages/ui/e2e/chat-narrow-scenario";
import { mockQuestionTemplates } from "../../../platform/packages/ui/e2e/question-templates-scenario";

import { MOCK_NOW, expect, test } from "./fixtures/mock-api";

const THREAD_ID = `thread_${"c".repeat(32)}`;

test("狭い画面でも、回答を読む領域が画面の高さの 4 割以上ある（#7676）", { tag: "@responsive" }, async ({ page, mockApi, isMobile }) => {
  test.skip(!isMobile, "タッチ端末の大きさで確かめる");
  mockApi.state.runs.push({
    id: "run-1",
    goal: "合成の長い会話の名前は 1 行に収めて省略する",
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [],
    events: [],
    approvals: [],
    artifacts: [{ id: "answer-1", kind: "answer", name: "回答", content: { text: "合成の回答です。\n\n".repeat(40) } }],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "local",
    thread_id: THREAD_ID,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
  await mockChatModels(page);
  await mockQuestionTemplates(page);
  await page.goto(`/chat?agent_id=default&thread_id=${THREAD_ID}`);
  await expect(page.getByTestId("chat-settings-toggle")).toContainText("設定");
  await expectNarrowChatLayout(page, expect);
  await expectChatMenuKeyboard(page, expect);
  // 新しい会話（業務 Agent を選べる間）も同じ。
  await page.getByRole("button", { name: "新しい会話", exact: true }).click();
  await expect(page.locator("[data-chat-toolbar] #chat-agent")).toBeEnabled();
  await expect(page.getByTestId("chat-menu-trigger")).toBeDisabled();
  await expectNarrowChatLayout(page, expect);
});
