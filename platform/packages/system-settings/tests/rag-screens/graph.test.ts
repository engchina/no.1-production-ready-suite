import { describe, expect, it } from "vitest";
import { sourceHeadings } from "../../src/rag-screens/graph-search/GraphSource";
import { filterSources, revealing } from "../../src/rag-screens/graph-search/GraphFilters";
import { addFound, clearFound, collapse, combine, expand, grow, hide, layoutPath, restore, visible, type Layers, type Result } from "../../src/rag-screens/graph-search/graph";

function result(...ids: string[]): Result {
  return {
    nodes: ids.map((id) => ({ id, label: id, kb_id: "a", kb_name: "A", build_id: "1", type_id: null, type_name: null,
      color_role: "primary", evidence_ids: [], ranks: {} })),
    edges: [], evidence: [], paths: [], partial: false, truncated: false, strategy: "browse", max_nodes: 1000,
  };
}
const ids = (layers: Layers) => visible(layers).map((n) => n.id);
function edge(source: string, target: string): Result["edges"][number] {
  return { id: `${source}-${target}`, source, target, kb_id: "a", kb_name: "A", build_id: "1", type_id: null, type_name: null, evidence_ids: [] };
}

/** 足せる結果での展開（足せないときの undefined は起きない）。 */
const opened = (...args: Parameters<typeof expand>) => expand(...args)!;

