import { describe, expect, it } from "vitest";
import { sourceHeadings } from "./GraphSource";
import { selectedQuote } from "./AssessmentFields";
import { publishedAssessment, collapse, combine, expand, layoutPath, publishedDescription, type Result } from "./graph";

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

describe("根拠のある説明", () => {
  function sample(): Result {
    const graph = result("a", "b");
    graph.nodes[0].evidence_ids = ["s"];
    graph.edges = [{ ...graph.nodes[0], id: "e", source: "a", target: "b" }];
    graph.evidence = [{ id: "s", kb_id: "a", build_id: "1", text: "𠮷の原文", document_id: "d", chunk_set_id: "v", chunk_id: "c", element_ids: [] }];
    graph.fingerprints = { a: "node", e: "edge" };
    const range = { source_id: "s", start: 2, end: 4 };
    graph.description_ranges = { a: range, e: range };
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

  it("Unicode の位置から同じ版の項目と関係を読み、別の項目や版には転用しない", () => {
    const data = sample();
    expect(publishedDescription(data, data.nodes[0])).toMatchObject({ before: "𠮷の", text: "原文", after: "" });
    expect(publishedDescription(data, data.edges[0])?.text).toBe("原文");
    expect(publishedDescription(data, { ...data.nodes[0], evidence_ids: [] })).toBeUndefined();
    expect(publishedDescription(data, { ...data.nodes[0], kb_id: "other" })).toBeUndefined();
    expect(publishedDescription(data, { ...data.nodes[0], build_id: "other" })).toBeUndefined();
    expect(publishedDescription({ ...data, partial: true }, data.nodes[0])).toBeUndefined();
    data.description_ranges!.a.end = 5;
    expect(publishedDescription(data, data.nodes[0])).toBeUndefined();
  });

  it("照合値が同じでも、撤回した説明を折りたたみで戻さない", () => {
    const original = sample();
    const revision = sample();
    revision.description_ranges = { a: { source_id: "s", start: 0, end: 1 } };
    const layers = expand({ base: original, additions: new Map() }, "a", revision);
    for (const data of [combine(layers), combine(collapse(layers, "a"))]) {
      expect(publishedDescription(data, data.nodes[0])?.text).toBe("𠮷");
      expect(publishedDescription(data, data.edges[0])).toBeUndefined();
    }
    expect(publishedDescription(original, original.edges[0])?.text).toBe("原文");
  });

  it("別の枝が同じ ID の別の原文を返しても古い位置を転用しない", () => {
    const branch = result("b");
    branch.evidence = [{ ...sample().evidence[0], text: "別の資料" }];
    const data = combine({ base: sample(), additions: new Map([["b", branch]]) });
    expect(data.description_ranges).toEqual({});
    const layers = expand({ base: sample(), additions: new Map() }, "b", branch);
    expect(combine(collapse(layers, "b")).description_ranges).toEqual({});
  });
});

it("条件の位置を絵文字と改行を含む原文のコードポイントで数える", () => {
  const source = { source_id: "evidence", text: "📕\r\n甲のとき" };
  expect(selectedQuote(source, 3, 7)).toEqual({ source_id: "evidence", start: 3, value: "甲のとき" });
  expect(selectedQuote(source, 0, 1)).toBeNull();
  expect(selectedQuote(source, 0, 3)?.value).toBe("📕\r\n");
});

it("確認の取り消しや条件の変更を折りたたんだ後に復元しない", () => {
  const layer = result("a", "b");
  const edge = { ...layer.nodes[0], id: "rel", source: "a", target: "b", evidence_ids: ["ref"] };
  layer.edges = [edge];
  layer.evidence = [{ id: "ref", kb_id: "a", build_id: "1", document_id: "d", chunk_id: "c", chunk_set_id: "cs", element_ids: [], text: "📕条件" }];
  layer.fingerprints = { rel: "fp" };
  layer.assessments = { rel: { status: "verified", condition: { source_id: "ref", start: 1, end: 3 } } };
  expect(publishedAssessment(layer, edge)?.condition?.text).toBe("条件");
  expect(publishedAssessment({ ...layer, partial: true }, edge)).toBeUndefined();
  expect(publishedAssessment({ ...layer, evidence: [] }, edge)).toBeUndefined();
  expect(publishedAssessment(layer, { ...edge, same_identity: true })).toBeUndefined();
  const base = { base: layer, additions: new Map() };
  const next = expand(base, "a", { ...layer, assessments: {} });
  expect(publishedAssessment(combine(next), edge)).toBeUndefined();
  expect(publishedAssessment(combine(collapse(next, "a")), edge)).toBeUndefined();
  const changed = expand(base, "a", { ...layer, evidence: [{ ...layer.evidence[0], text: "別の文" }], assessments: {} });
  expect(publishedAssessment(combine(collapse(changed, "a")), edge)).toBeUndefined();
});

it.each(["a", "b"])("端点 %s だけの訂正でも古い関係の確認と条件を全ての枝から外す", (id) => {
  const layer = result("a", "b", "c", "d");
  const edge = { ...layer.nodes[0], id: "ab", source: "a", target: "b", evidence_ids: ["ref"] };
  layer.edges = [edge, { ...edge, id: "cd", source: "c", target: "d" }];
  layer.evidence = [{ id: "ref", kb_id: "a", build_id: "1", document_id: "d", chunk_id: "c", chunk_set_id: "cs", element_ids: [], text: "条件" }];
  layer.fingerprints = { a: "a1", b: "b1", c: "c1", d: "d1", ab: "ab1", cd: "cd1" };
  const review = { status: "verified" as const, condition: { source_id: "ref", start: 0, end: 2 } };
  layer.assessments = { ab: review, cd: review };
  const layers = { base: layer, additions: new Map([["c", layer]]) };
  const branch = result(id);
  branch.fingerprints = { [id]: id + "1" };
  expect(combine(expand(layers, id, branch)).assessments?.ab).toEqual(review);
  branch.nodes[0].label = "訂正後";
  branch.fingerprints = { [id]: id + "2" };
  expect(combine({ base: layer, additions: new Map([[id, branch]]) }).assessments).toEqual({ cd: review });
  const next = expand(layers, id, branch, id === "a" ? "in" : "out");
  const folded = collapse(next, id);
  for (const state of [next, folded, collapse(folded, "c")]) {
    const merged = combine(state);
    expect(publishedAssessment(merged, edge)).toBeUndefined();
    expect(merged.assessments).toEqual({ cd: review });
  }
});

describe("たどった経路の配置", () => {
  const edges = [["a", "b"], ["c", "b"], ["b", "d"]].map(([source, target], index) =>
    ({ ...result(source).nodes[0], id: String(index), source, target }));
  const short = { nodes: ["a", "b"], edges: ["0"] };
  const first = { nodes: ["a", "b", "c"], edges: ["0", "1"] };
  const second = { nodes: ["a", "b", "d"], edges: ["0", "2"] };
  const paths = [short, first, second];
  it("Select AI は逆向きの線を含む最長の経路を返却順で選ぶ", () => {
    expect(layoutPath("select_ai", paths, edges)).toEqual(first.nodes);
    expect(layoutPath("select_ai", paths, edges.slice(0, 1))).toEqual(short.nodes);
    expect(layoutPath("select_ai", paths, [])).toBeUndefined();
    expect(layoutPath("select_ai", [{ ...first, edges: second.edges }, short], edges)).toEqual(short.nodes);
    expect(layoutPath("select_ai", [{ ...first, nodes: ["a", "b", "a"] }], edges)).toBeUndefined();
  });
  it("通常の経路探索では先頭を維持し、関連度検索と切り替え後の結果は使わない", () => {
    expect(layoutPath("traversal", paths, edges)).toEqual(short.nodes);
    for (const mode of ["keyword", "hybrid", "browse"] as const) {
      expect(layoutPath(mode, paths, edges)).toBeUndefined();
    }
  });
});
