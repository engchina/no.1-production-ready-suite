import { mockModelEndOfSupport } from "../../../../platform/packages/ui/e2e/model-end-of-support-scenario";

import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
});

const REASON = "業務プロファイルの画面で「LLM Model」を変更してください。";
const profiles = (count: number, model_id: string) =>
  Array.from({ length: count }, (_, index) => ({
    kind: "nl2sql_profile",
    kind_label: "業務プロファイル",
    id: `p${index + 1}`,
    name: `PROFILE_${String(index + 1).padStart(3, "0")}`,
    model_id,
    registered: true,
    blocked_reason: REASON,
    switch_note: "",
  }));

test("モデルを使っている業務プロファイルは、手動で変更する所として一覧に出る (#7235)", { tag: "@responsive" }, async ({ page }) => {
  await mockModelEndOfSupport(page, { usages: profiles(2, "model-b") });
  await page.goto("/settings/model");
  await expect(page.getByText("期限切れ", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "モデル B を使っている所" }).click();
  const sheet = page.getByRole("dialog", { name: "モデル B を使っている所" });
  const manual = sheet.getByRole("region", { name: "手動で変更する" });
  await expect(manual.getByRole("row", { name: /PROFILE_001/ })).toBeVisible();
  // 同じ理由は 1 回だけ出す（#7430）。
  await expect(sheet.getByText(REASON)).toHaveCount(1);
  // まとめて切り替えられる所が無ければ、切り替えの操作を出さない。
  await expect(sheet.getByRole("button", { name: /^後継のモデル/ })).toHaveCount(0);

  await manual.getByRole("searchbox", { name: "名前で検索" }).fill("002");
  await expect(manual.getByText("1 件（全 2 件）")).toBeVisible();
  await expect(manual.getByRole("row", { name: /PROFILE_001/ })).toHaveCount(0);
  await manual.getByRole("link", { name: "PROFILE_002" }).click();
  await expect(page).toHaveURL(/\/profiles\?profile=p2$/);
});

test("「手動で変更する」の一覧はシートの下端まで伸び、行が少なければ中身の高さのまま (#7430)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const narrow = testInfo.project.name === "mobile-375";
  if (!narrow) await page.setViewportSize({ width: 1440, height: 1100 });
  const measure = async (count: number) => {
    await page.unrouteAll();
    await mockDatabaseGateReady(page);
    await mockModelEndOfSupport(page, { usages: profiles(count, "model-a") });
    await page.goto("/settings/model");
    await page.getByRole("button", { name: "モデル A を使っている所" }).click();
    const sheet = page.getByRole("dialog", { name: "モデル A を使っている所" });
    await expect(sheet.getByRole("link", { name: "PROFILE_001" })).toBeVisible();
    return sheet.locator("[data-side-sheet-body]").evaluate((body) => {
      const scroller = body.querySelector('[data-testid="model-usage-manual-list"]')!.closest<HTMLElement>("[data-data-table]")!;
      const rows = scroller.querySelectorAll('tr[data-row-kind="data"]');
      return {
        // 中身の下端から本文の下端まで。
        gap: body.getBoundingClientRect().bottom - body.lastElementChild!.getBoundingClientRect().bottom,
        bodyScrolls: body.scrollHeight - body.clientHeight,
        hidden: scroller.scrollHeight - scroller.clientHeight,
        fiveRows: rows[Math.min(rows.length, 5) - 1].getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom,
      };
    });
  };
  const long = await measure(100);
  expect(long.hidden, "表の中でスクロールする").toBeGreaterThan(400);
  if (narrow) {
    expect(Math.abs(long.fiveRows), "狭い画面は 5 行").toBeLessThanOrEqual(2);
    return;
  }
  expect(long.gap, "下に余白を残さない").toBeLessThanOrEqual(14);
  expect(long.bodyScrolls, "ページ送りがシートの中に収まる").toBeLessThanOrEqual(0);
  const short = await measure(3);
  expect(short.hidden).toBeLessThanOrEqual(0);
  expect(short.gap, "空の枠を伸ばさない").toBeGreaterThan(200);
});
