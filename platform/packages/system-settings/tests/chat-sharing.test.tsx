// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ChatHistoryTabs, isSharedChatRef, SharedChatContent, useChatShare, type ChatShareOptions, type ChatSharingApi } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = { user_uuid: "u1", display_name: "利用者 A", login_user_id: "user-a", affiliation: "合成の部署" };
const STATE = { users: [] as (typeof PERSON)[], max_users: 50, shared_at: null, has_updates: false, blocked: null };
const CHAT = { conversation_id: "c1", title: "合成の会話", owner_name: "利用者 B" };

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

const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
async function flush() {
  for (let i = 0; i < 10; i += 1) await wait(0);
}
async function render(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ConfirmProvider>{node}</ConfirmProvider>
      </QueryClientProvider>
    )
  );
  await flush();
}
async function click(element: Element | null | undefined) {
  if (!element) throw new Error("押す要素がありません");
  await act(async () => (element as HTMLElement).click());
  await flush();
}
const testId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const button = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);

function api(state: object = STATE) {
  return {
    get: vi.fn(async (path: string) =>
      path.includes("/candidates") ? { items: [PERSON], has_more: true } : state
    ),
    post: vi.fn(async () => ({ ...STATE, users: [PERSON], shared_at: "2026-12-27T00:00:00Z" })),
    remove: vi.fn(async () => true),
  };
}
function ChatShare(props: ChatShareOptions) {
  const { button, panel } = useChatShare(props);
  return (
    <>
      {button}
      {panel}
    </>
  );
}
const asApi = (value: unknown) => value as ChatSharingApi;

it("相手を探して選び、確かめてから、画面に出している往復までを共有する", async () => {
  const client = api();
  await render(<ChatShare api={asApi(client)} conversationId="c1" turnId="t2" />);
  expect(client.get).not.toHaveBeenCalled(); // 開くまで読まない
  await click(testId("chat-share-open"));
  expect(client.get.mock.calls[0][0]).toBe("/api/chat-shares/c1?turn_id=t2");
  expect((testId("chat-share-submit") as HTMLButtonElement).disabled).toBe(true);

  await click(document.querySelector("#chat-share-people-c1"));
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await wait(350);
    await flush();
  };
  await type("a"); // 1 文字では問い合わせない
  expect(client.get).toHaveBeenCalledTimes(1);
  await type("us");
  expect(client.get.mock.calls.at(-1)?.[0]).toBe("/api/chat-shares/c1/candidates?keyword=us");
  expect(document.body.textContent).toContain("ほかにもあります");
  await click(document.querySelector('[role="option"]'));
  await click(testId("chat-share-submit"));
  expect(client.post).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("回答には資料やデータの内容が含まれることがあります");
  await click([...document.querySelectorAll("button")].filter((item) => item.textContent?.trim() === "共有する").at(-1));
  expect(client.post).toHaveBeenCalledWith("/api/chat-shares/c1/users", { user_uuids: ["u1"], turn_id: "t2" });
  expect(testId("chat-share-viewers")?.textContent).toContain("利用者 Auser-a・合成の部署");

  await click(document.querySelector('[aria-label="利用者 A の共有を取り消す"]'));
  expect(client.remove).toHaveBeenCalledWith("/api/chat-shares/c1/users/u1");
});

it("共有できない会話は理由を出し、いま見られる人の取り消しは残す", async () => {
  await render(
    <ChatShare
      api={asApi(api({ ...STATE, users: [PERSON], has_updates: true, blocked: "personal_documents" }))}
      conversationId="c1"
      turnId="t1"
    />
  );
  await click(testId("chat-share-open"));
  expect(document.body.textContent).toContain("個人用の資料を使った会話は共有できません。");
  expect([testId("chat-share-submit"), testId("chat-share-refresh")]).toEqual([null, null]);
  expect(button("取り消す")).toBeTruthy();
});

it("共有された会話は、押した時に読み、選ぶと名前と持ち主を渡す", async () => {
  const client = { get: vi.fn(async () => ({ items: [{ ...CHAT, shared_at: "2026-12-27T00:00:00Z" }], total: 1 })) };
  const onSelect = vi.fn();
  const onReceivedShown = vi.fn();
  await render(
    <ChatHistoryTabs api={asApi(client)} sharedChat={null} onSelect={onSelect} onReceivedShownChange={onReceivedShown}>
      自分の一覧
    </ChatHistoryTabs>
  );
  expect(client.get).not.toHaveBeenCalled();
  expect(onReceivedShown).toHaveBeenLastCalledWith(false);
  await click([...document.querySelectorAll('[role="tab"]')].at(-1));
  expect(onReceivedShown).toHaveBeenLastCalledWith(true);
  expect(host.textContent).not.toContain("自分の一覧");
  await click(testId("shared-chats-list")?.querySelector("button"));
  expect(onSelect).toHaveBeenCalledWith(CHAT);
});

it("取り消された会話は、前に読んだ中身を出さない", async () => {
  const get = vi.fn().mockResolvedValueOnce("前の中身").mockRejectedValue(new Error("会話が見つかりません。"));
  const node = (key: string) => (
    <SharedChatContent<string> key={key} api={asApi({ get })} chat={CHAT}>
      {(data) => data}
    </SharedChatContent>
  );
  await render(node("1"));
  expect(host.textContent).toBe("前の中身");
  await render(node("2"));
  expect(host.textContent).not.toContain("前の中身");
  expect(testId("shared-chat-error")).toBeTruthy();
});

it("作業状態から戻した値の形を確かめる", () => {
  expect([null, CHAT, {}, "c1", undefined].map(isSharedChatRef)).toEqual([true, true, false, false, false]);
});
