import { useLayoutEffect, type RefObject } from "react";

import { pageBodyRestingBottomInset } from "../app-shell/PageBody";

/**
 * md 以上で右下の通知（`<Toaster/>`）が出ている間、スクロールしきったときに通知の範囲に入る操作があるときだけ、
 * ページの末尾に空ける高さ（#5388・#6108。#5354 の常時の 14rem を置き換えた）。
 *
 * 各 `PageBody` について、スクロールしきったときの操作（ボタン・リンク・入力欄など）の位置を求め、通知の範囲と横に重なり、
 * 下端が通知の上端より下に来る操作があれば、その操作が通知の上端 + 1rem より上に出る高さを `document.documentElement` の
 * `--toast-reserve-bottom` に書く（共有の `PageBody` がそれを下の余白にする）。重なる操作が無ければ書かない（`PageBody` は
 * 1.5rem のまま）。通知が何も覆わない画面の末尾に、通知の分の空白を出さない（#6108）。
 *
 * 通知の件数・折り返し・画面の高さ・本文の高さの変化に従う。書いた余白の分は差し引いて測るので、書き戻しの揺れは起きない。
 * ページは自動でスクロールしない。md 未満の上端の通知の高さを本文の前に確保する `useToastTopClearance`（#3751）と同じ型。
 */
export const TOAST_RESERVE_BOTTOM_VAR = "--toast-reserve-bottom";

/** 通知に覆われると困る、押せる・入力できる要素。 */
const INTERACTIVE_SELECTOR =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [tabindex]:not([tabindex="-1"])';

function scrollContainerOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll|overlay)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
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
  for (const element of body.querySelectorAll(INTERACTIVE_SELECTOR)) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    if (rect.right <= zone.left || rect.left >= zone.right) continue;
    const bottomAtEnd = rect.bottom - shift;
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

export function useToastBottomReserve(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const root = document.documentElement;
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
    };
  }, [ref, enabled]);
}
