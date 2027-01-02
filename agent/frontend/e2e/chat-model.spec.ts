import { chooseChatModel, mockChatModels, sendAndReadBody } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { openChatSettings } from "../../../platform/packages/ui/e2e/chat-narrow-scenario";
import type { Page, Request } from "@playwright/test";

import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";

/** チャットで選ぶ回答のモデル（3 製品共通の部品。#7234）。desktop と mobile-375 で実行する。 */
const THREAD_ID = `thread_${"c".repeat(32)}`;

function setup(page: Page, mockApi: MockApi) {
  mockApi.state.runs.push({
    id: "run-chat-model",
    goal: "前の質問",
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [],
    events: [],
    approvals: [],
    artifacts: [{ id: "answer-1", kind: "answer", name: "回答", content: { text: "前の回答" } }],
    pending_tool_calls: [],
    metadata: { chat_model_id: "model-b" },
    created_by_user_uuid: "local",
    thread_id: THREAD_ID,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
  return {
    open: async () => {
      await page.goto(`/chat?agent_id=default&thread_id=${THREAD_ID}`);
    },
    isSend: (request: Request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/runs",
  };
}

test("会話の最後の質問で選んだモデルを次の質問に使い、既定へ戻せる", { tag: "@responsive" }, async ({ page, mockApi }) => {
  await mockChatModels(page);
  const { open, isSend } = setup(page, mockApi);
  await open();
  const row = page.getByTestId("chat-model-row");
  await openChatSettings(page);
  await expect(row.getByRole("combobox")).toContainText("モデル B");
  expect((await sendAndReadBody(page, isSend)).model_id).toBe("model-b");

  await open();
  await chooseChatModel(page, "既定");
  expect((await sendAndReadBody(page, isSend)).model_id).toBeUndefined();
});

test("前に選んだモデルが使えなくなったら、選び直すまで送れない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  await mockChatModels(page, 1);
  const { open, isSend } = setup(page, mockApi);
  await open();
  await expect(page.getByTestId("chat-model-row")).toContainText("前に選んだモデルは使えなくなりました");
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の質問");
  await expect(page.getByRole("button", { name: "送信", exact: true })).toHaveAttribute("aria-disabled", "true");
  await chooseChatModel(page, "モデル A");
  expect((await sendAndReadBody(page, isSend)).model_id).toBe("model-a");
});

test("選べるモデルが 1 つでも選べ、「既定」の名前は業務 Agent の切り替えに追従する（#7432）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  await mockChatModels(page, 1);
  const [base] = mockApi.state.agents;
  const agent = (id: string, name: string, published: string, draft = published) => ({
    ...structuredClone(base),
    id,
    name,
    model_id: draft,
    versions: [{ ...structuredClone((base.versions as object[])[0]), version: 1, model_id: published }],
    published_version: 1,
  });
  mockApi.state.agents = [
    agent("default", "合成 Agent A", ""),
    // 下書きのモデルを変えても、公開中の版のモデルで実行する。
    agent("agent-b", "合成 Agent B", "model-b", "model-a"),
    agent("agent-c", "合成 Agent C", "removed"),
  ];
  mockApi.state.modelDisplayNames = { "": "モデル C", "model-a": "モデル A", "model-b": "モデル B" };
  await page.goto("/chat?agent_id=default");
  const model = page.getByTestId("chat-model-row").getByRole("combobox");
  await openChatSettings(page);
  await expect(model).toHaveText("既定（モデル C）");
  await model.click();
  await expect(page.getByRole("option")).toHaveText(["既定（モデル C）", "モデル A"]);
  await page.keyboard.press("Escape");

  for (const [name, label] of [
    ["合成 Agent B", "既定（モデル B）"],
    // 登録に無いモデルの名前は分からない。
    ["合成 Agent C", "既定"],
  ]) {
    await page.locator("#chat-agent").click();
    await page.getByRole("option", { name }).click();
    await expect(model).toHaveText(label);
  }
  await chooseChatModel(page, "モデル A");
  const isSend = (request: Request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/runs";
  expect((await sendAndReadBody(page, isSend)).model_id).toBe("model-a");
});
