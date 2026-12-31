import assert from "node:assert/strict";
import test from "node:test";

import { edgeStroke, graphStatusEdge } from "@production-ready/system-settings/sql-screens/ontology/graphPalette";
import type { OntologyGraph } from "@production-ready/system-settings/sql-screens/ontology/types";
import {
  cardinalityShortLabel,
  changeConcept,
  collapsibleNeighbors,
  conceptNeighbors,
  conceptNodeIds,
  isOntologyContainmentEdge,
  isOntologyJoinEdge,
  isOntologyMappingEdge,
  nextConceptNodes,
  ontologyGraphForViewMode,
  ontologyGraphWithDetailVisibility,
} from "@production-ready/system-settings/sql-screens/ontology/graphView";

const graph: OntologyGraph = {
  nodes: [
    { id: "customer", kind: "business_entity", business_name_ja: "顧客" },
    { id: "orders", kind: "business_entity", business_name_ja: "注文" },
    {
      id: "orders-table",
      kind: "table",
      business_name_ja: "注文表",
      metadata: { owner: "APP", object_name: "ORDERS" },
    },
    {
      id: "orders-amount",
      kind: "column",
      business_name_ja: "注文金額",
      technical_name: "APP.ORDERS.AMOUNT",
      metadata: { owner: "APP", object_name: "ORDERS", column_name: "AMOUNT" },
    },
    { id: "outside", kind: "business_entity", business_name_ja: "社外秘" },
  ],
  edges: [
    {
      id: "customer-orders",
      source_node_id: "customer",
      target_node_id: "orders",
      relationship_name_ja: "注文する",
    },
    {
      id: "orders-maps",
      kind: "maps_to",
      source_node_id: "orders",
      target_node_id: "orders-table",
      relationship_name_ja: "物理マッピング",
    },
    {
      id: "orders-column",
      source_node_id: "orders-table",
      target_node_id: "orders-amount",
      relationship_name_ja: "列",
    },
    {
      id: "outside-edge",
      source_node_id: "outside",
      target_node_id: "customer",
      relationship_name_ja: "参照",
    },
  ],
};

test("grounding view keeps highlighted nodes, highlighted edges, and one-hop context", () => {
  const focused = ontologyGraphForViewMode(graph, "grounding", ["orders"], ["customer-orders"]);

  assert.deepEqual(
    focused.nodes.map((node) => node.id).sort(),
    ["customer", "orders", "orders-table"].sort()
  );
  assert.deepEqual(
    focused.edges.map((edge) => edge.id).sort(),
    ["customer-orders", "orders-maps"].sort()
  );
});

test("detail visibility hides columns unless explicitly expanded or forced", () => {
  const collapsed = ontologyGraphWithDetailVisibility(graph, false, new Set());
  assert.equal(collapsed.nodes.some((node) => node.id === "orders-amount"), false);

  const forced = ontologyGraphWithDetailVisibility(graph, false, new Set(["orders-amount"]));
  assert.equal(forced.nodes.some((node) => node.id === "orders-amount"), true);

  const expanded = ontologyGraphWithDetailVisibility(graph, true, new Set());
  assert.equal(expanded.nodes.some((node) => node.id === "orders-amount"), true);
});

test("physical ER view excludes business-only nodes", () => {
  const physical = ontologyGraphForViewMode(graph, "physical_er", [], []);
  assert.deepEqual(
    physical.nodes.map((node) => node.id).sort(),
    ["orders-amount", "orders-table"].sort()
  );
});

test("cardinalityShortLabel は ER 図流の短縮表記を返す(unknown は空)", () => {
  assert.equal(cardinalityShortLabel("one_to_one"), "1:1");
  assert.equal(cardinalityShortLabel("one_to_many"), "1:N");
  assert.equal(cardinalityShortLabel("many_to_one"), "N:1");
  assert.equal(cardinalityShortLabel("many_to_many"), "N:N");
  assert.equal(cardinalityShortLabel("unknown"), "");
  assert.equal(cardinalityShortLabel(undefined), "");
});

