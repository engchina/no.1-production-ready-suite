/**
 * 会話の共有（D-7303）の API の代わりと操作。3 製品の e2e が共通で使う。値はすべて合成。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
import { historySearchField } from "./chat-history-search-scenario";
import { hasChatMenu, type NarrowChatPage } from "./chat-narrow-scenario";

interface MockRoute {
  request: () => { url: () => string; method: () => string; postDataJSON: () => unknown };
  fulfill: (response: { status?: number; json?: unknown }) => Promise<void>;
}
interface RoutePage {
  route: (url: RegExp, handler: (route: MockRoute) => Promise<void>) => Promise<unknown>;
}
/** 製品の Playwright の Locator（`expect` に渡せるように、型は製品のものをそのまま使う）。 */
interface Element<L> {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  evaluate<T>(callback: (element: HTMLElement) => T): Promise<T>;
  getAttribute(name: string): Promise<string | null>;
  getByRole(role: "button" | "combobox" | "option" | "tab" | "searchbox" | "listitem", options?: { name?: string | RegExp; exact?: boolean }): L;
  getByTestId(id: string): L;
  getByText(text: string, options?: { exact?: boolean }): L;
  first(): L;
  locator(selector: string): L;
  filter(options: { hasText: string }): L;
}
interface ChatPage<L> {
  keyboard: { press(key: string): Promise<void> };
  getByTestId(id: string): L;
  getByRole(role: "alertdialog" | "textbox" | "button" | "option" | "combobox", options?: { name?: string | RegExp; exact?: boolean }): L;
  getByText(text: string, options?: { exact?: boolean }): L;
}
type Expect<L> = (value: L) => {
  toHaveCount(count: number): Promise<void>;
  toContainText(text: string): Promise<void>;
  toHaveValue(value: string): Promise<void>;
  toBeVisible(): Promise<void>;
  toBeHidden(): Promise<void>;
  toBeFocused(): Promise<void>;
  toBeEnabled(): Promise<void>;
  toBeDisabled(): Promise<void>;
};

const PEOPLE = [
  ["user-a", "合成 花子", "sample-hanako", "総務部"],
  ["user-b", "合成 太郎", "sample-taro", "経理部"],
  ["user-c", "合成 次郎", "sample-jiro", ""],
].map(([user_uuid, display_name, login_user_id, affiliation]) => ({ user_uuid, display_name, login_user_id, affiliation }));
const SHARED_AT = "2026-12-26T01:00:00Z";
/** 一覧に出す「共有された会話」（2 件目は中身も返す）。 */
export const RECEIVED_CHATS = Array.from({ length: 12 }, (_, index) => ({
  conversation_id: `shared-${index + 1}`,
  title: index === 1 ? "共有された合成の会話" : `合成の確認 ${index + 1}`,
  owner_name: PEOPLE[index % 2].display_name,
  shared_at: new Date(Date.parse(SHARED_AT) - index * 3_600_000).toISOString(),
}));
export const RECEIVED_CHAT = RECEIVED_CHATS[1];

