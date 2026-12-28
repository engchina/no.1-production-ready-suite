import {
  composerLines,
  expectComposerAutoGrow,
} from "../../../../platform/packages/ui/e2e/composer-auto-grow-scenario";

import { mockChatRequirement } from "./_helpers/chat-requirement";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

const profile = {
  id: "synthetic",
  name: "プロファイル A",
  description: "",
  archived: false,
  allowed_tables: ["APP.SYNTHETIC"],
  allowed_views: [],
  allowed_table_count: 1,
  allowed_view_count: 0,
  version: 1,
};
const time = "2026-10-02T22:00:00Z";

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    route.fulfill({ json: { data: { items: [profile], total: 1, next_cursor: null } } }),
  );
  await page.route("**/api/nl2sql/profiles/*/usage-context", (route) => route.fulfill({ json: { data: profile } }));
});

test("チャットの入力欄が入力の量に合わせて伸び縮みする (#7299)", { tag: "@responsive" }, async ({ page, isMobile }) => {
  await mockChatRequirement(page);
  const conversation = { id: "chat-1", title: "合成の会話", profile_id: "synthetic", created_at: time };
  const turns = Array.from({ length: 6 }, (_, index) => ({
    job_id: `job-${index + 1}`,
    question: `合成の質問 ${index + 1}`,
    status: "done",
    created_at: time,
    steps: [],
    result: {
      generated_sql: "SELECT CATEGORY, SUM(AMOUNT)\nFROM APP.SYNTHETIC\nGROUP BY CATEGORY",
      original_question: `合成の質問 ${index + 1}`,
      explanation: "合成の説明です。",
      safety: { is_safe: true, safety_checked: true },
    },
  }));
  await page.route("**/api/nl2sql/chats**", (route) =>
    route.fulfill({
      json: {
        data:
          new URL(route.request().url()).pathname === "/api/nl2sql/chats"
            ? { items: [conversation], next_cursor: null, total: 1, limit: 25 }
            : { conversation, turns },
      },
    }),
  );
  await page.goto("/previous-chat");
  await page.getByRole("button", { name: "会話の履歴", exact: true }).click();
  await page
    .getByTestId("sql-chat-history")
    .getByRole("button", { name: /^合成の会話/ })
    .click();
  await expect(page.getByTestId("sql-chat-turn")).toHaveCount(6);
  await expectComposerAutoGrow(page, expect, {
    composer: "#sql-chat-composer",
    log: "sql-chat-conversation",
    mouse: !isMobile,
  });
});

test("SQL 生成の質問の欄は、最小と上限の高さを変えずに伸び縮みする (#7299)", { tag: "@responsive" }, async ({ page }) => {
  await page.goto("/query");
  const question = page.locator("#nl2sql-question-input");
  await expect(question).toBeEnabled();
  const state = () =>
    question.evaluate((element) => ({
      height: Math.round(element.getBoundingClientRect().height),
      scrolls: getComputedStyle(element).overflowY === "auto",
    }));
  // 5 行は最小の 144px に入る。8 行は 14px の余白 + 22.75px × 8、10 行からは上限の約 233px でスクロールする。
  for (const [lines, height, scrolls] of [
    [0, 144, false],
    [5, 144, false],
    [8, 196, false],
    [10, 233, true],
    [30, 233, true],
    [0, 144, false],
  ] as const) {
    await question.fill(composerLines(lines));
    await expect.poll(state).toEqual({ height, scrolls });
  }
});
