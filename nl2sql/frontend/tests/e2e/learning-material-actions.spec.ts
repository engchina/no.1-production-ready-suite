import { expect, test, type Page, type Route } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";

/**
 * 用語・同義語 / 共通ルールの読み込み・取込・書き出し（#7781・#7791）。2 つの画面は同じ hook と部品を使うので、同じ操作を両方で確かめる。
 * 初回の取得の失敗・読込と取込の競合・書き出しの失敗は nl2sql-workflows.spec.ts、ページ送りは glossary-rules-paging.spec.ts。
 */

const MATERIAL_URL = "**/api/nl2sql/legacy-learning-material";
const OLD = { glossary: { 旧用語: "OLD_TABLE.COL" }, rules: ["旧ルール"] };
const NEW = { glossary: { 新用語: "NEW_TABLE.COL" }, rules: ["新ルール"] };
const EMPTY = { glossary: {}, rules: [] };
const WORKBOOK = {
  name: "replacement.xlsx",
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  buffer: Buffer.from("fixture"),
};

const SCREENS = [
  {
    path: "/glossary-rules",
    importPath: "terms",
    fileId: "glossary-rules-panel-heading-file-input",
    preview: "glossary-terms-preview",
    exportLabel: "用語・同義語 Excel をダウンロード",
    skeleton: "glossary-terms-list-skeleton",
    operationError: "glossary-rules-operation-error",
    oldText: "旧用語",
    newText: "新用語",
    empty: "データがありません。",
    confirmText: "用語・同義語 1 件をすべて replacement.xlsx の内容に置き換えます。元に戻せません。",
    missingColumns: "取り込み可能な TERM/DEFINITION 列が見つかりません。",
    importedEmpty: "用語・同義語を 0 件取り込みました。",
    importedOne: "用語・同義語を 1 件取り込みました。",
  },
  {
    path: "/global-rules",
    importPath: "rules",
    fileId: "global-rules-file-input",
    preview: "global-rules-preview",
    exportLabel: "共通ルール Excel をダウンロード",
    skeleton: "global-rules-list-skeleton",
    operationError: "global-rules-operation-error",
    oldText: "旧ルール",
    newText: "新ルール",
    empty: "共通ルールがありません。",
    confirmText: "共通ルール 1 件をすべて replacement.xlsx の内容に置き換えます。元に戻せません。",
    missingColumns: "取り込み可能な RULE 列が見つかりません。",
    importedEmpty: "共通ルールを取り込みました。ルール 0 件。",
    importedOne: "共通ルールを取り込みました。ルール 1 件。",
  },
] as const;

function success(route: Route, data: unknown) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data, error_messages: [], warning_messages: [] }),
  });
}

function failure(route: Route, status: number, messages: string[]) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({ data: null, error_messages: messages, warning_messages: [] }),
  });
}

