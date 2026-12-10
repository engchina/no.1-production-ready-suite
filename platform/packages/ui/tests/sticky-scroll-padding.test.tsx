// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useStickyScrollPadding } from "../src";
import { toastScrollPaddingBottom } from "../src/components/ui/use-toast-bottom-reserve";

// WCAG 2.2 の 2.4.11（#6303）: 貼り付いた帯（PageHeader・表頭）の高さだけ、スクロール領域の scroll-padding-top を空け、
// Tab でフォーカスした要素を帯の下に置かない。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function Band({ height, sticky, testId }: { height: number; sticky: boolean; testId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useStickyScrollPadding(ref);
  return (
    <div
      ref={(node) => {
        ref.current = node;
        if (node) node.getBoundingClientRect = () => ({ height }) as DOMRect;
      }}
      data-testid={testId}
      style={{ position: sticky ? "sticky" : "static" }}
    />
  );
}

beforeEach(() => {
  host = document.createElement("div");
  host.style.overflowY = "auto";
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("貼り付いた帯の scroll-padding（2.4.11）", () => {
  it("貼り付いた帯の高さ + 間をスクロール領域の上の余白にし、消えたら外す", () => {
    act(() => root.render(<Band height={88} sticky testId="header" />));
    expect(host.style.getPropertyValue("scroll-padding-top")).toBe("calc(88px + var(--space-2))");
    act(() => root.render(<div />));
    expect(host.style.getPropertyValue("scroll-padding-top")).toBe("");
  });

  it("貼り付かない帯（lg 未満の PageHeader・stickyHeader の無い表頭）は余白を空けない", () => {
    act(() => root.render(<Band height={88} sticky={false} testId="header" />));
    expect(host.style.getPropertyValue("scroll-padding-top")).toBe("");
  });

  it("同じ領域に帯が 2 つあれば高い方に合わせ、片方が消えても残りの高さを保つ", () => {
    act(() =>
      root.render(
        <>
          <Band key="header" height={88} sticky testId="header" />
          <Band key="thead" height={40} sticky testId="thead" />
        </>
      )
    );
    expect(host.style.getPropertyValue("scroll-padding-top")).toBe("calc(88px + var(--space-2))");
    act(() =>
      root.render(
        <>
          <Band key="thead" height={40} sticky testId="thead" />
        </>
      )
    );
    expect(host.style.getPropertyValue("scroll-padding-top")).toBe("calc(40px + var(--space-2))");
  });
});

describe("通知の表示中の scroll-padding-bottom（2.4.11）", () => {
  it("本文の下端から通知の上端 + 間までを空け、通知が無ければ空けない", () => {
    const scroller = document.createElement("div");
    scroller.getBoundingClientRect = () => ({ bottom: Math.min(700, window.innerHeight) }) as DOMRect;
    expect(toastScrollPaddingBottom(scroller, { top: 500, height: 80 } as DOMRect, 14)).toBe(Math.min(700, window.innerHeight) - 500 + 14);
    expect(toastScrollPaddingBottom(scroller, { top: 900, height: 0 } as DOMRect, 14)).toBe(0);
  });
});
