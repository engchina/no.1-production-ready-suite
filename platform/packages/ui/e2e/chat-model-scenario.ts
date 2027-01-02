/**
 * チャットで選ぶ回答のモデルの操作（3 製品の e2e が共通で使う。#7234）。値はすべて合成。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。確かめる式は各製品の spec に書く。
 */
import { openChatSettings, type NarrowChatPage } from "./chat-narrow-scenario";

interface ModelLocator {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  getByRole(role: "combobox"): ModelLocator;
}
interface ModelRequest {
  postDataJSON(): unknown;
}
interface ModelPage<R extends ModelRequest> extends NarrowChatPage {
  route(url: string, handler: (route: { fulfill(response: { json: unknown }): Promise<void> }) => Promise<void>): Promise<unknown>;
  getByTestId(id: string): ModelLocator;
  getByRole(role: "option" | "textbox" | "button", options: { name: string; exact: boolean }): ModelLocator;
  waitForRequest(predicate: (request: R) => boolean): Promise<R>;
}

const MODELS = [
  { model_id: "model-a", display_name: "モデル A" },
  { model_id: "model-b", display_name: "モデル B" },
];

/** 選べるモデル（`count` 件）。 */
export async function mockChatModels<R extends ModelRequest>(page: ModelPage<R>, count = MODELS.length) {
  await page.route("**/api/chat-models", (route) =>
    route.fulfill({ json: { data: MODELS.slice(0, count), error_messages: [], warning_messages: [] } }),
  );
}

export async function chooseChatModel<R extends ModelRequest>(page: ModelPage<R>, name: string) {
  await openChatSettings(page);
  await page.getByTestId("chat-model-row").getByRole("combobox").click();
  await page.getByRole("option", { name, exact: true }).click();
}

/** 質問を送り、送信の要求の本文を返す。 */
export async function sendAndReadBody<R extends ModelRequest>(page: ModelPage<R>, isSend: (request: R) => boolean) {
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の質問");
  const [request] = await Promise.all([
    page.waitForRequest(isSend),
    page.getByRole("button", { name: "送信", exact: true }).click(),
  ]);
  return request.postDataJSON() as Record<string, unknown>;
}
