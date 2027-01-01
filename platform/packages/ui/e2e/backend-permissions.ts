/**
 * backend の実際の API の権限の一覧（3 製品の e2e の合成の API が、backend と同じ API を 403 にする。#1113・#7652）。
 *
 * 一覧は `platform/scripts/route_permissions.py` が `<製品>/backend/app/security/permissions.py` から読む。
 * `python3`（3.12 以上）が要る。
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export type BackendProduct = "rag" | "nl2sql" | "agent";

export interface BackendRoute {
  method: string;
  /** `/api` を除いた route template（`/runs/{run_id}`）。 */
  path: string;
  pattern: RegExp;
  /** 固定の segment の数（固定の path を `{...}` を含む path より先に選ぶ）。 */
  staticSegments: number;
  /** 許可する権限（いずれか）。null は公開か、ログインだけで使える API。 */
  permissions: string[] | null;
}

interface BackendPermissions {
  routes: BackendRoute[];
  /** 権限 → それを付けた利用者が実際に持つ権限（暗黙に含む権限を足したもの）。 */
  granted: Record<string, string[]>;
}

/** route template を、固定の segment の数と正規表現にする。 */
export function routePattern(template: string): Pick<BackendRoute, "pattern" | "staticSegments"> {
  const segments = template.split("/").filter(Boolean);
  const source = segments
    .map((segment) => (/^\{.+\}$/.test(segment) ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return {
    pattern: new RegExp(`^/${source}$`),
    staticSegments: segments.filter((segment) => !segment.startsWith("{")).length,
  };
}

/** method と path（`/api` を除く）に当たる route。固定の segment の多い route を選ぶ。 */
export function findBackendRoute<T extends Pick<BackendRoute, "method" | "pattern" | "staticSegments">>(
  routes: readonly T[],
  method: string,
  path: string,
): T | undefined {
  return routes
    .filter((route) => route.method === method && route.pattern.test(path))
    .sort((left, right) => right.staticSegments - left.staticSegments)[0];
}

const SCRIPT = fileURLToPath(new URL("../../../scripts/route_permissions.py", import.meta.url));
const loaded = new Map<BackendProduct, BackendPermissions>();

export function backendPermissions(product: BackendProduct): BackendPermissions {
  const cached = loaded.get(product);
  if (cached) return cached;
  const output = execFileSync("python3", ["-I", "-B", SCRIPT, product], { encoding: "utf-8", maxBuffer: 16 * 1024 * 1024 });
  const data = JSON.parse(output) as {
    routes: Pick<BackendRoute, "method" | "path" | "permissions">[];
    granted: Record<string, string[]>;
  };
  const permissions = { ...data, routes: data.routes.map((route) => ({ ...route, ...routePattern(route.path) })) };
  loaded.set(product, permissions);
  return permissions;
}

/** 権限を 1 つだけ付けた利用者が持つ権限。一覧に無い権限は誤りなので失敗にする。 */
export function grantedPermissions(product: BackendProduct, permission: string): string[] {
  const granted = backendPermissions(product).granted[permission];
  if (!granted) throw new Error(`${product} の backend の権限の一覧に ${permission} がありません。`);
  return granted;
}
