import { expect, type Page, type TestInfo } from "@playwright/test";
import { expectNoPageOverflow } from "./_helpers";

/** 高い desktop では余白へ拡張し、mobile の表示密度とページ送りを維持する。 */
export async function expectGrowingList(page: Page, testInfo: TestInfo, id: string, pager = `${id}-pagination`) {
  const mobile = testInfo.project.name === "mobile";
  const width = mobile ? 375 : 1280;
  await page.setViewportSize({ width, height: 900 });
  const area = page.getByTestId(`${id}-scroll-region`);
  await expect(area).toBeVisible();
  const before = await area.evaluate((node) => node.clientHeight);
  // 1 ページの 100 行（行の最小の高さ 40px。#6150）が表の領域に収まりきらず、中のスクロールが残る高さにする。
  // 補足つきの 2 行の行（64px）は 900px でも 10 行分の高さを確保するので、その分だけ高くして伸びを見る（#7668）。
  await page.setViewportSize({ width, height: 1300 });
  if (mobile) {
    await expect.poll(() => area.evaluate((node) => node.clientHeight)).toBe(before);
  } else {
    await expect.poll(() => area.evaluate((node) => node.clientHeight)).toBeGreaterThan(before + 200);
  }
  await expect.poll(() => area.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
  await area.focus();
  await area.press("End");
  await expect.poll(() => area.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  if (!mobile) {
    await page.setViewportSize({ width: 1920, height: 1200 });
    await expect(area).toBeVisible();
  }
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath(`${id}-tall.png`), fullPage: true });
  const pagination = page.getByTestId(pager);
  await pagination.getByRole("button", { name: "次へ", exact: true }).click();
  await expect(pagination).toContainText("101–200 / 210 件");
}
