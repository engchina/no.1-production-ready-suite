// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAnswerStyleApi, type AnswerStyleApi, type AnswerStyleData } from "../src";
import { AnswerStylePanel } from "../src/answer-style/AnswerStylePanel";
import { AnswerStyleSettingsCard } from "../src/answer-style/AnswerStyleSettingsCard";

// #7304: 本人の回答の書き方（アカウントの画面のタブ）と、機能を使うかの設定（モデル設定のカード）。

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

function style(overrides: Partial<AnswerStyleData> = {}): AnswerStyleData {
  return {
    available: true,
    enabled: false,
    text: "",
    edited: false,
    updated_at: null,
    version: 1,
    max_chars: 500,
    questions_per_update: 10,
    ...overrides,
  };
}

/** 保存した値を持つ API。 */
function memoryApi(initial: AnswerStyleData) {
  let current = initial;
  const apply = (next: Partial<AnswerStyleData>) => (current = { ...current, ...next, version: current.version + 1 });
  return {
    get: vi.fn<AnswerStyleApi["get"]>(async () => current),
    setEnabled: vi.fn<AnswerStyleApi["setEnabled"]>(async (enabled) => apply({ enabled })),
    save: vi.fn<AnswerStyleApi["save"]>(async ({ text }) => apply({ text, edited: true })),
    resumeAuto: vi.fn<AnswerStyleApi["resumeAuto"]>(async () => apply({ edited: false })),
    clear: vi.fn<AnswerStyleApi["clear"]>(async () => apply({ text: "", edited: false, updated_at: null })),
  };
}

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConfirmProvider>{node}</ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await flush();
}

const byTestId = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const toggle = () => byTestId<HTMLButtonElement>("answer-style-enabled");
const textarea = () => host.querySelector<HTMLTextAreaElement>("#answer-style-text")!;
const state = () => byTestId("answer-style-state").textContent ?? "";
const button = (name: string, scope: ParentNode = host) =>
  [...scope.querySelectorAll("button")].find((item) => item.textContent?.trim() === name)!;

const menuButton = () => button("その他の操作", byTestId("answer-style-object-actions"));
const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === name)!;

const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;

async function click(element: HTMLElement) {
  await act(async () => element.click());
  await flush();
}

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea(), value);
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

