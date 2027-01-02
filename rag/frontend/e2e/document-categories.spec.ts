import { sentencesPattern } from "../../../platform/packages/ui/e2e/sentence-wrap-fixture";
import AxeBuilder from "@axe-core/playwright";

import { expect, test, type Page, type Route } from "./fixtures/test";

import { apiEnvelope, expectNoPageOverflow, mockLocalAuth } from "./_helpers";

// #2131: 文書の分類（大分類 → 中分類 → 小分類）の一覧の管理。作成・名前の変更・並べ替え・削除はその場で保存する。
// #2141: 段ごとの列（カラムブラウザ）で見る。desktop は 3 列、375px は 1 列ずつ（戻るで上の段へ）。
// #7065: 検索は 3 列のまま列の中を絞り込む。列は広い画面で画面の下端まで使う。
// 名前は合成の値（業務の名前を使わない）。

type Node = {
  id: string;
  name: string;
  level: number;
  parent_id: string | null;
  document_count: number;
  children: Node[];
};

function category(id: string, name: string, level: number, parent: string | null, children: Node[] = []): Node {
  return { id, name, level, parent_id: parent, document_count: 0, children };
}

/** 分類の一覧の API を、状態を持つ mock にする（作成・名前の変更・並べ替え・削除を反映する）。 */
async function mockCategories(page: Page, tree?: Node[]) {
  const state = {
    tree: tree ?? [
      category("l1", "10_業務A", 1, null, [category("m1", "種別X", 2, "l1")]),
      category("l2", "20_業務B", 1, null),
    ],
    requests: [] as { method: string; path: string; body: unknown }[],
  };
  if (!tree) {
    state.tree[0].document_count = 2;
    state.tree[0].children[0].document_count = 2;
  }
  const find = (nodes: Node[], id: string): Node[] | undefined => {
    for (const node of nodes) {
      if (node.id === id) return nodes;
      const found = find(node.children, id);
      if (found) return found;
    }
    return undefined;
  };
  let next = 1;
  const handler = async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body = request.postData() ? request.postDataJSON() : null;
    state.requests.push({ method: request.method(), path, body });
    const id = path.split("/")[3];
    if (request.method() === "POST" && path === "/api/document-categories") {
      const { parent_id: parentId, name } = body as { parent_id: string | null; name: string };
      const siblings = parentId ? find(state.tree, parentId)!.find((node) => node.id === parentId)!.children : state.tree;
      if (siblings.some((node) => node.name === name)) {
        return route.fulfill({
          status: 409,
          json: {
            data: null,
            error_messages: ["同じ分類の下に同じ名前の分類があります。"],
            warning_messages: [],
          },
        });
      }
      const level = parentId ? find(state.tree, parentId)!.find((node) => node.id === parentId)!.level + 1 : 1;
      siblings.push(category(`new-${next++}`, name, level, parentId));
      return route.fulfill({ status: 201, json: apiEnvelope(state.tree) });
    }
    if (request.method() === "PATCH") {
      const node = find(state.tree, id)!.find((item) => item.id === id)!;
      node.name = (body as { name: string }).name;
      return route.fulfill({ json: apiEnvelope({ updated_document_count: node.document_count }) });
    }
    if (request.method() === "POST" && path.endsWith("/move")) {
      const siblings = find(state.tree, id)!;
      const index = siblings.findIndex((node) => node.id === id);
      const target = index + ((body as { direction: string }).direction === "up" ? -1 : 1);
      [siblings[index], siblings[target]] = [siblings[target], siblings[index]];
      return route.fulfill({ json: apiEnvelope(state.tree) });
    }
    if (request.method() === "DELETE") {
      const siblings = find(state.tree, id)!;
      const node = siblings.find((item) => item.id === id)!;
      if (node.children.length || node.document_count) {
        return route.fulfill({
          status: 409,
          json: {
            data: null,
            error_messages: ["この分類は削除できません（2 件の文書が使っています）。先に下の分類を削除するか、文書の分類を変えてください。"],
            warning_messages: [],
          },
        });
      }
      siblings.splice(siblings.indexOf(node), 1);
      return route.fulfill({ json: apiEnvelope(state.tree) });
    }
    return route.fulfill({ json: apiEnvelope(state.tree) });
  };
  await page.route("**/api/document-categories", handler);
  await page.route("**/api/document-categories/**", handler);
  return state;
}

