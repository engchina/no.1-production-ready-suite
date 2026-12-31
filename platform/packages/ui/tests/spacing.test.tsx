// D-7515: 間隔と余白は部品が決める。
import { readFileSync } from "node:fs";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Card, CardContent, CardHeader, PageBody, Row, Stack, TabPanel, cn } from "../src";

const classOf = (html: string) => /class="([^"]*)"/.exec(html)?.[1]?.replaceAll("&amp;", "&").split(" ") ?? [];

describe("間隔の 4 段（D-7515）", () => {
  it.each([
    ["text", "space-y-text", "gap-text"],
    ["action", "space-y-action", "gap-action"],
    ["block", "space-y-block", "gap-block"],
    ["section", "space-y-section", "gap-section"],
  ] as const)("%s は縦と横で同じ段の値になる", (gap, vertical, horizontal) => {
    expect(classOf(renderToStaticMarkup(<Stack gap={gap} />))).toContain(vertical);
    expect(classOf(renderToStaticMarkup(<Row gap={gap} />))).toContain(horizontal);
  });

  it("既定は、縦がまとまりどうし、横がボタンどうし", () => {
    expect(classOf(renderToStaticMarkup(<Stack />))).toContain("space-y-block");
    expect(classOf(renderToStaticMarkup(<Row />))).toContain("gap-action");
  });
});

describe("部品が持つ間隔と余白（D-7515）", () => {
  it("カードの中身は 1.25rem の余白と 1rem の間隔を持ち、上の余白は見出しが無いときだけ持つ", () => {
    const classes = classOf(renderToStaticMarkup(<CardContent />));
    expect(classes).toEqual(expect.arrayContaining(["space-y-block", "p-card", "pt-0", "first:pt-card"]));
    const html = renderToStaticMarkup(<Card><CardHeader>見出し</CardHeader><CardContent>中身</CardContent></Card>);
    expect(html).toContain("p-card pb-block");
  });

  it("ページの節とページのタブは 1.5rem、カードの中のタブは 1rem 空ける", () => {
    expect(classOf(renderToStaticMarkup(<PageBody />))).toContain("gap-section");
    const tab = classOf(renderToStaticMarkup(<TabPanel id="a" value="a" />));
    expect(tab).toEqual(expect.arrayContaining(["space-y-section", "[[data-card]_&]:space-y-block"]));
  });

  it("タブの gap は、カードの中の既定も置き換える", () => {
    const of = (gap: "none" | "block") => classOf(renderToStaticMarkup(<TabPanel id="a" value="a" gap={gap} />)).filter((name) => name.includes("space-y"));
    expect(of("none")).toEqual([]);
    expect(of("block")).toEqual(["space-y-block"]);
  });
});

describe("間隔と余白の名前のクラス（D-7515）", () => {
  it("後ろのクラスが前の数値と名前を置き換え、display のクラスとは混ざらない", () => {
    expect(cn("gap-2 p-3", "gap-block p-card")).toBe("gap-block p-card");
    expect(cn("space-y-section px-frame", "space-y-1 p-0")).toBe("space-y-1 p-0");
    expect(cn("flex", "inline-block")).toBe("inline-block");
    expect(cn("inline-block", "flex")).toBe("flex");
  });

  // --spacing-block があると、Tailwind は inline-block を「幅 1rem」とも読む（文字が 1 文字ずつ折り返す）。
  it("名前は間隔と余白だけに効く名前空間に置く", () => {
    const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
    expect(tokens).not.toMatch(/--spacing-[a-z]/);
    expect(tokens).toMatch(/--gap-block:[^;]+;[\s\S]*--space-block:[^;]+;[\s\S]*--padding-block:/);
  });
});
