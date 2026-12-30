// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TOAST_RESERVE_BOTTOM_VAR, useToastBottomReserve } from "../src/components/ui/use-toast-bottom-reserve";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// 画面: 高さ 800px。ルートの文字サイズ 14px（1rem = 通知の上端との間）。PageBody の通常の下の余白 1.5rem = 21px。
const VIEW_HEIGHT = 800;
let container: HTMLDivElement;
let root: Root;
let resized: () => void;
const disconnect = vi.fn();
// 要素ごとの位置（getBoundingClientRect を差し替える）。
const rects = new Map<Element, Partial<DOMRect>>();
let scroller: HTMLDivElement;
let body: HTMLDivElement;
let region: HTMLDivElement | null = null;

function Harness({ enabled = true }) {
  const ref = useRef<HTMLDivElement>(null);
  useToastBottomReserve(ref, enabled);
  return (
    <div
      ref={(node) => {
        ref.current = node;
        region = node;
      }}
    />
  );
}
const reserve = () => document.documentElement.style.getPropertyValue(TOAST_RESERVE_BOTTOM_VAR);
function box(left: number, top: number, width: number, height: number): Partial<DOMRect> {
  return { left, top, width, height, right: left + width, bottom: top + height };
}
/** 右下（右端 1200px、下端から 8rem = 112px）に、高さ `height` の通知の領域を置く（0 は通知なし）。 */
function showToast(height: number) {
  rects.set(region!, box(800, VIEW_HEIGHT - 112 - height, 400, height));
  act(() => resized());
}
/** 本文の高さ（スクロールの領域の scrollHeight）と今のスクロール位置。 */
function setPage(scrollHeight: number, scrollTop = 0) {
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(scroller, "scrollTop", { configurable: true, value: scrollTop });
}
function addButton(rect: Partial<DOMRect>) {
  const button = document.createElement("button");
  body.append(button);
  rects.set(button, rect);
  return button;
}

beforeEach(() => {
  disconnect.mockClear();
  rects.clear();
  document.documentElement.style.fontSize = "14px";
  scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: VIEW_HEIGHT });
  body = document.createElement("div");
  body.dataset.pageBody = "";
  body.style.paddingBottom = "21px";
  scroller.append(body);
  document.body.append(scroller);
  setPage(2000);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return (rects.get(this) ?? box(0, 0, 0, 0)) as DOMRect;
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resized = callback; }
    observe() { /* サイズ変更はテストから通知する。 */ }
    disconnect = disconnect;
  });
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  document.documentElement.style.removeProperty(TOAST_RESERVE_BOTTOM_VAR);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("通知が無いときはページの末尾に何も空けない（#5388）", () => {
  addButton(box(1000, 1950, 40, 32));
  expect(reserve()).toBe("");
});

it("通知が覆う操作が無ければ、通知の表示中も空けない（#6108）", () => {
  // 末尾のボタンは左下（通知と横に重ならない）。
  addButton(box(300, 1950, 120, 40));
  showToast(72);
  expect(reserve()).toBe("");
});

it("フォーカスのためだけの枠（TabPanel・表のスクロール領域）は操作に数えない（#7459）", () => {
  // 本文の全幅・末尾までを包む TabPanel と、その中の表のスクロール領域。
  const panel = document.createElement("div");
  panel.setAttribute("role", "tabpanel");
  panel.tabIndex = 0;
  const region = document.createElement("div");
  region.setAttribute("role", "region");
  region.tabIndex = 0;
  panel.append(region);
  body.append(panel);
  rects.set(panel, box(0, 100, 1200, 1879));
  rects.set(region, box(20, 1400, 1160, 500));
  showToast(72);
  expect(reserve()).toBe("");
});

it("表の中のスクロールで隠れている行の操作は、表の枠の下端までで測る（#7459）", () => {
  const table = document.createElement("div");
  table.style.overflowY = "auto";
  body.append(table);
  // 表の枠の下端は 1900。最後の行の行メニューは、表の中のスクロールの先（11,000px）にある。
  rects.set(table, box(20, 1400, 1160, 500));
  const menu = addButton(box(1130, 10968, 32, 32));
  table.append(menu);
  showToast(72);
  // スクロールしきると表の下端は画面の 700。要る高さ = 700 - 616 + 14 = 98。下の余白 = 21 + 98 = 119。
  expect(reserve()).toBe("119px");
  // 表の中を末尾までスクロールして、行メニューが枠の中に見えたら、その下端で測る。
  rects.set(menu, box(1130, 1858, 32, 32));
  act(() => resized());
  expect(reserve()).toBe("109px");
});

it("スクロールしきったときに通知の範囲に入る操作があれば、その操作が通知の上に出る高さだけ空ける（#5354）", () => {
  // 本文 2000px、画面 800px。スクロールしきると 1200px 上へ動き、行メニュー（下端 1960）は画面の 760 に来る。
  const menu = addButton(box(1150, 1928, 32, 32));
  showToast(72);
  // 通知の上端 = 800 - 112 - 72 = 616。要る高さ = 760 - 616 + 14 = 158。下の余白 = 21 + 158 = 179。
  expect(reserve()).toBe("179px");
  // 書いた余白の分（158px）で本文が伸び、300px スクロールしても、同じ高さのまま（書き戻しで揺れない）。
  body.style.paddingBottom = "179px";
  setPage(2158, 300);
  rects.set(menu, box(1150, 1628, 32, 32));
  act(() => resized());
  expect(reserve()).toBe("179px");
  // 通知が消えたら戻す。
  showToast(0);
  expect(reserve()).toBe("");
});

it("本文が画面より低いときは、スクロールできるようになるまでの高さも足す（#6126）", () => {
  // ブラウザーの scrollHeight は clientHeight で止まる。本文（下の余白を含む）の下端は 700。
  setPage(VIEW_HEIGHT);
  rects.set(body, box(0, 0, 1200, 700));
  addButton(box(1150, 640, 32, 32));
  showToast(72);
  // 要る高さ = 672 - 616 + 14 = 70。本文が 100px 低いので 21 + 100 + 70 = 191。
  expect(reserve()).toBe("191px");
  // 書いた余白で本文が 870 まで伸びても、同じ高さのまま（書き戻しで揺れない）。
  body.style.paddingBottom = "191px";
  rects.set(body, box(0, 0, 1200, 870));
  setPage(870);
  act(() => resized());
  expect(reserve()).toBe("191px");
  // 余白が足りず本文がまだ画面より低い途中の状態からも、同じ高さに戻る。
  body.style.paddingBottom = "95px";
  rects.set(body, box(0, 0, 1200, 774));
  setPage(VIEW_HEIGHT);
  act(() => resized());
  expect(reserve()).toBe("191px");
});

it("md 未満へ狭めたとき・外れたときに空けた高さを解放する", () => {
  addButton(box(1150, 1928, 32, 32));
  showToast(72);
  expect(reserve()).not.toBe("");
  act(() => root.render(<Harness enabled={false} />));
  expect(reserve()).toBe("");
  expect(disconnect).toHaveBeenCalled();
});