async function openActions(page: Page, id: string) {
  await page.getByTestId(`document-category-actions-${id}`).getByRole("button").first().click();
}

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
});

/** 表示中の列（狭い画面では 1 列だけ出す）。 */
function column(page: Page, level: number) {
  return page.getByTestId(`document-category-column-${level}`);
}

/** 行の選択のボタン（行の操作メニューのボタンとは別）。 */
function rowButton(page: Page, id: string) {
  return page.getByTestId(`document-category-${id}`).locator("[data-column-browser-row]");
}

function rows(page: Page, level: number) {
  return column(page, level).locator("li[data-testid^='document-category-']");
}

test("段ごとの列で階層をたどり、作成・名前の変更・並べ替え・削除ができる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === "mobile";
  const state = await mockCategories(page);
  await page.goto("/document-categories");

  await expect(page.getByRole("heading", { name: "文書の分類", level: 1 })).toBeVisible();
  await expect(page.getByRole("group", { name: "文書の分類の階層" })).toBeVisible();
  // 大分類の列。行に下の段の数と文書の数を文字で示す。
  await expect(column(page, 1).getByRole("heading", { name: /^大分類/ })).toContainText("2 件");
  await expect(page.getByTestId("document-category-l1")).toContainText("10_業務A");
  await expect(page.getByTestId("document-category-l1")).toContainText("中分類 1 · 文書 2 件");
  // 上の段を選ぶまで、右の列は案内だけ（狭い画面では出さない）。
  if (mobile) await expect(column(page, 2)).toBeHidden();
  else await expect(column(page, 2)).toContainText("大分類を選ぶと、その下の中分類を表示します。");
  await expect(page.getByRole("toolbar").or(page.getByTestId("document-category-toolbar"))).toContainText("全 3 件");

  // 大分類を追加する（同じ名前は理由を欄の下に出す）。
  await column(page, 1).getByRole("button", { name: "大分類を追加" }).click();
  const largeName = page.getByRole("textbox", { name: "新しい大分類の名前" });
  await expect(largeName).toBeFocused();
  await largeName.fill("20_業務B");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.getByText("同じ分類の下に同じ名前の分類があります。", { exact: true })).toBeVisible();
  await largeName.fill("30_業務C");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.getByTestId("document-category-new-1")).toContainText("30_業務C");
  expect(state.requests.filter((item) => item.method === "POST").at(-1)?.body).toEqual({
    parent_id: null,
    name: "30_業務C",
  });

  // 並べ替え: 2 番目の大分類を上へ。先頭の「上へ移動」は押せない。
  await openActions(page, "l2");
  await page.getByRole("menuitem", { name: "上へ移動" }).click();
  await expect(rows(page, 1).first()).toHaveAttribute("data-testid", "document-category-l2");
  // 動かした行のメニューにフォーカスが残る（#7838）。
  await expect(page.getByTestId("document-category-actions-l2-trigger")).toBeFocused();
  await openActions(page, "l2");
  await expect(page.getByRole("menuitem", { name: "上へ移動" })).toBeDisabled();
  await page.keyboard.press("Escape");

  // 下に分類が無く、文書も使っていない分類は、確認して削除する。
  await openActions(page, "new-1");
  await page.getByRole("menuitem", { name: "削除" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("この分類を一覧から削除します。");
  await expect(page.getByRole("alertdialog")).not.toContainText("文書の分類の値");
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  await expect(page.getByTestId("document-category-new-1")).toHaveCount(0);

  // 大分類を選ぶと、右の列にその下の中分類を出す。選んだ位置は URL に残す。
  await rowButton(page, "l1").click();
  await expect(page).toHaveURL(/[?&]large=l1/);
  await expect(rowButton(page, "l1")).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(column(page, 2).getByRole("heading", { name: /^10_業務A の中分類/ })).toContainText("1 件");
  await expect(page.getByTestId("document-category-m1")).toContainText("小分類 0 · 文書 2 件");
  if (mobile) {
    // 狭い画面は 1 列ずつ。上の段へは戻るボタンで戻る。
    await expect(column(page, 1)).toBeHidden();
    await expect(column(page, 2).getByRole("button", { name: "大分類に戻る" })).toBeVisible();
  } else {
    await expect(column(page, 1)).toBeVisible();
    await expect(column(page, 3)).toContainText("中分類を選ぶと、その下の小分類を表示します。");
  }

  // 中分類を選び、その下に小分類を追加する（小分類は最下段なので、下の段の数を出さない）。
  await rowButton(page, "m1").click();
  await expect(page).toHaveURL(/[?&]middle=m1/);
  await expect(column(page, 3)).toContainText("小分類がまだありません");
  await column(page, 3).getByRole("button", { name: "小分類を追加" }).click();
  await page.getByRole("textbox", { name: "新しい小分類の名前" }).fill("項目1");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.getByTestId("document-category-new-2")).toContainText("文書 0 件");
  await expect(page.getByTestId("document-category-new-2")).not.toContainText("小分類 0");
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("document-categories-columns.png"), fullPage: true });

  // 名前を変える（使っている文書の分類も変わることを知らせる）。狭い画面は中分類の列へ戻ってから。
  if (mobile) await column(page, 3).getByRole("button", { name: "中分類に戻る" }).click();
  await openActions(page, "m1");
  await page.getByRole("menuitem", { name: "名前を変更" }).click();
  const rename = page.getByRole("textbox", { name: "中分類の名前" });
  await expect(rename).toHaveValue("種別X");
  await rename.fill("種別Y");
  await page.getByRole("button", { name: "名前を保存" }).click();
  await expect(page.getByText("名前を変更しました（2 件の文書の分類も変えました）。")).toBeVisible();
  await expect(page.getByTestId("document-category-m1")).toContainText("種別Y");

  // 再読込しても同じ位置を開く。
  await page.reload();
  await expect(column(page, 2).getByRole("heading", { name: /10_業務A の中分類/ })).toBeVisible();
  await expectNoPageOverflow(page);
});