describe("AnswerStylePanel", () => {
  it("既定はオフで欄を使えず、オンにして保存する", async () => {
    const api = memoryApi(style());
    await render(<AnswerStylePanel api={api} />);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(textarea().disabled).toBe(true);
    // オフの間は集めないので、「作ります」「更新します」とは書かない。
    expect(state()).toContain("オフの間は");
    await click(toggle());
    expect(state()).toContain("質問が 10 件たまると作ります");
    expect(api.setEnabled).not.toHaveBeenCalled();
    await click(button("保存"));
    expect(api.setEnabled).toHaveBeenCalledWith(true);
    expect(api.save).not.toHaveBeenCalled();
    expect(textarea().disabled).toBe(false);
  });

  it("オンにするのと同時に直した内容は、オンにした後の版で保存する", async () => {
    const api = memoryApi(style({ text: "短く書く", version: 3 }));
    await render(<AnswerStylePanel api={api} />);
    await click(toggle());
    await type("例を添える");
    await click(button("保存"));
    expect(api.save).toHaveBeenCalledWith({ text: "例を添える", version: 4 });
    expect(state()).toContain("自動では更新しません");
  });

  it("空では保存せず、「自動に戻す」は保存で確定する", async () => {
    const api = memoryApi(style({ enabled: true, text: "短く書く", edited: true }));
    await render(<AnswerStylePanel api={api} />);
    await type("  ");
    await click(button("保存"));
    expect(api.save).not.toHaveBeenCalled();
    expect(host.textContent).toContain("プロファイルを入力してください。");
    await click(button("自動に戻す"));
    expect(textarea().value).toBe("短く書く");
    expect(api.resumeAuto).not.toHaveBeenCalled();
    await click(button("保存"));
    expect(api.resumeAuto).toHaveBeenCalledOnce();
    expect(state()).toContain("自動で更新します");
  });

  it("削除は確認してから行う", async () => {
    const api = memoryApi(style({ enabled: true, text: "短く書く" }));
    await render(<AnswerStylePanel api={api} />);
    await click(menuButton());
    await click(menuItem("プロファイルを削除"));
    expect(dialog().textContent).toContain("元に戻せません");
    expect(api.clear).not.toHaveBeenCalled();
    await click(button("プロファイルを削除", dialog()));
    expect(api.clear).toHaveBeenCalledOnce();
    expect(textarea().value).toBe("");
  });

  it("管理者がオフにしている間は、オフにすることと削除だけできる", async () => {
    const api = memoryApi(style({ available: false, enabled: true, text: "短く書く" }));
    await render(<AnswerStylePanel api={api} />);
    expect(host.textContent).toContain("管理者がこの機能をオフにしています");
    expect(textarea().disabled).toBe(true);
    await click(menuButton());
    expect(menuItem("プロファイルを削除").getAttribute("aria-disabled")).not.toBe("true");
    await click(menuButton());
    await click(toggle());
    await click(button("保存"));
    expect(api.setEnabled).toHaveBeenCalledWith(false);
    expect(toggle().disabled).toBe(true);
  });

  it("保存に失敗したら入力を残す", async () => {
    const api = memoryApi(style({ enabled: true, text: "短く書く" }));
    api.save.mockRejectedValue(new Error("保存できません。"));
    await render(<AnswerStylePanel api={api} />);
    await type("例を添える");
    await click(button("保存"));
    expect(textarea().value).toBe("例を添える");
    expect(button("保存").disabled).toBe(false);
    // 後の操作が成功したら、前の失敗の文を残さない。
    expect(host.textContent).toContain("保存できません。");
    await click(menuButton());
    await click(menuItem("プロファイルを削除"));
    await click(button("プロファイルを削除", dialog()));
    expect(api.clear).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("保存できません。");
  });

  it("ほかの操作と重なったら、上書きせずに最新の内容を読み込ませる", async () => {
    const api = memoryApi(style({ enabled: true, text: "短く書く" }));
    api.save.mockRejectedValue(Object.assign(new Error("x"), { status: 409, errorCode: "ANSWER_STYLE_VERSION_CONFLICT" }));
    await render(<AnswerStylePanel api={api} />);
    await type("例を添える");
    await click(button("保存"));
    expect(host.textContent).toContain("プロファイルを保存していません");
    // 画面に戻って裏で読み直しても、編集を始めたときの版のまま送る（相手の内容を上書きしない）。
    api.get.mockResolvedValue(style({ enabled: true, text: "別の画面の内容", version: 2 }));
    await act(async () => void document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await flush();
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(textarea().value).toBe("例を添える");
    await click(button("保存"));
    expect(api.save.mock.calls.map(([payload]) => payload.version)).toEqual([1, 1]);
    await click(button("最新の内容を読み込む"));
    await click(button("読み込む", dialog()));
    expect(textarea().value).toBe("別の画面の内容");
    expect(button("保存").disabled).toBe(true);
  });
});

it("スイッチと一緒に直している間に内容が変わっていたら、本文を送らない", async () => {
  const api = memoryApi(style({ text: "短く書く" }));
  await render(<AnswerStylePanel api={api} />);
  await click(toggle());
  await type("例を添える");
  api.setEnabled.mockResolvedValue(style({ enabled: true, text: "別の画面の内容", version: 3 }));
  await click(button("保存"));
  // もう一度押しても送らない。読み込み直すまで競合のまま。
  await click(button("保存"));
  expect(api.save).not.toHaveBeenCalled();
  expect(host.textContent).toContain("プロファイルを保存していません");
  expect(button("最新の内容を読み込む")).toBeDefined();
});

it("スイッチと一緒の「自動に戻す」も、内容が変わっていたら送らない", async () => {
  const api = memoryApi(style({ enabled: true, text: "短く書く", edited: true }));
  await render(<AnswerStylePanel api={api} />);
  await click(button("自動に戻す"));
  await click(toggle());
  api.setEnabled.mockResolvedValue(style({ text: "別の画面の内容", edited: true, version: 3 }));
  await click(button("保存"));
  await click(button("保存"));
  expect(api.resumeAuto).not.toHaveBeenCalled();
});

it("オンにした後で本文の保存に失敗しても、オフに戻して保存できる", async () => {
  const api = memoryApi(style({ text: "短く書く" }));
  api.save.mockRejectedValueOnce(new Error("保存できません。"));
  await render(<AnswerStylePanel api={api} />);
  await click(toggle());
  await type("例を添える");
  await click(button("保存"));
  expect(api.setEnabled.mock.calls).toEqual([[true]]);
  await type("短く書く");
  await click(toggle());
  await click(button("保存"));
  expect(api.setEnabled.mock.calls).toEqual([[true], [false]]);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
});

it("機能がオフになった後の保存は、競合と扱わずにサーバーの理由を出す", async () => {
  const api = memoryApi(style({ enabled: true, text: "短く書く" }));
  const reason = "この機能は、システム設定でオフになっています。";
  api.save.mockRejectedValue(Object.assign(new Error(reason), { status: 409, errorCode: "ANSWER_STYLE_DISABLED" }));
  await render(<AnswerStylePanel api={api} />);
  await type("例を添える");
  await click(button("保存"));
  expect(host.textContent).toContain(reason);
  expect(button("最新の内容を読み込む")).toBeUndefined();
});

describe("AnswerStyleSettingsCard", () => {
  it("既定のオフを出し、オンにして保存する", async () => {
    const update = vi.fn(async (payload: { enabled: boolean }) => payload);
    await render(<AnswerStyleSettingsCard api={{ get: async () => ({ enabled: false }), update }} />);
    const enabled = byTestId("settings-answer-style-enabled");
    expect(enabled.getAttribute("aria-checked")).toBe("false");
    await click(enabled);
    await click(button("保存"));
    expect(update).toHaveBeenCalledWith({ enabled: true });
    expect(enabled.getAttribute("aria-checked")).toBe("true");
  });
});

it("API は backend の道と形で送る", async () => {
  const calls: [string, string | undefined, unknown][] = [];
  const api = createAnswerStyleApi(async <T,>(path: string, init?: RequestInit) => {
    calls.push([path, init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
    return style() as T;
  });
  await api.setEnabled(true);
  await api.save({ text: "短く書く", version: 2 });
  await api.resumeAuto();
  await api.clear();
  expect(calls).toEqual([
    ["/api/account/answer-style/enabled", "PUT", { enabled: true }],
    ["/api/account/answer-style", "PUT", { text: "短く書く", version: 2 }],
    ["/api/account/answer-style/auto", "POST", undefined],
    ["/api/account/answer-style", "DELETE", undefined],
  ]);
});
