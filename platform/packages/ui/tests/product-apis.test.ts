import { afterEach, expect, it, vi } from "vitest";

import { productApis } from "../vite/product-apis.mjs";

afterEach(() => vi.unstubAllEnvs());

function terminated(plugin: ReturnType<typeof productApis>) {
  const paths: string[] = [];
  plugin.configureServer({ middlewares: { use: (path) => paths.push(path) } });
  return paths;
}

it("接続先を明示した製品だけ backend の /api へ渡し、ほかは 404 で終端する", () => {
  vi.stubEnv("AGENT_BACKEND_URL", "http://127.0.0.1:18020");
  vi.stubEnv("NL2SQL_BACKEND_URL", "");
  const plugin = productApis("rag");
  const { proxy } = plugin.config().server;
  expect(Object.keys(proxy)).toEqual(["/agent/api"]);
  expect(proxy["/agent/api"].rewrite("/agent/api/runs?x=1")).toBe("/api/runs?x=1");
  expect(terminated(plugin)).toEqual(["/nl2sql/api"]);
});

it("e2e（hermetic）では、接続先があっても実環境へつながない", () => {
  vi.stubEnv("AGENT_BACKEND_URL", "http://127.0.0.1:18020");
  vi.stubEnv("PLAYWRIGHT_HERMETIC_API", "1");
  const plugin = productApis("rag");
  expect(plugin.config().server.proxy).toEqual({});
  expect(terminated(plugin)).toEqual(["/agent/api", "/nl2sql/api"]);
});
