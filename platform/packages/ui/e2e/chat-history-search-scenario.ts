/**
 * 会話の履歴の検索（3 製品と DB 管理チャットで同じ部品・同じ API の形。#7301）の偽の API と、共通の手順。値はすべて合成。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
interface MockRoute {
  request: () => { url: () => string; postDataJSON: () => unknown };
  fulfill: (response: { json: unknown }) => Promise<void>;
}
interface RoutePage {
  route: (url: (url: URL) => boolean, handler: (route: MockRoute) => Promise<void>) => Promise<unknown>;
}
/** 製品の Playwright の Locator（`expect` に渡せるように、型は製品のものをそのまま使う）。 */
interface Element<L> {
  fill(value: string): Promise<void>;
  click(): Promise<void>;
  first(): L;
  evaluate<R>(read: (element: HTMLElement) => R): Promise<R>;
  locator(selector: string): L;
  filter(options: { hasText: string }): L;
  getByText(text: string, options?: { exact?: boolean }): L;
  getByRole(role: "searchbox" | "listitem", options?: { name?: string }): L;
}
type Expect<L> = (value: L) => {
  toHaveValue(value: string): Promise<void>;
  toHaveText(text: string): Promise<void>;
  toBeVisible(): Promise<void>;
};

export interface ChatHistorySearchRow {
  item: Record<string, unknown>;
  titleRanges?: [number, number][];
  excerpt?: string;
  excerptRanges?: [number, number][];
  itemId?: string;
}

/** `path` は一覧の API。`rows` は検索語ごとの結果（無い語は 0 件）。`delayMs` で語ごとに応答を遅らせる。 */
export async function mockChatHistorySearch(
  page: RoutePage,
  path: string,
  rows: Record<string, ChatHistorySearchRow[]>,
  delayMs: Record<string, number> = {},
) {
  const calls: { query: string; url: string }[] = [];
  await page.route(
    (url) => url.pathname === `${path}/search`,
    async (route) => {
      const url = new URL(route.request().url());
      const { query } = route.request().postDataJSON() as { query: string };
      calls.push({ query, url: url.search });
      if (delayMs[query]) await new Promise((resolve) => setTimeout(resolve, delayMs[query]));
      const items = (rows[query] ?? []).map((row) => ({
        ...row.item,
        match: {
          title_ranges: row.titleRanges ?? [],
          excerpt: row.excerpt ?? "",
          excerpt_ranges: row.excerptRanges ?? [],
          item_id: row.itemId ?? null,
        },
      }));
      const data = { items, total: items.length, limit: 100, offset: 0, has_next: false, history_days: 0 };
      // 語を変えて取り消された要求には返せない。
      await route.fulfill({ json: { data, error_messages: [], warning_messages: [] } }).catch(() => undefined);
    },
  );
  return calls;
}

export const historySearchField = <L extends Element<L>>(history: L) =>
  history.getByRole("searchbox", { name: "会話名・質問・回答で検索" });

/**
 * 共通の手順: 検索している間の表示が一覧の幅に収まる（#7356）→ 検索して強調と前後の文を出す → 遅れて届いた前の語の結果で上書きしない → 一致なしと「検索語をクリア」。
 * 最後は `query` の結果を出した状態で返す。
 */
export async function checkChatHistorySearch<L extends Element<L>>(
  expect: Expect<L>,
  history: L,
  { query, slowQuery, slowMs, excerpt, listTitle }: { query: string; slowQuery: string; slowMs: number; excerpt: string; listTitle: string },
) {
  const field = historySearchField(history);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await expect(history.getByText("最近 90 日", { exact: true })).toBeVisible();
  await field.fill("一致しない語");
  await expect(history.getByText("「一致しない語」に一致する会話がありません")).toBeVisible();
  await history.getByText("検索語をクリア", { exact: true }).click();
  await expect(field).toHaveValue("");
  await expect(history.getByRole("listitem").filter({ hasText: listTitle }).first()).toBeVisible();

  await field.fill(slowQuery);
  // 前の一覧に重ねる「検索しています」が潰れず、一覧の幅を使って 1 行に収まる（#7356）。
  const refreshing = await history.locator("[data-processing-label]").evaluate((element) => {
    const frame = element.closest<HTMLElement>("[data-processing-placement]")!;
    const list = frame.closest("div.relative")!.querySelector("ul")!;
    return {
      widthRatio: frame.getBoundingClientRect().width / list.getBoundingClientRect().width,
      lines: element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight),
      overflow: frame.scrollWidth - frame.clientWidth,
    };
  });
  if (refreshing.widthRatio < 0.9 || refreshing.lines > 1.5 || refreshing.overflow > 1) {
    throw new Error(`検索している間の表示が一覧の幅に収まらない: ${JSON.stringify(refreshing)}`);
  }
  await field.fill(query);
  const row = history.getByRole("listitem").filter({ hasText: excerpt });
  await expect(row).toBeVisible();
  await expect(row.locator("mark").first()).toHaveText(query);
  // 期間の外も探すので、期間の補足を変える。
  await expect(history.getByText("全期間", { exact: true })).toBeVisible();
  // 前の語の応答が後から届いても、今の語の結果のまま。
  await wait(slowMs);
  await expect(row).toBeVisible();
}
