// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ModelSettingsPage,
  type ModelSettingsApi,
  type ModelSettingsData,
  type ModelSettingsPageProps,
  type ModelUsagesData,
} from "../src";
import { endOfSupportStatus } from "../src/model/endOfSupport";

// #7235・D-7235: サポート終了日の警告・使っている所の一覧・後継への切り替え。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("サポート終了日の状態", () => {
  it.each([
    ["2027-04-02", null, null], // 91 日前
    ["2027-04-01", "warning", "終了まで 90 日"],
    ["2027-01-02", "warning", "終了まで 1 日"],
    ["2027-01-01", "warning", "今日で終了"],
    ["2026-12-31", "danger", "期限切れ"], // 終了日の翌日
    [null, null, null],
    ["", null, null],
  ])("終了日 %s は %s", (endDate, variant, label) => {
    const status = endOfSupportStatus(endDate, "2027-01-01");
    expect([status?.variant ?? null, status?.label ?? null]).toEqual([variant, label]);
  });

  it("今日が分からなければ判定しない", () => {
    expect(endOfSupportStatus("2026-12-31", undefined)).toBeNull();
  });
});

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

function data(text: string): ModelSettingsData {
  const model = (id: string, end: string | null = null, vision = true) => ({
    model_id: id,
    display_name: `モデル ${id}`,
    vision_enabled: vision,
    end_of_support_date: end,
  });
  return {
    settings: {
      enterprise_ai: {
        connections: [
          { connection_id: "primary", endpoint: "https://primary.example", project_ocid: "", api_key: "", has_api_key: true, clear_api_key: false },
        ],
        models: [model("a", "2026-12-31"), model("b"), model("c", "2026-12-31", false)],
        default_text_model_id: text,
        default_vision_model_id: "b",
        api_path: "/responses",
        text_payload_template: "",
        vision_payload_template: "",
        text_response_path: "",
        vision_response_path: "",
        timeout_seconds: 600,
        max_retries: 3,
      },
      generative_ai: {
        embedding_region: "ap-osaka-1",
        rerank_region: "ap-osaka-1",
        embedding_model: "e",
        embedding_dim: 1536,
        rerank_model: "r",
      },
    },
    model_settings_file: "model-settings.json",
    source: "runtime",
    secret_source: "environment",
    legacy_secret_detected: false,
    today: "2027-01-01",
  };
}

const usage = (id: string, extra: Partial<ModelUsagesData["items"][number]> = {}) => ({
  kind: "profile",
  kind_label: "プロファイル",
  id,
  name: `対象 ${id}`,
  model_id: "a",
  registered: true,
  blocked_reason: "",
  switch_note: "",
  ...extra,
});

