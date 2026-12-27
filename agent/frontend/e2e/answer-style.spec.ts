import { dbUser } from "./fixtures/auth";
import { expect, test } from "./fixtures/mock-api";

// 本人の回答の書き方（アカウントの画面のタブ）と、機能を使うかの設定（モデル設定のカード）。3 製品で共通の画面（#7304）。
for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
]) {
  test.describe(`回答の書き方 (${viewport.name})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
    });

    test("機能がオフの間は使えず、管理者がモデル設定でオンにすると本人がオンにできる", async ({ page, mockApi }) => {
      // 機能の設定は system_admin の画面だけに出る。
      mockApi.state.auth.currentUser = dbUser({ is_system_admin: true, role_codes: ["SYSTEM_ADMIN"] });
      await page.goto("/account?tab=answer-style");
      const toggle = page.getByTestId("answer-style-enabled");
      await expect(page.getByText("管理者がこの機能をオフにしています。")).toBeVisible();
      await expect(toggle).toBeDisabled();

      await page.goto("/settings/model");
      await page.getByTestId("settings-answer-style-enabled").click();
      await page.getByRole("button", { name: "回答の書き方: 保存" }).click();
      await expect(page.getByText("保存しました。3 製品の次の回答から反映します。").first()).toBeVisible();

      await page.goto("/account?tab=answer-style");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(page.getByLabel("プロファイル")).toBeDisabled();
      await toggle.click();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByText("保存しました。次の回答から反映します。").first()).toBeVisible();
      await expect(page.getByLabel("プロファイル")).toBeEnabled();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("自分で直すと自動の更新を止め、「自動に戻す」で戻し、確認してから削除する", async ({ page, mockApi }) => {
      Object.assign(mockApi.state.answerStyle, {
        available: true,
        enabled: true,
        text: "結論を先に書き、手順は番号で示す。",
        updated_at: "2026-12-26T01:00:00Z",
      });
      await page.goto("/account?tab=answer-style");
      const field = page.getByLabel("プロファイル");
      const state = page.getByTestId("answer-style-state");
      await expect(state).toContainText("自動で更新します");
      await field.fill("結論を先に、短く書く。");
      // 保存していない変更があるときは、別のタブへ移る前に確かめる。
      await page.getByRole("tab", { name: "API キー" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "キャンセル" }).click();
      await expect(field).toHaveValue("結論を先に、短く書く。");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(state).toContainText("自動では更新しません");

      await page.getByRole("button", { name: "自動に戻す" }).click();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(state).toContainText("自動で更新します");

      await page.getByTestId("answer-style-object-actions").getByRole("button", { name: /^その他の操作/ }).click();
      await page.getByRole("menuitem", { name: "プロファイルを削除" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "プロファイルを削除" }).click();
      await expect(field).toHaveValue("");
      await expect(state).toContainText("まだありません");
    });
  });
}