test("isOntologyContainmentEdge は contains / physical_contains を包含エッジと判定する", () => {
  const base = { id: "e", source_node_id: "a", target_node_id: "b", relationship_name_ja: "含む" };
  assert.equal(isOntologyContainmentEdge({ ...base, kind: "contains" }), true);
  assert.equal(isOntologyContainmentEdge({ ...base, kind: "physical_contains" }), true);
  assert.equal(isOntologyContainmentEdge({ ...base, kind: "maps_to" }), false);
  assert.equal(isOntologyContainmentEdge({ ...base }), false);
});

test("mapping/join エッジ判定は kind と join_conditions で決まる", () => {
  assert.equal(isOntologyMappingEdge({ id: "e", source_node_id: "a", target_node_id: "b", relationship_name_ja: "対応", kind: "maps_to" }), true);
  assert.equal(isOntologyMappingEdge({ id: "e", source_node_id: "a", target_node_id: "b", relationship_name_ja: "参照", kind: "foreign_key" }), false);
  assert.equal(isOntologyJoinEdge({ id: "e", source_node_id: "a", target_node_id: "b", relationship_name_ja: "参照", kind: "foreign_key" }), true);
  assert.equal(
    isOntologyJoinEdge({
      id: "e",
      source_node_id: "a",
      target_node_id: "b",
      relationship_name_ja: "参照",
      join_conditions: [{ source_column: "X", target_column: "Y", operator: "=" }],
    }),
    true
  );
  assert.equal(isOntologyJoinEdge({ id: "e", source_node_id: "a", target_node_id: "b", relationship_name_ja: "含む", kind: "contains" }), false);
});

test("束の代表以外にある警告とブロックも線と読み上げに反映する", () => {
  const first = { ...graph.edges[0], validation_status: "passed" as const };
  const warning = { ...first, validation_status: "warning" as const };
  const blocked = { ...first, validation_status: "blocked" as const };
  assert.equal(graphStatusEdge([first, warning, blocked], first), blocked);
  assert.equal(graphStatusEdge([first, warning], first), warning);
  assert.equal(edgeStroke(graphStatusEdge([first], first)), "var(--color-graph-line)");
});

// 決定 D-7178（最初から全部・多いときだけ続き）を確かめる。
/** 表 `tables` 個に列を `columns` 個ずつ。列を先に並べ、業務概念と表の優先が渡した順に依らないことを確かめる。 */
function conceptFixture(tables: number, columns: number): OntologyGraph {
  const nodes: OntologyGraph["nodes"] = [];
  const edges: OntologyGraph["edges"] = [];
  for (let t = 0; t < tables; t++) {
    for (let c = 0; c < columns; c++) {
      nodes.push({ id: `c${t}-${c}`, kind: "column", business_name_ja: `列 ${t}-${c}` });
      edges.push({ id: `k${t}-${c}`, kind: "physical_contains", source_node_id: `t${t}`, target_node_id: `c${t}-${c}`, relationship_name_ja: "列" });
    }
    nodes.push({ id: `t${t}`, kind: "table", business_name_ja: `表 ${t}` });
    if (t) edges.push({ id: `f${t}`, kind: "foreign_key", source_node_id: `t${t}`, target_node_id: "t0", relationship_name_ja: "参照" });
  }
  return { nodes, edges };
}
const LIMITS = { initial: 300, expand: 100, max: 1000 };
const none = { shown: new Set<string>(), hidden: new Set<string>() };

test("概念図の全体は 300 件までは最初から全部を出す（#7178）", () => {
  const { nodes } = conceptFixture(10, 29);
  assert.equal(conceptNodeIds(nodes, LIMITS, none).size, 300);
});

test("300 件を超えると業務概念と表を先に出し、100 件ずつで最後の 1 件まで届く（#7178）", () => {
  const { nodes } = conceptFixture(20, 30);
  let changes = none;
  let visible = conceptNodeIds(nodes, LIMITS, changes);
  assert.equal(visible.size, 300);
  assert.ok(nodes.filter((node) => node.kind === "table").every((node) => visible.has(node.id)));
  const sizes = [];
  while (visible.size < nodes.length) {
    const before = visible;
    changes = { ...changes, shown: new Set([...changes.shown, ...nextConceptNodes(nodes, LIMITS, visible, changes.hidden)]) };
    visible = conceptNodeIds(nodes, LIMITS, changes);
    assert.ok([...before].every((id) => visible.has(id)));
    sizes.push(visible.size);
  }
  assert.deepEqual(sizes, [400, 500, 600, 620]);
  // 業務概念と表だけで 300 件を超えるときも、続きがある。
  const tables = conceptFixture(320, 1).nodes;
  const first = conceptNodeIds(tables, LIMITS, none);
  const next = nextConceptNodes(tables, LIMITS, first, new Set());
  assert.equal(first.size, 300);
  assert.equal(next.length, 100);
  assert.equal(next.filter((id) => id.startsWith("t")).length, 20);
});

