/**
 * 送った添付の確認（3 製品の e2e が共通で使う。#7123）。API の応答は合成の値を返す。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。確認は locator の `waitFor` の時間切れで失敗させる。
 */
import { measureHorizontalOverflow } from "./layout-checks";

interface Target {
  click: () => Promise<void>;
  count: () => Promise<number>;
  waitFor: (options?: { state: "attached" | "hidden" }) => Promise<void>;
  filter: (options: { hasText: string }) => Target;
  last: () => Target;
  getByRole: (role: "alertdialog" | "button" | "cell" | "heading", options?: { name?: string; exact?: boolean }) => Target;
  getByTestId: (testId: string) => Target;
}

interface MockRoute {
  request: () => { url: () => string; method: () => string };
  fulfill: (response: { json: unknown }) => Promise<void>;
}

type EvaluatePage = Parameters<typeof measureHorizontalOverflow>[0];

interface ScenarioPage extends EvaluatePage, Pick<Target, "getByRole" | "getByTestId"> {
  locator: (selector: string) => Target;
  keyboard: { press: (key: string) => Promise<void> };
}

const ROWS = 150;

/**
 * 送った添付の一覧・プレビュー・削除の応答を返す（製品の添付の mock の後に呼ぶ）。
 * 戻り値の `deleted` は、外した添付の id。
 */
export async function mockSentChatAttachments(
  page: { route: (url: RegExp, handler: (route: MockRoute) => Promise<void>) => Promise<unknown> },
  attachments: { attachment_id: string; file_name: string; kind: string; size_bytes: number }[],
  limits: Record<string, unknown>
) {
  const deleted: string[] = [];
  const json = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
  await page.route(/\/api\/chat-attachments(\?conversation_id=|\/)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const [, id, view] = url.pathname.match(/\/chat-attachments\/([^/]+)(?:\/(.+))?$/) ?? [];
    if (!id) {
      const items = attachments.filter((item) => !deleted.includes(item.attachment_id));
      await route.fulfill(json({ items, limits: { ...limits, enabled: true } }));
    } else if (request.method() === "DELETE") {
      deleted.push(id);
      await route.fulfill(json({ deleted: true }));
    } else if (view === "preview") {
      await route.fulfill(
        json({
          attachment_id: id,
          file_name: attachments.find((item) => item.attachment_id === id)?.file_name,
          view: "table",
          extracted: true,
          pages: [],
          pages_truncated: false,
          tables: [{ name: "表", columns: ["番号", "品目", "金額", "備考"], row_count: ROWS }],
          has_text: false,
          warnings: ["rows_truncated"],
        })
      );
    } else {
      const offset = Number(url.searchParams.get("offset"));
      const count = Math.min(Number(url.searchParams.get("limit")), ROWS - offset);
      const rows = Array.from({ length: count }, (_, index) => [offset + index + 1, "合成の品目", 1200, null]);
      await route.fulfill(json({ rows, offset, total: ROWS }));
    }
  });
  return { deleted };
}

/** ファイル名を押して中身を見て、閉じて戻り、確認してから外す。 */
export async function checkSentChatAttachment(page: ScenarioPage, fileName: string) {
  const chip = page.locator("[data-chat-attachment]").filter({ hasText: fileName }).last();
  await chip.getByRole("button", { name: fileName, exact: true }).click();
  const preview = page.getByTestId("chat-attachment-preview");
  await preview.getByRole("heading", { name: fileName }).waitFor();
  await preview
    .getByTestId("chat-attachment-preview-notes")
    .filter({ hasText: "途中までを読み取りました。" })
    .waitFor();
  await preview.getByRole("cell", { name: "100", exact: true }).waitFor({ state: "attached" });
  await preview.getByRole("button", { name: "次へ" }).click();
  await preview.getByRole("cell", { name: String(ROWS), exact: true }).waitFor({ state: "attached" });
  const overflow = await measureHorizontalOverflow(page);
  if (overflow > 0) throw new Error(`プレビューを開いた画面が横に ${overflow}px あふれています`);
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "hidden" });
  // 閉じたら、開いたファイル名のボタンへフォーカスが戻る。
  await page.locator("[data-chat-attachment] button:focus").filter({ hasText: fileName }).waitFor();

  await chip.getByRole("button", { name: `${fileName} を外す` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "外す", exact: true }).click();
  const removed = page.locator('[data-chat-attachment][data-status="unavailable"]').filter({ hasText: fileName });
  await removed.filter({ hasText: "利用できません" }).waitFor();
  if (await removed.getByRole("button").count()) throw new Error("外した添付に操作が残っています");
}
