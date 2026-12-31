import assert from "node:assert/strict";
import test from "node:test";
import { conceptGraph, conceptGraphHas, conceptKinds } from "@production-ready/system-settings/sql-screens/ontology/conceptModel";
import { matchQuestionToNodes } from "../src/features/nl2sql/ontology/groundingMatcher.ts";
import { layoutOntologyGraphSemanticMatrix } from "@production-ready/system-settings/sql-screens/ontology/graphLayout";
import type { OntologyGraph } from "@production-ready/system-settings/sql-screens/ontology/types";

const graph: OntologyGraph = {
  nodes: [
    { id: "emp", kind: "business_entity", business_name_ja: "従業員", technical_name: "HR.EMPLOYEES", aliases: ["社員"], metadata: {} },
    { id: "dept", kind: "business_entity", business_name_ja: "部門", technical_name: "HR.DEPARTMENTS", aliases: ["部署"], metadata: {} },
    { id: "emp_name", kind: "property", business_name_ja: "氏名", technical_name: "HR.EMPLOYEES.NAME", aliases: ["名前"], metadata: {} },
  ],
  edges: [
    { id: "has_name", kind: "contains", source_node_id: "emp", target_node_id: "emp_name", relationship_name_ja: "属性" },
    { id: "emp_dept", kind: "joins", source_node_id: "emp", target_node_id: "dept", relationship_name_ja: "結合" },
  ],
};

test("concept, attribute and join filters follow the auto semantic layer", () => {
  assert.deepEqual([...conceptKinds], ["business_entity", "property", "joins"]);
  assert.deepEqual(conceptGraph(graph, "business_entity").nodes.map(node => node.id), ["emp", "dept"]);
  assert.deepEqual(conceptGraph(graph, "business_entity").edges.map(edge => edge.id), ["emp_dept"]);
  assert.deepEqual(conceptGraph(graph, "property").nodes.map(node => node.id), ["emp_name"]);
  const joins = conceptGraph(graph, "joins");
  assert.deepEqual(joins.edges.map(edge => edge.id), ["emp_dept"]);
  assert.deepEqual(joins.nodes.map(node => node.id), ["emp", "dept"]);
  assert.equal(conceptGraph(graph, ""), graph);
  assert.ok(conceptGraphHas(graph, "joins"));
  assert.ok(!conceptGraphHas({ ...graph, edges: [] }, "joins"));
});

test("every node concept can be grounded by API name and alias", () => {
  for (const node of graph.nodes) {
    for (const question of [node.technical_name!, node.aliases![0]]) {
      assert.ok(matchQuestionToNodes(graph, question).candidates.some(c => c.node.id === node.id), question);
    }
  }
});

test("attributes stay near their concept in a stable non-overlapping layout", () => {
  const layout = layoutOntologyGraphSemanticMatrix(graph);
  const reversed = layoutOntologyGraphSemanticMatrix({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() });
  assert.equal(layout.clusterByNodeId.get("emp_name"), layout.clusterByNodeId.get("emp"));
  assert.equal(new Set([...layout.positions.values()].map(p => `${p.x}:${p.y}`)).size, graph.nodes.length);
  for (const node of graph.nodes) assert.deepEqual(layout.positions.get(node.id), reversed.positions.get(node.id));
});
