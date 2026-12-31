import { describe, expect, it } from "vitest";
import {
  addToWikiGraph,
  capWikiGraph,
  collapseWikiNode,
  drawnWikiGraph,
  edgeKey,
  emptyWikiGraph,
  keepWikiNodes,
  nodesToConnect,
  moreId,
  recordNeighbors,
  remainingNeighbors,
  removeWikiNodes,
  replaceWikiGraph,
  rootCounts,
  showNeighbors,
  takeRoots,
  wikiGraphRows,
  type WikiGraphNode,
  type WikiNeighbor,
} from "../../src/rag-screens/wiki-search/wiki-graph-model";

const node = (id: string, kind: WikiGraphNode["kind"] = "unit"): WikiGraphNode => ({ id, kind, label: id, document_id: "doc", document_name: "合成資料.md" });
const neighbor = (owner: string, id: string): WikiNeighbor => ({ node: node(id), edge: { id: edgeKey(owner, "reference", id), source: owner, target: id, kind: "reference" } });

describe("wiki graph model", () => {
  it("shows neighbors in batches and keeps the rest behind a more node", () => {
    let state = replaceWikiGraph(emptyWikiGraph(), [node("root")], []);
    state = recordNeighbors(state, "root", Array.from({ length: 30 }, (_, i) => neighbor("root", "n" + i)), true);
    state = showNeighbors(state, "root", 25);
    expect(state.nodes.size).toBe(26);
    expect(remainingNeighbors(state, "root")).toBe(5);
    const drawn = drawnWikiGraph(state);
    expect(drawn.nodes.find((item) => item.id === moreId("root"))?.remaining).toBe(5);
    state = showNeighbors(state, "root", 25);
    expect(remainingNeighbors(state, "root")).toBe(0);
    expect(drawnWikiGraph(state).nodes.some((item) => item.kind === "more")).toBe(false);
  });

  it("1 回分を種類から順に取り、足りない種類の分はほかの種類で埋める", () => {
    let state = replaceWikiGraph(emptyWikiGraph(), [node("root")], []);
    const neighbors = Array.from({ length: 5 }, (_, i) => neighbor("root", "n" + i));
    const extra = neighbor("root", "other");
    extra.edge.kind = "exception";
    state = recordNeighbors(state, "root", [...neighbors, extra], true);
    state = showNeighbors(state, "root", 4);
    expect([...state.nodes.keys()]).toEqual(["root", "n0", "other", "n1", "n2"]);
    state = showNeighbors(state, "root", 4);
    expect(remainingNeighbors(state, "root")).toBe(0);
  });

  it("adds edges to neighbors already on the canvas without counting them", () => {
    let state = replaceWikiGraph(emptyWikiGraph(), [node("root"), node("n0")], []);
    state = recordNeighbors(state, "root", [neighbor("root", "n0"), neighbor("root", "n1")], true);
    state = showNeighbors(state, "root", 1);
    expect([...state.nodes.keys()].sort()).toEqual(["n0", "n1", "root"]);
    expect(drawnWikiGraph(state).edges).toHaveLength(2);
  });

  it("collapses what an expansion added, keeps search matches, and removes or keeps selected nodes", () => {
    let state = replaceWikiGraph(emptyWikiGraph(), [node("root")], []);
    state = recordNeighbors(state, "root", [neighbor("root", "a"), neighbor("root", "b")], true);
    state = showNeighbors(state, "root", 25);
    state = recordNeighbors(state, "a", [neighbor("a", "c")], true);
    state = showNeighbors(state, "a", 25);
    state = addToWikiGraph(state, [], [], { matched: ["b"] });
    const collapsed = collapseWikiNode(state, "root");
    expect([...collapsed.nodes.keys()].sort()).toEqual(["b", "root"]);
    expect([...removeWikiNodes(state, ["c"]).nodes.keys()]).not.toContain("c");
    expect([...keepWikiNodes(state, ["a", "b"]).nodes.keys()].sort()).toEqual(["a", "b"]);
  });

  it("replacing the graph bumps the generation and clears expansions", () => {
    let state = replaceWikiGraph(emptyWikiGraph(), [node("root")], []);
    state = recordNeighbors(state, "root", [neighbor("root", "a")], false, undefined, 40);
    expect(remainingNeighbors(state, "root")).toBe(40);
    const next = replaceWikiGraph(state, [node("x")], [], ["x"]);
    expect(next.generation).toBe(state.generation + 1);
    expect(next.expansions.size).toBe(0);
    expect(next.matched.has("x")).toBe(true);
  });

  it("lists the nodes on the canvas by name with the number of drawn relations", () => {
    let state = replaceWikiGraph(emptyWikiGraph(), [node("b"), node("a"), node("doc", "document")], [
      { id: edgeKey("doc", "contains", "a"), source: "doc", target: "a", kind: "contains" },
      { id: edgeKey("a", "reference", "b"), source: "a", target: "b", kind: "reference" },
      // 相手が図に無い線は数えない。
      { id: edgeKey("a", "reference", "gone"), source: "a", target: "gone", kind: "reference" },
    ]);
    expect(wikiGraphRows(state).map((row) => [row.node.id, row.relations])).toEqual([["a", 2], ["b", 1], ["doc", 1]]);
    // 外したノードは一覧からも消え、相手の関係の数も減る（図と同じ集合）。
    state = removeWikiNodes(state, ["b"]);
    expect(wikiGraphRows(state).map((row) => [row.node.id, row.relations])).toEqual([["a", 1], ["doc", 1]]);
    // 「さらに展開」の点は一覧に出さない。
    state = recordNeighbors(state, "a", [neighbor("a", "n1")], true);
    expect(drawnWikiGraph(state).nodes.some((item) => item.kind === "more")).toBe(true);
    expect(wikiGraphRows(state).some((row) => row.node.kind === "more")).toBe(false);
  });

  it("asks for connections once per newly added unit or document, new ones first, within the API limit", () => {
    const none = { units: [], documents: [] };
    let state = replaceWikiGraph(emptyWikiGraph(), [node("d1", "document"), node("u1")], []);
    // 種類ごとに 1 件だけなら照会しない。
    expect(nodesToConnect(state, 200)).toEqual(none);
    // これから足すもの（図内検索の当たり・「さらに表示」の文書）と、図にあるものを合わせて照会する。
    expect(nodesToConnect(state, 200, [node("u2"), node("u3"), node("d2", "document")])).toEqual({ units: ["u2", "u3", "u1"], documents: ["d2", "d1"] });
    state = addToWikiGraph(state, [node("u2"), node("u3")], [], { linked: ["u1", "u2", "u3", "d1"] });
    // 照会済みのものだけなら照会しない。
    expect(nodesToConnect(state, 200)).toEqual(none);
    // 展開で足したものを先頭に、上限まで。章節は含めない。
    state = addToWikiGraph(state, [node("u4"), node("sec", "section")], []);
    expect(nodesToConnect(state, 200)).toEqual({ units: ["u4", "u1", "u2", "u3"], documents: [] });
    expect(nodesToConnect(state, 2).units).toEqual(["u4", "u1"]);
    expect(nodesToConnect(addToWikiGraph(state, [node("d2", "document")], []), 200).documents).toEqual(["d2", "d1"]);
    // 外した原文は照会の記録からも消える（足し直したらもう一度照会する）。図を置き換えると記録は空になる。
    state = removeWikiNodes(addToWikiGraph(state, [], [], { linked: ["u4"] }), ["u4"]);
    expect(state.linked.has("u4")).toBe(false);
    expect(replaceWikiGraph(state, [node("x")], []).linked.size).toBe(0);
  });

  it("候補を順に 1 回分ずつ出し、図に既にある候補は数えずに済ませ、残りを正しく数える", () => {
    // 文書 7 件のうち 5 件まで読んだ。d6 は展開で先に図へ入っている。
    const docs = Array.from({ length: 7 }, (_, i) => node("d" + i, "document"));
    const base = addToWikiGraph(emptyWikiGraph(), [docs[1], docs[6]], []);
    const taken = takeRoots(base, { seen: new Set(), waiting: docs.slice(0, 5), total: 7 }, 2);
    expect(taken.nodes.map((item) => item.id)).toEqual(["d0", "d2"]);
    let state = { ...addToWikiGraph(base, taken.nodes, []), roots: taken.roots };
    // 残りは d3・d4・d5（d6 はもう図にある）。
    expect(rootCounts(state)).toEqual({ shown: 4, remaining: 3 });
    // 外した候補は「さらに表示」で戻さず、続きへ進む。
    state = removeWikiNodes(state, ["d0"]);
    expect(rootCounts(state)).toEqual({ shown: 3, remaining: 3 });
    const next = takeRoots(state, state.roots, 2);
    expect(next.nodes.map((item) => item.id)).toEqual(["d3", "d4"]);
    expect(next.roots.waiting).toHaveLength(0);
  });

  it("図の上限を超えた分は、後から足したノードから外し、折りたたむと空きができる", () => {
    const hit = node("hit");
    let state = addToWikiGraph(emptyWikiGraph(), [hit, { ...node("n0"), owner: "hit" }, { ...node("n1"), owner: "hit" }, node("late")], [], { matched: ["hit"] });
    state = capWikiGraph(state, 3);
    expect([...state.nodes.keys()]).toEqual(["hit", "n0", "n1"]);
    // 検索の図の隣は、連れてきた原文から折りたためる。
    expect([...collapseWikiNode(state, "hit").nodes.keys()]).toEqual(["hit"]);
  });
});
