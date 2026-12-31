// @vitest-environment happy-dom
import { setDisplayTimeZone } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AuditLogPage, usePageViewRecorder, type AuditLogItem } from "../src";
import { auditLogDate } from "../src/audit-log/AuditLogPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEM: AuditLogItem = {
  log_id: "log-1",
  occurred_at: "2026-12-01T15:00:00Z",
  category: "access",
  action: "login",
  product: "rag",
  screen: "",
  operation: "ログイン",
  target_id: "",
  target_name: "",
  result: "failure",
  http_status: 401,
  login_user_id: "employee01",
  user_name: "利用者 A",
  api_key_name: "",
  client_ip: "192.0.2.10",
  request_id: "req-1",
  detail: {},
  has_restricted: false,
};

const SQL_ITEM: AuditLogItem = {
  ...ITEM,
  log_id: "log 2",
  category: "operation",
  action: "admin_sql",
  product: "nl2sql",
  screen: "管理 SQL を実行",
  operation: "管理 SQL を実行",
  target_name: "SYNTHETIC_TABLE",
  detail: { statement_types: ["UPDATE", "UPDATE"], statement_count: 2, success_count: 1, affected_rows: 1200, duration_ms: 340, outcome: "partial" },
  has_restricted: true,
};


let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setDisplayTimeZone("UTC");
});

async function flush() {
  for (let i = 0; i < 10; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

async function render(node: ReactNode, url = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[url]}>
        <QueryClientProvider client={client}>{node}</QueryClientProvider>
      </MemoryRouter>
    )
  );
  await flush();
}

function params(path: string) {
  return Object.fromEntries(new URL(path, "http://localhost").searchParams);
}

it("アクセスログは直近 30 日を読み、操作のタブは画面の列を足して種類の条件を外す", async () => {
  const list = vi.fn(async (_path: string) => ({ items: [ITEM], total: 1 }));
  await render(<AuditLogPage api={{ list, get: vi.fn(), exportCsv: vi.fn() }} />);
  expect(params(list.mock.calls[0][0])).toEqual({
    category: "access",
    date_from: auditLogDate(29),
    limit: "100",
    offset: "0",
  });
  expect(host.textContent).toContain("利用者 A");
  expect(host.textContent).toContain("employee01");
  expect(host.querySelector("#audit-log-action")).not.toBeNull();
  const headers = () => [...host.querySelectorAll("thead th")].map((cell) => cell.textContent);
  expect(headers()).not.toContain("画面");

  await act(async () => host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="false"]')!.click());
  await flush();
  expect(params(list.mock.calls.at(-1)![0]).category).toBe("operation");
  expect(headers()).toContain("画面");
  expect(host.querySelector("#audit-log-action")).toBeNull();
});

it("管理 SQL の詳細は、全文を読めない人には種類・対象・行数だけを出す", async () => {
  const list = vi.fn(async () => ({ items: [SQL_ITEM, { ...ITEM, action: "operation" as const }], total: 2 }));
  const get = vi
    .fn()
    .mockResolvedValueOnce({ ...SQL_ITEM, restricted: null })
    .mockResolvedValue({ ...SQL_ITEM, restricted: { sql: "UPDATE SYNTHETIC_TABLE SET C1 = 1", reason: "合成の理由" } });
  await render(<AuditLogPage api={{ list, get, exportCsv: vi.fn() }} />, "/?tab=operation");
  expect(host.querySelector("tbody")!.textContent).toContain("UPDATE・1,200 行");
  // 詳しい行だけに「詳細」がある。
  const buttons = [...host.querySelectorAll<HTMLButtonElement>("tbody button")];
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["管理 SQL を実行の詳細を開く"]);
  await act(async () => buttons[0].click());
  await flush();
  expect(get.mock.calls[0][0]).toBe("/api/audit-logs/log%202");
  const sheet = () => document.querySelector('[data-testid="audit-log-detail"]')!;
  for (const text of ["SYNTHETIC_TABLE", "一部だけ成功", "1 件成功（全 2 件）", "340 ミリ秒", "システム管理者だけが確認できます"])
    expect(sheet().textContent).toContain(text);

  await act(async () => root.unmount());
  root = createRoot(host);
  await render(<AuditLogPage api={{ list, get, exportCsv: vi.fn() }} />, "/?tab=operation");
  await act(async () => host.querySelector<HTMLButtonElement>("tbody button")!.click());
  await flush();
  expect(sheet().textContent).toContain("UPDATE SYNTHETIC_TABLE SET C1 = 1");
  expect(sheet().textContent).toContain("合成の理由");
  expect(sheet().textContent).not.toContain("システム管理者だけが確認できます");
});

