import { useLayoutEffect, type RefObject } from "react";

import { scrollContainerOf } from "../ui/use-toast-bottom-reserve";

/** 貼り付いた帯の高さ（px）。貼り付いていなければ 0。 */
export function stickyBandHeight(band: HTMLElement): number {
  if (getComputedStyle(band).position !== "sticky") return 0;
  return Math.max(0, Math.ceil(band.getBoundingClientRect().height));
}

/** スクロール領域ごとの、上端に貼り付いた帯とその高さ。1 つの領域に帯が複数あれば、いちばん高い帯に合わせる。 */
const bandsByScroller = new Map<HTMLElement, Map<HTMLElement, number>>();

function applyScrollPadding(scroller: HTMLElement) {
  const bands = bandsByScroller.get(scroller);
  const height = bands && bands.size > 0 ? Math.max(...bands.values()) : 0;
  if (height > 0) scroller.style.setProperty("scroll-padding-top", `calc(${height}px + var(--space-2))`);
  else {
    scroller.style.removeProperty("scroll-padding-top");
    bandsByScroller.delete(scroller);
  }
}

function setBand(scroller: HTMLElement, band: HTMLElement, height: number | null) {
  let bands = bandsByScroller.get(scroller);
  if (height === null) bands?.delete(band);
  else {
    if (!bands) {
      bands = new Map();
      bandsByScroller.set(scroller, bands);
    }
    bands.set(band, height);
  }
  applyScrollPadding(scroller);
}

/**
 * 貼り付いた帯の下にフォーカスを隠さない（WCAG 2.2 の 2.4.11 フォーカスが隠れない。#6303）。
 *
 * ブラウザは Tab でフォーカスした要素を、スクロール領域の端に合わせて見える位置へ動かす。上端に貼り付いた帯
 * （lg 以上の `PageHeader`・表の中でスクロールする `DataTable` の表頭）があると、Shift+Tab で上から入る要素が帯の下（領域の上端）に置かれて見えなくなる。
 * そこで帯が貼り付いている間だけ、そのスクロール領域の `scroll-padding-top` を帯の高さ + 間（`--space-2`）にする
 * （1 つの領域に帯が複数あれば最も高い帯。lg 以上の `PageHeader` と、`DataTable` の `stickyHeader` の表頭が使う）
 * （フォーカス・`scrollIntoView`・ページ内リンクの移動が帯の下に止まる）。帯の高さ（タブ・折り返し）と
 * 貼り付きの有無（画面の幅）の変化に従う。製品は帯ごとに余白を書かない。下端の通知（Toast）の分は
 * `useToastBottomReserve` が `scroll-padding-bottom` に書く。`position: sticky` の上端の帯だけを測るので、`fixed` の帯・
 * 下端の帯には使えない（別に余白を作る）。
 */
export function useStickyScrollPadding(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const band = ref.current;
    if (!band) return undefined;
    let scroller: HTMLElement | null = null;
    const update = () => {
      const height = stickyBandHeight(band);
      const next = height > 0 ? scrollContainerOf(band) : null;
      if (scroller && scroller !== next) setBand(scroller, band, null);
      scroller = next;
      if (scroller) setBand(scroller, band, height);
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(band);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
      if (scroller) setBand(scroller, band, null);
    };
  }, [ref]);
}
