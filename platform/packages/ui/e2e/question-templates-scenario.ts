/**
 * 質問テンプレートの API の代わりと、チャットで選ぶ操作（3 製品の e2e が共通で使う。#7273）。値はすべて合成。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
import { openChatSettings, type NarrowChatPage } from "./chat-narrow-scenario";

interface MockRoute {
  request: () => { url: () => string; method: () => string; postDataJSON: () => unknown };
  fulfill: (response: { status?: number; json?: unknown; body?: string; contentType?: string }) => Promise<void>;
}
interface RoutePage {
  route: (url: RegExp, handler: (route: MockRoute) => Promise<void>) => Promise<unknown>;
}
/** 製品の Playwright の Locator（`expect` に渡せるように、型は製品のものをそのまま使う）。 */
interface Element<L> {
  click(): Promise<void>;
  getByRole(role: "button", options?: { name?: string }): L;
  getByTestId(id: string): L;
}
interface ChatPage<L> {
  locator(selector: string): L;
  getByTestId(id: string): L;
  getByRole(role: "textbox" | "alertdialog", options?: { name?: string; exact?: boolean }): L;
  keyboard: { type(text: string): Promise<void> };
}
type Expect<L> = (value: L) => {
  toHaveValue(value: string): Promise<void>;
  toBeFocused(): Promise<void>;
  toBeVisible(): Promise<void>;
  toBeHidden(): Promise<void>;
};

interface Template {
  template_id: string;
  kind: "shared" | "personal";
  name: string;
  description: string;
  body: string;
  products: string[];
  owner_name: string | null;
  can_edit: boolean;
  can_delete: boolean;
  version: number;
  updated_at: string;
}

const PRODUCTS = ["agent", "rag", "nl2sql"];
const SAMPLES = [
  ["集計の条件をそろえる", "期間と単位を決めてから数える質問", "対象の期間：\n集計の単位：\n出してほしい項目："],
  ["資料の要点をまとめる", "見出しごとに短くまとめる質問", "選んだ資料の要点を、見出しごとに 3 行以内でまとめてください。"],
  ["違いを表で比べる", "2 つの対象を同じ観点で比べる質問", "対象 A と対象 B の違いを、観点ごとの表で比べてください。"],
  ["手順を確かめる", "", "作業の手順を番号つきで示し、注意する点を最後に書いてください。"],
] as const;

export function syntheticQuestionTemplates(count = 120): Template[] {
  return Array.from({ length: count }, (_, index) => {
    const [name, description, body] = SAMPLES[index % SAMPLES.length];
    const shared = index < count / 2;
    return {
      template_id: `template-${index + 1}`,
      kind: shared ? "shared" : "personal",
      name: index < SAMPLES.length ? name : `${name} ${String(index + 1).padStart(3, "0")}`,
      description,
      body,
      products: index < SAMPLES.length ? PRODUCTS : PRODUCTS.filter((_product, order) => (index + order) % 3 !== 0),
      owner_name: null,
      can_edit: !shared,
      can_delete: !shared,
      version: 1,
      updated_at: new Date(Date.UTC(2026, 11, 26, 3, 0) - index * 3_600_000).toISOString(),
    };
  });
}

