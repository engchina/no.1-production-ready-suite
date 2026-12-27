import type { Page } from "@playwright/test";

import { mockModelEndOfSupport } from "../../../platform/packages/ui/e2e/model-end-of-support-scenario";

import { expect, test } from "./fixtures/test";
import { apiEnvelope, mockAuthUser, mockDatabaseReady } from "./_helpers";

// 本人の回答の書き方（アカウントの画面のタブ）と、機能を使うかの設定（モデル設定のカード）。RAG だけの画面（#7304）。
async function mockAnswerStyle(page: Page, initial: Record<string, unknown> = {}) {
  await mockAuthUser(page, { is_system_admin: true, role_codes: ["SYSTEM_ADMIN"], permissions: ["menu.search", "menu.settings_model"] });
  await mockDatabaseReady(page);
  await page.route("**/api/account/api-keys", (route) => route.fulfill({ json: apiEnvelope({ keys: [], public_base_url: "" }) }));
  const style: Record<string, unknown> = {
    available: false, enabled: false, text: "", edited: false, updated_at: null, version: 1,
    max_chars: 500, questions_per_update: 10, ...initial,
  };
  await page.route("**/api/settings/answer-style", (route) => {
    if (route.request().method() === "PUT") style.available = route.request().postDataJSON().enabled;
    return route.fulfill({ json: apiEnvelope({ enabled: style.available }) });
  });
  await page.route(/\/api\/account\/answer-style(\/enabled|\/auto)?$/, (route) => {
    const method = route.request().method();
    const path = new URL(route.request().url()).pathname;
    if (method !== "GET") style.version = Number(style.version) + 1;
    if (path.endsWith("/enabled")) style.enabled = route.request().postDataJSON().enabled;
    else if (path.endsWith("/auto")) style.edited = false;
    else if (method === "PUT") Object.assign(style, { text: route.request().postDataJSON().text, edited: true, updated_at: "2026-12-27T01:00:00Z" });
    else if (method === "DELETE") Object.assign(style, { text: "", edited: false, updated_at: null });
    return route.fulfill({ json: apiEnvelope(style) });
  });
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
]) {
  test.describe(`回答の書き方 (${viewport.name})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
    });

    test("機能がオフの間は使えず、管理者がモデル設定でオンにすると本人がオンにできる", async ({ page }) => {
      await mockAnswerStyle(page);
      await mockModelEndOfSupport(page, { usages: [] });
      await page.goto("/account?tab=answer-style");
      const toggle = page.getByTestId("answer-style-enabled");
      await expect(page.getByText("管理者がこの機能をオフにしています。")).toBeVisible();
      await expect(toggle).toBeDisabled();

      await page.goto("/settings/model");
      await page.getByTestId("settings-answer-style-enabled").click();
      await page.getByRole("button", { name: "回答の書き方: 保存" }).click();
      await expect(page.getByText("保存しました。次の回答から反映します。").first()).toBeVisible();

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

    test("自分で直すと自動の更新を止め、「自動に戻す」で戻し、確認してから削除する", async ({ page }) => {
      await mockAnswerStyle(page, {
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
