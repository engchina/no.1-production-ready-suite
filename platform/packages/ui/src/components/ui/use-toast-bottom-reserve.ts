import { useLayoutEffect, type RefObject } from "react";

import { pageBodyRestingBottomInset } from "../app-shell/PageBody";

/**
 * md 以上で右下の通知（`<Toaster/>`）が出ている間、スクロールしきったときに通知の範囲に入る操作があるときだけ、
 * ページの末尾に空ける高さ（#5388・#6108。#5354 の常時の 14rem を置き換えた）。
 *
 * 各 `PageBody` について、スクロールしきったときの操作（ボタン・リンク・入力欄など）の位置を求め、通知の範囲と横に重なり、
 * 下端が通知の上端より下に来る操作があれば、その操作が通知の上端 + 1rem より上に出る高さを `document.documentElement` の
 * `--toast-reserve-bottom` に書く（共有の `PageBody` がそれを下の余白にする）。重なる操作が無ければ書かない（`PageBody` は
 * 1.5rem のまま）。通知が何も覆わない画面の末尾に、通知の分の空白を出さない（#6108）。操作に数えるのは押す・入力する要素だけで、
 * 表の中のスクロールで隠れている行の操作は、その枠の下端で測る（#7459）。
 *
 * 通知の件数・折り返し・画面の高さ・本文の高さの変化に従う。書いた余白の分は差し引いて測るので、書き戻しの揺れは起きない。
 * ページは自動でスクロールしない。md 未満の上端の通知の高さを本文の前に確保する `useToastTopClearance`（#3751）と同じ型。
 */
export const TOAST_RESERVE_BOTTOM_VAR = "--toast-reserve-bottom";

/**
 * 通知に覆われると困る、押せる・入力できる要素。`tabindex` だけを持つ枠（`TabPanel`・表のスクロール領域・グラフの面など。
 * フォーカスとキーのスクロールのため）は数えない。本文の末尾まで包む枠を数えると、覆う操作が無くても空く（#7459）。
 */
const INTERACTIVE_SELECTOR = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"]';

/** 要素を含むスクロール領域（無ければ文書）。 */
export function scrollContainerOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll|overlay)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** 要素の下端。`page` の内側のスクロール領域（表など）で隠れている要素は、その領域の下端より下には出ない（#7459）。 */
function reachableBottom(element: HTMLElement, page: HTMLElement): number {
  let bottom = element.getBoundingClientRect().bottom;
  for (let area = scrollContainerOf(element); page !== area && page.contains(area); area = scrollContainerOf(area)) {
    bottom = Math.min(bottom, area.getBoundingClientRect().bottom);
  }
  return bottom;
}

/** `body` の下の余白に要る高さ（px）。スクロールしきっても通知が操作を覆わなければ 0。 */
function pageBodyReserve(body: HTMLElement, zone: DOMRect, gap: number): number {
  const scroller = scrollContainerOf(body);
  const resting = pageBodyRestingBottomInset(body);
  // 今書いている余白の分を除いた、本文の高さ。
  const extra = Math.max(0, (Number.parseFloat(getComputedStyle(body).paddingBottom) || 0) - resting);
  let contentHeight = scroller.scrollHeight - extra;
  if (scroller.scrollHeight <= scroller.clientHeight) {
    // 本文が画面より低いと scrollHeight は clientHeight で止まるので、本文の下の空きを差し引く（#6126）。
    const innerBottom = scroller.getBoundingClientRect().top + scroller.clientTop + scroller.clientHeight;
    contentHeight -= Math.max(0, innerBottom - body.getBoundingClientRect().bottom);
  }
  // スクロールしきったとき、操作が今の位置から上へ動く量。
  const shift = Math.max(0, contentHeight - scroller.clientHeight) - scroller.scrollTop;
  let need = 0;
  for (const element of body.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    if (rect.right <= zone.left || rect.left >= zone.right) continue;
    if (rect.bottom - shift <= zone.top - gap) continue;
    const bottomAtEnd = reachableBottom(element, scroller) - shift;
    if (bottomAtEnd <= zone.top - gap) continue;
    if (getComputedStyle(element).visibility === "hidden") continue;
    need = Math.max(need, bottomAtEnd - zone.top + gap);
  }
  if (need === 0) return 0;
  // 本文が画面より低いときは、まずスクロールできるようになるまでの高さが要る。
  const slack = Math.max(0, scroller.clientHeight - contentHeight);
  return Math.ceil(resting + slack + need);
}