/** 一覧・作成・更新・削除・出力に答える。戻り値に、受け取った条件と保存の内容を残す。 */
export async function mockQuestionTemplates(
  page: RoutePage,
  { templates = syntheticQuestionTemplates(), canManageShared = false, includesOthers = false } = {},
) {
  const state = {
    templates,
    lists: [] as URLSearchParams[],
    exports: [] as string[],
    writes: [] as { method: string; body: Record<string, unknown> | null }[],
  };
  await page.route(/\/api\/question-templates/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const [, id, action] = url.pathname.split("/api/question-templates")[1].split("/");
    const envelope = (data: unknown, status = 200) =>
      route.fulfill({ status, json: { data, error_messages: [], warning_messages: [] } });
    if (id === "export" || action === "export") {
      state.exports.push(`${url.pathname}${url.search}`);
      await route.fulfill({ body: "synthetic", contentType: "application/octet-stream" });
      return;
    }
    const current = state.templates.find((item) => item.template_id === id);
    const method = request.method();
    if (method !== "GET") {
      const body = method === "DELETE" ? null : (request.postDataJSON() as Record<string, unknown>);
      state.writes.push({ method, body });
      if (method === "DELETE") {
        state.templates = state.templates.filter((item) => item !== current);
        await envelope({ template_id: id });
        return;
      }
      const saved = {
        ...(current ?? { template_id: "template-new", owner_name: null, can_edit: true, can_delete: true, updated_at: "2026-12-26T03:00:00Z" }),
        ...body,
        version: (current?.version ?? 0) + 1,
      } as Template;
      state.templates = [...state.templates.filter((item) => item !== current), saved];
      await envelope(saved, method === "POST" ? 201 : 200);
      return;
    }
    if (id) {
      if (current) await envelope(current);
      else await route.fulfill({ status: 404, json: { data: null, error_messages: ["質問テンプレートが見つかりません。"], warning_messages: [] } });
      return;
    }
    state.lists.push(url.searchParams);
    const [kind, product, keyword] = ["kind", "product", "keyword"].map((name) => url.searchParams.get(name));
    const all = state.templates
      .filter(
        (item) =>
          (!kind || item.kind === kind) &&
          (!product || item.products.includes(product)) &&
          (!keyword || `${item.name} ${item.description}`.includes(keyword)),
      )
      .sort((left, right) => left.name.localeCompare(right.name, "ja", { numeric: true }));
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    await envelope({
      items: all.slice(offset, offset + limit),
      total: all.length,
      limit,
      offset,
      has_next: offset + limit < all.length,
      can_manage_shared: canManageShared,
      includes_others: includesOthers,
    });
  });
  return state;
}

/**
 * 入力欄に「選ぶ → 編集」し、入力中の文が確認なしに消えないことを確かめる。戻り値は送る直前の質問。
 * `capture` は撮影の節目（選ぶ画面・置き換えの確認）。
 */
export async function chooseAndEditQuestionTemplate<L extends Element<L>>(
  page: ChatPage<L> & NarrowChatPage,
  expect: Expect<L>,
  { capture }: { capture?: (name: string) => Promise<void> } = {},
): Promise<string> {
  const composer = page.getByRole("textbox", { name: "質問", exact: true });
  const picker = page.getByTestId("question-template-picker");
  const choose = async (id: string) => {
    await page.getByTestId("question-template-open").click();
    await picker.getByTestId(`question-template-choice-${id}`).click();
    await expect(picker).toBeHidden();
  };

  // ボタンは、3 製品とも入力欄の上の設定の行の先頭に置く（狭い画面は「設定」の中。#7676）。
  await openChatSettings(page);
  await expect(page.locator('[data-testid="question-template-open"]:first-child')).toBeVisible();

  // 空の入力欄には、そのまま入る。穴埋めの本文は 1 行目の末尾から書ける。
  await page.getByTestId("question-template-open").click();
  await expect(picker.getByTestId("question-template-choice-template-1")).toBeVisible();
  await capture?.("picker");
  await picker.getByTestId("question-template-choice-template-1").click();
  await expect(composer).toHaveValue(SAMPLES[0][2]);
  await expect(composer).toBeFocused();
  await capture?.("inserted");
  await page.keyboard.type("合成の期間");
  const edited = SAMPLES[0][2].replace("対象の期間：", "対象の期間：合成の期間");
  await expect(composer).toHaveValue(edited);

  // 入力中の文は、確かめてから置き換える。
  await choose("template-2");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await capture?.("replace");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(composer).toHaveValue(edited);
  await choose("template-2");
  await dialog.getByRole("button", { name: "置き換える" }).click();
  await expect(composer).toHaveValue(SAMPLES[1][2]);
  await expect(composer).toBeFocused();
  await page.keyboard.type("表も付けてください。");
  const question = `${SAMPLES[1][2]}表も付けてください。`;
  await expect(composer).toHaveValue(question);
  return question;
}

/** 過去の質問の編集中（入力欄に元の質問がある）に、置き換えを確かめて質問テンプレートを入れる（#7236）。戻り値は入った本文。 */
export async function replaceWithQuestionTemplate<L extends Element<L>>(page: ChatPage<L> & NarrowChatPage, expect: Expect<L>): Promise<string> {
  await openChatSettings(page);
  await page.getByTestId("question-template-open").click();
  await page.getByTestId("question-template-picker").getByTestId("question-template-choice-template-2").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "置き換える" }).click();
  const body = SAMPLES[1][2];
  await expect(page.getByRole("textbox", { name: "質問", exact: true })).toHaveValue(body);
  return body;
}