/** 共有の API。`detail` は製品の「共有された会話」の中身。戻り値に受け取った要求（`METHOD path`）と状態を残す。 */
export async function mockChatSharing(page: RoutePage, detail: unknown) {
  const state = {
    users: [PEOPLE[1]] as typeof PEOPLE,
    hasUpdates: true,
    blocked: null as string | null,
    received: RECEIVED_CHATS,
    revoked: false,
    requests: [] as { call: string; body?: unknown }[],
  };
  const failure = (status: number, message: string) => ({
    status,
    json: { data: null, error_messages: [message], warning_messages: [] },
  });
  await page.route(/\/api\/(chat-shares|shared-chats)/, async (route) => {
    const request = route.request();
    const [url, method] = [new URL(request.url()), request.method()];
    const envelope = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    const body = method === "POST" ? (request.postDataJSON() as { user_uuids?: string[] }) : undefined;
    state.requests.push({ call: `${method} ${url.pathname}`, ...(body ? { body } : {}) });
    if (url.pathname === "/api/shared-chats") return envelope({ items: state.received, total: state.received.length });
    if (url.pathname.startsWith("/api/shared-chats/")) {
      return state.revoked ? route.fulfill(failure(404, "会話が見つかりません。")) : envelope(detail);
    }
    if (url.pathname.endsWith("/candidates")) {
      const keyword = url.searchParams.get("keyword") ?? "";
      const ids = state.users.map((user) => user.user_uuid);
      const items = PEOPLE.filter(
        (user) => !ids.includes(user.user_uuid) && Object.values(user).some((value) => value.includes(keyword)),
      );
      return envelope({ items, has_more: false });
    }
    if (method === "DELETE") {
      state.users = state.users.filter((user) => !url.pathname.endsWith(user.user_uuid));
      return envelope(null);
    }
    if (url.pathname.endsWith("/refresh")) state.hasUpdates = false;
    if (body?.user_uuids) state.users = [...state.users, ...PEOPLE.filter((user) => body.user_uuids?.includes(user.user_uuid))];
    return envelope({
      users: state.users,
      max_users: 50,
      shared_at: state.users.length ? SHARED_AT : null,
      has_updates: state.users.length > 0 && state.hasUpdates,
      blocked: state.blocked,
    });
  });
  return state;
}

/** 相手を探して共有し、更新し、取り消す。`capture` は撮影の節目。 */
export async function shareAndRevokeChat<L extends Element<L>>(
  page: ChatPage<L> & NarrowChatPage,
  expect: Expect<L>,
  { capture }: { capture?: (name: string) => Promise<void> } = {},
) {
  // 狭い画面では「会話の操作」の項目（#7676）。閉じた後は、開いたボタンに戻る。
  const narrow = await hasChatMenu(page);
  const open = page.getByTestId(narrow ? "chat-menu-trigger" : "chat-share-open");
  await open.click();
  if (narrow) await page.getByTestId("chat-share-open").click();
  const panel = page.getByTestId("chat-share-panel");
  await expect(panel.getByTestId("chat-share-viewers").getByRole("listitem")).toHaveCount(1);
  await expect(panel.getByTestId("chat-share-submit")).toBeDisabled();
  await panel.getByRole("button", { name: /^見せる相手/ }).click();
  await page.getByRole("combobox", { name: /見せる相手/ }).fill("合成");
  await expect(page.getByRole("option", { name: /合成 花子/ })).toBeVisible();
  await capture?.("search");
  await page.getByRole("option", { name: /合成 花子/ }).click();
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await capture?.("panel");

  // 共有の前に、回答に資料やデータの内容が含まれることを確かめる。
  await panel.getByTestId("chat-share-submit").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("回答には資料やデータの内容が含まれることがあります。");
  await capture?.("confirm");
  await dialog.getByRole("button", { name: "共有する" }).click();
  await expect(panel.getByTestId("chat-share-viewers").getByRole("listitem")).toHaveCount(2);

  await panel.getByTestId("chat-share-refresh").click();
  await dialog.getByRole("button", { name: "共有を更新" }).click();
  await expect(panel.getByTestId("chat-share-refresh")).toHaveCount(0);
  await capture?.("shared");

  await panel.getByRole("button", { name: "合成 太郎 の共有を取り消す" }).click();
  await expect(panel.getByTestId("chat-share-viewers").getByRole("listitem")).toHaveCount(1);
  await expect(panel.getByTestId("chat-share-viewers")).toContainText("合成 花子");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(open).toBeFocused();
}

