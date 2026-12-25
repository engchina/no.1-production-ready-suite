import { describe, expect, it } from "vitest";
import { sourceHeadings } from "./GraphSource";
import { addFound, collapse, combine, expand, grow, layoutPath, type Layers, type Result } from "./graph";

function result(...ids: string[]): Result {
  return {
    nodes: ids.map((id) => ({ id, label: id, kb_id: "a", kb_name: "A", build_id: "1", type_id: null, type_name: null,
      color_role: "primary", evidence_ids: [], ranks: {} })),
    edges: [], evidence: [], paths: [], partial: false, truncated: false, strategy: "browse", max_nodes: 1000,
  };
}
const ids = (layers: Layers) => combine(layers).nodes.map((n) => n.id);
function edge(source: string, target: string): Result["edges"][number] {
  return { id: `${source}-${target}`, source, target, kb_id: "a", kb_name: "A", build_id: "1", type_id: null, type_name: null, evidence_ids: [] };
}

describe("Graph の隣接の展開", () => {
  it("条件を変えて到達できなくなった枝は、条件を戻しても復活しない", () => {
    const first = expand({ base: result("a"), additions: new Map() }, "a", result("a", "b", "c"), "out");
    const child = expand(first, "c", result("c", "d"));
    const short = expand(child, "a", result("a", "b"), "in");
    expect(short.additions.has("c")).toBe(false);
    const back = expand(short, "a", result("a", "b", "c"), "out");
    expect(ids(back)).toEqual(["a", "b", "c"]);
  });

  it("続きは件数を増やした結果に置き換え、展開したときの条件を残す", () => {
    const first = expand({ base: result("a"), additions: new Map() }, "a", { ...result("a", "b"), total: 2, next_limit: 200 }, "out");
    const next = expand(first, "a", { ...result("a", "b", "c"), total: 2, next_limit: null }, "out", 200);
    expect(ids(next)).toEqual(["a", "b", "c"]);
    expect(next.additions.get("a")).toMatchObject({ expandedDirection: "out", expandedLimit: 200, next_limit: null });
  });

  it("折りたたむ枝の下だけにある展開を破棄し、再展開しても勝手に復元しない", () => {
    const layers = { base: result("a"), additions: new Map([["b", result("b", "c")], ["a", result("a", "b")]]) };
    expect(combine(layers).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    const folded = collapse(layers, "a");
    expect(folded.additions.size).toBe(0);
    expect(combine(expand(folded, "a", result("a", "b"))).nodes.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("展開を上限で止めても検索結果を切り詰めた扱いにはしない", () => {
    const layers = { base: result("a"), additions: new Map([["a", result("a", "b")]]) };
    const next = expand(layers, "b", result("b", ...Array.from({ length: 999 }, (_, i) => String(i))));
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

describe("Graph の続きと名前の検索", () => {
  it("続きを足しても、展開した枝と見つけた項目を残す", () => {
    const open = expand({ base: result("a"), additions: new Map() }, "a", result("a", "x"));
    const found = addFound(open, { ...result("h", "y"), hits: ["h"] })!;
    const more = grow(found, { ...result("a", "b"), total: 9 })!;
    expect(ids(more)).toEqual(["a", "b", "h", "x"]);
    expect(combine(more).total).toBe(9);
  });

  it("版が替わったら混ぜず、上限を超える分は足さずに知らせる", () => {
    const layers = { base: result("a"), additions: new Map() };
    const newer = result("a");
    newer.nodes[0].build_id = "2";
    expect(grow(layers, newer)).toBeUndefined();
    expect(addFound(layers, newer)).toBeUndefined();
    const full = grow(layers, { ...result("a", "b", "c"), max_nodes: 2 })!;
    expect(full.limitReached).toBe(true);
    expect(ids(full)).toEqual(["a"]);
  });

  it("見つけた項目と図にある項目の関係だけを出し、相手が後で図に出たら関係も出す", () => {
    const hit = { ...result("h", "a", "z"), edges: [edge("h", "a"), edge("h", "z")], hits: ["h"] };
    const found = addFound({ base: result("a"), additions: new Map() }, hit)!;
    expect(ids(found)).toEqual(["a", "h"]);
    expect(combine(found).edges.map((e) => e.id)).toEqual(["h-a"]);
    const more = grow(found, result("a", "z"))!;
    expect(combine(more).edges.map((e) => e.id)).toEqual(["h-a", "h-z"]);
    // 続けて別の名前で探しても、前の当たりを残す。
    expect(ids(addFound(found, { ...result("k"), hits: ["k"] })!)).toEqual(["a", "h", "k"]);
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

  it("原文の表示名を続きにも引き継ぎ、再照合できない表示名は折りたたみ後にも戻さない", () => {
    const label = { file_name: "合成資料.md", chunk_index: 0 };
    const original = { ...sample(), source_labels: { s: label } };
    const layers = expand({ base: original, additions: new Map() }, "a", original);
    const next = grow(layers, { ...original, evidence: [], source_labels: {} })!;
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
