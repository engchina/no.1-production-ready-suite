import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FormStatus } from "../src";

describe("FormStatus", () => {
  it("size=xs は欄の下の案内の形（小さい字・12px のアイコン・標準の太さ）にする（#6255）", () => {
    const xs = renderToStaticMarkup(<FormStatus tone="warning" size="xs" message="確認してください。" />);
    expect(xs).toContain("text-xs");
    expect(xs).not.toContain("font-medium");
    expect(xs).toContain('width="12"');
    const sm = renderToStaticMarkup(<FormStatus tone="success" message="保存しました。" />);
    expect(sm).toContain("text-sm font-medium");
    expect(sm).toContain('width="16"');
  });
});
