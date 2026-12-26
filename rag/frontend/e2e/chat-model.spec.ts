import { chooseChatModel, mockChatModels, sendAndReadBody } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { mockLocalAuth } from "./_helpers";
import { expect, type Page, test } from "./fixtures/test";

/** チャットで選ぶ回答のモデル（3 製品共通の部品。#7234）。desktop と mobile（375px）で実行する。 */
const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });
const time = "2026-01-01T00:00:00Z";
const conversation = {
  id: "conv-1",
  search_answer_profile_id: "bv-1",
  title: "合成の会話",
  status: "ACTIVE",
  message_count: 2,
  created_at: time,
  updated_at: time,
};
const message = { conversation_id: "conv-1", citations: [], guardrail_warnings: [], status: "COMPLETE", created_at: time };

async function setup(page: Page) {
  await mockLocalAuth(page);
  await page.route("**/api/chat/models", (route) => route.fulfill({ json: envelope([]) }));
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill({
      json: envelope({
        items: [{ id: "bv-1", name: "プロファイル A", description: "", status: "ACTIVE", knowledge_base_count: 1, created_at: time, updated_at: time }],
        total: 1,
        limit: 50,
        offset: 0,
        has_next: false,
      }),
    }),
  );
  await page.route("**/api/chat/conversations**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/messages/stream")) return route.fulfill({ status: 500, json: envelope(null) });
    if (path === "/api/chat/conversations")
      return route.fulfill({ json: envelope({ items: [conversation], total: 1, limit: 25, offset: 0, has_next: false }) });
    return route.fulfill({
      json: envelope({
        ...conversation,
        messages: [
          { ...message, message_id: "q-1", role: "USER", content: "前の質問", model: "model-b" },
          { ...message, message_id: "a-1", role: "ASSISTANT", content: "前の回答", model: "model-b", reply_to_message_id: "q-1" },
        ],
      }),
    });
  });
  return {
    open: async () => {
      await page.goto("/chat?search_answer_profile_id=bv-1&conversation_id=conv-1");
    },
    isSend: (request: { url: () => string }) => request.url().endsWith("/messages/stream"),
  };
}

test("会話の最後の質問で選んだモデルを次の質問に使い、既定へ戻せる", { tag: "@responsive" }, async ({ page }) => {
  await mockChatModels(page);
  const { open, isSend } = await setup(page);
  await open();
  const row = page.getByTestId("chat-model-row");
  await expect(row.getByRole("combobox")).toContainText("モデル B");
  expect(((await sendAndReadBody(page, isSend)).model_ids as string[])[0]).toBe("model-b");

  await open();
  await chooseChatModel(page, "既定");
  expect(((await sendAndReadBody(page, isSend)).model_ids as string[])[0]).toBeUndefined();
});

test("前に選んだモデルが使えなくなったら、選び直すまで送れない", { tag: "@responsive" }, async ({ page }) => {
  await mockChatModels(page, 1);
  const { open, isSend } = await setup(page);
  await open();
  await expect(page.getByTestId("chat-model-row")).toContainText("前に選んだモデルは使えなくなりました");
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の質問");
  await expect(page.getByRole("button", { name: "送信", exact: true })).toHaveAttribute("aria-disabled", "true");
  await chooseChatModel(page, "モデル A");
  expect(((await sendAndReadBody(page, isSend)).model_ids as string[])[0]).toBe("model-a");
});
