import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/mock-api";

// 共有の設定の画面の確定の行と秘密の値の欄を、画面をまたいで同じ形にする（#6312〜#6315）。
for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
]) {
  test.describe(`設定のフォームの形 (${viewport.name})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
    });

    test("OCI 認証設定: 変更が無いと保存と変更を破棄を押せず、変更を破棄でその区画だけ戻す", async ({ page }) => {
      await page.goto("/settings/oci");
      await expect(page.getByRole("heading", { name: "OCI 認証設定", level: 1 })).toBeVisible();
      const save = page.getByRole("button", { name: "OCI 認証設定: 保存" });
      const discard = page.getByRole("button", { name: "OCI 認証設定: 変更を破棄" });
      await expect(save).toBeDisabled();
      await expect(discard).toBeDisabled();
      await expect(page.getByRole("button", { name: "Object Storage: 変更を破棄" })).toBeDisabled();

      // 並びは「保存 → 変更を破棄 → 接続テスト」（#6314）。
      const bar = page.locator("[data-form-action-bar]").filter({ has: save });
      expect(
        await bar.locator("button[data-form-action-id]").evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute("data-form-action-id")),
        ),
      ).toEqual(["save", "discard", "test"]);

      const user = page.getByLabel("ユーザー OCID");
      const saved = await user.inputValue();
      await user.fill("ocid1.user.oc1..changed");
      await expect(save).toBeEnabled();
      await expect(bar.getByText("未保存の変更があります。")).toBeVisible();
      // ほかの区画は変更なしのまま。
      await expect(page.getByRole("button", { name: "Object Storage: 変更を破棄" })).toBeDisabled();

      await discard.click();
      await expect(user).toHaveValue(saved);
      await expect(save).toBeDisabled();
      await expect(bar.getByText("未保存の変更があります。")).toHaveCount(0);
      // 押した変更を破棄は押せなくなってもフォーカスを残す（#6313）。
      await expect(discard).toBeFocused();
    });

    test("モデル設定: 区画ごとに変更を破棄があり、変更が無いと押せない", async ({ page }) => {
      await page.goto("/settings/model");
      await expect(page.getByRole("heading", { name: "モデル設定", level: 1 })).toBeVisible();
      const discards = page.getByRole("button", { name: /: 変更を破棄$/ });
      await expect(discards).toHaveCount(3);
      for (const discard of await discards.all()) await expect(discard).toBeDisabled();
    });

    test("データベース設定: 秘密の値の欄のバッジの右端が、補足の有無に関わらず入力欄の右端にそろう", async ({ page }) => {
      await page.goto("/settings/database");
      await expect(page.getByRole("heading", { name: "データベース設定", level: 1 })).toBeVisible();
      for (const id of ["oracle-password", "oracle-wallet-password"]) {
        const gap = await badgeGap(page, id);
        expect(Math.abs(gap), `${id} のバッジと入力欄の右端の差`).toBeLessThanOrEqual(1);
      }
    });
  });
}

/** ラベルの行（バッジ）の右端と入力欄の右端の差（px）。 */
async function badgeGap(page: Page, id: string): Promise<number> {
  return page.locator(`#${id}`).evaluate((input) => {
    const row = [...document.querySelectorAll<HTMLElement>("[data-secret-field-label-row]")].find((candidate) =>
      candidate.parentElement?.contains(input),
    );
    if (!row) throw new Error(`${input.id} のラベルの行が無い`);
    return row.getBoundingClientRect().right - input.getBoundingClientRect().right;
  });
}
