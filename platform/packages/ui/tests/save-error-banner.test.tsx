// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfirmProvider, SaveErrorBanner } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let scrolls: unknown[];
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  scrolls = [];
  HTMLElement.prototype.scrollIntoView = function scrollIntoView(options?: boolean | ScrollIntoViewOptions) {
    scrolls.push(options);
  };
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

describe("SaveErrorBanner（#585）", () => {
  it("文言が無ければ何も描かない（空の面を出さない）", () => {
    expect(renderToStaticMarkup(<SaveErrorBanner message={null} />)).toBe("");
    expect(renderToStaticMarkup(<SaveErrorBanner message="" />)).toBe("");
  });

  it("danger の Banner（role=alert）で文言を出す", () => {
    const html = renderToStaticMarkup(
      <SaveErrorBanner message="保存できませんでした。時間をおいて再試行してください。" testId="save-error" />
    );
    expect(html).toContain('data-testid="save-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("保存できませんでした。");
  });

  it("失敗が出たとき・同じ文言でも保存をやり直したときに画面へ入れ、文言が消えたら入れない", () => {
    act(() => root.render(<SaveErrorBanner message="失敗しました。" attemptKey={1} />));
    expect(scrolls).toEqual([{ block: "center", inline: "nearest" }]);
    act(() => root.render(<SaveErrorBanner message="失敗しました。" attemptKey={1} />));
    expect(scrolls).toHaveLength(1);
    act(() => root.render(<SaveErrorBanner message="失敗しました。" attemptKey={2} />));
    expect(scrolls).toHaveLength(2);
    act(() => root.render(<SaveErrorBanner message={null} attemptKey={3} />));
    expect(scrolls).toHaveLength(2);
    expect(host.textContent).toBe("");
  });

  it("競合のときは確認してから読み直し、読めなければ同じ Banner で知らせる（D-7584）", async () => {
    let calls = 0;
    const reload = async () => {
      calls += 1;
      throw new Error("offline");
    };
    const render = (attemptKey: number) =>
      act(() =>
        root.render(
          <ConfirmProvider>
            <SaveErrorBanner message="変更されています。" attemptKey={attemptKey} onReloadLatest={reload} />
          </ConfirmProvider>
        )
      );
    render(1);
    const click = async (label: string) => {
      const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.includes(label));
      await act(async () => button?.click());
    };
    await click("最新の内容を読み込む");
    expect(calls).toBe(0);
    await click("破棄して読み込む");
    expect(calls).toBe(1);
    expect(host.textContent).toContain("最新の内容を読み込めませんでした。");
    // 次の保存も競合したら、前の読み直しの失敗ではなく、今の理由を出す。
    render(2);
    expect(host.textContent).toContain("変更されています。");
    expect(host.textContent).not.toContain("読み込めませんでした");
  });
});