async function flush() {
  // React Query は結果を次の macrotask で知らせるので、microtask だけでは足りない。
  for (let i = 0; i < 5; i += 1) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

async function render(api: Partial<ModelSettingsApi>, props: Pick<ModelSettingsPageProps, "invalidateQueryKeys" | "usageHref"> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConfirmProvider>
            <ModelSettingsPage api={api as ModelSettingsApi} {...props} />
          </ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  await flush();
  return client;
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  )!;

async function click(element: HTMLElement) {
  act(() => element.click());
  await flush();
}

describe("使っている所と後継への切り替え", () => {
  it("失敗した所を残して 1 件ずつ結果を出し、もう一度切り替えられる", async () => {
    let text = "a";
    let items = [
      usage("1"),
      usage("2"),
      usage("3", { blocked_reason: "手で直してください。" }),
      usage("4", { model_id: "removed", registered: false }),
      usage("5", { blocked_reason: "手で直してください。" }),
    ];
    let failures = new Set(["2"]);
    let linksWhileSwitching: number | undefined;
    const switchModelUsages = vi.fn<ModelSettingsApi["switchModelUsages"]>(async (payload) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      linksWhileSwitching ??= document.querySelectorAll('[data-testid="model-usage-manual-list"] a').length;
      const results = payload.items.map((item) => ({
        ...item,
        status: failures.has(item.id) ? ("failed" as const) : ("switched" as const),
        message: failures.has(item.id) ? "変更されています。" : "",
      }));
      const done = results.filter((item) => item.status === "switched").map((item) => item.id);
      items = items.filter((item) => !done.includes(item.id));
      failures = new Set();
      text = "b";
      return { results };
    });
    const client = await render(
      {
        getModelSettings: vi.fn(async () => data(text)),
        listModelUsages: vi.fn(async () => ({ items, restricted_labels: ["業務 X"] })),
        switchModelUsages,
      },
      { invalidateQueryKeys: [["choices"]], usageHref: (item) => `/targets?id=${item.id}` },
    );
    const invalidate = vi.spyOn(client, "invalidateQueries");

    expect(host.textContent).toContain("期限切れ");
    // 開くまではシートを置かない（見えない読み込み中の表示を残さない）。
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(document.querySelector('[data-testid="model-usage-sheet"]')).toBeNull();
    await click(button("モデル a を使っている所"));
    const sheet = document.querySelector<HTMLElement>('[data-testid="model-usage-sheet"]')!;
    expect(sheet.textContent).toContain("業務 Xは、管理する権限がないため表示していません。");
    // 手で直す所は別の一覧に出し、同じ理由は 1 回だけ出す（#7430）。
    expect(sheet.textContent?.split("手で直してください。")).toHaveLength(2);
    const manual = () => sheet.querySelector('[data-testid="model-usage-manual-list"]')!;
    expect(manual().textContent).toContain("対象 3");
    expect(manual().textContent).toContain("対象 5");
    expect(sheet.querySelector('[data-testid="model-usage-list"]')!.textContent).not.toContain("対象 3");
    expect(manual().querySelector("a")?.getAttribute("href")).toBe("/targets?id=3");
    expect(sheet.textContent).toContain("登録に無いモデル");
    // まとめて切り替えられない所は選べない。
    expect(sheet.querySelector('input[aria-label="対象 3 を選択"]')).toBeNull();
    const submit = sheet.querySelector<HTMLButtonElement>('[data-testid="model-usage-submit"]')!;
    expect(submit.disabled).toBe(true); // 後継を選ぶまで

    await click(sheet.querySelector<HTMLElement>("#model-usage-successor")!);
    await click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.includes("モデル b（画像対応）"))!);
    await click(submit);
    await click(button("切り替え"));

    expect(switchModelUsages.mock.calls[0]?.[0]).toEqual({
      model_id: "a",
      successor_model_id: "b",
      items: [
        { kind: "profile", id: "1", model_id: "a" },
        { kind: "profile", id: "2", model_id: "a" },
        { kind: "profile", id: "4", model_id: "removed" },
      ],
    });
    expect(sheet.textContent).toContain("2 件を切り替えました。1 件は切り替えられませんでした。");
    expect(sheet.textContent).toContain("切り替え済み");
    expect(sheet.textContent).toContain("変更されています。");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["choices"] });
    // 全体の既定も読み直す（画面に古いモデルを残さない）。
    expect(host.querySelector("#enterprise-default-text-model")?.textContent).toContain("モデル b");

    // 処理中は、結果を見る前に画面を移らせない。
    expect(linksWhileSwitching).toBe(0);
    expect(manual().querySelectorAll("a")).toHaveLength(2);

    // 失敗した所だけが選ばれたまま残り、やり直せる。
    expect(submit.textContent).toContain("1 件を切り替え");
    await click(submit);
    await click(button("切り替え"));
    expect(switchModelUsages.mock.calls[1]?.[0].items).toEqual([{ kind: "profile", id: "2", model_id: "a" }]);
    expect(sheet.textContent).toContain("1 件を切り替えました。");
    expect(sheet.querySelector('[data-testid="model-usage-submit"]')).toBeNull();
  });

  it("後継の選択肢は呼び名とモデル ID を出し、画像を読めなくなる切り替えは確認で知らせる", async () => {
    await render({
      getModelSettings: vi.fn(async () => data("a")),
      listModelUsages: vi.fn(async () => ({
        items: [usage("1", { switch_note: "対象は新しい版で公開" }), usage("default_judge_model_id", { kind: "default_model" })],
        restricted_labels: [],
      })),
    });
    await click(button("モデル a を使っている所"));
    const sheet = document.querySelector<HTMLElement>('[data-testid="model-usage-sheet"]')!;
    const confirmText = async (label: string) => {
      await click(sheet.querySelector<HTMLElement>("#model-usage-successor")!);
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(options.map((item) => item.textContent)).toEqual(["モデル b（画像対応）b", "モデル c（テキスト）・期限切れc"]);
      await click(options.find((item) => item.textContent?.startsWith(label))!);
      await click(sheet.querySelector<HTMLElement>('[data-testid="model-usage-submit"]')!);
      const text = document.querySelector('[role="alertdialog"]')?.textContent;
      await click(button("キャンセル"));
      return text;
    };

    expect(await confirmText("モデル b")).not.toContain("画像を読まなく");
    expect(await confirmText("モデル c")).toContain("対象は新しい版で公開されます。回答で画像を読まなくなります。");
    // 判定モデルだけなら、回答の画像は変わらない。
    await click(sheet.querySelector<HTMLElement>('input[aria-label="対象 1 を選択"]')!);
    expect(await confirmText("モデル c")).not.toContain("画像を読まなく");
  });

  it("理由が違う所は 1 件ずつ理由を出し、切り替えに失敗して手で直す所に変わっても結果を残す", async () => {
    let items = [usage("1"), usage("2", { blocked_reason: "理由 X。" }), usage("3", { blocked_reason: "理由 Y。" })];
    await render({
      getModelSettings: vi.fn(async () => data("a")),
      listModelUsages: vi.fn(async () => ({ items, restricted_labels: [] })),
      switchModelUsages: vi.fn<ModelSettingsApi["switchModelUsages"]>(async (payload) => {
        items = [usage("1", { blocked_reason: "理由 X。" }), ...items.slice(1)];
        return { results: payload.items.map((item) => ({ ...item, status: "failed" as const, message: "変更されています。" })) };
      }),
    });
    await click(button("モデル a を使っている所"));
    const sheet = document.querySelector<HTMLElement>('[data-testid="model-usage-sheet"]')!;
    const row = (name: string) => [...sheet.querySelectorAll("tr")].find((item) => item.textContent?.includes(name))?.textContent;
    expect(row("対象 2")).toContain("理由 X。");
    expect(row("対象 3")).toContain("理由 Y。");
    // 製品が URL を渡さなければ、名前だけを出す。
    expect(sheet.querySelector('[data-testid="model-usage-manual-list"] a')).toBeNull();

    await click(sheet.querySelector<HTMLElement>("#model-usage-successor")!);
    await click(document.querySelector<HTMLElement>('[role="option"]')!);
    await click(sheet.querySelector<HTMLElement>('[data-testid="model-usage-submit"]')!);
    await click(button("切り替え"));
    expect(sheet.querySelector('[data-testid="model-usage-list"]')!.textContent).toContain("変更されています。");
    expect(sheet.querySelector('[data-testid="model-usage-manual-list"]')!.textContent).not.toContain("対象 1");
  });

  it("未保存の変更があるときは切り替えない", async () => {
    await render({
      getModelSettings: vi.fn(async () => data("a")),
      listModelUsages: vi.fn(async () => ({ items: [usage("1")], restricted_labels: [] })),
    });
    // 「チャットで選べる」を切り替えて、未保存の変更を作る。
    await click(button("モデル 2 のチャットで選べる"));
    await click(button("モデル a を使っている所"));
    const sheet = document.querySelector<HTMLElement>('[data-testid="model-usage-sheet"]')!;
    expect(sheet.textContent).toContain("未保存の変更があります");
    expect(sheet.querySelector<HTMLButtonElement>('[data-testid="model-usage-submit"]')?.disabled).toBe(true);
  });
});