describe("Graph の隣接の展開", () => {
  it("条件を変えて到達できなくなった枝は、条件を戻しても復活しない", () => {
    const first = opened({ base: result("a"), additions: new Map() }, "a", result("a", "b", "c"), "out");
    const child = opened(first, "c", result("c", "d"));
    const short = opened(child, "a", result("a", "b"), "in");
    expect(short.additions.has("c")).toBe(false);
    const back = opened(short, "a", result("a", "b", "c"), "out");
    expect(ids(back)).toEqual(["a", "b", "c"]);
  });

  it("一部のナレッジベースを読めなくても、読めた隣は足す", () => {
    const base = { ...result("a", "b"), partial: true };
    const open = expand({ base, additions: new Map() }, "a", { ...result("a", "x"), partial: true });
    expect(open && ids(open)).toEqual(["a", "b", "x"]);
  });

  it("続きは件数を増やした結果に置き換え、展開したときの条件を残す", () => {
    const first = opened({ base: result("a"), additions: new Map() }, "a", { ...result("a", "b"), total: 2, next_limit: 200 }, "out");
    const next = opened(first, "a", { ...result("a", "b", "c"), total: 2, next_limit: null }, "out", 200);
    expect(ids(next)).toEqual(["a", "b", "c"]);
    expect(next.additions.get("a")).toMatchObject({ expandedDirection: "out", expandedLimit: 200, next_limit: null });
  });

  it("折りたたむ枝の下だけにある展開を破棄し、再展開しても勝手に復元しない", () => {
    const layers = { base: result("a"), additions: new Map([["b", result("b", "c")], ["a", result("a", "b")]]) };
    expect(combine(layers).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    const folded = collapse(layers, "a");
    expect(folded.additions.size).toBe(0);
    expect(combine(opened(folded, "a", result("a", "b"))).nodes.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("展開は上限までの空きの分だけ足し、枝を閉じた後に残りを足せる", () => {
    const max_nodes = 4;
    const base = { ...result("a", "b"), max_nodes };
    const open = opened({ base, additions: new Map() }, "b", { ...result("b", "x", "y", "z"), total: 3, max_nodes });
    expect(ids(open)).toEqual(["a", "b", "x", "y"]);
    // 検索結果を切り詰めた扱いにはしない。足せなかった分は、同じ件数の要求で続けられる。
    expect(combine(open).truncated).toBe(false);
    expect(open.additions.get("b")?.next_limit).toBe(3);
    const removed = hide(open, ["a"]);
    expect(ids(opened(removed, "b", { ...result("b", "x", "y", "z"), total: 3, max_nodes }))).toEqual(["b", "x", "y", "z"]);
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
    const open = opened({ base: result("a"), additions: new Map() }, "a", result("a", "x"));
    const found = addFound(open, { ...result("h", "y"), hits: ["h"] })!;
    const more = grow(found, { ...result("a", "b"), total: 9 })!;
    expect(ids(more)).toEqual(["a", "b", "h", "x"]);
    expect(combine(more).total).toBe(9);
  });

  it("続きは空きの分だけ足し、枝を閉じると同じ件数の要求で残りを足せる", () => {
    const max_nodes = 5;
    const first = { ...result("a", "b"), total: 5, next_limit: 5, max_nodes };
    const open = opened({ base: first, additions: new Map() }, "a", { ...result("a", "x", "y"), max_nodes });
    const all = { ...result("a", "b", "c", "d", "e"), edges: [edge("a", "c"), edge("a", "e")], total: 5, next_limit: null, max_nodes };
    const more = grow(open, all)!;
    expect(ids(more)).toEqual(["a", "b", "c", "x", "y"]);
    expect(combine(more).edges.map((e) => e.id)).toEqual(["a-c"]);
    expect(more.base.next_limit).toBe(5);
    const closed = collapse(more, "a");
    expect(ids(closed)).toEqual(["a", "b", "c"]);
    const rest = grow(closed, all)!;
    expect(ids(rest)).toEqual(["a", "b", "c", "d", "e"]);
    expect(rest.base.next_limit).toBeNull();
  });

  it("外したノードは数えず、戻すときも上限を超えない", () => {
    const max_nodes = 3;
    const layers = hide({ base: { ...result("a", "b", "c"), max_nodes }, additions: new Map() }, ["b", "c"]);
    const open = opened(layers, "a", { ...result("a", "x"), max_nodes });
    expect(ids(open)).toEqual(["a", "x"]);
    expect(ids(restore(open))).toEqual(["a", "b", "x"]);
    // 入りきらない分は外したまま残し、空いたら戻せる。
    expect([...restore(open).removed!]).toEqual(["c"]);
    expect(ids(restore(collapse(restore(open), "a")))).toEqual(["a", "b", "c"]);
  });

  it("上限では当たりを足さず、空くと足せる。移る先だけは外したものも戻す", () => {
    const max_nodes = 3;
    const base = { ...result("a", "b"), max_nodes };
    const hit = { ...result("h", "i"), hits: ["h", "i"], max_nodes };
    const found = addFound({ base, additions: new Map() }, hit)!;
    expect(ids(found)).toEqual(["a", "b", "h"]);
    expect(ids(addFound(hide(found, ["b"]), hit)!)).toEqual(["a", "h", "i"]);
    const gone = hide(found, ["a", "b", "h"]);
    expect(ids(addFound(gone, { ...result("a", "b"), hits: ["a", "b"], max_nodes }, "b")!)).toEqual(["b"]);
    // 名前を消したら、当たりと、その先に開いた枝も外す。
    const branch = opened(hide(found, ["b"]), "h", { ...result("h", "z"), max_nodes });
    expect(ids(branch)).toEqual(["a", "h", "z"]);
    expect(ids(clearFound(branch))).toEqual(["a"]);
  });

  it("版が替わったら混ぜない", () => {
    const layers = { base: result("a"), additions: new Map() };
    const newer = result("a");
    newer.nodes[0].build_id = "2";
    expect(grow(layers, newer)).toBeUndefined();
    expect(addFound(layers, newer)).toBeUndefined();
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

it("当たりを隠している出典の絞り込みだけを解く", () => {
  const graph = result("a", "b");
  const source = { kb_id: "a", build_id: "1", text: "合成", chunk_set_id: "v", element_ids: [] };
  graph.evidence = [{ ...source, id: "1", document_id: "d", chunk_id: "1" }, { ...source, id: "2", document_id: "d", chunk_id: "2" },
    { ...source, id: "3", document_id: "e", chunk_id: "3" }];
  graph.nodes[0].evidence_ids = ["2"];
  graph.nodes[1].evidence_ids = ["3"];
  const document = JSON.stringify(["a", "1", "d"]);
  const value = { kb: "a", document, chunk: "1" };
  expect(filterSources(graph, value).nodes).toHaveLength(0);
  expect(revealing(graph, value, "a")).toEqual({ ...value, chunk: "" });
  expect(revealing(graph, value, "b")).toEqual({ kb: "a", document: "", chunk: "" });
  expect(revealing(graph, { ...value, chunk: "" }, "a")).toEqual({ ...value, chunk: "" });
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
    const layers = opened({ base: original, additions: new Map() }, "a", original);
    const next = grow(layers, { ...original, evidence: [], source_labels: {} })!;
    expect(combine(next).source_labels.s).toEqual(label);
    const missing = opened(next, "a", sample());
    expect(combine(missing).source_labels.s).toBeUndefined();
    expect(combine(collapse(missing, "a")).source_labels.s).toBeUndefined();
    const renamed = { file_name: "改訂資料.md", chunk_index: 1 };
    const newer = opened(layers, "a", { ...sample(), source_labels: { s: renamed } });
    expect(combine(collapse(newer, "a")).source_labels.s).toEqual(renamed);
    const revised = opened(layers, "a", { ...original, evidence: [{ ...original.evidence[0], text: "別の資料" }] });
    expect(combine(collapse(revised, "a")).source_labels.s).toBeUndefined();
  });
});

it("経路の検索だけ先頭の経路の順に並べ、質問の検索と全体の表示では使わない", () => {
  const paths = [{ nodes: ["a", "b"], edges: ["0"] }, { nodes: ["a", "b", "c"], edges: ["0", "1"] }];
  expect(layoutPath("traversal", paths)).toEqual(["a", "b"]);
  for (const mode of ["graph", "browse"] as const) expect(layoutPath(mode, paths)).toBeUndefined();
});
