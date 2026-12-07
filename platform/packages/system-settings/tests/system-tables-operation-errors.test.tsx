// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SystemTablesCard, type SystemTablesApi, type SystemTablesCardProps, type SystemTablesStatusData } from "../src";

// #6215: 「作成・更新」「すべて再作成」「参照先のない行を削除」の失敗は、3 つとも同じ見出しにせず、失敗した操作の文を
// 見出しにする。「すべて再作成」の失敗は、起点の区画（カードの末尾）の実行のボタンの直下に出す。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const PHRASE = "RECREATE_DEMO_SYSTEM_TABLES";

const ORPHANED = {
  name: "DEMO_ITEMS_PARENT_FK",
  table_name: "DEMO_ITEMS",
  columns: ["PARENT_ID"],
  referenced_table_name: "DEMO_PARENTS",
  referenced_columns: ["PARENT_ID"],
  delete_rule: "CASCADE",
  orphan_rows: 3,
};

function statusData(overrides: Partial<SystemTablesStatusData> = {}): SystemTablesStatusData {
  return {
    status: "ready",
    schema_head: 3,
    applied_versions: [1, 2, 3],
    pending_versions: [],
    expected_object_count: 3,
    existing_object_count: 3,
    expected_table_count: 2,
    existing_table_count: 2,
    missing_objects: [],
    tables: [],
    operation_state: {
      status: "idle",
      operation_kind: null,
      lease_expires_at: null,
      last_error_code: null,
      schema_epoch: 7,
      updated_at: null,
    },
    ...overrides,
  };
}

/** 製品の API エラー（利用者向けの文を message に持つ）の代わり。 */
class DemoApiError extends Error {}

async function renderCard(api: SystemTablesApi, props: Partial<SystemTablesCardProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SystemTablesCard
            api={api}
            canManage
            recreateConfirmation={PHRASE}
            databaseRoutes={{ databaseSettings: "/settings/database", systemTables: "/settings/system-tables" }}
            describeOperationError={(cause) => (cause instanceof DemoApiError ? cause.message : null)}
            confirmDeleteOrphans={() => Promise.resolve(true)}
            {...props}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle(() => Boolean(host.querySelector("#system-tables button")));
}

async function settle(done: () => boolean = () => false) {
  for (let attempt = 0; attempt < 50 && !done(); attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  if (!found) throw new Error(`${label} のボタンがありません`);
  return found;
}

async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
}

async function typeConfirmation() {
  const input = host.querySelector<HTMLInputElement>('[data-testid="execution-confirmation-field"] input');
  if (!input) throw new Error("実行確認語の欄がありません");
  await act(async () => {
    // React の制御された入力に値を入れる。
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, PHRASE);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const frameError = () => host.querySelector<HTMLElement>('[data-testid="system-tables-operation-error"]');
const recreateError = () => host.querySelector<HTMLElement>('[data-testid="system-tables-recreate-error"]');

function failingApi(message: string | null, extra: Partial<SystemTablesStatusData> = {}): SystemTablesApi {
  const fail = () => Promise.reject(message ? new DemoApiError(message) : new TypeError("Failed to fetch"));
  return {
    getSystemTablesStatus: () => Promise.resolve(statusData(extra)),
    initializeSystemTables: fail,
    deleteSystemTableOrphanedRows: fail,
  };
}

describe("システムテーブルの操作の失敗の見出しと場所（#6215）", () => {
  it("「作成・更新」の失敗は、作成・更新の文を見出しにして、カードの案内の枠（操作の行の直前）に出す", async () => {
    await renderCard(failingApi("対象のオブジェクトがロックされています。"));
    await click("作成・更新");
    await settle(() => Boolean(frameError()));

    expect(frameError()?.textContent).toContain("システムテーブルを作成・更新できませんでした");
    expect(frameError()?.textContent).toContain("対象のオブジェクトがロックされています。");
    expect(host.textContent).not.toContain("システムテーブル操作に失敗しました");
    expect(recreateError()).toBeNull();
    // 枠は「作成・更新」のボタンより前、失敗の後は枠へフォーカスを移す（#5183）。
    const notice = host.querySelector<HTMLElement>('[data-testid="system-tables-notice"]');
    expect(notice!.compareDocumentPosition(button("作成・更新")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(notice);
  });

  it("「すべて再作成」の失敗は、再作成の文を見出しにして、再作成の区画の実行のボタンの後に出す（枠には出さない）", async () => {
    await renderCard(failingApi("対象のオブジェクトがロックされています。"));
    await typeConfirmation();
    await click("すべて再作成");
    await settle(() => Boolean(recreateError()));

    const failure = recreateError();
    expect(failure?.querySelector('[role="alert"]')?.textContent).toBe(
      "システムテーブルをすべて再作成できませんでした対象のオブジェクトがロックされています。",
    );
    expect(frameError()).toBeNull();
    expect(host.textContent).not.toContain("システムテーブル操作に失敗しました");
    // 再作成の区画の中の、実行のボタンの後。失敗の表示へフォーカスを移す（確認語を消してボタンが押せなくなるため）。
    const section = host.querySelector<HTMLElement>('section[aria-labelledby="recreate-system-tables-title"]');
    expect(section?.contains(failure)).toBe(true);
    expect(button("すべて再作成").compareDocumentPosition(failure!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(failure);

    // 別の操作（作成・更新）を始めたら再作成の失敗を消し、その操作の失敗だけを枠に出す。
    await click("作成・更新");
    await settle(() => Boolean(frameError()));
    expect(recreateError()).toBeNull();
    expect(frameError()?.textContent).toContain("システムテーブルを作成・更新できませんでした");
  });

  it("「参照先のない行を削除」の失敗は、削除の文を見出しにして、押したボタンと同じ枠に出す", async () => {
    await renderCard(failingApi("件数が確認したときより増えています。", { orphaned_foreign_keys: [ORPHANED] }));
    await click("参照先のない行を削除");
    await settle(() => Boolean(frameError()));

    expect(frameError()?.textContent).toContain("参照先のない行を削除できませんでした");
    expect(frameError()?.textContent).toContain("件数が確認したときより増えています。");
    expect(host.textContent).not.toContain("システムテーブル操作に失敗しました");
    const notice = host.querySelector<HTMLElement>('[data-testid="system-tables-notice"]');
    expect(notice?.contains(button("参照先のない行を削除"))).toBe(true);
    expect(notice?.contains(frameError())).toBe(true);
  });

  it("backend の文が無い失敗は、見出し（操作の文）に確かめる点を続ける（英語の文・汎用の「操作に失敗」を出さない）", async () => {
    await renderCard(failingApi(null));
    await click("作成・更新");
    await settle(() => Boolean(frameError()));

    expect(frameError()?.textContent).toContain("システムテーブルを作成・更新できませんでした");
    expect(frameError()?.textContent).toContain("状態を再取得してから再試行してください。");
    expect(host.textContent).not.toContain("Failed to fetch");
    expect(host.textContent).not.toContain("システムテーブル操作に失敗しました");
  });
});
