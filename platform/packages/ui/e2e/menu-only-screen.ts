/**
 * 画面を、権限を 1 つだけ持つ利用者で開けるかの確認（RAG・NL2SQL の `menu-only-screens.spec.ts` が使う。#7652）。
 *
 * - 403 にする API は、backend の実際の権限の一覧で決める（`backend-permissions.ts`）。ほかの製品の API
 *   （`/<製品>/api/...`。チャットは Agent）は、その製品の一覧で決める。
 * - 許す API には、読み込みが終わった画面になる合成の応答を返す。取得に失敗した画面は、その先の部品を出さず、部品が読む
 *   API の 403 を見つけられない（#7643）。応答の無い API は失敗にして、足す必要があることを知らせる。
 * - `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
import { backendPermissions, findBackendRoute, grantedPermissions, routePattern, type BackendProduct } from "./backend-permissions";
import sharedResponses from "./screen-responses.json" with { type: "json" };

/** `GET` の route template（`/api/...`。ほかの製品は `/<製品>/api/...`）→ 応答の `data`。 */
export type ScreenResponses = Record<string, unknown>;

interface ApiRoute {
  request(): { method(): string; url(): string };
  fulfill(response: { status?: number; json: unknown }): Promise<void>;
}
interface ScreenPage {
  route(url: (url: URL) => boolean, handler: (route: ApiRoute) => Promise<void>): Promise<unknown>;
  goto(url: string): Promise<unknown>;
  url(): string;
  locator(selector: string): { count(): Promise<number>; first(): { waitFor(options: { timeout: number }): Promise<void> } };
}

/** 最後の API の要求からこの時間だけ次が来なければ、画面の最初の取得が終わったとみなす。 */
const QUIET_MS = 500;

const API_PATH = /^\/(?:(rag|nl2sql|agent)\/)?api(\/.*)$/;

/**
 * `permission` だけを持つ利用者で `path` を開き、最初の取得が落ち着いた後の問題を返す（無ければ空）。
 * 403 になった API は、その API が求める権限と一緒に文に出す。
 */
export async function openWithOnePermission(
  page: ScreenPage,
  { product, permission, path, responses }: { product: BackendProduct; permission: string; path: string; responses: ScreenResponses },
): Promise<string[]> {
  const problems = new Set<string>();
  let lastRequestAt = Date.now();
  const candidates = Object.entries({ ...sharedResponses, ...responses }).map(([template, data]) => ({
    method: "GET",
    data,
    ...routePattern(template),
  }));

  await page.route(
    (url) => API_PATH.test(url.pathname),
    async (route) => {
      lastRequestAt = Date.now();
      const method = route.request().method();
      const { pathname } = new URL(route.request().url());
      const [, other, apiPath] = API_PATH.exec(pathname)!;
      const target = (other as BackendProduct | undefined) ?? product;
      const granted = grantedPermissions(target, permission);
      const rule = findBackendRoute(backendPermissions(target).routes, method, apiPath);
      if (!rule || (rule.permissions && !rule.permissions.some((code) => granted.includes(code)))) {
        const required = rule?.permissions ? `必要な権限: ${rule.permissions.join(" / ")}` : "権限の一覧に登録されていない";
        problems.add(`403 になった API: ${method} ${pathname}（${target} の backend。${required}）`);
        await route.fulfill({
          status: 403,
          json: {
            data: null,
            error_messages: ["この機能を利用する権限がありません。"],
            warning_messages: [],
            error_code: rule ? "SECURITY_ROUTE_FORBIDDEN" : "SECURITY_ROUTE_UNCLASSIFIED",
          },
        });
        return;
      }
      const ok = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
      // 画面を開いた記録（監査ログ）は、どの画面も送る。
      if (method === "POST" && apiPath === "/audit-logs/page-views") return ok({ recorded: true });
      const response = findBackendRoute(candidates, method, pathname);
      if (!response) {
        problems.add(`合成の応答が無い API（screen-responses.json に足す）: ${method} ${pathname}`);
        return route.fulfill({ status: 404, json: { data: null, error_messages: ["合成の応答がありません。"], warning_messages: [] } });
      }
      return ok(apiPath === "/auth/me" ? { ...(response.data as object), permissions: granted } : response.data);
    },
  );

  await page.goto(path);
  // `networkidle` は使わない。実行範囲を記録する nightly では描画より先に来て、その後の取得を待たない（#7720）。
  await page.locator("main h1").first().waitFor({ timeout: 15_000 }).catch(() => undefined);
  while (Date.now() - lastRequestAt < QUIET_MS) await new Promise((resolve) => setTimeout(resolve, 100));
  const opened = new URL(page.url()).pathname;
  if (opened !== path) problems.add(`別の画面へ移った: ${path} → ${opened}`);
  else if (!(await page.locator("main h1").count())) problems.add("画面の見出しが出ない");
  if (await page.locator("[data-render-error-boundary]").count()) {
    problems.add("描画に失敗した部品がある（合成の応答が画面の読む形と合っているか確かめる）");
  }
  return [...problems];
}
