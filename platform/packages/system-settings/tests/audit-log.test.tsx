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
  await render(<AuditLogPage api={{ list, exportCsv: vi.fn() }} />);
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

it("CSV は一覧と同じ条件で、ページの指定を付けずに出力する", async () => {
  const list = vi.fn(async () => ({ items: [ITEM], total: 1 }));
  const exportCsv = vi.fn(async (_path: string) => new Blob(["x"]));
  await render(<AuditLogPage api={{ list, exportCsv }} />, "/?tab=operation");
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("CSV を出力"))!;
  await act(async () => button.click());
  await flush();
  expect(exportCsv.mock.calls[0][0]).toMatch(/^\/api\/audit-logs\/export\.csv\?/);
  expect(params(exportCsv.mock.calls[0][0])).toEqual({ category: "operation", date_from: auditLogDate(29) });
});

it("読み込みに失敗したら再試行でき、0 件なら案内を出して CSV を押せない", async () => {
  const list = vi.fn().mockRejectedValueOnce(new Error("synthetic")).mockResolvedValue({ items: [], total: 0 });
  await render(<AuditLogPage api={{ list, exportCsv: vi.fn() }} />);
  expect(host.textContent).toContain("synthetic");
  expect(host.querySelector("table")).toBeNull();
  await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("再試行"))!.click());
  await flush();
  expect(host.textContent).toContain("条件に合う記録はありません");
  const csv = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("CSV を出力"))!;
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
  function Probe({ permission }: { permission?: string }) {
    usePageViewRecorder(permission, record);
    return <p>本文</p>;
  }
  for (const permission of ["menu.chat", "menu.chat", undefined, "agent.admin", "menu.chat", "menu.history"]) {
    await render(<Probe permission={permission} />);
  }
  expect(record.mock.calls.map(([permission]) => permission)).toEqual(["menu.chat", "menu.history"]);
  expect(host.textContent).toBe("本文");
});
