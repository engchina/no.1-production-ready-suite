import { expect, it } from "vitest";

import type { Result } from "./graph";
import { csvCell, exportData } from "./graph-export";

it("CSV のセルに設定する式や引用符を無効にする", () => {
  for (const input of ["=1+1", " +2", "\t@cmd", "－3", "＝4", "＠foo", "\r\n-1"]) {
    expect(csvCell(input).startsWith("\"'")).toBe(true);
  }
  expect(csvCell('A,"B"')).toBe('"A,""B"""');
});

it("CSV と JSON は無向と方向の省略時の扱いをそろえる", async () => {
  const base = { id: "e1", kb_id: "A", kb_name: "A", build_id: "v1", source: "a", target: "b",
    type_id: null, type_name: "関連", evidence_ids: [] };
  const data: Result = { nodes: [], edges: [base, { ...base, id: "e2", directed: false }], evidence: [],
    paths: [], partial: false, truncated: false, strategy: "browse" };
  expect(JSON.parse(await exportData(data, "json").text()).edges).toMatchObject([
    { id: "e1", directed: true }, { id: "e2", directed: false },
  ]);
  const [header, first, second] = (await exportData(data, "csv").text()).split("\r\n");
  expect(header).toMatch(/"text","directed"$/);
  expect(first).toMatch(/"","true"$/);
  expect(second).toMatch(/"","false"$/);
});
