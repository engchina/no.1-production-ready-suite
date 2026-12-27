/** 対象選択・ダウンロード（#7302）・新しい会話が等間隔で隣り合うことを、製品の assertion で確認する。 */
import type { EvaluatePage } from "./layout-checks";

type Assert = (actual: unknown) => {
  toBe(expected: unknown): unknown;
  toBeLessThan(expected: number): unknown;
  toBeLessThanOrEqual(expected: number): unknown;
};

export async function expectChatToolbarActionsAdjacent(page: EvaluatePage, expect: Assert) {
  const measured = await page.evaluate(() => {
    const toolbar = document.querySelector<HTMLElement>("[data-chat-toolbar]");
    const target = toolbar?.querySelector<HTMLElement>("[data-chat-target-selector]");
    const button = toolbar?.lastElementChild;
    const download = toolbar?.querySelector<HTMLElement>('[data-testid="chat-download-conversation"]');
    if (!toolbar || !target || !download || !(button instanceof HTMLButtonElement)) {
      return { found: false, gapDifference: Infinity, targetWidth: 0, fitsPage: false };
    }
    const [targetBox, downloadBox, buttonBox] = [target, download, button].map((item) => item.getBoundingClientRect());
    const gap = parseFloat(getComputedStyle(toolbar).columnGap);
    return {
      found: true,
      gapDifference: Math.max(
        Math.abs(downloadBox.left - targetBox.right - gap),
        Math.abs(buttonBox.left - downloadBox.right - gap)
      ),
      targetWidth: targetBox.width,
      fitsPage: document.documentElement.scrollWidth <= innerWidth,
    };
  }, undefined);
  expect(measured.found).toBe(true);
  expect(measured.gapDifference).toBeLessThan(2);
  // 狭い幅でも、選んだ対象の名前を読める幅を残す。
  expect(120).toBeLessThan(measured.targetWidth);
  expect(measured.fitsPage).toBe(true);
}

/** ツールバーの高さ。対象の読み込み中に測り、読み込み後に `expectChatToolbarHeightUnchanged` へ渡す。 */
export async function measureChatToolbarHeight(page: EvaluatePage) {
  return page.evaluate(() => document.querySelector("[data-chat-toolbar]")?.getBoundingClientRect().height ?? 0, undefined);
}

/** 対象の欄が読み込まれてもツールバーの高さが変わらず、会話の領域が動かない（1px 以内）。 */
export async function expectChatToolbarHeightUnchanged(page: EvaluatePage, expect: Assert, reservedHeight: number) {
  expect(reservedHeight > 0).toBe(true);
  expect(Math.abs(reservedHeight - (await measureChatToolbarHeight(page)))).toBeLessThanOrEqual(1);
}
