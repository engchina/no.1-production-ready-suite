import {
  chooseAndEditQuestionTemplate,
  mockQuestionTemplates,
} from "../../../../platform/packages/ui/e2e/question-templates-scenario";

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

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    route.fulfill({ json: { data: { items: [profile], total: 1, next_cursor: null } } }),
  );
  await page.route("**/api/nl2sql/profiles/*/usage-context", (route) => route.fulfill({ json: { data: profile } }));
});

test("チャットで質問テンプレートを選び、編集してから送る", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const requirement = await mockChatRequirement(page);
  const state = await mockQuestionTemplates(page);
  await page.route("**/api/nl2sql/chats**", (route) =>
    route.fulfill({ json: { data: { items: [], next_cursor: null, total: 0, limit: 25 } } }),
  );
  await page.goto("/previous-chat");
  const question = await chooseAndEditQuestionTemplate(page, expect, {
    capture: async (name) => void (await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })),
  });
  expect(state.lists[0].get("product")).toBe("nl2sql");
  expect(requirement.creates).toEqual([]); // 選んだだけでは送らない
  await page.getByTestId("sql-chat-send").click();
  await expect.poll(() => JSON.stringify(requirement.creates[0])).toContain(JSON.stringify(question).slice(1, -1));
});

test("SQL 生成で組み込みのテンプレートを同じ場所から選ぶ", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockQuestionTemplates(page);
  await page.goto("/query");
  const question = page.locator("#nl2sql-question-input");
  await expect(question).toBeEnabled();
  await page.getByTestId("question-template-open").click();
  const picker = page.getByTestId("question-template-picker");
  await expect(picker.getByText("組み込み", { exact: true })).toHaveCount(4);
  await page.screenshot({ path: testInfo.outputPath("built-in.png") });
  await picker.getByRole("button", { name: /^項目抽出/ }).click();
  await expect(question).toHaveValue("対象テーブル：\n抽出項目：\n抽出条件：");
  await expect(question).toBeFocused();
  await page.keyboard.type("SYNTHETIC");
  await expect(question).toHaveValue("対象テーブル：SYNTHETIC\n抽出項目：\n抽出条件：");

  // この画面は離れてもマウントしたまま。一覧へ移るとシートは閉じ、戻ると入力中の文が残る。
  await page.getByTestId("question-template-open").click();
  await picker.getByRole("link", { name: "テンプレートの一覧を開く" }).click();
  await expect(page.getByRole("heading", { name: "質問テンプレート", level: 1 })).toBeVisible();
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "新規作成" }).click();
  await expect(page.getByRole("textbox", { name: /^名前/ })).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(question).toHaveValue("対象テーブル：SYNTHETIC\n抽出項目：\n抽出条件：");
  await expect(picker).toBeHidden();
});
