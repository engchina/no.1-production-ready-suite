import { expectComposerAutoGrow } from "../../../platform/packages/ui/e2e/composer-auto-grow-scenario";

import { mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { expect, test } from "./fixtures/test";

const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });
const time = "2026-01-01T00:00:00Z";
const listPage = { limit: 50, offset: 0, total: 1, has_next: false };
const profile = {
  id: "bv-1",
  name: "プロファイル A",
  description: "",
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: time,
  updated_at: time,
};
const conversation = {
  id: "conv-1",
  search_answer_profile_id: "bv-1",
  title: "合成の会話",
  status: "ACTIVE",
  message_count: 2,
  created_at: time,
  updated_at: time,
};
const message = {
  conversation_id: "conv-1",
  model: null,
  citations: [],
  guardrail_warnings: [],
  trace_id: null,
  status: "COMPLETE",
  created_at: time,
};
const messages = [
  { ...message, message_id: "u1", role: "USER", content: "合成の質問", reply_to_message_id: null },
  {
    ...message,
    message_id: "a1",
    role: "ASSISTANT",
    model: "m1",
    content: Array.from({ length: 40 }, (_, index) => `合成の回答の段落 ${index + 1} です。`).join("\n\n"),
    reply_to_message_id: "u1",
  },
];

test("チャットの入力欄が入力の量に合わせて伸び縮みする (#7299)", { tag: "@responsive" }, async ({ page, isMobile }) => {
  await mockLocalAuth(page);
  await mockDatabaseReady(page);
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill({ json: envelope({ ...listPage, items: [profile] }) }),
  );
  await page.route("**/api/chat/conversations**", (route) =>
    route.fulfill({
      json: envelope(
        new URL(route.request().url()).pathname === "/api/chat/conversations"
          ? { ...listPage, items: [conversation] }
          : { ...conversation, messages },
      ),
    }),
  );
  await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1");
  await expect(page.getByText("合成の回答の段落 40 です。")).toBeVisible();
  await expectComposerAutoGrow(page, expect, { composer: "#chat-composer", log: "chat-messages", mouse: !isMobile });
});
