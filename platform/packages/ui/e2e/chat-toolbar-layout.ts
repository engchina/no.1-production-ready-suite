/**
 * 対象選択・共有（#7303）・ダウンロード（#7302）・新しい会話が等間隔で隣り合うことを、製品の assertion で確認する。
 * 狭い幅（56rem 未満）では、「共有」から後ろのボタンを 2 行目に置く。
 */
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
    const button = toolbar?.lastElementChild?.lastElementChild;
    const download = toolbar?.querySelector<HTMLElement>('[data-testid="chat-download-conversation"]');
    const share = toolbar?.querySelector<HTMLElement>('[data-testid="chat-share-open"]');
    if (!toolbar || !target || !share || !download || !(button instanceof HTMLButtonElement)) {
      return { found: false, rowsMatch: false, gapDifference: Infinity, targetWidth: 0, fitsPage: false };
    }
    const boxes = [target, share, download, button].map((item) => item.getBoundingClientRect());
    const gap = parseFloat(getComputedStyle(toolbar).columnGap);
    const style = getComputedStyle(toolbar);
    const inner = toolbar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const narrow = inner < 56 * parseFloat(getComputedStyle(document.documentElement).fontSize);
    const twoRows = boxes[0].bottom <= boxes[1].top;
    const row = twoRows ? boxes.slice(1) : boxes;
    return {
      found: true,
      rowsMatch: narrow === twoRows,
      gapDifference: Math.max(...row.slice(1).map((box, index) => Math.abs(box.left - row[index].right - gap))),
      targetWidth: boxes[0].width,
      fitsPage: document.documentElement.scrollWidth <= innerWidth,
    };
  }, undefined);
  expect(measured.found).toBe(true);
  expect(measured.rowsMatch).toBe(true);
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
