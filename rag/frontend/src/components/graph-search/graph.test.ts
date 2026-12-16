import { describe, expect, it } from "vitest";
import { collapse, combine, expand, type Result } from "./graph";

function result(...ids: string[]): Result {
  return {
    nodes: ids.map((id) => ({ id, label: id, kb_id: "a", kb_name: "A", build_id: "1", type_id: null, type_name: null,
      color_role: "primary", evidence_ids: [], ranks: {} })),
    edges: [], evidence: [], paths: [], partial: false, truncated: false, strategy: "browse",
  };
}

describe("Graph の隣接の展開", () => {
  it("折りたたむ枝の下だけにある展開を破棄し、再展開しても勝手に復元しない", () => {
    const layers = { base: result("a"), additions: new Map([["b", result("b", "c")], ["a", result("a", "b")]]) };
    expect(combine(layers).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    const folded = collapse(layers, "a");
    expect(folded.additions.size).toBe(0);
    expect(combine(expand(folded, "a", result("a", "b"))).nodes.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("展開を上限で止めても検索結果を切り詰めた扱いにはしない", () => {
    const layers = { base: result("a"), additions: new Map([["a", result("a", "b")]]) };
    const next = expand(layers, "b", result("b", ...Array.from({ length: 300 }, (_, i) => String(i))));
    expect(next.limitReached).toBe(true);
    expect(next.base.truncated).toBe(false);
    expect(collapse(next, "a").limitReached).toBeFalsy();
  });

  it("別の起点から届く枝を残す", () => {
    const layers = { base: result("a", "d"), additions: new Map([
      ["b", result("b", "c")], ["a", result("a", "b")], ["d", result("d", "b")],
    ]) };
    expect(combine(collapse(layers, "a")).nodes.map((n) => n.id)).toEqual(["a", "d", "b", "c"]);
  });
});
