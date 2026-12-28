import { chooseChatModel, mockChatModels, sendAndReadBody } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { mockLocalAuth, openChatHistory } from "./_helpers";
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
      await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1");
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

/** モデル A を選んで質問を送り、登録済み Q&A の候補を出す（質問はまだ保存されていない）。 */
async function askWithFaqChoice(page: Page, open: () => Promise<void>) {
  await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", (route) =>
    route.fulfill({
      json: envelope({
        suggestions: [{ id: "faq-1", question: "合成の Q&A", answer: "合成の答え", score: 0.9 }],
        question_context_token: "token",
      }),
    }),
  );
  await page.route("**/api/search-answer-profiles/*/clarifications/suggest", (route) =>
    route.fulfill({ json: envelope({ suggestion: null, question_context_token: "token" }) }),
  );
  await open();
  await chooseChatModel(page, "モデル A");
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の質問");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  const skip = page.getByRole("button", { name: "どれでもない（資料を検索する）" });
  await expect(skip).toBeVisible();
  return skip;
}

test("登録済み Q&A の候補を選ぶ前に再読込しても、選んだモデルで回答する", async ({ page }) => {
  await mockChatModels(page);
  const { open, isSend } = await setup(page);
  const skip = await askWithFaqChoice(page, open);
  await page.reload();
  const [request] = await Promise.all([page.waitForRequest(isSend), skip.click()]);
  expect((request.postDataJSON() as { model_ids: string[] }).model_ids).toEqual(["model-a"]);
});

test("登録済み Q&A の候補を選ばずに新しい会話を始めたら、候補を片付けて質問を入力欄に戻す", async ({ page }) => {
  await mockChatModels(page);
  const { open } = await setup(page);
  const skip = await askWithFaqChoice(page, open);
  const row = page.getByTestId("chat-model-row").getByRole("combobox");
  const create = page.getByRole("button", { name: "新しい会話", exact: true });
  const composer = page.getByRole("textbox", { name: "質問", exact: true });

  // 会話を作れなかったら、元の会話の候補とモデルをそのまま残す。
  const created = { ...conversation, id: "conv-2", message_count: 0, messages: [] };
  await page.route("**/api/chat/conversations/conv-2*", (route) => route.fulfill({ json: envelope(created) }));
  let failCreate = true;
  await page.route("**/api/chat/conversations", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (failCreate) return route.fulfill({ status: 500, json: envelope(null) });
    return route.fulfill({ status: 201, json: envelope(created) });
  });
  const failed = page.waitForResponse((response) => response.request().method() === "POST" && response.status() === 500);
  await create.click();
  await failed;
  await expect(skip).toBeVisible();
  await expect(row).toContainText("モデル A");

  failCreate = false;
  await create.click();
  await expect(skip).toHaveCount(0);
  await expect(row).toContainText("既定");
  await expect(composer).toHaveValue("合成の質問");
});

test("最初の質問の Q&A を照会している間に新しい会話を押しても、選んだモデルのまま送信を続ける", async ({ page }) => {
  await mockChatModels(page);
  const { isSend } = await setup(page);
  // 会話はまだ無く、最初の質問で空の会話 conv-2 を作る。
  const created = { ...conversation, id: "conv-2", message_count: 0, messages: [] };
  let exists = false;
  await page.route("**/api/chat/conversations/conv-2*", (route) => route.fulfill({ json: envelope(created) }));
  await page.route(/\/api\/chat\/conversations(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      exists = true;
      return route.fulfill({ status: 201, json: envelope(created) });
    }
    return route.fulfill({
      json: envelope({ items: exists ? [created] : [], total: exists ? 1 : 0, limit: 25, offset: 0, has_next: false }),
    });
  });
  let answer: () => void = () => undefined;
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", async (route) => {
    await asked;
    await route.fulfill({
      json: envelope({ suggestions: [{ id: "faq-1", question: "合成の Q&A", answer: "合成の答え", score: 0.9 }] }),
    });
  });
  await page.route("**/api/search-answer-profiles/*/clarifications/suggest", (route) =>
    route.fulfill({ json: envelope({ suggestion: null }) }),
  );
  await page.goto("/previous-chat?search_answer_profile_id=bv-1");
  await chooseChatModel(page, "モデル A");
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の質問");
  const listed = page.waitForResponse(
    async (response) => /conversations(\?.*)?$/.test(response.url()) && exists && response.request().method() === "GET",
  );
  const querying = page.waitForRequest((request) => request.url().endsWith("/approved-faq/suggest"));
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await Promise.all([listed, querying]);
  await page.getByRole("button", { name: "新しい会話", exact: true }).click();
  answer();
  const skip = page.getByRole("button", { name: "どれでもない（資料を検索する）" });
  const [request] = await Promise.all([page.waitForRequest(isSend), skip.click()]);
  expect((request.postDataJSON() as { model_ids: string[] }).model_ids).toEqual(["model-a"]);
});

test("登録済み Q&A の候補が出ている会話を消したら、候補も片付ける", { tag: "@responsive" }, async ({ page }) => {
  await mockChatModels(page);
  const { open } = await setup(page);
  const skip = await askWithFaqChoice(page, open);
  const sessions = await openChatHistory(page);
  await sessions.getByRole("listitem").hover();
  await sessions.getByRole("button", { name: "「合成の会話」を削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  await expect(skip).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "質問", exact: true })).toHaveValue("合成の質問");
});
