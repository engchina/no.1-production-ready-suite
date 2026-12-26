import { mockModelEndOfSupport } from "../../../platform/packages/ui/e2e/model-end-of-support-scenario";

import { mockLocalAuth } from "./_helpers";
import { expect, test } from "./fixtures/test";

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
});

test("サポート終了日を保存し、使っている検索・回答プロファイルを後継に切り替える (#7235)", { tag: "@responsive" }, async ({ page }) => {
  const received = await mockModelEndOfSupport(page, {
    usages: [
      {
        kind: "search_answer_profile",
        kind_label: "検索・回答プロファイル",
        id: "p1",
        name: "プロファイル A",
        model_id: "model-a",
        registered: true,
        blocked_reason: "",
        switch_note: "",
      },
    ],
  });
  await page.goto("/settings/model");
  await page.getByLabel("サポート終了日 3").fill("2027-01-01");
  await expect(page.getByText("今日で終了", { exact: true })).toBeVisible();
  // 保存していない変更があるあいだは、一覧だけを見られる。
  const open = page.getByRole("button", { name: "モデル A を使っている所" });
  await open.click();
  const sheet = page.getByRole("dialog", { name: "モデル A を使っている所" });
  await expect(sheet.getByText(/未保存の変更があります/)).toBeVisible();
  await sheet.getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "登録モデル: 保存" }).click();
  await expect.poll(() => received.saved.length).toBe(1);
  expect(received.saved[0]).toMatchObject({
    enterprise_ai: { models: [{}, {}, { model_id: "model-c", end_of_support_date: "2027-01-01" }] },
  });

  await open.click();
  await sheet.getByRole("checkbox", { name: "既定のテキストモデル を選択" }).uncheck();
  await sheet.getByRole("combobox", { name: "後継のモデル" }).click();
  await page.getByRole("option", { name: "モデル C" }).click();
  await sheet.getByRole("button", { name: "1 件を切り替え" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "切り替え" }).click();
  await expect(sheet.getByRole("row", { name: /プロファイル A/ })).toContainText("切り替え済み");
  expect(received.switches[0]).toEqual({
    model_id: "model-a",
    successor_model_id: "model-c",
    items: [{ kind: "search_answer_profile", id: "p1", model_id: "model-a" }],
  });
});
