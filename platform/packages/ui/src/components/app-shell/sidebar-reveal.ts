import { nearestScrollTop } from "../ui/select-field";

/** 見せる項目の上下に空ける高さ。隣の項目（タッチの 44px の行）か、次の区画の見出しが 1 つ見える。 */
const NEIGHBOR_ROOM_PX = 48;

/**
 * ナビの中の範囲（`top` から `height`）を見せるための scrollTop。見えていれば動かさない。
 * 隠れていれば、隣が 1 つ見える所まで最小限だけ動かす。ナビに収まらない範囲は、上端をナビの上端に置く。
 */
export function revealScrollTop({ scrollTop, viewportHeight, top, height }: {
  scrollTop: number;
  viewportHeight: number;
  top: number;
  height: number;
}) {
  const nearest = (padding: number) =>
    nearestScrollTop({ scrollTop, viewportHeight, itemTop: top, itemHeight: height, padding });
  if (Math.abs(nearest(0) - scrollTop) < 1) return scrollTop;
  if (height + NEIGHBOR_ROOM_PX * 2 > viewportHeight) return Math.max(0, top);
  return nearest(NEIGHBOR_ROOM_PX);
}

/** 区画の開閉の途中で、終わった後の高さまでに残っている差（開くときは正、閉じるときは負）。 */
function remainingGrowth(region: Element) {
  const content = region.firstElementChild;
  if (!content) return 0;
  // 閉じた区画にも、中身の上の余白の高さは残る。
  const finalHeight = region.hasAttribute("inert") ? parseFloat(getComputedStyle(content).paddingTop) || 0 : content.scrollHeight;
  const rest = finalHeight - region.getBoundingClientRect().height;
  // scrollHeight は整数に丸められるので、1px 未満の差は終わったとみなす。
  return Math.abs(rest) < 1 ? 0 : rest;
}

/**
 * `target`（項目か、区画の見出し）をナビの中で見せる。`withRegion` は見出しの下の区画の中身も含める。
 * `scrollIntoView` は本文の外枠まで動かすため、ナビの scrollTop だけを動かす（#2064 と同じ理由）。
 * 区画の開閉の途中で呼ばれても、終わった後の位置を先に求め、高さが変わる間はその位置へ送り続ける。
 */
export function revealInNav(nav: HTMLElement, target: HTMLElement, withRegion = false): (() => void) | undefined {
  const regions = [...nav.querySelectorAll("[data-nav-region]")];
  const targetRect = target.getBoundingClientRect();
  let top = targetRect.top - nav.getBoundingClientRect().top + nav.scrollTop;
  let height = targetRect.height;
  for (const region of regions) {
    // target より前にあり、target を含まない区画だけが、target の位置をずらす。
    if (target.compareDocumentPosition(region) === Node.DOCUMENT_POSITION_PRECEDING) top += remainingGrowth(region);
  }
  if (withRegion) height += target.nextElementSibling?.firstElementChild?.scrollHeight ?? 0;

  const next = revealScrollTop({ scrollTop: nav.scrollTop, viewportHeight: nav.clientHeight, top, height });
  if (next === nav.scrollTop) return;
  nav.scrollTop = next;
  if (regions.every((region) => remainingGrowth(region) === 0)) return;
  const observer = new ResizeObserver(() => {
    nav.scrollTop = next;
    if (regions.every((region) => remainingGrowth(region) === 0)) observer.disconnect();
  });
  regions.forEach((region) => observer.observe(region));
  return () => observer.disconnect();
}
