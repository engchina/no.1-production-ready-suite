import { mockQuestionTemplates } from "../../../platform/packages/ui/e2e/question-templates-scenario";

import { mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { expect, test } from "./fixtures/test";

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
  await mockDatabaseReady(page);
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
