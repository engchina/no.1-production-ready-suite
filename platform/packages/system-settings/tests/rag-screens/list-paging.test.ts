import { describe, expect, it } from "vitest";

import { listSortParams } from "../../src/rag-screens/lib/list-paging";

describe("listSortParams", () => {
  it("既定の並びのときは API へ送らない", () => {
    const defaultSort = { key: "name", direction: "asc" } as const;
    expect(listSortParams({ ...defaultSort }, defaultSort)).toEqual({});
    expect(listSortParams({ key: "name", direction: "desc" }, defaultSort)).toEqual({ sort: "name", order: "desc" });
  });
});
