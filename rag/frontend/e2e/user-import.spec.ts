import { readFile } from "node:fs/promises";

import { mockUserImport } from "../../../platform/packages/ui/e2e/user-import-scenario";

import { mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { expect, test } from "./fixtures/test";

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
  await mockDatabaseReady(page);
});

const csv = (name: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from("合成の CSV") });

test("CSV を確認してから取り込み、一時パスワードをまとめて発行する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const received = await mockUserImport(page);
  const noOverflow = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.goto("/settings/security/users");
  await expect(page.getByTestId("security-users-grid")).toContainText("利用者 0000");
  const openAction = async (name: string) => {
    const button = page.getByRole("button", { name, exact: true });
    // 狭い画面は見出しの操作をメニューに入れる。
    if (!(await button.isVisible())) {
      await page.getByTestId("security-users-actions").getByRole("button", { name: "その他の操作" }).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    } else await button.click();
  };
  await openAction("CSV から取り込む");

  // 誤りがあると、行と理由だけを出す。
  const result = page.getByTestId("user-import-result");
  await page.locator('input[type="file"]').setInputFiles(csv("invalid.csv"));
  await page.getByRole("radio", { name: "一般利用" }).check();
  await page.getByTestId("user-import-check").click();
  await expect(result).toContainText("直す所が 2 件あります");
  await expect(result).toContainText("2 行目と同じ職員番号です。");
  await expect(page.getByTestId("user-import-apply")).toHaveCount(0);
  await noOverflow();
  await page.screenshot({ path: testInfo.outputPath("user-import-problems.png"), fullPage: true });

  // 直した CSV。無効化が多いので、確認の語を入れるまで取り込めない。
  await page.locator('input[type="file"]').setInputFiles(csv("users.csv"));
  await expect(result).toHaveCount(0);
  await page.getByTestId("user-import-check").click();
  await expect(result).toContainText("200 人が無効になります");
  await result.getByRole("button", { name: /^更新/ }).click();
  await expect(result).toContainText("変更前: 部門 Z / グループ 1");
  await expect(page.getByTestId("user-import-apply")).toBeDisabled();
  await page.locator("#user-import-confirmation").fill("ADMIN_EXECUTE");
  await noOverflow();
  await page.screenshot({ path: testInfo.outputPath("user-import-review.png"), fullPage: true });
  await page.getByTestId("user-import-apply").click();

  // 一覧に戻り、所属で絞り込める。
  await expect(page.getByTestId("security-users-count")).toContainText("1,500");
  expect(received.applied[0]).toContain("synthetic-digest");
  await page.getByTestId("security-users-search").fill("部門 B");
  await expect(page.getByTestId("security-users-count")).toContainText("500 件（全 1,500 件）");
  await expect(page.getByTestId("security-users-grid")).toContainText("パスワード未発行");
  await page.screenshot({ path: testInfo.outputPath("user-import-list.png") });

  // 名前と所属は CSV が正本なので、画面では変えられない。
  await page.getByTestId("security-users-grid").getByRole("link", { name: /利用者 0001/ }).click();
  await expect(page.getByLabel("所属部門")).toHaveValue("部門 B");
  await expect(page.locator("#security-user-display-name")).toBeDisabled();
  await expect(page.getByTestId("security-users-sign-in")).toContainText("自動削除の予定");
  await page.getByTestId("security-users-back").click();

  // 一覧で絞り込んで選び、一時パスワードをまとめて発行する。
  await page.getByTestId("security-users-search").fill("グループ 1");
  await page.getByRole("button", { name: "パスワード未発行", exact: true }).click();
  await expect(page.getByTestId("security-users-count")).toContainText("374 件（全 1,500 件）");
  await page.getByTestId("password-issue-bar").scrollIntoViewIfNeeded();
  await page.getByRole("checkbox", { name: "このページをすべて選択" }).check();
  await expect(page.getByTestId("password-issue-bar")).toContainText("100 人選択中");
  await page.getByRole("button", { name: "条件に一致する 374 人をすべて選択", exact: true }).click();
  await noOverflow();
  await page.screenshot({ path: testInfo.outputPath("password-issue-selected.png") });
  await page.getByTestId("password-issue-submit").click();
  await page.getByRole("button", { name: "実行", exact: true }).click();
  await expect(page.getByTestId("password-issue-result")).toContainText("374 人に発行しました");
  expect(received.issued.map((ids) => ids.length)).toEqual([50, 50, 50, 50, 50, 50, 50, 24]);
  await noOverflow();
  await page.screenshot({ path: testInfo.outputPath("password-issue.png") });

  // ダウンロードせずに離れようとすると止め、ダウンロードは 1 回だけ。
  await page.getByRole("button", { name: "すべて", exact: true }).click();
  await page.getByTestId("security-users-grid").getByRole("link", { name: /利用者 0004/ }).click();
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  const downloading = page.waitForEvent("download");
  await page.getByTestId("password-issue-download").click();
  const download = await downloading;
  const body = await readFile(await download.path(), "utf8");
  expect(body.split("\r\n")[1]).toBe('"S00004","利用者 0004","部門 B","グループ 1","Synthetic-S00004"');
  await expect(page.getByTestId("password-issue-result")).toHaveCount(0);
  await page.getByTestId("security-users-grid").getByRole("link", { name: /利用者 0004/ }).click();
  await expect(page.getByTestId("security-users-sign-in")).toBeVisible();
});
