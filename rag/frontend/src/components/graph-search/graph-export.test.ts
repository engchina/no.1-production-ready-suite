import { expect, it } from "vitest";

import { csvCell } from "./graph-export";

it("CSV のセルに設定する式や引用符を無効にする", () => {
  for (const input of ["=1+1", " +2", "\t@cmd", "－3", "＝4", "＠foo", "\r\n-1"]) {
    expect(csvCell(input).startsWith("\"'")).toBe(true);
  }
  expect(csvCell('A,"B"')).toBe('"A,""B"""');
});