/** 通知の領域 `region` の今の位置で、ページの末尾に空ける高さ（px）。要らなければ 0。 */
export function toastBottomReserve(region: HTMLElement): number {
  const zone = region.getBoundingClientRect();
  if (zone.height <= 0) return 0;
  // 通知の上端との間（`--space-4` = 1rem）。
  const gap = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
  let reserve = 0;
  for (const body of document.querySelectorAll<HTMLElement>("[data-page-body]")) {
    reserve = Math.max(reserve, pageBodyReserve(body, zone, gap));
  }
  return reserve;
}

/**
 * 通知の表示中、本文のスクロール領域の下の余白（`scroll-padding-bottom`）を通知の上端 + 1rem までにする高さ（px）。
 * Tab で下から入る要素は領域の下端に合わせて置かれるので、通知の下に隠れないよう通知の上で止める（WCAG 2.4.11。#6303）。
 */
export function toastScrollPaddingBottom(scroller: HTMLElement, zone: DOMRect, gap: number): number {
  if (zone.height <= 0) return 0;
  const bottom = Math.min(scroller.getBoundingClientRect().bottom, window.innerHeight);
  return Math.max(0, Math.ceil(bottom - zone.top + gap));
}

export function useToastBottomReserve(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const root = document.documentElement;
    // scroll-padding-bottom を書いたスクロール領域（通知が消えたら外す）。
    const padded = new Set<HTMLElement>();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => update());
    function update() {
      // 通知の表示中は本文の高さの変化（読み込みの完了など）にも従う。`observe` は同じ要素には 1 回だけ効く。
      // ponytail: 通知の表示中に新しく出た PageBody は、次の通知・本文・画面の大きさの変化から測る。
      if (element!.getBoundingClientRect().height > 0) {
        document.querySelectorAll("[data-page-body]").forEach((body) => observer?.observe(body));
      }
      const reserve = toastBottomReserve(element!);
      if (reserve > 0) root.style.setProperty(TOAST_RESERVE_BOTTOM_VAR, `${reserve}px`);
      else root.style.removeProperty(TOAST_RESERVE_BOTTOM_VAR);
      const zone = element!.getBoundingClientRect();
      const gap = Number.parseFloat(getComputedStyle(root).fontSize) || 14;
      const scrollers = new Set<HTMLElement>();
      for (const body of document.querySelectorAll<HTMLElement>("[data-page-body]")) scrollers.add(scrollContainerOf(body));
      for (const scroller of padded) {
        if (!scrollers.has(scroller)) scroller.style.removeProperty("scroll-padding-bottom");
      }
      padded.clear();
      for (const scroller of scrollers) {
        const padding = toastScrollPaddingBottom(scroller, zone, gap);
        if (padding > 0) {
          scroller.style.setProperty("scroll-padding-bottom", `${padding}px`);
          padded.add(scroller);
        } else {
          scroller.style.removeProperty("scroll-padding-bottom");
        }
      }
    }
    update();
    // ResizeObserver の通知は描画の前に 1 回にまとまるので、そのまま測る（requestAnimationFrame を挟まない。
    // 時刻を止めたテストでも通知の追加・削除に従う）。
    observer?.observe(element);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
      root.style.removeProperty(TOAST_RESERVE_BOTTOM_VAR);
      for (const scroller of padded) scroller.style.removeProperty("scroll-padding-bottom");
    };
  }, [ref, enabled]);
}