/** 会話の履歴の「共有された会話」から開き、閲覧だけの画面にする。 */
export async function openReceivedChat<L extends Element<L>>(
  page: ChatPage<L>,
  expect: Expect<L>,
  { capture, prefix = "" }: { capture?: (name: string) => Promise<void>; /** 履歴の testid の接頭辞（NL2SQL は `sql-`）。 */ prefix?: string } = {},
) {
  const toggle = page.getByTestId(`${prefix}chat-history-toggle`);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const history = page.getByTestId(`${prefix}chat-history`);
  await history.getByRole("tab", { name: "共有された会話" }).click();
  const list = history.getByTestId("shared-chats-list");
  await expect(list).toContainText(RECEIVED_CHAT.owner_name);
  // 操作の無い行でも、会話名と補足の左端をそろえる（#7510）。
  const offsets = await list.getByRole("button", { name: RECEIVED_CHAT.title }).evaluate((row) => {
    const lefts = Array.from(row.children, (line) => line.getBoundingClientRect().left);
    return lefts.map((left) => Math.round(left - lefts[0]));
  });
  if (offsets.join() !== "0,0") throw new Error(`共有された会話の行の左端がそろっていません: ${offsets.join()}`);
  await capture?.("received");
  await list.getByText(RECEIVED_CHAT.title, { exact: true }).click();
  await expect(page.getByTestId("shared-chat-turn")).toHaveCount(2);
  await expect(page.getByText(`${RECEIVED_CHAT.owner_name} さんの会話です（閲覧のみ）`, { exact: true })).toBeVisible();
  // 続きの質問・共有・書き出し・やり直し・評価は出さない。
  await expect(page.getByRole("textbox", { name: "質問", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("chat-share-open")).toHaveCount(0);
  for (const name of [/ダウンロード/, "編集してやり直す", /^解決し/])
    await expect(page.getByRole("button", { name })).toHaveCount(0);
  await capture?.("viewer");
}

/**
 * 検索は自分の会話だけのもの（#7301・D-7303）。検索したまま「共有された会話」へ替えて開き、戻って検索の結果から自分の会話を開く。
 * `mockChatHistorySearch` に、前後の文が `excerpt` の `query` の結果を入れておく。
 */
export async function searchOnlyOwnChats<L extends Element<L>>(
  page: ChatPage<L>,
  expect: Expect<L>,
  { query, excerpt, prefix = "", capture }: { query: string; excerpt: string; prefix?: string; capture?: (name: string) => Promise<void> },
) {
  const toggle = page.getByTestId(`${prefix}chat-history-toggle`);
  const history = page.getByTestId(`${prefix}chat-history`);
  const openHistory = async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  };
  const field = historySearchField(history);
  const found = history.getByRole("listitem").filter({ hasText: excerpt });
  await openHistory();
  await field.fill(query);
  await expect(found).toHaveCount(1);
  await expect(history.getByText(RECEIVED_CHAT.title, { exact: true })).toHaveCount(0);
  const allPeriod = history.getByText("全期間", { exact: true });
  await expect(allPeriod).toBeVisible();
  await capture?.("search");

  // 「共有された会話」には検索欄を出さず、検索語でも絞らない。
  const allReceived = async () => {
    await expect(field).toHaveCount(0);
    await expect(found).toHaveCount(0);
    // 見出しの期間も、検索していないときの表示に戻す。
    await expect(allPeriod).toHaveCount(0);
    await expect(history.getByText("最近 90 日", { exact: true })).toBeVisible();
    await expect(history.getByTestId("shared-chats-list").getByRole("listitem")).toHaveCount(RECEIVED_CHATS.length);
  };
  await history.getByRole("tab", { name: "共有された会話" }).click();
  await allReceived();
  await capture?.("received");
  await openReceivedChat(page, expect, { prefix });

  // 戻ると検索はそのまま。共有された会話を見ている間は、自分の会話のどの行も「開いている会話」にしない。
  await openHistory();
  await allReceived();
  await history.getByRole("tab", { name: /^(自分の|すべての)会話$/ }).click();
  await expect(field).toHaveValue(query);
  await expect(allPeriod).toBeVisible();
  await expect(found).toHaveCount(1);
  await expect(history.locator("[aria-current]")).toHaveCount(0);
  await found.getByRole("button").first().click();
  await expect(page.getByTestId("shared-chat-turn")).toHaveCount(0);
}
