import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CodeBlock } from "../src";

describe("CodeBlock（#7509）", () => {
  it("名前つきの領域で、キーボードで入れる", () => {
    const html = renderToStaticMarkup(<CodeBlock label="生成 SQL" language="sql" testId="sql">{"SELECT 1\n  FROM DUAL"}</CodeBlock>);
    expect(html).toMatch(/^<pre tabindex="0" role="region" aria-label="生成 SQL"/);
    expect(html).toContain('data-language="sql"');
    expect(html).toContain('data-testid="sql"');
    expect(html).toContain("<code>SELECT 1\n  FROM DUAL</code>");
  });

  it("既定は両テーマで暗い面の 14px、sunken は灰色の面の 12px", () => {
    const code = renderToStaticMarkup(<CodeBlock label="SQL">SELECT 1</CodeBlock>);
    expect(code).toContain('data-surface="code"');
    expect(code).toContain("bg-surface text-sm");
    const sunken = renderToStaticMarkup(<CodeBlock label="JSON" surface="sunken">{"{}"}</CodeBlock>);
    // 暗い面のスコープの中では bg-surface-sunken が定義し直されないので、2 つを混ぜない。
    expect(sunken).not.toContain("data-surface=");
    expect(sunken).toContain("bg-surface-sunken text-xs");
  });

  it("どの面でも、折り返しとスクロールが出る高さは同じで、横にスクロールしない", () => {
    for (const surface of ["code", "sunken"] as const) {
      const html = renderToStaticMarkup(<CodeBlock label="コード" surface={surface}>x</CodeBlock>);
      expect(html).toContain("max-h-[min(24rem,70dvh)]");
      expect(html).toContain("overflow-y-auto whitespace-pre-wrap");
      expect(html).toContain("[overflow-wrap:anywhere]");
      expect(html).not.toMatch(/overflow-(?:x-)?auto/);
    }
  });
});
