// D-7515: 間隔と余白は部品が決める。
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Card, CardContent, CardHeader, PageBody, Row, Stack, TabPanel } from "../src";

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
    expect(classes).toEqual(expect.arrayContaining(["space-y-4", "p-5", "pt-0", "first:pt-5"]));
    const html = renderToStaticMarkup(<Card><CardHeader>見出し</CardHeader><CardContent>中身</CardContent></Card>);
    expect(html).toContain("p-5 pb-4");
  });

  it("ページの節とページのタブは 1.5rem、カードの中のタブは 1rem 空ける", () => {
    expect(classOf(renderToStaticMarkup(<PageBody />))).toContain("gap-6");
    const tab = classOf(renderToStaticMarkup(<TabPanel id="a" value="a" />));
    expect(tab).toEqual(expect.arrayContaining(["space-y-6", "[[data-card]_&]:space-y-4"]));
  });

  it("タブの gap は、カードの中の既定も置き換える", () => {
    const of = (gap: "none" | "block") => classOf(renderToStaticMarkup(<TabPanel id="a" value="a" gap={gap} />)).filter((name) => name.includes("space-y"));
    expect(of("none")).toEqual([]);
    expect(of("block")).toEqual(["space-y-block"]);
  });
});