async function replaceWith(page: Page, fileId: string, confirmText: string, button: string) {
  await page.getByTestId(fileId).setInputFiles(WORKBOOK);
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(confirmText);
  await dialog.getByRole("button", { name: button, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

for (const screen of SCREENS) {
  test(`${screen.path} は置き換えを確認し、列の誤りでは前の内容を残し、0 件の Excel で空に戻せる (#3157)`, async ({ page }) => {
    await mockDatabaseGateReady(page);
    await page.route(MATERIAL_URL, (route) => success(route, OLD));
    let attempts = 0;
    await page.route(`${MATERIAL_URL}/${screen.importPath}/import`, (route) => {
      attempts += 1;
      if (attempts === 1) return failure(route, 400, [screen.missingColumns, "1 行目の見出しを確認してください。"]);
      return success(route, attempts === 2 ? EMPTY : NEW);
    });
    await page.goto(screen.path);
    const preview = page.getByTestId(screen.preview);
    await expect(preview).toContainText(screen.oldText);

    // キャンセルなら送らず、前の内容のまま。
    await replaceWith(page, screen.fileId, screen.confirmText, "キャンセル");
    expect(attempts).toBe(0);
    await expect(preview).toContainText(screen.oldText);

    // 列の誤りは、サーバーの案内をすべて操作の直下に出し、前の内容を残す。
    await replaceWith(page, screen.fileId, screen.confirmText, "置き換えて取り込む");
    await expect(page.getByTestId(screen.operationError)).toContainText(
      `${screen.missingColumns} 1 行目の見出しを確認してください。`
    );
    await expect(preview).toContainText(screen.oldText);

    // 見出しだけの Excel は 0 件への置き換え。前の失敗は消える。
    await replaceWith(page, screen.fileId, screen.confirmText, "置き換えて取り込む");
    await expect(page.getByText(screen.importedEmpty, { exact: true })).toBeVisible();
    await expect(page.getByText(screen.empty, { exact: true })).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect(page.getByTestId(screen.operationError).getByRole("alert")).toHaveCount(0);

    // 0 件と分かっているときは確認しない。取込の応答をそのまま出す（取り直さない）。
    await page.getByTestId(screen.fileId).setInputFiles(WORKBOOK);
    await expect(page.getByText(screen.importedOne, { exact: true })).toBeVisible();
    await expect(preview).toContainText(screen.newText);
    expect(attempts).toBe(3);
  });

  test(`${screen.path} の再取得は、失敗しても前の内容を残し、成功で入れ替える`, async ({ page }) => {
    await mockDatabaseGateReady(page);
    let reads = 0;
    await page.route(MATERIAL_URL, (route) => {
      reads += 1;
      if (reads === 1) return success(route, OLD);
      return reads === 2 ? failure(route, 500, ["再取得エラー"]) : success(route, NEW);
    });
    await page.goto(screen.path);
    const preview = page.getByTestId(screen.preview);
    const refresh = page.getByRole("button", { name: "最新情報を取得", exact: true });
    await expect(preview).toContainText(screen.oldText);

    // 1 回の操作で 1 回だけ読む（自動で取り直さない）。
    await refresh.click();
    await expect(page.getByRole("alert")).toContainText("再取得エラー");
    await expect(preview).toContainText(screen.oldText);
    await expect(refresh).toBeEnabled();
    expect(reads).toBe(2);

    await refresh.click();
    await expect(page.getByText("最新の状態に更新しました。", { exact: true })).toBeVisible();
    await expect(preview).toContainText(screen.newText);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(reads).toBe(3);
  });

  test(`${screen.path} は再取得の途中で離れると要求を中断し、成功を知らせず、戻ると読み直す`, async ({ page }) => {
    await mockDatabaseGateReady(page);
    let reads = 0;
    let hold = false;
    const held: Route[] = [];
    await page.route(MATERIAL_URL, (route) => {
      reads += 1;
      if (hold) {
        held.push(route);
        return;
      }
      return success(route, OLD);
    });
    await page.goto(screen.path);
    await expect(page.getByTestId(screen.preview)).toContainText(screen.oldText);

    hold = true;
    await page.getByRole("button", { name: "最新情報を取得", exact: true }).click();
    await expect.poll(() => held.length).toBe(1);
    const aborted = page.waitForEvent("requestfailed", (request) => request === held[0].request());
    // 画面の中で移る（ページごと読み直すと、中断したのがブラウザーか画面か分からない）。
    await page.evaluate(() => {
      window.history.pushState({}, "", "/sample-data");
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    await aborted;
    await expect(page.getByTestId(screen.preview)).toHaveCount(0);
    await expect(page.getByText("最新の状態に更新しました。", { exact: true })).toHaveCount(0);

    // 戻ったときは前の内容を使い回さず、最初の読み込みから始める。
    await page.goBack();
    await expect(page.getByTestId(screen.skeleton)).toBeVisible();
    await expect.poll(() => held.length).toBe(2);
    await success(held[1], NEW);
    await expect(page.getByTestId(screen.preview)).toContainText(screen.newText);
    expect(reads).toBe(3);
  });

  test(`${screen.path} の書き出しは、処理中も終わった後もフォーカスを押したボタンに残し、二重に送らない (#7791)`, async ({ page }) => {
    await mockDatabaseGateReady(page);
    await page.route(MATERIAL_URL, (route) => success(route, OLD));
    const held: Route[] = [];
    await page.route(`${MATERIAL_URL}/${screen.importPath}/export.xlsx`, (route) => {
      held.push(route);
    });
    await page.goto(screen.path);
    await expect(page.getByTestId(screen.preview)).toContainText(screen.oldText);

    const button = page.getByRole("button", { name: screen.exportLabel, exact: true });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => held.length).toBe(1);
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");

    await held[0].fulfill({ status: 200, contentType: WORKBOOK.mimeType, body: WORKBOOK.buffer });
    await expect(page.getByText("ファイルをダウンロードしました。", { exact: true })).toBeVisible();
    await expect(button).toBeFocused();
    expect(held).toHaveLength(1);
  });
}
