import cytoscape from "cytoscape";
import { describe, expect, it } from "vitest";
import { detourIndex, routeDetours } from "../src/lib/graph-detours";

describe("中間ノードを迂回する辺", () => {
  const a = { id: "a", x: 0, y: 0, radius: 20 };
  const b = { id: "b", x: 160, y: 0, radius: 20 };
  const c = { id: "c", x: 320, y: 0, radius: 20 };

  it("直線上の短い 2 本と直接の関係を区別し、反転しても同じ側を通る", () => {
    const offset = detourIndex([a, b, c]);
    expect(offset(a, b)).toBe(0);
    expect(offset(b, c)).toBe(0);
    expect(offset(a, c)).toBeLessThan(-2 * b.radius);
    expect(offset(c, a)).toBe(-offset(a, c));
    expect(offset(c, c)).toBe(0);
  });

  it("斜めと縦の辺を調べ、線分の外側の点と離れた点は除く", () => {
    const end = { ...c, y: 320 };
    expect(detourIndex([a, { ...b, y: 158 }, end])(a, end)).not.toBe(0);
    expect(detourIndex([a, { ...b, x: 0, y: 140 }, { ...end, x: 0 }])(a, { ...end, x: 0 })).not.toBe(0);
    expect(detourIndex([a, { ...b, y: 21 }, c])(a, c)).toBe(0);
    expect(detourIndex([a, b, c])(a, b)).toBe(0);
  });

  it("移動後に曲がりを解除し、平行な辺と自己参照に干渉しない", () => {
    const cy = cytoscape({ headless: true, styleEnabled: true, layout: { name: "preset" },
      elements: [a,b,c].map(({id,x,y}) => ({ data: { id }, position: { x, y } })),
    });
    try {
      const direct = cy.add({ data: { id: "ac", source: "a", target: "c" } });
      cy.add({ data: { id: "aa", source: "a", target: "a" } });
      routeDetours(cy);
      expect(cy.edges(".detour").map((e) => e.id())).toEqual(["ac"]);
      cy.getElementById("b").position({ x: 160, y: 100 });
      routeDetours(cy);
      expect(direct.hasClass("detour")).toBe(false);
      cy.getElementById("b").position({ x: 160, y: 0 });
      cy.add({ data: { id: "ca", source: "c", target: "a" } });
      routeDetours(cy);
      expect(cy.edges(".detour").length).toBe(0);
      cy.getElementById("ca").addClass("hidden");
      routeDetours(cy);
      expect(direct.hasClass("detour")).toBe(true);
      direct.addClass("hidden");
      routeDetours(cy);
      expect(direct.hasClass("detour")).toBe(false);
      direct.removeClass("hidden");
      routeDetours(cy);
      expect(direct.hasClass("detour")).toBe(true);
    } finally { cy.destroy(); }
  });
});