// #7076: 削除できない分類は「削除」を押せず、理由と先にすることをメニューの中に出す。
for (const { name, children, documents, reason } of [
  { name: "下に分類がある", children: 1, documents: 0, reason: "先にこの分類の中分類 1 件を削除してください。" },
  {
    name: "文書が使っている",
    children: 0,
    documents: 2,
    reason: "2 件の文書が使っています。先に文書の分類を変えてください。",
  },
  {
    name: "下に分類があり文書も使っている",
    children: 1,
    documents: 2,
    reason: "2 件の文書が使っています。先に文書の分類を変え、この分類の中分類 1 件を削除してください。",
  },
]) {
  test(`${name}分類は「削除」を押せず、理由がキーボードでも届く`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    const state = await mockCategories(page);
    state.tree[0].document_count = documents;
    if (!children) state.tree[0].children = [];
    await page.goto("/document-categories");
    await openActions(page, "l1");

    const item = page.getByRole("menuitem", { name: "削除" });
    await expect(item).toBeDisabled();
    await expect(item).toHaveAccessibleDescription(sentencesPattern(reason));
    const text = page.getByText(reason);
    await expect(text).toBeInViewport({ ratio: 0.9 });
    // End で最後の項目（削除）へ届く。Enter・クリックでは何も起きず、メニューも閉じない。
    await page.keyboard.press("End");
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    await item.click({ force: true });
    await expect(text).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(state.requests.filter((request) => request.method === "DELETE")).toEqual([]);
    const axe = await new AxeBuilder({ page }).include('[role="menu"]').analyze();
    expect(axe.violations).toEqual([]);
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("document-categories-delete-blocked.png") });
  });
}

