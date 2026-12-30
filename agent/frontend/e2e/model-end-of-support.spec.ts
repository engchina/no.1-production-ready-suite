import { mockModelEndOfSupport } from "../../../platform/packages/ui/e2e/model-end-of-support-scenario";

import { expect, test } from "./fixtures/mock-api";

const agent = (id: string, name: string, extra = {}) => ({
  kind: "agent",
  kind_label: "業務 Agent",
  id,
  name,
  model_id: "model-a",
  registered: true,
  blocked_reason: "",
  switch_note: "業務 Agent は新しい版で公開",
  ...extra,
});

test("サポート終了日を警告し、使っている業務 Agent をまとめて後継に切り替える (#7235)", { tag: "@responsive" }, async ({ page }) => {
  const received = await mockModelEndOfSupport(page, {
    usages: [
      agent("a", "業務 Agent A"),
      agent("b", "業務 Agent B"),
      agent("c", "業務 Agent C", { blocked_reason: "公開していない変更があります。" }),
      agent("d", "業務 Agent D", { model_id: "model-z", registered: false }),
    ],
    failOnce: ["b"],
  });
  await page.goto("/settings/model");
  await expect(page.getByLabel("モデル 1 のサポート終了日")).toHaveValue("2026-12-31");
  await expect(page.getByText("期限切れ", { exact: true })).toBeVisible();
  await expect(page.getByText("終了まで 90 日", { exact: true })).toBeVisible();

  const open = page.getByRole("button", { name: "モデル A を使っている所" });
  await open.click();
  const sheet = page.getByRole("dialog", { name: "モデル A を使っている所" });
  await expect(sheet.getByText("公開していない変更があります。")).toBeVisible();
  await expect(sheet.getByRole("checkbox", { name: "業務 Agent C を選択" })).toHaveCount(0);
  await expect(sheet.getByRole("link", { name: "業務 Agent C" })).toHaveAttribute("href", /\/agents\?id=c$/);
  await sheet.getByRole("button", { name: /^後継のモデル/ }).click();
  await page.getByRole("option", { name: "モデル C" }).click();
  await sheet.getByRole("button", { name: "4 件を切り替え" }).click();
  const confirm = page.getByRole("alertdialog", { name: "4 件を「モデル C」に切り替えますか？" });
  await expect(confirm).toContainText("全体の既定は 3 製品に反映、業務 Agent は新しい版で公開されます。");
  await confirm.getByRole("button", { name: "切り替え" }).click();

  // 1 件ずつ結果を出し、失敗した所だけをやり直す。
  await expect(sheet.getByText("3 件を切り替えました。1 件は切り替えられませんでした。")).toBeVisible();
  await expect(sheet.getByRole("row", { name: /業務 Agent B/ })).toContainText("失敗");
  await expect(sheet.getByRole("row", { name: /業務 Agent A/ })).toContainText("切り替え済み");
  await sheet.getByRole("button", { name: "1 件を切り替え" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "切り替え" }).click();
  await expect(sheet.getByText("1 件を切り替えました。", { exact: true })).toBeVisible();
  expect(received.switches.map((item) => (item.items as { id: string }[]).map(({ id }) => id))).toEqual([
    ["default_text_model_id", "a", "b", "d"],
    ["b"],
  ]);

  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(open).toBeFocused();
  await expect(page.getByRole("button", { name: /^既定のテキストモデル/ })).toContainText("モデル C");
});
