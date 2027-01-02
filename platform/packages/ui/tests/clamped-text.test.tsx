// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClampedText } from "../src";

// #6320: 一覧の行の説明・コメントなど、全文を詳細で読める長い文を行数で省略する共有の部品。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ClampedText の見た目", () => {
  it("既定は 2 行で省略し、語の途中でも折り返す（break-words を併せない）", () => {
    const html = renderToStaticMarkup(<ClampedText text="合成の説明" className="mt-1 text-xs text-fg-muted" />);
    expect(html).toMatch(/^<p /);
    expect(html).toContain("line-clamp-2");
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).not.toContain("break-words");
    expect(html).toContain("text-fg-muted");
    expect(html).toContain("data-clamped-text");
    // 測る前（サーバーの描画）は title を付けない。
    expect(html).not.toContain("title=");
  });

  it("maxLines と as で行数と要素を変える", () => {
    const html = renderToStaticMarkup(<ClampedText as="span" maxLines={1} text="合成" />);
    expect(html).toMatch(/^<span /);
    expect(html).toContain("line-clamp-1");
  });
});

describe("ClampedText の全文", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("実際に省略しているときだけ、全文を title に入れる", () => {
    const heights = { scrollHeight: 60, clientHeight: 40 };
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => heights.scrollHeight);
    const client = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => heights.clientHeight);
    try {
      const text = "合成の長い説明。".repeat(20);
      const onClampedChange = vi.fn();
      act(() => root.render(<ClampedText text={text} onClampedChange={onClampedChange} />));
      expect(host.querySelector("p")?.getAttribute("title")).toBe(text);
      expect(onClampedChange).toHaveBeenLastCalledWith(true);

      heights.scrollHeight = 40;
      act(() => root.render(<ClampedText text="短い説明" onClampedChange={onClampedChange} />));
      expect(host.querySelector("p")?.hasAttribute("title")).toBe(false);
      expect(onClampedChange).toHaveBeenLastCalledWith(false);
    } finally {
      scroll.mockRestore();
      client.mockRestore();
    }
  });
});
