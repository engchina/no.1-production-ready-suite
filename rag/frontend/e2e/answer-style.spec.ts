import { expect, test } from "./fixtures/test";

import { apiEnvelope, mockAuthUser, mockDatabaseReady } from "./_helpers";

// 本人の回答の書き方（画面の動きは共有パッケージのテストと Agent の e2e が確かめる。ここは RAG の API とのつながりだけ。#7304）。
test("アカウントの「回答の書き方」をオンにして保存する", { tag: "@responsive" }, async ({ page }) => {
  await mockDatabaseReady(page);
  await mockAuthUser(page, { permissions: ["menu.search"] });
  const style = { available: true, enabled: false, text: "", edited: false, updated_at: null, version: 1, max_chars: 500, questions_per_update: 10 };
  await page.route("**/api/account/answer-style**", async (route) => {
    if (route.request().method() === "PUT") Object.assign(style, route.request().postDataJSON());
    await route.fulfill({ json: apiEnvelope(style) });
  });
  await page.goto("/account?tab=answer-style");
  await page.getByTestId("answer-style-enabled").click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("保存しました。次の回答から反映します。").first()).toBeVisible();
  expect(style.enabled).toBe(true);
});
