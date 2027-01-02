/**
 * チャットの「ダウンロード」（Word / Excel。#7302）の API の代わりと操作。3 製品の e2e が共通で使う。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
import { hasChatMenu, type NarrowChatPage } from "./chat-narrow-scenario";

interface MockRoute {
  request: () => { url: () => string };
  fulfill: (response: { status?: number; json?: unknown; body?: string; headers?: Record<string, string> }) => Promise<void>;
}
interface Element {
  click(): Promise<void>;
  evaluate<T>(callback: (element: HTMLElement) => T): Promise<T>;
}
interface DownloadPage extends NarrowChatPage {
  route: (url: RegExp, handler: (route: MockRoute) => Promise<void>) => Promise<unknown>;
  getByRole(role: "menuitem", options: { name: string; exact: boolean }): Element;
  getByTestId(id: string): Element;
  waitForEvent(event: "download"): Promise<{ suggestedFilename(): string }>;
}

/** 書き出しの API を合成のファイルで返す。戻り値は要求の path と query（届いた順）。`fail` の間は 500。 */
export async function mockChatDownloads(page: DownloadPage) {
  const state = { requests: [] as string[], fail: false };
  await page.route(/\/api\/.*\/export\?/, async (route) => {
    const url = new URL(route.request().url());
    state.requests.push(`${url.pathname}${url.search}`);
    if (state.fail) {
      return route.fulfill({ status: 500, json: { data: null, error_messages: ["作れませんでした。"], warning_messages: [] } });
    }
    const format = url.searchParams.get("format");
    const name = encodeURIComponent(`合成の会話.${format}`);
    return route.fulfill({
      body: "PK",
      headers: { "Content-Disposition": `attachment; filename="download.${format}"; filename*=UTF-8''${name}` },
    });
  });
  return state;
}

/** ボタンのメニューから形式を選び、保存したファイルの名前を返す。 */
export async function downloadChat(page: DownloadPage, button: Element, format: "Word" | "Excel") {
  await button.click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: format, exact: true }).click();
  return (await downloaded).suggestedFilename();
}

/** 会話全体を保存する。狭い画面では「会話の操作」の項目（#7676）。`prefix` は `ChatLayout` の testid の接頭辞。 */
export async function downloadConversation(page: DownloadPage, format: "Word" | "Excel", prefix = "chat") {
  if (!(await hasChatMenu(page, prefix))) return downloadChat(page, page.getByTestId("chat-download-conversation"), format);
  await page.getByTestId(`${prefix}-menu-trigger`).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: `会話 ${format} をダウンロード`, exact: true }).click();
  return (await downloaded).suggestedFilename();
}

/** 1 回答のボタンが見出し「回答」と同じ行の右端にあり、見出しに重ならないか。 */
export function answerDownloadPlacement(button: Element) {
  return button.evaluate((element) => {
    const heading = element.closest("section")?.querySelector('[data-testid="chat-answer-heading"]');
    const section = element.closest("section");
    if (!heading || !section) return null;
    const [box, title, area] = [element, heading, section].map((item) => item.getBoundingClientRect());
    return {
      sameRow: Math.abs((box.top + box.bottom) / 2 - (title.top + title.bottom) / 2) < 2,
      rightEnd: Math.abs(area.right - box.right) < 2,
      separate: title.right <= box.left,
    };
  });
}
