import { expect, test } from "./fixtures/test";
import { expectNoPageOverflow, mockLocalAuth } from "./_helpers";

test.beforeEach(async ({ page }) => { await mockLocalAuth(page); });

test("実体・別名索引は既定 ON で、切り替え・保存・再読込ができる", { tag: "@responsive" }, async ({ page }) => {
  let enabled = true;
  const patches: unknown[] = [];
  await page.route("**/api/settings/entity-index", async (route) => {
    if (route.request().method() === "PATCH") {
      expect(route.request().headers()["content-type"]).toBe("application/json");
      const payload = route.request().postDataJSON();
      patches.push(payload);
      enabled = payload.enabled;
    }
    await route.fulfill({ json: { data: { enabled }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/settings/entity-index");
  await expect(page.getByText(/検索で使うかは、検索方法の「実体・別名による検索拡張」/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "実体・別名索引", exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "実体・別名索引の構築", exact: true })).toBeVisible();
  const toggle = page.getByRole("radio", { name: /^構築する/ });
  const off = page.getByRole("radio", { name: /^構築しない/ });
  const save = page.getByRole("button", { name: "保存", exact: true });
  await expect(toggle).toBeChecked();
  await expect(page.getByText(/^文書レシピで上書きできます。/)).toBeVisible();
  // 「既定」のバッジは全体の既定(構築する)に付ける(#5447)。
  await expect(toggle).toHaveAccessibleDescription(/^既定/);
  await expect(off).not.toHaveAccessibleDescription(/既定/);
  await expect(save).toBeDisabled();
  await off.click();
  await page.getByRole("button", { name: "変更を破棄" }).click();
  await expect(toggle).toBeChecked();
  for (const next of [false, true]) {
    await (next ? toggle : off).check();
    await save.click();
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(toggle).toBeChecked({ checked: next });
  }
  expect(patches).toEqual([{ enabled: false }, { enabled: true }]);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: test.info().outputPath("entity-index.png"), fullPage: true });
});

test("実体・別名索引は保存失敗時に選択を残して再試行できる", { tag: "@responsive" }, async ({ page }) => {
  let fail = true;
  await page.route("**/api/settings/entity-index", async (route) => {
    if (route.request().method() === "PATCH" && fail) {
      expect(route.request().headers()["content-type"]).toBe("application/json");
      fail = false;
      await route.fulfill({ status: 500, json: { data: null, error_messages: ["設定を保存できませんでした。再試行してください。"], warning_messages: [] } });
      return;
    }
    await route.fulfill({ json: { data: { enabled: route.request().method() === "PATCH" }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/settings/entity-index");
  const toggle = page.getByRole("radio", { name: /^構築する/ });

  await toggle.click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("設定を保存できませんでした。再試行してください。", { exact: true })).toBeVisible();
  await expect(page.getByText("設定を保存できませんでした。再試行してください。", { exact: true })).toContainText("設定を保存できませんでした。");
  await expect(toggle).toBeChecked();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
});

// 幅の上限が効くのは選択肢が少ない画面だけなので、2 個の画面で確かめる（#7523）。
test("選択肢が 2 個のカードは、広い画面でも 1 枚が 40rem を超えない（issue 7523）", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.route("**/api/settings/entity-index", (route) =>
    route.fulfill({ json: { data: { enabled: true }, error_messages: [], warning_messages: [] } })
  );
  await page.goto("/settings/entity-index");
  const group = page.getByRole("radiogroup");
  await expect(group.locator("[data-option-value]")).toHaveCount(2);
  const { widths, groupRem } = await group.evaluate((element) => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const cards = [...element.querySelectorAll("[data-option-value]")];
    return {
      widths: cards.map((card) => card.getBoundingClientRect().width / rem),
      groupRem: element.getBoundingClientRect().width / rem,
    };
  });
  // 置き場所には 40rem を超える余裕があり、上限で止まっている。
  expect(groupRem).toBeGreaterThan(82);
  for (const width of widths) expect(width).toBeCloseTo(40, 1);
});
