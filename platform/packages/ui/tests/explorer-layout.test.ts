import { describe, expect, it, vi } from "vitest";
import { explorerPositions, readLayout, validPath } from "../src/lib/explorer-layout";

const ids = ["a", "b", "c", "x".repeat(200)];
const edges = ["ab", "ab", "bc", "ca", "cc"].map(([source, target]) => ({ source, target }));

describe("探索図の配置", () => {
  for (const mode of ["hierarchy", "circle", "radial", "path"] as const) {
    it(mode + " は閉路・孤点・多重辺でも固定点を動かさない", () => {
      const fixed = new Map([["b", { x: 25, y: 66 }]]);
      const positions = explorerPositions(mode, ids, edges, fixed, "a", ["a", "b", "c"]);
      expect(positions.get("b")).toEqual(fixed.get("b"));
      expect(positions.size).toBe(ids.length);
      expect([...positions.values()].every(({ x, y }) => Number.isFinite(x + y))).toBe(true);
      expect(explorerPositions(mode, [...ids].reverse(), edges, fixed, "a", ["a", "b", "c"])).toEqual(positions);
    });
  }
  it("中心からの距離で輪を分ける", () => {
    const p = explorerPositions("radial", ids, edges.slice(0, 3), new Map(), "a");
    expect(p.get("a")).toEqual({ x: 0, y: 0 });
    expect(Math.abs(p.get("b")!.y)).toBeLessThan(Math.abs(p.get("c")!.y));
  });
  it("表示された辺でつながる実経路のみを順に置く", () => {
    expect(validPath(["c", "a", "b"], ids, edges)).toBe(true);
    expect(validPath(["a", "b"], ids, [])).toBe(false);
    expect(validPath(["a", "a"], ids, edges)).toBe(false);
    expect(validPath(["a", "b"], ["b"], edges)).toBe(false);
    const p = explorerPositions("path", ids, edges, new Map(), undefined, ["c", "a", "b"]);
    expect(p.get("c")!.x).toBeLessThan(p.get("a")!.x);
    expect(p.get("a")!.x).toBeLessThan(p.get("b")!.x);
  });
  it("空・単独・大きな図でも座標が重複しない", () => {
    for (const n of [0, 1, 50, 300, 301]) {
      const p = explorerPositions("circle", Array.from({ length: n }, (_, i) => String(i)), [], new Map());
      expect(new Set([...p.values()].map((v) => JSON.stringify(v))).size).toBe(n);
    }
  });
  it("保存範囲を分け、経路や不正値を復元しない", () => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "A" ? "circle" : "path" });
    try {
      expect(readLayout("A")).toBe("circle");
      expect(readLayout("B")).toBe("force");
      expect(readLayout()).toBe("force");
      expect(readLayout(undefined, "hierarchy")).toBe("hierarchy");
      expect(readLayout("A", "hierarchy")).toBe("circle");
      vi.stubGlobal("localStorage", { getItem: () => "force" });
      expect(readLayout("A", "hierarchy")).toBe("force");
    } finally { vi.unstubAllGlobals(); }
  });
});
