import { afterEach, describe, expect, it, vi } from "vitest";

import { agentApi, latestUpdated, oldestCreated } from "./api";

// 名前で探す一覧は名前の順（数は数値の順・同じ名前は ID の順）で返し、既定の選択は先頭に頼らない（#2765）。
function respond(data: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } }))
  );
}

const rows = [
  { id: "c", name: "項目 10" },
  { id: "b", name: "項目 2" },
  { id: "z", name: "Alpha" },
  { id: "a", name: "Alpha" },
];
const expected = ["a", "z", "b", "c"];

afterEach(() => vi.unstubAllGlobals());

describe("agentApi の一覧は名前の順", () => {
  it.each([
    ["listAgents", "agents"],
    ["listAutomations", "automations"],
    ["listEvaluationSets", "sets"],
    ["listSkills", "skills"],
  ] as const)("%s", async (method, key) => {
    respond({ [key]: rows });
    const data = (await agentApi[method]()) as unknown as Record<string, { id: string }[]>;
    expect(data[key].map((row) => row.id)).toEqual(expected);
  });

  it("ツールとツール権限のツールは名前の順（同じ名前は接続の順）", async () => {
    const tools = [
      { name: "search", server_id: "rag" },
      { name: "items_10", server_id: "x" },
      { name: "items_2", server_id: "x" },
      { name: "search", server_id: "nl2sql" },
    ];
    respond({ tools });
    expect((await agentApi.listTools()).tools.map((tool) => tool.name)).toEqual(["items_2", "items_10", "search", "search"]);
    respond({ tools });
    expect((await agentApi.listToolPolicyTools()).tools.map((tool) => `${tool.name}@${tool.server_id}`)).toEqual([
      "items_2@x",
      "items_10@x",
      "search@nl2sql",
      "search@rag",
    ]);
  });
});

describe("既定の選択", () => {
  it("業務 Agent は最初に作ったもの、評価セットは最後に更新したもの", () => {
    const items = [
      { id: "named-first", created_at: "2026-02-01T00:00:00Z", updated_at: "2026-02-01T00:00:00Z" },
      { id: "oldest", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
      { id: "latest", created_at: "2026-03-01T00:00:00Z", updated_at: "2026-04-01T00:00:00Z" },
    ];
    expect(oldestCreated(items)?.id).toBe("oldest");
    expect(latestUpdated(items)?.id).toBe("latest");
    expect(oldestCreated([])).toBeUndefined();
  });
});