test("図の上限で足すのを止め、折りたたむと続きを足せる。選んだノードは上限を超えていても出す（#7178）", () => {
  const limits = { initial: 8, expand: 5, max: 10 };
  const graph = conceptFixture(2, 10);
  const neighbors = conceptNeighbors(graph);
  const first = conceptNodeIds(graph.nodes, limits, none);
  const shown = new Set(nextConceptNodes(graph.nodes, limits, first, new Set()));
  assert.equal(shown.size, 2);
  const full = conceptNodeIds(graph.nodes, limits, { shown, hidden: new Set() });
  assert.equal(full.size, 10);
  assert.deepEqual(nextConceptNodes(graph.nodes, limits, full, new Set()), []);
  const pinned = conceptNodeIds(graph.nodes, limits, { shown, hidden: new Set() }, new Set(["c1-9"]));
  assert.ok(pinned.has("c1-9"));
  assert.equal(pinned.size, 10);
  // 検索の一致が上限より多くても、選んだノードと表は残る。
  const found = conceptNodeIds(graph.nodes, limits, none, new Set(["c1-9"]), new Set(graph.nodes.filter((node) => node.kind === "column").map((node) => node.id)));
  assert.equal(found.size, 10);
  assert.ok(["c1-9", "t0", "t1"].every((id) => found.has(id)));
  // 折りたたむと列だけが外れ（ほかの表は残る）、空いた分に、まだ出していない列が先に入る。
  const hidden = new Set(collapsibleNeighbors("t0", neighbors, full).filter((id) => id.startsWith("c")));
  const folded = conceptNodeIds(graph.nodes, limits, { shown: new Set([...shown].filter((id) => !hidden.has(id))), hidden });
  assert.deepEqual([...folded].sort(), ["t0", "t1"]);
  assert.deepEqual(nextConceptNodes(graph.nodes, limits, folded, hidden), ["c0-8", "c0-9", "c1-0", "c1-1", "c1-2"]);
});

test("折りたたむ隣は、ほかの表につながる表を残す（#7178）", () => {
  const graph = conceptFixture(3, 1);
  const neighbors = conceptNeighbors(graph);
  const all = new Set(graph.nodes.map((node) => node.id));
  // t1 は列 c1-0 が図にあるので残り、c1-0 が無ければ t0 にだけつながるので外れる。
  assert.deepEqual(collapsibleNeighbors("t0", neighbors, all), ["c0-0"]);
  assert.deepEqual(collapsibleNeighbors("t0", neighbors, new Set(["t0", "t1", "c0-0"])).sort(), ["c0-0", "t1"]);
});

test("選択・検索だけで出ているノードを残す・展開すると、選択や検索を外しても残る（#7178）", () => {
  const limits = { initial: 2, expand: 5, max: 10 };
  const { nodes } = conceptFixture(2, 10);
  const kept = ["c0-9", "c1-9"];
  const found = new Set([...kept, "c1-8"]);
  const visible = conceptNodeIds(nodes, limits, none, new Set(), found);
  const changes = changeConcept(none, kept, [...visible].filter((id) => !kept.includes(id)));
  assert.deepEqual([...conceptNodeIds(nodes, limits, changes)].sort(), kept);
  // 外したノードも、次の検索で一致すれば出る。
  assert.ok(conceptNodeIds(nodes, limits, changes, new Set(), new Set(["c0-1"])).has("c0-1"));
  // 図が上限のときに、選択だけで出ているノードを展開しても、そのノードは残る（隣は足せない）。
  const full = changeConcept(none, nextConceptNodes(nodes, { ...limits, expand: 8 }, conceptNodeIds(nodes, limits, none), new Set()));
  assert.equal(conceptNodeIds(nodes, limits, full).size, 10);
  const after = conceptNodeIds(nodes, limits, changeConcept(full, ["c1-9"]));
  assert.equal(after.size, 10);
  assert.ok(after.has("c1-9"));
});
