import { expect, test, type Page } from "./_helpers/test";
import { FIXTURE_BASE_URL } from "./_helpers/web-server";

// `tests/fixtures/*.tsx` を `/@react-refresh` と一緒に読み込むので、dev server の変換が要る。preview（PR の CI）でも
// fixture 用の dev server を開く（tests/e2e/_helpers/web-server.ts。#1583）。
test.use({ baseURL: FIXTURE_BASE_URL });

// #351: 通知はホバー・フォーカス中に消えず、離れたら残り時間から再開する。danger は 8 秒で消える（#2470）。
// タイマーは page.clock で止めて進め、実時間に依存しない。
async function openFixture(page: Page, theme: "light" | "dark") {
  await page.route("**/__toast-pause", (route) => route.fulfill({ contentType: "text/html", body:
    `<html class="${theme === "dark" ? "dark" : ""}" lang="ja"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script><script type="module" src="/tests/fixtures/toast-pause.tsx"></script></body></html>` }));
  // HMR timestamp 付きの自己 import で fixture が二重に実行されないようにする（button-standards.spec.ts と同じ）。
  await page.route(/\/tests\/fixtures\/toast-pause\.tsx\?t=\d+/, (route) => route.fulfill({
    contentType: "text/javascript", body: 'export * from "/tests/fixtures/toast-pause.tsx";' }));
  // 時刻を止め、runFor で進めた分だけ経過させる（操作にかかる実時間を残り時間に混ぜない）。
  await page.clock.install({ time: new Date("2026-09-28T09:00:00+09:00") });
  await page.clock.pauseAt(new Date("2026-09-28T09:00:01+09:00"));
  await page.goto("/__toast-pause");
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 通知の役割・アイコン・フォーカスと動きの抑制`, { tag: "@responsive" }, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page, theme);
    const region = page.getByRole("region", { name: "通知", exact: true });
    const icons = new Set<string>();
    for (const label of ["成功通知", "情報通知", "警告通知", "エラー通知"]) {
      const source = page.getByRole("button", { name: label, exact: true });
      await source.focus();
      await page.keyboard.press("Enter");
      const card = region.getByRole(label === "エラー通知" ? "alert" : "status");
      await expect(card).toBeVisible();
      await expect(region).toHaveAttribute("aria-live", "polite");
      await expect(source).toBeFocused();
      const icon = card.locator('svg[aria-hidden="true"]').first();
      await expect(icon).toBeVisible();
      icons.add(await icon.innerHTML());
      // 抑制は動きを 0.01ms にするだけで、出た直後の 1 コマは 1 件と数えられる。それが終わってから数える（#7201）。
      expect(await card.evaluate(async (el) => {
        await Promise.all(el.getAnimations().filter((animation) => Number(animation.effect?.getComputedTiming().duration) <= 1)
          .map((animation) => animation.finished));
        return el.getAnimations().length;
      })).toBe(0);
      const close = card.getByRole("button", { name: "閉じる" });
      await expect(close).toHaveCSS("cursor", "pointer");
      const box = await close.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
      await close.click();
      await expect(card).toHaveCount(0);
    }
    expect(icons.size).toBe(4);
  });

  test(`${theme}: 通知はホバー・フォーカス中に止まり、danger は閉じるボタンでも消せる`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    const mobile = testInfo.project.name === "mobile-375";
    await openFixture(page, theme);
    const region = page.getByRole("region", { name: "通知", exact: true });

    await page.getByRole("button", { name: "エラー通知" }).click();
    await page.getByRole("button", { name: "成功通知" }).click();
    const danger = region.getByRole("alert");
    const success = region.getByRole("status").filter({ hasText: "保存しました" });
    await expect(danger).toBeVisible();
    await expect(success).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`toast-${theme}.png`) });

    // ホバー（desktop）: 3 秒表示した後に乗せて 10 秒待っても消えず、離れたら残りの 1 秒で消える。
    if (!mobile) {
      await page.clock.runFor(3000);
      await success.hover();
      await page.clock.runFor(10_000);
      await expect(success).toBeVisible();
      await page.mouse.move(0, 0);
      await page.clock.runFor(900);
      await expect(success).toBeVisible();
      await page.clock.runFor(200);
      await expect(success).toHaveCount(0);
      await page.getByRole("button", { name: "成功通知" }).click();
      await expect(success).toBeVisible();
    }

    // フォーカス: 通知の中にフォーカスがある間は消えず、外へ出たら残り時間から再開する。
    await page.clock.runFor(2000);
    await success.getByRole("button", { name: "閉じる" }).focus();
    await page.clock.runFor(10_000);
    await expect(success).toBeVisible();
    await page.getByRole("button", { name: "警告通知" }).focus();
    await page.clock.runFor(1900);
    await expect(success).toBeVisible();
    await page.clock.runFor(200);
    await expect(success).toHaveCount(0);

    // warning は 4 秒で消える。danger は止まっていない時間が 8 秒を超えたので消えている（#2470）。
    await page.getByRole("button", { name: "警告通知" }).click();
    const warning = region.getByRole("status").filter({ hasText: "接続が不安定です" });
    await expect(warning).toBeVisible();
    await page.mouse.move(0, 0);
    await page.clock.runFor(4100);
    await expect(warning).toHaveCount(0);
    await expect(danger).toHaveCount(0);

    // danger は 8 秒で消え、それより前に閉じるボタンでも消せる。
    await page.getByRole("button", { name: "エラー通知" }).click();
    await expect(danger).toBeVisible();
    await page.mouse.move(0, 0);
    await page.clock.runFor(7900);
    await expect(danger).toBeVisible();
    await page.clock.runFor(200);
    await expect(danger).toHaveCount(0);
    await page.getByRole("button", { name: "エラー通知" }).click();
    await expect(danger).toBeVisible();
    await danger.getByRole("button", { name: "閉じる" }).click();
    await expect(danger).toHaveCount(0);

    // 閉じた通知の一時停止が残らない（閉じるボタンを押した通知は DOM から外れる）。
    await page.getByRole("button", { name: "成功通知" }).click();
    await page.mouse.move(0, 0);
    await page.clock.runFor(4100);
    await expect(success).toHaveCount(0);

    // Banner の閉じるボタンは共有 Button（44px、フォーカスリング）。
    const banner = page.getByRole("status").filter({ hasText: "データベースが縮退モードです" });
    const close = banner.getByRole("button", { name: "閉じる" });
    const box = await close.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(43.9);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.9);
    await page.keyboard.press("Tab");
    await close.focus();
    await expect(close).toHaveCSS("outline-style", "solid");
    await banner.screenshot({ path: testInfo.outputPath(`banner-${theme}.png`) });
    await page.keyboard.press("Enter");
    await expect(banner).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 操作付き通知も自動消去し、フォーカス中は止まり操作と閉じるも使える`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await openFixture(page, theme);
    const trigger = page.getByRole("button", { name: "操作付き通知", exact: true });
    const notice = page.getByRole("status").filter({ hasText: "合成の完了通知" });
    await trigger.click();
    await expect(notice).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`action-toast-before-${theme}.png`) });
    await page.clock.runFor(3999);
    await expect(notice).toBeVisible();
    await page.clock.runFor(1);
    await expect(notice).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`action-toast-after-${theme}.png`) });
    await trigger.click();
    await page.clock.runFor(3000);
    await notice.getByRole("button", { name: "結果を開く" }).focus();
    await page.clock.runFor(10000);
    await expect(notice).toBeVisible();
    await trigger.focus();
    await page.mouse.move(0, 0);
    await page.clock.runFor(1000);
    await expect(notice).toHaveCount(0);
    await trigger.click();
    await notice.getByRole("button", { name: "結果を開く" }).click();
    await expect(page.getByText("合成の結果を開きました", { exact: true })).toBeVisible();
    await expect(notice).toHaveCount(0);
    await trigger.click();
    await notice.getByRole("button", { name: "閉じる" }).click();
    await expect(notice).toHaveCount(0);
    await trigger.click();
    await page.mouse.move(0, 0);
    await trigger.focus();
    await page.clock.runFor(4000);
    await expect(notice).toHaveCount(0);
  });
}
