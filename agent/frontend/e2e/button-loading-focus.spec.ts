import { expect, test } from "./fixtures/mock-api";
import { chooseSelectFieldOption } from "./fixtures/select-field";

// #355: 共有 Button は loading 中もフォーカスを保ち（ネイティブの disabled ではなく aria-disabled）、
// Enter / Space の連打で二重に保存しない。Agent の代表としてツール権限の保存で確かめる。
for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
]) {
  test(`${viewport.name}: 保存は loading 中もフォーカスを保ち、完了後もボタンに残る`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    let patches = 0;
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    // mock-api より後に登録した route が先に呼ばれる。PATCH を止めてから mock-api に渡す。
    await page.route("**/api/settings/tool-policy", async (route) => {
      if (route.request().method() === "PATCH") {
        patches += 1;
        await released;
      }
      await route.fallback();
    });

    await page.goto("/settings/tool-policy");
    await expect(page.getByRole("heading", { name: "ツール権限", level: 1 })).toBeVisible();

    // 変更が無いと保存は押せない（#6313）。既定動作を変えてから押す。
    await chooseSelectFieldOption(page.getByRole("combobox", { name: "未指定ツールの既定動作" }), { label: "拒否" });
    const save = page.getByRole("button", { name: "保存", exact: true });
    await save.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => patches).toBe(1);
    await expect(save).toHaveAttribute("aria-busy", "true");
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(save).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await expect(save).toBeFocused();

    release();
    await expect(page.getByText("設定を保存しました")).toBeVisible();
    await expect(save).not.toHaveAttribute("aria-busy", /.*/);
    await expect(save).toBeFocused();
    // 保存の後は変更が無いので押せない。フォーカスを持つ間は aria-disabled で残す（#6313）。
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    expect(patches).toBe(1);
    await page.keyboard.press("Shift+Tab");
    await expect(save).toBeDisabled();
  });
}
