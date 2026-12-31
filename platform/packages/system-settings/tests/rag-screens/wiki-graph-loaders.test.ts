import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadNeighbors } from "../../src/rag-screens/wiki-search/wiki-graph-loaders";
import { wikiApi } from "../../src/rag-screens/wiki-search/wiki-api";

afterEach(() => vi.restoreAllMocks());

// 図の上限の件数で黙って切らない（#7177）。
describe("loadNeighbors", () => {
  it("1 つの文書の参照の相手が 1 回分を超えても、最後まで読み、数を正しく返す", async () => {
    const others = Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, document_id: `d${i}`, name: `合成資料 ${i}`, reference_count: 1 }));
    vi.spyOn(wikiApi, "tree").mockResolvedValue({ items: [], offset: 0, total: 0 });
    const read = vi.spyOn(wikiApi, "documentGraph").mockImplementation(async (_scope, offset, limit) => {
      const documents = others.slice(offset, offset + limit);
      return {
        documents, total: others.length, offset, has_more: offset + limit < others.length,
        links: documents.map((doc) => ({ source_id: "hub", target_id: doc.id, relation: "reference" as const, count: 1 })),
      };
    });
    const hub = { id: "hub", kind: "document" as const, label: "合成資料", document_id: "hub", document_name: "合成資料" };
    const loaded = await loadNeighbors(new QueryClient(), { kind: "kb", id: "kb-1" }, { initial_nodes: 2, expand_nodes: 2, max_nodes: 2 }, hub, undefined);
    expect(loaded.neighbors.map((item) => item.node.id)).toEqual(["d0", "d1", "d2", "d3", "d4"]);
    expect(loaded.total).toBe(5);
    expect(read.mock.calls.map((call) => call[1])).toEqual([0, 2, 4]);
  });
});
