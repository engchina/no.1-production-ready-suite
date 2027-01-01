import { describe, expect, it } from "vitest";

import { revealScrollTop } from "../src/components/app-shell/sidebar-reveal";

// #7590。実際のナビの動き（開閉の途中・ドロワー）は agent の e2e（sidebar-reveal.spec.ts）で確かめる。
describe("revealScrollTop", () => {
  const nav = { scrollTop: 200, viewportHeight: 400 };

  it("見えていれば、端に接していても動かさない", () => {
    expect(revealScrollTop({ ...nav, top: 200, height: 28 })).toBe(200);
    expect(revealScrollTop({ ...nav, top: 572, height: 28 })).toBe(200);
  });

  it("下や上に隠れていれば、隣の項目が見える所まで最小限だけ動かす", () => {
    expect(revealScrollTop({ ...nav, top: 590, height: 28 })).toBe(590 + 28 + 48 - 400);
    expect(revealScrollTop({ ...nav, top: 190, height: 28 })).toBe(190 - 48);
    expect(revealScrollTop({ ...nav, top: 20, height: 28 })).toBe(0);
  });

  it("ナビに収まらない区画は、見出しを上端に置く", () => {
    expect(revealScrollTop({ ...nav, top: 500, height: 600 })).toBe(500);
  });
});
