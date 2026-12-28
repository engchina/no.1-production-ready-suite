import {
  chooseAndEditQuestionTemplate,
  mockQuestionTemplates,
} from "../../../platform/packages/ui/e2e/question-templates-scenario";

import { mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { expect, test } from "./fixtures/test";

const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });
const time = "2026-01-01T00:00:00Z";
const conversation = {
  id: "conv-1",
  search_answer_profile_id: "bv-1",
  title: "合成の会話",
  status: "ACTIVE",
  message_count: 0,
  created_at: time,
  updated_at: time,
};

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
  await mockDatabaseReady(page);
});

test("チャットで質問テンプレートを選び、編集してから送る", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const state = await mockQuestionTemplates(page);
  const sent: unknown[] = [];
  const page1 = { limit: 50, offset: 0, total: 1, has_next: false };
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill({
      json: envelope({
        ...page1,
        items: [{ id: "bv-1", name: "プロファイル A", description: "", status: "ACTIVE", knowledge_base_count: 1, created_at: time, updated_at: time }],
      }),
    }),
  );
  await page.route("**/api/chat/conversations**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/messages/stream")) {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 500, json: envelope(null) });
    }
    return route.fulfill({
      json: envelope(
        path === "/api/chat/conversations" ? { ...page1, items: [conversation] } : { ...conversation, messages: [] },
      ),
    });
  });
  await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1");
  const question = await chooseAndEditQuestionTemplate(page, expect, {
    capture: async (name) => void (await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })),
  });
  expect(state.lists[0].get("product")).toBe("rag");
  expect(sent).toEqual([]); // 選んだだけでは送らない
  await page.getByTestId("chat-run-stop").click();
  await expect.poll(() => JSON.stringify(sent[0])).toContain(question);
});

test("共通の質問テンプレートを管理者が作る", { tag: "@responsive" }, async ({ page }) => {
  const state = await mockQuestionTemplates(page, { canManageShared: true });
  await page.goto("/question-templates");
  await page.getByRole("button", { name: "新規作成" }).click();
  await page.getByRole("radio", { name: /^共通/ }).check();
  await page.getByRole("textbox", { name: /^名前/ }).fill("合成の共通");
  await page.getByRole("checkbox", { name: "NL2SQL" }).uncheck();
  await page.getByRole("textbox", { name: /^本文/ }).fill("1 行目\n2 行目");
  await page.getByTestId("question-template-submit").click();
  await expect.poll(() => state.writes[0]?.body).toEqual({
    kind: "shared",
    name: "合成の共通",
    description: "",
    body: "1 行目\n2 行目",
    products: ["agent", "rag"],
  });
});