test("検索で一部の中分類だけを出していても、削除できない理由には全部の数を出す", async ({ page }) => {
  const state = await mockCategories(page);
  state.tree[1].children = [category("m2", "種別P", 2, "l2"), category("m3", "種別Q", 2, "l2")];
  await page.goto("/document-categories");
  await page.getByLabel("分類を検索").fill("種別P");
  await expect(page.getByTestId("document-category-l1")).toHaveCount(0);
  await openActions(page, "l2");
  await expect(page.getByRole("menuitem", { name: "削除" })).toHaveAccessibleDescription(
    "先にこの分類の中分類 2 件を削除してください。",
  );
});

test("使っていた文書が無くなった分類は、画面を開き直すとすぐに削除できる", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "画面の移動だけの違いで、結果は画面幅で変わらない");
  const state = await mockCategories(page);
  state.tree[1].document_count = 2;
  await page.goto("/document-categories");
  await openActions(page, "l2");
  await expect(page.getByRole("menuitem", { name: "削除" })).toBeDisabled();
  await page.keyboard.press("Escape");
  // 別の画面で文書を削除した後の状態。キャッシュを保ったまま（再読込せずに）戻る。
  await page.getByRole("link", { name: "ナレッジベース", exact: true }).click();
  await expect(page).toHaveURL(/knowledge-bases/);
  state.tree[1].document_count = 0;
  await page.getByRole("link", { name: "文書の分類", exact: true }).click();
  await expect(page.getByTestId("document-category-l2")).toContainText("文書 0 件");
  await openActions(page, "l2");
  await expect(page.getByRole("menuitem", { name: "削除" })).toBeEnabled();
});

test("画面を開いた後に使われ始めた分類の削除は、理由を通知に出して止める", async ({ page }) => {
  const state = await mockCategories(page);
  await page.goto("/document-categories");
  await openActions(page, "l2");
  await page.getByRole("menuitem", { name: "削除" }).click();
  state.tree[1].document_count = 2;
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  await expect(page.getByText("この分類は削除できません（2 件の文書が使っています）。")).toBeVisible();
  await expect(page.getByTestId("document-category-l2")).toBeVisible();
});

test("分類が多くても、ページではなく列の中で縦にスクロールする", { tag: "@responsive" }, async ({ page }) => {
  const many = Array.from({ length: 30 }, (_, index) => category(`c${index}`, `分類${index + 1}`, 1, null));
  await page.route("**/api/document-categories", (route) => route.fulfill({ json: apiEnvelope(many) }));
  await page.goto("/document-categories");

  const list = column(page, 1).getByRole("list");
  await expect(rows(page, 1)).toHaveCount(30);
  const metrics = await list.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(metrics.overflowY).toBe("auto");
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  // ページの見出しは列をスクロールしても隠れない（ページ全体は伸びない）。
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  expect(pageHeight).toBeLessThan(400);
  await expectNoPageOverflow(page);
});

