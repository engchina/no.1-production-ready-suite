import { describe, expect, it } from "vitest";
import { sourceHeadings } from "./GraphSource";
import { collapse, combine, expand, layoutPath, type Result } from "./graph";

function result(...ids: string[]): Result {
  return {
    nodes: ids.map((id) => ({ id, label: id, kb_id: "a", kb_name: "A", build_id: "1", type_id: null, type_name: null,
      color_role: "primary", evidence_ids: [], ranks: {} })),
    edges: [], evidence: [], paths: [], partial: false, truncated: false, strategy: "browse",
  };
}

describe("Graph の隣接の展開", () => {
  it("展開方法を戻しても到達できなくなった枝と続きは復活しない", () => {
    const first = expand({ base: result("a"), additions: new Map() }, "a", result("a", "b", "c"), "out", undefined, true);
    const child = expand(first, "c", { ...result("c", "d"), next_cursor: "more" });
    const short = expand(child, "a", result("a", "b"), "out");
    expect(short.additions.has("c")).toBe(false);
    const back = expand(short, "a", result("a", "b", "c"), "out", undefined, true);
    expect(combine(back).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
  });

  it("方向が同じでも隣接展開と原文優先の続きは混ぜない", () => {
    const first = expand({ base: result("a"), additions: new Map() }, "a",
      { ...result("a", "b"), next_cursor: "more" }, "out", undefined, true);
    const next = expand(first, "a", result("a", "c"), "out", "more", true);
    expect(combine(next).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(next.additions.get("a")?.preferNewEvidence).toBe(true);
    const reset = expand(first, "a", result("a", "d"), "out", "more");
    expect(combine(reset).nodes.map((n) => n.id)).toEqual(["a", "d"]);
    expect(reset.additions.get("a")?.preferNewEvidence).toBe(false);
  });

  it("折りたたむ枝の下だけにある展開を破棄し、再展開しても勝手に復元しない", () => {
    const layers = { base: result("a"), additions: new Map([["b", result("b", "c")], ["a", result("a", "b")]]) };
    expect(combine(layers).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    const folded = collapse(layers, "a");
    expect(folded.additions.size).toBe(0);
    expect(combine(expand(folded, "a", result("a", "b"))).nodes.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("隣接の続きを開いても前のページの照合値と診断情報を失わない", () => {
    const first = expand({ base: result("a"), additions: new Map() }, "a",
      { ...result("a", "b"), fingerprints: { a: "1", b: "2" }, elapsed_ms: 7, truncated: true, next_cursor: "more" }, "both");
    const next = expand(first, "a",
      { ...result("a", "c"), fingerprints: { a: "1", c: "3" }, elapsed_ms: 8, next_cursor: null }, "both", "more");
    expect(combine(next)).toMatchObject({ fingerprints: { a: "1", b: "2", c: "3" }, elapsed_ms: 15, truncated: true });
    expect(next.additions.get("a")?.next_cursor).toBeNull();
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

describe("原文の表示名", () => {
  function sample(): Result {
    const graph = result("a", "b");
    graph.nodes[0].evidence_ids = ["s"];
    graph.evidence = [{ id: "s", kb_id: "a", build_id: "1", text: "𠮷の原文", document_id: "d", chunk_set_id: "v", chunk_id: "c", element_ids: [] }];
    return graph;
  }

  it.each(["合成の同名資料.md", null])("同じ KB 内の同じ断片番号を区別する（%s）", (file_name) => {
    const graph = sample();
    const source = { file_name, chunk_index: 0 };
    graph.evidence.push({ ...graph.evidence[0], id: "s2", document_id: "d2" });
    graph.evidence.push({ ...graph.evidence[0], id: "s3", chunk_set_id: "v2" });
    const { headings } = sourceHeadings({ ...graph, source_labels: { s: source, s2: source, s3: source } });
    expect(headings.get("s")).toContain("#1 · A · 文書 1");
    expect(headings.get("s2")).toContain("#1 · A · 文書 2");
    expect(headings.get("s3")).toContain("#1 · A · 文書 1 · 原文 3");
    expect(new Set(headings.values()).size).toBe(3);
  });

  it("原文の表示名を続きのページにも引き継ぎ、再照合できない表示名は折りたたみ後にも戻さない", () => {
    const label = { file_name: "合成資料.md", chunk_index: 0 };
    const original = { ...sample(), source_labels: { s: label } };
    const layers = expand({ base: original, additions: new Map() }, "a", { ...original, next_cursor: "more" });
    const next = expand(layers, "a", { ...sample(), evidence: [] }, undefined, "more");
    expect(combine(next).source_labels.s).toEqual(label);
    const missing = expand(next, "a", sample());
    expect(combine(missing).source_labels.s).toBeUndefined();
    expect(combine(collapse(missing, "a")).source_labels.s).toBeUndefined();
    const renamed = { file_name: "改訂資料.md", chunk_index: 1 };
    const newer = expand(layers, "a", { ...sample(), source_labels: { s: renamed } });
    expect(combine(collapse(newer, "a")).source_labels.s).toEqual(renamed);
    const revised = expand(layers, "a", { ...original, evidence: [{ ...original.evidence[0], text: "別の資料" }] });
    expect(combine(collapse(revised, "a")).source_labels.s).toBeUndefined();
  });
});

it("経路の検索だけ先頭の経路の順に並べ、質問の検索と全体の表示では使わない", () => {
  const paths = [{ nodes: ["a", "b"], edges: ["0"] }, { nodes: ["a", "b", "c"], edges: ["0", "1"] }];
  expect(layoutPath("traversal", paths)).toEqual(["a", "b"]);
  for (const mode of ["graph", "browse"] as const) expect(layoutPath(mode, paths)).toBeUndefined();
});