it("AI の実行は、実行履歴を持つ製品だけで実行の詳細へ移れる", async () => {
  const item: AuditLogItem = {
    ...ITEM,
    category: "ai",
    action: "tool_call",
    product: "agent",
    operation: "合成のツール",
    target_id: "run-1",
    target_name: "業務 Agent A",
    detail: { duration_ms: 1250, tool_name: "synthetic__tool" },
  };
  const list = vi.fn(async (_path: string) => ({ items: [item], total: 1 }));
  const api = { list, get: vi.fn(), exportCsv: vi.fn() };
  await render(<AuditLogPage api={api} />, "/?tab=ai");
  expect(params(list.mock.calls[0][0])).toMatchObject({ category: "ai" });
  expect(host.querySelector("tbody")!.textContent).toContain("run-1");
  expect(host.querySelector("tbody")!.textContent).toContain("1.3 秒");
  expect(host.querySelector("tbody")!.textContent).toContain("synthetic__tool");
  expect(host.querySelector("tbody a")).toBeNull();
  expect(host.querySelector("#audit-log-product")).toBeNull();

  await act(async () => root.unmount());
  root = createRoot(host);
  await render(<AuditLogPage api={api} runHref={(id) => `/runs/${id}`} />, "/?tab=ai");
  expect(host.querySelector("tbody a")!.getAttribute("href")).toBe("/runs/run-1");
});

it("CSV は一覧と同じ条件で、ページの指定を付けずに出力する", async () => {
  const list = vi.fn(async () => ({ items: [ITEM], total: 1 }));
  const exportCsv = vi.fn(async (_path: string) => new Blob(["x"]));
  await render(<AuditLogPage api={{ list, get: vi.fn(), exportCsv }} />, "/?tab=operation");
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("CSV をダウンロード"))!;
  await act(async () => button.click());
  await flush();
  expect(exportCsv.mock.calls[0][0]).toMatch(/^\/api\/audit-logs\/export\.csv\?/);
  expect(params(exportCsv.mock.calls[0][0])).toEqual({ category: "operation", date_from: auditLogDate(29) });
});

it("読み込みに失敗したら再試行でき、0 件なら案内を出して CSV を押せない", async () => {
  const list = vi.fn().mockRejectedValueOnce(new Error("synthetic")).mockResolvedValue({ items: [], total: 0 });
  await render(<AuditLogPage api={{ list, get: vi.fn(), exportCsv: vi.fn() }} />);
  expect(host.textContent).toContain("synthetic");
  expect(host.querySelector("table")).toBeNull();
  await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("再試行"))!.click());
  await flush();
  expect(host.textContent).toContain("条件に合う記録はありません");
  const csv = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("CSV をダウンロード"))!;
  expect(csv.disabled || csv.getAttribute("aria-disabled") === "true").toBe(true);
});

it("日付はシステムの時間帯で数える", () => {
  setDisplayTimeZone("Asia/Tokyo");
  const now = new Date("2026-12-31T15:30:00Z");
  expect(auditLogDate(0, now)).toBe("2027-01-01");
  expect(auditLogDate(1, now)).toBe("2026-12-31");
});

it("画面を開いた記録は権限が変わったときだけ送り、失敗しても画面を止めない", async () => {
  const record = vi.fn(async (_permission: string) => Promise.reject(new Error("synthetic")));
  // `menu.*` 以外は、画面を開く権限として渡したものだけを送る（#7272）。
  const SCREENS = ["rag.documents.view"];
  function Probe({ permission }: { permission?: string }) {
    usePageViewRecorder(permission, record, SCREENS);
    return <p>本文</p>;
  }
  for (const permission of ["menu.chat", "menu.chat", undefined, "agent.admin", "menu.chat", "menu.history", "rag.documents.view"]) {
    await render(<Probe permission={permission} />);
  }
  expect(record.mock.calls.map(([permission]) => permission)).toEqual(["menu.chat", "menu.history", "rag.documents.view"]);
  expect(host.textContent).toBe("本文");
});

// #7461
it("日時と所要時間の見出しで、サーバーに並べ替えを頼む。所要時間の無いタブでは新しい順に戻す", async () => {
  const list = vi.fn(async (_path: string) => ({ items: [ITEM], total: 1 }));
  await render(<AuditLogPage api={{ list, get: vi.fn(), exportCsv: vi.fn() }} />, "/?tab=ai");
  const sortable = () => [...host.querySelectorAll("thead th button")].map((button) => button.textContent);
  expect(sortable()).toEqual(["日時", "所要時間"]);
  const press = async (text: string) => {
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>("thead th button")].find((button) => button.textContent === text)!.click()
    );
    await flush();
  };
  await press("所要時間");
  await press("所要時間");
  expect(params(list.mock.calls.at(-1)![0])).toMatchObject({ sort: "duration", order: "desc", offset: "0" });

  await act(async () => host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0].click());
  await flush();
  expect(params(list.mock.calls.at(-1)![0])).not.toHaveProperty("sort");
  expect(sortable()).toEqual(["日時"]);
  expect(host.querySelector("thead th")!.getAttribute("aria-sort")).toBe("descending");
});