test("キーボードで列の中を ↑↓、列の間を → / ← で移る", async ({ page }, testInfo) => {
  // 列の間の移動は全列を並べる広い画面だけ（狭い画面は 1 列ずつで、戻るボタンで上の段へ戻る）。
  test.skip(testInfo.project.name === "mobile", "狭い画面は 1 列だけを出す");
  await mockCategories(page);
  await page.goto("/document-categories?large=l1");

  const first = rowButton(page, "l1");
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await expect(rowButton(page, "l2")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(rowButton(page, "m1")).toBeFocused();
  // ← は左の列の選択中の行へ戻る。
  await page.keyboard.press("ArrowLeft");
  await expect(first).toBeFocused();
});

/** 検索の test の一覧。大分類 3・中分類 3・小分類 3 の 9 件。 */
async function openSearchTree(page: Page) {
  const tree = [
    category("l1", "10_業務A", 1, null, [
      category("m1", "種別X", 2, "l1", [category("s1", "項目P", 3, "m1"), category("s2", "項目Q", 3, "m1")]),
      category("m2", "種別Y", 2, "l1"),
    ]),
    category("l2", "20_業務B", 1, null, [category("m3", "種別Z", 2, "l2", [category("s3", "項目P2", 3, "m3")])]),
    category("l3", "30_業務C", 1, null),
  ];
  await page.route("**/api/document-categories", (route) => route.fulfill({ json: apiEnvelope(tree) }));
  await page.goto("/document-categories");
}

async function searchFor(page: Page, text: string) {
  await page.getByRole("searchbox", { name: "分類を検索" }).or(page.getByLabel("分類を検索")).fill(text);
}

test("検索は 3 列のまま、一致した分類とそこへたどる上の段だけに絞り込む", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === "mobile";
  await openSearchTree(page);
  await searchFor(page, "項目P");

  await expect(page.getByTestId("document-category-toolbar")).toContainText("2 件（全 9 件）");
  // 名前が一致しない大分類も、下に一致があれば件数つきで残す。下にも一致が無い大分類は出さない。
  await expect(rows(page, 1)).toHaveCount(2);
  await expect(column(page, 1).getByRole("heading", { name: /^大分類/ })).toContainText("2 / 3 件");
  await expect(page.getByTestId("document-category-l1")).toContainText("一致 1 件 · 中分類 2 · 文書 0 件");
  if (mobile) {
    // 1 列ずつの画面は自動で進まず、大分類の列からたどる。
    await expect(column(page, 1)).toBeVisible();
    await expect(column(page, 2)).toBeHidden();
  } else {
    // 一致した最初の位置まで開く。
    await expect(rowButton(page, "l1")).toHaveAttribute("aria-current", "true");
    await expect(rowButton(page, "m1")).toHaveAttribute("aria-current", "true");
    await expect(rows(page, 2)).toHaveCount(1);
    await expect(rows(page, 3)).toHaveCount(1);
    await expect(page.getByTestId("document-category-s1")).toContainText("項目P");
  }
  await page.screenshot({ path: testInfo.outputPath("search.png") });

  // 検索中は並べ替えを出さない（間の行が隠れているため）。
  await openActions(page, "l1");
  await expect(page.getByRole("menuitem", { name: "名前を変更" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "上へ移動" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 別の大分類を選ぶと、その下の一致へ移る。
  await rowButton(page, "l2").click();
  if (mobile) {
    await expect(column(page, 2)).toBeVisible();
    await column(page, 2).getByRole("button", { name: "大分類に戻る" }).click();
    await expect(rows(page, 1)).toHaveCount(2);
    await rowButton(page, "l2").click();
    await rowButton(page, "m3").click();
  }
  await expect(page.getByTestId("document-category-s3")).toBeVisible();

  // 検索語を消すと全部に戻り、開いていた位置は残る。
  await searchFor(page, "");
  await expect(page.getByTestId("document-category-toolbar")).toContainText("全 9 件");
  await expect(page).toHaveURL(/[?&]large=l2&middle=m3/);
  await expect(page.getByTestId("document-category-s3")).toBeVisible();
  await expect(rows(page, 1)).toHaveCount(3);
  await expectNoPageOverflow(page);
});

test("上の段の名前が一致したら、その下の段は全部出す", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "狭い画面は 1 列だけを出す");
  await openSearchTree(page);
  await searchFor(page, "業務A");

  await expect(rows(page, 1)).toHaveCount(1);
  await expect(rows(page, 2)).toHaveCount(2);
  await expect(page.getByTestId("document-category-m2")).not.toContainText("一致");
  // 一致した大分類で止め、その下は選ばない。
  await expect(column(page, 3)).toContainText("中分類を選ぶと、その下の小分類を表示します。");
});

test("一致が無いときは、検索語を消して検索の前の位置に戻れる", { tag: "@responsive" }, async ({ page }) => {
  await openSearchTree(page);
  await rowButton(page, "l2").click();
  await expect(rowButton(page, "m3")).toBeVisible();
  await searchFor(page, "無い名前");
  await expect(page.getByText("一致する分類がありません")).toBeVisible();
  await page.getByText("一致する分類がありません").locator("xpath=ancestor::*[.//button][1]").getByRole("button", { name: "検索語をクリア" }).click();
  await expect(page).toHaveURL(/[?&]large=l2$/);
  await expect(rowButton(page, "m3"), "検索の前に見ていた列").toBeVisible();
  await expect(rows(page, 1)).toHaveCount(3);
});

test("検索中に追加すると、検索語を消して追加した行を見せる", { tag: "@responsive" }, async ({ page }) => {
  await mockCategories(page);
  // 先に大分類を選んでおく（狭い画面で、検索の前に見ていた中分類の列へ戻らず、追加した段を出す）。
  await page.goto("/document-categories?large=l1");
  await expect(rowButton(page, "m1")).toBeVisible();
  await searchFor(page, "業務A");
  await expect(rows(page, 1)).toHaveCount(1);
  await column(page, 1).getByRole("button", { name: "大分類を追加" }).click();
  await page.getByRole("textbox", { name: "新しい大分類の名前" }).fill("30_業務C");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(rows(page, 1)).toHaveCount(3);
  await expect(rowButton(page, "new-1")).toBeFocused();
});

test("選択中の行から離れた行を削除しても、列のスクロールの位置を保つ", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "狭い画面は選ぶと次の列へ移る");
  const state = await mockCategories(page);
  state.tree.push(...Array.from({ length: 38 }, (_, index) => category(`x${index}`, `合成の分類 ${index}`, 1, null)));
  await page.goto("/document-categories");
  await expect(rows(page, 1)).toHaveCount(40);
  await rowButton(page, "l1").click();
  await openActions(page, "x36");
  await page.getByRole("menuitem", { name: "削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  await expect(rows(page, 1)).toHaveCount(39);
  await expect(rowButton(page, "x35")).toBeInViewport();
  await expect(rowButton(page, "l1")).not.toBeInViewport();
});

for (const count of [30, 3]) {
  test(`列は、広い画面で画面の下端まで使い、狭い画面は 5 行で止まる（${count} 件）`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    const narrow = testInfo.project.name === "mobile";
    if (!narrow) await page.setViewportSize({ width: 1440, height: 1100 });
    const tree = Array.from({ length: count }, (_, index) => {
      const number = String(index + 1).padStart(2, "0");
      return category(`l${number}`, `合成の分類 ${number}`, 1, null);
    });
    await page.route("**/api/document-categories", (route) => route.fulfill({ json: apiEnvelope(tree) }));
    await page.goto("/document-categories");
    await expect(rows(page, 1)).toHaveCount(count);
    await page.screenshot({ path: testInfo.outputPath("columns.png") });

    const list = await column(page, 1).getByRole("list").evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      below: window.innerHeight - element.closest("[data-page-body] > *")!.getBoundingClientRect().bottom,
    }));
    if (!narrow) {
      // 追加のボタンの有無で、列の見出しの高さ（区切り線の位置）が変わらない。
      const headers = await Promise.all(
        [1, 2, 3].map((level) =>
          column(page, level).getByRole("heading").evaluate((element) => element.parentElement!.getBoundingClientRect().bottom),
        ),
      );
      expect(Math.max(...headers) - Math.min(...headers), "見出しの区切り線の位置").toBeLessThan(1);
    }
    if (count === 3) {
      // 少ないときは中身の高さのまま。
      expect(list.scrollHeight).toBeLessThanOrEqual(list.clientHeight);
      if (!narrow) expect(list.below, "下に余白が残る").toBeGreaterThan(200);
      return;
    }
    expect(list.scrollHeight, "列の中でスクロールする").toBeGreaterThan(list.clientHeight);
    if (narrow) {
      expect(list.clientHeight, "狭い画面は 5 行（17.5rem。ルートは 14px）").toBe(17.5 * 14);
      return;
    }
    // カードの下に残すのは、本文の下の余白（1.5rem）だけ。
    expect(list.below, "カードの下の余白").toBeGreaterThanOrEqual(1.5 * 14 - 1);
    expect(list.below, "カードの下の余白").toBeLessThanOrEqual(1.5 * 14 + 2);

    // 下の方の分類を検索で開いてから検索語を消しても、選択中の行が見えている。
    await searchFor(page, "分類 28");
    await expect(rows(page, 1)).toHaveCount(1);
    await searchFor(page, "");
    await expect(rows(page, 1)).toHaveCount(30);
    await expect(rowButton(page, "l28")).toHaveAttribute("aria-current", "true");
    await expect(rowButton(page, "l28")).toBeInViewport({ ratio: 0.9 });
  });
}

