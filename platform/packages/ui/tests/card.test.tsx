import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PageBody } from "../src/components/app-shell/PageBody";
import { RunProgressCard } from "../src/components/data/run-detail";
import { Card, CardContent, CardDepthContext, CardHeader, CardTitle } from "../src/components/ui/card";

const variants = (html: string) => [...html.matchAll(/data-card-variant="(\w+)"/g)].map((match) => match[1]);

describe("Card の形は置かれた場所で決まる（#6158）", () => {
  const block = (
    <Card>
      <CardHeader>
        <CardTitle>外</CardTitle>
      </CardHeader>
      <CardContent>
        <Card>
          <CardContent>内</CardContent>
        </Card>
      </CardContent>
    </Card>
  );

  it("面の外（ダイアログ・ログインなど）は箱（outlined）", () => {
    const html = renderToStaticMarkup(block);
    expect(variants(html)).toEqual(["outlined", "outlined"]);
    expect(html).toContain('class="rounded-lg border border-border bg-surface shadow-[var(--shadow-card)]"');
    expect(html).toContain('class="flex flex-col gap-1 p-5 pb-3"');
    expect(html).toContain('class="p-5 pt-0"');
  });

  it("PageBody の直下は線と見出し（plain）、その中の Card は箱", () => {
    const html = renderToStaticMarkup(<PageBody>{block}</PageBody>);
    expect(variants(html)).toEqual(["plain", "outlined"]);
    // plain: 上の 1 本の線だけ。地・角丸・左右の余白を持たない。本文の先頭では線も引かない。
    expect(html).toContain('class="border-t border-border [[data-page-body]&gt;&amp;:first-child]:border-t-0 [[role=tabpanel]&gt;&amp;:first-child]:border-t-0"');
    expect(html).toContain('class="flex flex-col gap-1 pb-3 pt-4"');
    expect(html).toContain('<div class="pb-1"><div data-card-variant="outlined"');
    // 入れ子の箱の中は、今までどおりの余白。
    expect(html).toContain('<div class="p-5 pt-0">内</div>');
  });

  it("variant を渡せば場所によらずその形になり、処理の経過のカードは常に箱", () => {
    const html = renderToStaticMarkup(
      <PageBody>
        <Card variant="outlined">a</Card>
        <RunProgressCard>b</RunProgressCard>
        <CardDepthContext.Provider value={-1}>
          <Card variant="plain">c</Card>
        </CardDepthContext.Provider>
      </PageBody>
    );
    expect(variants(html)).toEqual(["outlined", "outlined", "plain"]);
  });
});
