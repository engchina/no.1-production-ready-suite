import { expect, it } from "vitest";

import type { Result } from "./graph";
import { csvCell, exportData } from "./graph-export";

it("CSV のセルに設定する式や引用符を無効にする", () => {
  for (const input of ["=1+1", " +2", "\t@cmd", "－3", "＝4", "＠foo", "\r\n-1"]) {
    expect(csvCell(input).startsWith("\"'")).toBe(true);
  }
  expect(csvCell('A,"B"')).toBe('"A,""B"""');
});


it("同一対象の関係を両側の KB・版とともに出力する", async () => {
  const edge = { id: "i", source: "a", target: "b", kb_id: "A", kb_name: "A", build_id: "v1",
    type_id: null, type_name: null, evidence_ids: ["ea", "eb"], same_identity: true,
    peer_kb_id: "B", peer_build_id: "v2" };
  const data: Result = { nodes: [], edges: [edge], evidence: [], paths: [], partial: false, truncated: false, strategy: "browse" };
  expect(JSON.parse(await exportData(data, "json").text()).edges).toEqual([{ ...edge, directed: false, manual: false }]);
  const csv = await exportData(data, "csv").text();
  expect(csv).toContain('"same_identity","peer_kb_id","peer_build_id"');
  expect(csv).toContain('"true","B","v2"');
});

it("CSV と JSON は無向、手動の印と方向の省略時の扱いをそろえる", async () => {
  const base = { id: "e1", kb_id: "A", kb_name: "A", build_id: "v1", source: "a", target: "b",
    type_id: null, type_name: "関連", evidence_ids: [] };
  const data: Result = { nodes: [], edges: [base, { ...base, id: "e2", manual: true, directed: false }], evidence: [],
    paths: [], partial: false, truncated: false, strategy: "browse" };
  expect(JSON.parse(await exportData(data, "json").text()).edges).toMatchObject([
    { id: "e1", directed: true, manual: false }, { id: "e2", directed: false, manual: true },
  ]);
  const [header, first, second] = (await exportData(data, "csv").text()).split("\r\n");
  expect(header).toMatch(/"directed","manual"$/);
  expect(first).toMatch(/"true","false"$/);
  expect(second).toMatch(/"false","true"$/);
});