test("ダークテーマでも選択中の行と列の見出しを読める", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: "dark" }, version: 0 }));
  });
  await mockCategories(page);
  await page.goto("/document-categories?large=l1&middle=m1");

  await expect(page.locator("html")).toHaveClass(/dark/);
  if (testInfo.project.name !== "mobile") {
    await expect(rowButton(page, "l1")).toHaveAttribute("aria-current", "true");
    await expect(rowButton(page, "m1")).toHaveAttribute("aria-current", "true");
  }
  await expect(column(page, 3)).toContainText("種別X の小分類");
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("document-categories-dark.png"), fullPage: true });
});

test("分類がまだ無いときは作り方を案内する", async ({ page }) => {
  await page.route("**/api/document-categories", (route) => route.fulfill({ json: apiEnvelope([]) }));
  await page.goto("/document-categories");

  await expect(page.getByText("大分類がまだありません")).toBeVisible();
  await expect(page.getByText("見出しの「大分類を追加」から作ります。")).toBeVisible();
});

test("下へ動かした分類が列の外へ出ず、フォーカスがその行のメニューに残る（#7838）", { tag: "@responsive" }, async ({ page }) => {
  await mockCategories(page, Array.from({ length: 40 }, (_, index) => category(`c${index}`, `分類 ${index}`, 1, null)));
  await page.goto("/document-categories");
  // 見えている最後の行を下へ動かすと、行き先は列の見える範囲の外になる。
  const list = rows(page, 1);
  await expect(list).toHaveCount(40);
  const last = await column(page, 1).evaluate((element) => {
    const scroller = [element, ...element.querySelectorAll("*")].find((node) => node.scrollHeight > node.clientHeight + 1 && getComputedStyle(node).overflowY !== "visible")!;
    const bottom = Math.min(scroller.getBoundingClientRect().bottom, window.innerHeight);
    return [...element.querySelectorAll("li[data-testid^='document-category-']")].filter((row) => row.getBoundingClientRect().bottom <= bottom).length - 1;
  });
  for (let index = last; index < last + 2; index += 1) {
    await page.getByTestId(`document-category-actions-c${last}-trigger`).click();
    await page.getByRole("menuitem", { name: "下へ移動" }).click();
    await expect(list.nth(index + 1)).toHaveAttribute("data-testid", `document-category-c${last}`);
    const trigger = page.getByTestId(`document-category-actions-c${last}-trigger`);
    await expect(trigger).toBeFocused();
    await expect(trigger).toBeInViewport({ ratio: 0.9 });
  }
});
