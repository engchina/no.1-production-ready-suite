import { openChatSettings } from "../../../platform/packages/ui/e2e/chat-narrow-scenario";
import {
  chooseAndEditQuestionTemplate,
  mockQuestionTemplates,
} from "../../../platform/packages/ui/e2e/question-templates-scenario";

import { expect, test } from "./fixtures/mock-api";

test("チャットで質問テンプレートを選び、編集してから送る", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const state = await mockQuestionTemplates(page);
  await page.goto("/chat?agent_id=default");
  const sent: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/runs") sent.push(request.postDataJSON());
  });
  const question = await chooseAndEditQuestionTemplate(page, expect, {
    capture: async (name) => void (await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })),
  });
  expect(state.lists[0].get("product")).toBe("agent");
  expect(state.lists[0].get("usable")).toBe("true");
  expect(sent).toEqual([]); // 選んだだけでは送らない
  await page.getByTestId("chat-send").click();
  await expect.poll(() => sent[0]).toMatchObject({ goal: question });
});

test("質問テンプレートの一覧を絞ってダウンロードし、共通を引用して個人用に保存する", { tag: "@responsive" }, async ({
  page,
}, testInfo) => {
  const state = await mockQuestionTemplates(page);
  const toolbar = page.getByTestId("question-templates-toolbar");
  await page.goto("/chat?agent_id=default");
  await openChatSettings(page);
  await page.getByTestId("question-template-open").click();
  await page.getByRole("link", { name: "テンプレートの一覧を開く" }).click();
  await expect(page.getByRole("heading", { name: "質問テンプレート", level: 1 })).toBeVisible();
  await expect(page.getByTestId("question-templates-table").getByRole("row").nth(1)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("list.png") });
  await page.getByTestId("question-templates-pagination").getByRole("button", { name: /次/ }).click();
  await expect.poll(() => state.lists.at(-1)?.get("offset")).toBe("100");

  const openFilters = toolbar.getByRole("button", { name: /^絞り込み/ });
  const sheet = await openFilters.isVisible();
  if (sheet) await openFilters.click();
  await page.locator("#question-templates-kind").click();
  await page.getByRole("option", { name: "共通" }).click();
  if (sheet)
    await page.getByTestId("question-templates-toolbar-filters-sheet").getByRole("button", { name: /を表示$/ }).click();
  await expect.poll(() => state.lists.at(-1)?.get("kind")).toBe("shared");
  expect(state.lists.at(-1)?.get("offset")).toBe("0");

  await page.getByTestId("question-templates-download").click();
  const bulk = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Word" }).click();
  expect((await bulk).suggestedFilename()).toBe("質問テンプレート.docx");
  expect(state.exports[0]).toBe("/api/question-templates/export?kind=shared&format=docx");

  await page.getByTestId("question-template-actions-template-1-trigger").click();
  const single = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "ダウンロード（CSV）" }).click();
  expect((await single).suggestedFilename()).toBe("集計の条件をそろえる.csv");
  expect(state.exports[1]).toBe("/api/question-templates/template-1/export?format=csv");

  // 共通は読むだけ。引用すると、個人用の新規作成になる。
  await page.getByRole("link", { name: /^集計の条件をそろえる 期間/ }).click();
  await expect(page.getByText("共通のテンプレートは管理者だけが変更できます。")).toBeVisible();
  await expect(page.getByTestId("question-template-submit")).toHaveCount(0);
  await page.getByRole("button", { name: "引用して個人用に作成" }).click();
  const name = page.getByRole("textbox", { name: /^名前/ });
  await expect(name).toHaveValue("集計の条件をそろえる");
  await name.fill("");
  await page.getByTestId("question-template-submit").click();
  await expect(page.getByText("名前を入力してください。")).toBeVisible();
  await expect(name).toBeFocused();
  await name.fill("自分用の集計");
  await page.screenshot({ path: testInfo.outputPath("editor.png"), fullPage: true });
  await page.getByTestId("question-template-submit").click();
  await expect(page.getByRole("heading", { name: "自分用の集計", level: 1 })).toBeVisible();
  expect(state.writes[0]).toMatchObject({ method: "POST", body: { kind: "personal", name: "自分用の集計" } });
  await expect(page).toHaveURL(/template=template-new/);

  // 作成した後もそのまま直せる。保存していない変更は、確かめてから捨てる。
  await name.fill("自分用の集計 2");
  await page.getByTestId("question-template-back").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "キャンセル" }).click();
  await page.getByTestId("question-template-submit").click();
  await expect.poll(() => state.writes[1]).toMatchObject({ method: "PATCH", body: { version: 1, name: "自分用の集計 2" } });
  await expect(page.getByRole("heading", { name: "自分用の集計 2", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /その他の操作/ }).click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  await expect.poll(() => state.writes[2]?.method).toBe("DELETE");
  await expect(toolbar).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
