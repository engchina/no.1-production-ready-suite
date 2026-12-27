// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatComposer, TextareaField } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// #7299: 入力の量に合わせた高さ。happy-dom はレイアウトしないので、CSS の最小 96px・上限 240px、1 行 20px で代わりをする。
const MIN = 96;
const MAX = 240;
let host: HTMLDivElement;
let root: Root;
let visible = true;
const observers = new Set<() => void>();

const textarea = () => host.querySelector("textarea")!;
function renderedHeight(element: HTMLTextAreaElement) {
  const height = Number.parseFloat(element.style.height) || MIN;
  return element.style.maxHeight === "none" ? height : Math.min(height, MAX);
}
function render(value: string, autoGrow = true) {
  act(() => root.render(<TextareaField id="field" label="質問" value={value} onChange={() => {}} autoGrow={autoGrow} />));
}
const lines = (count: number) => Array.from({ length: count }, () => "行").join("\n");
/** 大きさの変化の知らせ（つまみ・幅の変化）。計算は次の描画の前にまとめる。 */
async function resized() {
  await act(async () => {
    for (const notify of observers) notify();
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  });
}

beforeEach(() => {
  visible = true;
  observers.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly notify: () => void;
      constructor(callback: ResizeObserverCallback) {
        this.notify = () => callback([], this as unknown as ResizeObserver);
      }
      observe() {
        observers.add(this.notify);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.notify);
      }
    },
  );
  const proto = HTMLTextAreaElement.prototype;
  vi.spyOn(proto, "offsetWidth", "get").mockImplementation(() => (visible ? 300 : 0));
  vi.spyOn(proto, "offsetHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) {
    return renderedHeight(this);
  });
  vi.spyOn(proto, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) {
    return Math.max(this.value.split("\n").length * 20, renderedHeight(this) - 2);
  });
  const original = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) =>
    element instanceof HTMLTextAreaElement
      ? ({ height: `${renderedHeight(element)}px` } as CSSStyleDeclaration)
      : original(element, pseudo),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TextareaField の autoGrow", () => {
  it("値に合わせて伸び、上限でスクロールし、減らすと戻る", () => {
    render("");
    expect(textarea().style.height).toBe("96px");
    render(lines(8));
    expect(textarea().style.height).toBe("160px");
    expect(textarea().style.overflowY).toBe("hidden");
    render(lines(30));
    expect(textarea().style.height).toBe("240px");
    expect(textarea().style.overflowY).toBe("auto");
    render(lines(2));
    expect(textarea().style.height).toBe("96px");
    // 測る間だけ固定した外側の高さは残さない。
    expect(textarea().parentElement!.style.height).toBe("");
  });

  it("つまみで変えた高さは続きを書いても保ち、空になったら自動に戻る", async () => {
    render(lines(2));
    textarea().style.height = "400px"; // ブラウザーのつまみは inline の高さを書き換える
    await resized();
    expect(textarea().style.overflowY).toBe("");
    render(lines(30));
    expect(textarea().style.height).toBe("400px");
    render("");
    expect(textarea().style.height).toBe("96px");
    render(lines(8));
    expect(textarea().style.height).toBe("160px");
  });

  it("空の欄で先に広げても、書き始めで縮めない", async () => {
    render("");
    textarea().style.height = "200px";
    await resized();
    render("行");
    expect(textarea().style.height).toBe("200px");
  });

  it("画面に出ていない間に変わった値は、出たときに合わせる", async () => {
    visible = false;
    render(lines(8));
    expect(textarea().style.height).toBe("");
    visible = true;
    await resized();
    expect(textarea().style.height).toBe("160px");
  });

  it("指定しない欄は高さに触らない", () => {
    render(lines(30), false);
    expect(textarea().getAttribute("style")).toBeNull();
  });

  it("チャットの入力欄は自動で伸び、つまみも残す", () => {
    act(() =>
      root.render(
        <ChatComposer
          id="composer"
          value={lines(8)}
          onValueChange={() => {}}
          onSubmit={() => {}}
          onStop={() => {}}
          running={false}
          label="質問"
          sendLabel="送信"
          stopLabel="停止"
        />,
      ),
    );
    expect(textarea().style.height).toBe("160px");
    expect(textarea().className).toContain("resize-y");
    expect(textarea().style.getPropertyValue("--textarea-rows")).toBe("3.5");
  });

  it("測り直しても、欄の中のスクロール位置を保つ（書いている行が隠れない）", async () => {
    render(lines(30));
    const node = textarea();
    // スクロールバーが幅を取るブラウザーでは、隠して測る間に折り返しが減り、位置が上へ切り詰められる。
    let scrollTop = 360;
    Object.defineProperty(node, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) {
      if (this.style.overflowY === "hidden") scrollTop = 100;
      return 600;
    });
    render(`${lines(30)}続き`);
    expect(scrollTop).toBe(360);
    await resized();
    expect(scrollTop).toBe(360);
  });
});
