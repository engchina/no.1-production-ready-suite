import cytoscape from "cytoscape";
import { expect, it } from "vitest";
import { graphExplorerStyle } from "../src/graph-explorer";

it("対称な辺だけ始点と終点に矢印を付けず、選択後も保つ", () => {
  const color = "#123456";
  const cy = cytoscape({
    headless: true, styleEnabled: true,
    style: graphExplorerStyle({
      fills: new Map(), lines: new Map(), line: color, fg: color, fgMuted: color,
      surface: color, accent: color, match: color, warning: color, danger: color, font: "sans-serif",
    }, [], []),
    elements: [
      { data: { id: "a" } }, { data: { id: "b" } },
      { data: { id: "ab", source: "a", target: "b" } },
      { data: { id: "ba", source: "b", target: "a", undirected: true } },
    ],
  });
  try {
    expect(cy.$id("ab").style("target-arrow-shape")).toBe("triangle");
    expect(cy.$id("ba").style("target-arrow-shape")).toBe("none");
    cy.edges().select();
    expect(cy.$id("ba").style("target-arrow-shape")).toBe("none");
    expect(cy.$id("ba").style("source-arrow-shape")).toBe("none");
    expect(cy.$id("ab").style("target-arrow-shape")).toBe("triangle");
  } finally {
    cy.destroy();
  }
});
