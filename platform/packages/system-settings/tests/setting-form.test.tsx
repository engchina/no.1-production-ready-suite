// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ANSWER_NOTICE_QUERY_KEY,
  AnswerNoticeSettingsPage,
  CHAT_ATTACHMENT_SETTINGS_QUERY_KEY,
  ChatAttachmentSettingsPage,
  TRACE_RECORDING_SETTINGS_QUERY_KEY,
  TraceRecordingSettingsPage,
  type AnswerNoticeSettingsData,
} from "../src";

// 設定を 1 つだけ保存する画面の共通の骨格（settings-form/SettingFormPage・useSettingForm。#7784）。3 つの画面で同じ動きを確かめる。
// 保存中と保存の後にフォーカスが外れないことは settings-form-sections.test.tsx が 3 つの画面で確かめる。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const LIMITS = { max_bytes: 50 * 1024 * 1024, max_files: 5, ttl_hours: 24 };
const NOTICE = {
  text: null,
  default_text: "既定の注意書き",
  effective_text: "既定の注意書き",
  max_chars: 500,
} satisfies Partial<AnswerNoticeSettingsData>;

/** サーバーの値。保存で変わり、`fail` の間は取得が失敗する。 */
interface Server {
  enabled: boolean;
  revision: number;
  fail: boolean;
}

const save = (server: Server, enabled: boolean) => {
  server.enabled = enabled;
  server.revision += 1;
};
const read = (server: Server) => {
  if (server.fail) throw new Error("synthetic");
  return { enabled: server.enabled };
};
const notice = (server: Server) => ({ ...NOTICE, ...read(server), etag: `v${server.revision}` });

const SCREENS: { name: string; queryKey: readonly string[]; page: (server: Server) => ReactNode }[] = [
  {
    name: "チャットの添付",
    queryKey: CHAT_ATTACHMENT_SETTINGS_QUERY_KEY,
    page: (server) => (
      <ChatAttachmentSettingsPage
        api={{
          get: async () => ({ ...LIMITS, ...read(server) }),
          update: async ({ enabled }) => {
            save(server, enabled);
            return { ...LIMITS, enabled };
          },
        }}
      />
    ),
  },
  {
    name: "軌跡の記録",
    queryKey: TRACE_RECORDING_SETTINGS_QUERY_KEY,
    page: (server) => (
      <TraceRecordingSettingsPage
        api={{
          get: async () => read(server),
          update: async ({ enabled }) => {
            save(server, enabled);
            return { enabled };
          },
        }}
      />
    ),
  },
  {
    name: "回答の注意書き",
    queryKey: ANSWER_NOTICE_QUERY_KEY,
    page: (server) => (
      <AnswerNoticeSettingsPage
        api={{
          get: async () => notice(server),
          update: async (_version, { enabled }) => {
            save(server, enabled);
            return notice(server);
          },
        }}
      />
    ),
  },
];

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function open(page: ReactNode) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConfirmProvider>{page}</ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await flush();
}

const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
const checked = () => toggle().getAttribute("aria-checked");
const action = (id: "save" | "discard") => host.querySelector<HTMLButtonElement>(`button[data-form-action-id="${id}"]`)!;
const press = (button: HTMLButtonElement) => act(async () => button.click());

async function refetch(queryKey: readonly string[]) {
  await act(async () => {
    await client.invalidateQueries({ queryKey });
  });
  await flush();
}

function expectUnsaved(unsaved: boolean) {
  expect(host.textContent?.includes("未保存の変更があります。")).toBe(unsaved);
  // 押したボタンはフォーカスを残すため aria-disabled で止まる（buttons.md §8）。
  for (const id of ["save", "discard"] as const) {
    expect(action(id).disabled || action(id).getAttribute("aria-disabled") === "true").toBe(!unsaved);
  }
}

describe.each(SCREENS)("設定を 1 つだけ保存する画面: $name", ({ queryKey, page }) => {
  const server = (): Server => ({ enabled: false, revision: 1, fail: false });

  it("保存の直後に「変更あり」が残らず、続けて切り替えて保存できる（#6313）", async () => {
    const current = server();
    await open(page(current));
    for (const enabled of [true, false]) {
      await press(toggle());
      expectUnsaved(true);
      await press(action("save"));
      await flush();
      expect(current.enabled).toBe(enabled);
      expect(checked()).toBe(String(enabled));
      expectUnsaved(false);
    }
  });

  it("再取得は、切り替えていなければ最新に合わせ、編集中の値は上書きしない", async () => {
    const current = server();
    await open(page(current));
    save(current, true);
    await refetch(queryKey);
    expect(checked()).toBe("true");
    expectUnsaved(false);

    await press(toggle());
    await refetch(queryKey);
    expect(checked()).toBe("false");
    expectUnsaved(true);

    await press(action("discard"));
    expect(checked()).toBe("true");
    expectUnsaved(false);
  });

  it("再取得に失敗しても編集中の値を残し、警告の「再試行」で消える", async () => {
    const current = server();
    await open(page(current));
    await press(toggle());
    current.fail = true;
    await refetch(queryKey);
    expect(host.textContent).toContain("更新できず、前回の内容を表示しています。");
    expect(checked()).toBe("true");
    expectUnsaved(true);

    current.fail = false;
    await press([...host.querySelectorAll("button")].find((button) => button.textContent === "再試行")!);
    await flush();
    expect(host.textContent).not.toContain("更新できず、前回の内容を表示しています。");
    expect(checked()).toBe("true");
  });

  it("編集中の値と同じ値をほかの人が保存した後に変更を破棄すると、最新の値になり「変更あり」が残らない", async () => {
    const current = server();
    await open(page(current));
    await press(toggle());
    save(current, true);
    await refetch(queryKey);
    await press(action("discard"));
    expect(checked()).toBe("true");
    expectUnsaved(false);
  });
});
