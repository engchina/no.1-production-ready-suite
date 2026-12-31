import { pageBodyRestingBottomInset } from "../components/app-shell/PageBody";

const px = (value: string) => Number.parseFloat(value) || 0;

/** 要素の上端のページの中の位置（px）。復元済みのページスクロールを高さの余白と取り違えないよう、スクロールの分を足す。 */
function topInPage(element: Element) {
  let top = element.getBoundingClientRect().top + window.scrollY;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) top += parent.scrollTop;
  }
  return top;
}

/**
 * 要素の下に残す高さ（px）: 下に続く内容（ページ送り・操作）と、置き場所の下の余白・枠。`container` の余白は含まない。
 * 横に並ぶ内容（一覧の隣の詳細）は数えない。置き場所が隣に合わせて伸びていても、余った高さは数えない。
 */
function heightBelow(element: Element, container: Element | null) {
  let below = 0;
  for (let node: Element | null = element; node && node !== container; node = node.parentElement) {
    const { bottom } = node.getBoundingClientRect();
    let end = bottom;
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      const rect = next.getBoundingClientRect();
      if (rect.height === 0 || rect.top < bottom - 1) continue;
      if (/fixed|absolute/.test(getComputedStyle(next).position)) continue;
      end = Math.max(end, rect.bottom);
    }
    below += end - bottom;
    const parent = node.parentElement;
    if (!parent || parent === container) break;
    const style = getComputedStyle(parent);
    below += px(style.paddingBottom) + px(style.borderBottomWidth);
  }
  return below;
}

/**
 * 要素を下端まで伸ばしたときの高さ（px）。下に続く内容と余白を実測して残すので、ページ送りの折り返し・下の操作の有無を
 * 呼び出し側が知らせなくてよい（#7569）。自分の高さには依らない（測り直しで循環しない）。
 *
 * - `SideSheet` の中: 本文の下端（footer があればその直上）まで（#7430）。
 * - ページ: 画面の下端から `PageBody` の通常の下の余白を引いた位置まで。通知の表示中だけ足す余白（#5388）は数えない
 *   （通知の表示中に測り直しても低くならず、通知が消えた後に低いまま残らない）。
 */
export function roomToBottom(element: Element) {
  const sheet = element.closest("[data-side-sheet-body]");
  if (sheet) {
    const bottom = sheet.getBoundingClientRect().top + sheet.clientHeight - px(getComputedStyle(sheet).paddingBottom);
    return Math.floor(bottom - (element.getBoundingClientRect().top + sheet.scrollTop) - heightBelow(element, sheet));
  }
  const body = element.closest("[data-page-body]");
  const inset = body ? pageBodyRestingBottomInset(body) : 0;
  return Math.floor(window.innerHeight - topInPage(element) - inset - heightBelow(element, body));
}
