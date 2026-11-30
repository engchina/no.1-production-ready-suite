import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Button } from "../src/components/ui/button";

const classes = (html: string) => html.slice(html.indexOf('class="') + 7, html.indexOf('"', html.indexOf('class="') + 7)).split(/\s+/);

describe("Button の wrap（#6054）", () => {
  it("長いラベルを折り返し、高さを内容に合わせる（1 行のときの最小の高さは size のまま）", () => {
    const wrapped = classes(renderToStaticMarkup(<Button size="sm" variant="secondary" wrap>合成の長い名前</Button>));
    expect(wrapped).toEqual(expect.arrayContaining(["h-auto", "whitespace-normal", "text-left", "justify-start", "[overflow-wrap:anywhere]", "min-h-[var(--button-height-sm)]"]));
    // 固定の高さと 1 行の指定は残さない（残ると 2 行目からが切れる）。
    expect(wrapped).not.toContain("h-[var(--button-height-sm)]");
    expect(wrapped).not.toContain("whitespace-nowrap");
    expect(wrapped).not.toContain("justify-center");
  });

  it("既定のボタンは 1 行・固定の高さのまま", () => {
    const plain = classes(renderToStaticMarkup(<Button size="sm" variant="secondary">保存</Button>));
    expect(plain).toEqual(expect.arrayContaining(["h-[var(--button-height-sm)]", "whitespace-nowrap", "justify-center"]));
    expect(plain).not.toContain("h-auto");
  });
});
