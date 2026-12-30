// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ActionResultRegion } from "../src";

// #7427: 結果が画面の外（一部だけ見える場合を含む）なら見える位置へ動かし、処理中に利用者がスクロールしたら動かさない。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let scrollIntoView: ReturnType<typeof vi.fn>;
/** 画面（0〜500px）の中での結果の位置。 */
let region: { top: number; bottom: number };

const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 100, width: 100 }) as DOMRect;

function render(loading: boolean, result: boolean) {
  act(() =>
    root.render(
      <main tabIndex={-1} style={{ overflowY: "auto" }}>
        <button type="button">テスト</button>
        <ActionResultRegion loading={loading} operationKey="test">
          {result ? <p>結果</p> : null}
        </ActionResultRegion>
      </main>,
    ),
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  region = { top: 600, bottom: 640 };
  scrollIntoView = vi.fn();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 1));
  Element.prototype.scrollIntoView = scrollIntoView as never;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-action-result-region") ? rect(region.top, region.bottom) : rect(0, 500);
  });
  render(false, false);
  Object.defineProperties(host.querySelector("main"), { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["画面の外の結果", { top: 600, bottom: 640 }, 1],
  ["下が切れている結果", { top: 490, bottom: 530 }, 1],
  ["全体が見えている結果", { top: 400, bottom: 440 }, 0],
  ["画面より長く、先頭が見えている結果", { top: 300, bottom: 1200 }, 0],
])("%s", (_name, position, calls) => {
  region = position;
  render(true, false);
  render(false, true);
  expect(scrollIntoView).toHaveBeenCalledTimes(calls);
});

it.each(["button", "main"])("最初の実行でも、処理中に利用者がスクロールしたら動かさない（フォーカスは %s）", (focused) => {
  host.querySelector<HTMLElement>(focused)?.focus();
  render(true, false);
  const main = host.querySelector("main");
  if (!main) throw new Error("main がありません");
  main.scrollTop = 200;
  main.dispatchEvent(new Event("scroll"));
  render(false, true);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

it("scroll イベントが届く前に終わっても、処理中のスクロールを見落とさない（#7439）", () => {
  host.querySelector<HTMLElement>("button")?.focus();
  render(true, false);
  const main = host.querySelector("main");
  if (!main) throw new Error("main がありません");
  // ブラウザは scroll イベントを次の描画で送る。その前に結果が返った状態。
  main.scrollTop = 200;
  render(false, true);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

it("入力の変更で結果を消した後の再実行では、前の結果の高さを空けない", () => {
  render(true, false);
  render(false, true);
  // 再実行で結果を隠す間は、高さを保つ。
  render(true, false);
  expect(host.querySelector<HTMLElement>("[data-action-result-region]")?.style.minHeight).toBe("40px");
  render(false, true);
  render(false, false);
  render(true, false);
  expect(host.querySelector("[data-action-result-region]")).toBeNull();
});
