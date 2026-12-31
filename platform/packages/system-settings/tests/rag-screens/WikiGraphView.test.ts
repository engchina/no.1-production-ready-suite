import { describe, expect, it } from "vitest";
import { relationNeighbors } from "../../src/rag-screens/wiki-search/wiki-graph-loaders";
import { edgeKey, type WikiGraphEdge, type WikiGraphNode } from "../../src/rag-screens/wiki-search/wiki-graph-model";
import { mergedWikiEdges, wikiNodeTitle } from "../../src/rag-screens/wiki-search/WikiGraphView";

const unit = (label: string): WikiGraphNode => ({ id: "u", kind: "unit", label, document_id: "doc", document_name: "合成資料.json" });
const edge = (source: string, kind: WikiGraphEdge["kind"], target: string, scope?: WikiGraphEdge["scope"]): WikiGraphEdge => ({ id: edgeKey(source, kind, target), source, target, kind, scope });

describe("wiki graph view labels and edges", () => {
  it("does not repeat the file name when the title is the file name", () => {
    expect(wikiNodeTitle(unit("合成資料.json"))).toBe("合成資料.json");
    expect(wikiNodeTitle(unit("第三条"))).toBe("第三条（合成資料.json）");
  });

  it("merges relations between the same two nodes into one labelled edge", () => {
    const merged = mergedWikiEdges([
      edge("a", "reference", "b", "cross_document"),
      edge("a", "prerequisite", "b"),
      edge("b", "reference", "a"),
      edge("d", "contains", "a"),
    ]);
    expect(merged).toHaveLength(3);
    expect(merged[0]).toMatchObject({ source: "a", target: "b", strong: true, kinds: ["reference", "prerequisite"] });
    expect(merged[1].kinds).toBeUndefined();
    expect(merged[2].kind).toBe("contains");
  });

  it("links a reference without a matching section to the document node", () => {
    const [neighbor] = relationNeighbors("a", [
      { direction: "outgoing", relation: "reference", scope: "cross_document", unit: null, document: { document_id: "doc-b", name: "合成 B.json" }, target_name: "合成 B" },
      { direction: "outgoing", relation: "reference", scope: "cross_document", unit: null, document: null, target_name: "範囲の外" },
    ]);
    expect(neighbor.node).toMatchObject({ id: "doc-b", kind: "document", label: "合成 B.json" });
    expect(neighbor.edge).toMatchObject({ source: "a", target: "doc-b", kind: "reference" });
  });
});
