import { composerLines, expectComposerAutoGrow } from "../../../platform/packages/ui/e2e/composer-auto-grow-scenario";

import { MOCK_NOW, expect, test } from "./fixtures/mock-api";

const THREAD_ID = `thread_${"a".repeat(32)}`;

test("チャットの入力欄が入力の量に合わせて伸び縮みする (#7299)", { tag: "@responsive" }, async ({ page, mockApi, isMobile }) => {
  mockApi.state.runs.push({
    id: "run-1",
    goal: "合成の質問",
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [],
    events: [],
    approvals: [],
    artifacts: [
      {
        id: "answer-1",
        kind: "answer",
        name: "回答",
        content: { text: Array.from({ length: 40 }, (_, index) => `合成の回答の段落 ${index + 1} です。`).join("\n\n") },
      },
    ],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "local",
    thread_id: THREAD_ID,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
  await page.goto(`/chat?agent_id=default&thread_id=${THREAD_ID}`);
  await expect(page.getByText("合成の回答の段落 40 です。")).toBeVisible();
  await expectComposerAutoGrow(page, expect, { composer: "#chat-composer", log: "chat-conversation", mouse: !isMobile });

  // 送った後の空の欄は、最小の高さに戻る。
  const composer = page.locator("#chat-composer");
  const height = () => composer.evaluate((element: HTMLElement) => element.offsetHeight);
  const minimum = await height();
  await composer.fill(composerLines(6));
  await expect.poll(height).toBeGreaterThan(minimum);
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await expect.poll(height).toBe(minimum);
});
