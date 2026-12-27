import { mockDatabaseGateReady, systemAdminMe } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

// 本人の回答の書き方（画面の動きは共有パッケージのテストと Agent の e2e が確かめる。ここは NL2SQL の API とのつながりだけ。#7304）。
test("アカウントの「回答の書き方」をオンにして保存する", { tag: "@responsive" }, async ({ page }) => {
  await mockDatabaseGateReady(page);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ json: { data: { ...systemAdminMe, is_system_admin: false, permissions: [] }, error_messages: [], warning_messages: [] } })
  );
  const style = { available: true, enabled: false, text: "", edited: false, updated_at: null, version: 1, max_chars: 500, questions_per_update: 10 };
  await page.route("**/api/account/answer-style**", async (route) => {
    if (route.request().method() === "PUT") Object.assign(style, route.request().postDataJSON());
    await route.fulfill({ json: { data: style, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/account?tab=answer-style");
  await page.getByTestId("answer-style-enabled").click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("保存しました。次の回答から反映します。").first()).toBeVisible();
  expect(style.enabled).toBe(true);
});
