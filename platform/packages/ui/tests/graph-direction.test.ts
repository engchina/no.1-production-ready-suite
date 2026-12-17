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

it("テーマ変更時に選択を保ったまま明暗の画布の非選択範囲を読みやすくする", () => {
  const color = "#123456";
  const style = (dark: boolean, dashed = false) => graphExplorerStyle({
    fills: new Map(), lines: new Map(), line: color, fg: color, fgMuted: "#334455",
    surface: color, accent: color, match: color, warning: color, danger: color, font: "sans-serif",
    selected: "#abcdef", dark,
  }, dashed ? [{ id: "more", label: "続き", color: "--color-graph-default", lineColor: "--color-graph-line", size: 24, dashed: true }] : [], []);
  const cy = cytoscape({
    headless: true, styleEnabled: true, style: style(false),
    elements: [
      { data: { id: "a" }, selected: true },
      { data: { id: "b" }, classes: "faded" },
      { data: { id: "c", tone: "danger" }, classes: "faded" },
      { data: { id: "ab", source: "a", target: "b" }, classes: "faded" },
    ],
  });
  try {
    for (const dark of [true, false]) {
      cy.style(style(dark));
      expect(cy.$id("a").selected()).toBe(true);
      expect(cy.$id("a").style("border-color")).toBe(dark ? "rgb(171,205,239)" : "rgb(18,52,86)");
      for (const id of ["b", "ab"]) {
        expect(Number(cy.$id(id).style("opacity"))).toBe(1);
        expect(Number(cy.$id(id).style("text-opacity"))).toBe(1);
      }
      expect(cy.$id("ab").style("color")).toBe(dark ? "rgb(18,52,86)" : "rgb(51,68,85)");
      expect(cy.$id("b").style("font-weight")).toBe("500");
      expect(cy.$id("ab").style("font-weight")).toBe("normal");
      expect(cy.$id("b").style("border-style")).toBe("dashed");
      expect(cy.$id("a").style("border-style")).toBe("solid");
      expect(Number(cy.$id("b").style("background-opacity"))).toBe(0.74);
      expect(Number(cy.$id("ab").style("line-opacity"))).toBe(0.9);
      expect(cy.$id("c").style("border-style")).toBe("double");
      cy.style(style(dark, true));
      expect(cy.$id("b").style("border-style")).toBe("dotted");
      expect(cy.$id("c").style("border-style")).toBe("double");
    }
  } finally {
    cy.destroy();
  }
});
