// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { QuestionTemplatePicker, QuestionTemplatesPage, type QuestionTemplate, type QuestionTemplatesApi } from "../src";
import { questionTemplateFileName } from "../src/question-templates/QuestionTemplatesPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHARED: QuestionTemplate = {
  template_id: "t1",
  kind: "shared",
  name: "合成の共通",
  description: "説明",
  body: "共通の本文",
  products: ["rag"],
  owner_name: null,
  can_edit: false,
  can_delete: false,
  version: 1,
  updated_at: "2026-12-01T00:00:00Z",
};
const OTHERS: QuestionTemplate = {
  ...SHARED,
  template_id: "t2",
  kind: "personal",
  name: "合成の個人",
  owner_name: "利用者 B",
  can_delete: true,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function flush() {
  for (let i = 0; i < 10; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
async function render(node: ReactNode, url = "/", basename = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <MemoryRouter basename={basename} initialEntries={[url]}>
        <QueryClientProvider client={client}>
          <ConfirmProvider>{node}</ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );
  await flush();
}
async function click(element: Element | null | undefined) {
  await act(async () => (element as HTMLElement).click());
  await flush();
}
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);

function api(items: QuestionTemplate[], extra: object = {}) {
  const get = vi.fn(async (path: string) =>
    path.includes("/question-templates/")
      ? items.find((item) => path.endsWith(item.template_id))
      : { items, total: items.length, can_manage_shared: false, includes_others: false, ...extra }
  );
  return { get, create: vi.fn(), update: vi.fn(), remove: vi.fn(), download: vi.fn() };
}
const asApi = (value: ReturnType<typeof api>) => value as unknown as QuestionTemplatesApi;

function Composer({ client, initial }: { client: ReturnType<typeof api>; initial: string }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  return (
    <>
      <textarea ref={ref} value={value} onChange={(event) => setValue(event.target.value)} />
      <QuestionTemplatePicker
        api={asApi(client)}
        product="rag"
        value={value}
        onInsert={setValue}
        textareaRef={ref}
        builtIns={[{ id: "built-in", name: "穴埋め", body: "対象：\n条件：" }]}
      />
    </>
  );
}

it("空の入力欄には確認なしで入れ、穴埋めは 1 行目の末尾から書ける", async () => {
  const client = api([SHARED]);
  await render(<Composer client={client} initial="  " />);
  expect(client.get).not.toHaveBeenCalled(); // 開くまで読まない
  await click(document.querySelector('[data-testid="question-template-open"]'));
  expect(client.get.mock.calls[0][0]).toBe("/api/question-templates?product=rag&usable=true&limit=100&offset=0");
  await click(document.querySelector('[data-testid="question-template-choice-built-in"]'));
  const textarea = host.querySelector("textarea")!;
  expect(textarea.value).toBe("対象：\n条件：");
  expect([document.activeElement, textarea.selectionStart]).toEqual([textarea, 3]);
});

it("組み込みも名前の順に並び、読めないときも選べる", async () => {
  const names = () =>
    [...document.querySelectorAll('[data-testid^="question-template-choice-"]')].map((item) => item.querySelector("span span")!.textContent);
  const stored = [
    { ...SHARED, name: "あ" },
    { ...SHARED, template_id: "t9", name: "ん" },
  ];
  await render(<Composer client={api(stored)} initial="" />);
  await click(document.querySelector('[data-testid="question-template-open"]'));
  expect(names()).toEqual(["あ", "ん", "穴埋め"]);

  act(() => root.unmount());
  root = createRoot(host);
  const broken = api([]);
  broken.get.mockRejectedValue(new Error("合成の失敗"));
  await render(<Composer client={broken} initial="" />);
  await click(document.querySelector('[data-testid="question-template-open"]'));
  expect(names()).toEqual(["穴埋め"]);
});

it("削除済みの利用者のテンプレートは、利用者が無い共通のテンプレートと分ける（#7684）", async () => {
  await render(
    <QuestionTemplatesPage api={asApi(api([SHARED, { ...OTHERS, owner_name: "" }], { includes_others: true }))} />
  );
  const rows = [...document.querySelectorAll("tbody tr")].map((row) => row.textContent ?? "");
  expect(rows.find((row) => row.includes("合成の個人"))).toContain("（削除済みのユーザー）");
  expect(rows.find((row) => row.includes("合成の共通"))).not.toContain("（削除済みのユーザー）");
});

it("入力中の文は、確かめるまで置き換えない", async () => {
  await render(<Composer client={api([SHARED])} initial="入力中の文" />);
  const textarea = host.querySelector("textarea")!;
  for (const [answer, expected] of [
    ["キャンセル", "入力中の文"],
    ["置き換える", "共通の本文"],
  ]) {
    await click(document.querySelector('[data-testid="question-template-open"]'));
    await click(document.querySelector('[data-testid="question-template-choice-t1"]'));
    expect(textarea.value).toBe("入力中の文");
    await click(button(answer));
    expect(textarea.value).toBe(expected);
  }
});

it("一覧へのリンクは、製品の配備のパスの下で画面を移る", async () => {
  const Path = () => <output>{useLocation().pathname}</output>;
  await render(
    <>
      <Composer client={api([SHARED])} initial="" />
      <Path />
    </>,
    "/product/chat",
    "/product"
  );
  await click(document.querySelector('[data-testid="question-template-open"]'));
  const link = [...document.querySelectorAll("a")].find((item) => item.textContent === "テンプレートの一覧を開く")!;
  expect(link.getAttribute("href")).toBe("/product/question-templates");
  await click(link);
  expect(host.querySelector("output")!.textContent).toBe("/question-templates");
  // 離れてもマウントしたままの画面でも、シートは閉じる。
  expect(document.querySelector('[data-testid="question-template-open"]')!.getAttribute("aria-expanded")).toBe("false");
});

it.each([
  ["新規作成", "new", ""],
  ["引用", "copy-t1", "共通の本文"],
])("%sで作った行を、一覧へ戻ってから開き直せる", async (_label, target, initialBody) => {
  const items = [SHARED];
  const client = api(items);
  client.create.mockImplementation(async (_path: string, content: object) => {
    const saved = { ...SHARED, ...content, template_id: "t3", can_edit: true, can_delete: true } as QuestionTemplate;
    items.push(saved);
    return saved;
  });
  client.update.mockImplementation(async (_path: string, content: object) => ({ ...items[1], ...content }));
  const field = (id: string) => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#question-template-${id}`)!;
  const fill = (id: string, value: string) =>
    act(async () => {
      const element = field(id);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await render(<QuestionTemplatesPage api={asApi(client)} />, `/?template=${target}`);
  expect(field("body").value).toBe(initialBody);
  await fill("name", "作った物");
  await fill("body", "作った本文");
  await click(document.querySelector('[data-testid="question-template-submit"]'));
  expect(client.create).toHaveBeenCalledOnce();
  await click(document.querySelector('[data-testid="question-template-back"]'));
  await click(document.querySelector('[data-security-row-id="t3"]'));
  expect([field("name").value, field("body").value]).toEqual(["作った物", "作った本文"]);
  await fill("body", "直した本文");
  await click(document.querySelector('[data-testid="question-template-submit"]'));
  expect(client.update.mock.calls[0]?.[0]).toBe("/api/question-templates/t3");
});

it.each([
  ["確認なし", "", "question-template-choice-t1"],
  ["置き換えの確認の後", "入力中の文", null],
])("入れた時点でカーソルまで決まり、後から動かさない（%s）", async (_label, initial, choice) => {
  await render(<Composer client={api([SHARED])} initial={initial} />);
  await click(document.querySelector('[data-testid="question-template-open"]'));
  if (!choice) await click(document.querySelector('[data-testid="question-template-choice-t1"]'));
  // 遅れて動く処理（timer）を止めたまま、入れた直後の状態を見る。
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    const last = choice ? document.querySelector<HTMLElement>(`[data-testid="${choice}"]`)! : button("置き換える")!;
    await act(async () => last.click());
    const textarea = host.querySelector("textarea")!;
    const end = SHARED.body.length;
    expect([textarea.value, document.activeElement, textarea.selectionStart]).toEqual([SHARED.body, textarea, end]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("利用者の列は、他の利用者の物も返ったときだけ出す", async () => {
  await render(<QuestionTemplatesPage api={asApi(api([SHARED]))} />);
  const headers = () => [...host.querySelectorAll("thead th")].map((cell) => cell.textContent);
  expect(headers()).not.toContain("利用者");
  act(() => root.unmount());
  root = createRoot(host);
  await render(<QuestionTemplatesPage api={asApi(api([SHARED, OTHERS], { includes_others: true }))} />);
  expect(headers()).toContain("利用者");
  expect(host.querySelector("tbody")!.textContent).toContain("利用者 B");
});

it("他の利用者の個人のテンプレートは読み取り専用で、引用できない", async () => {
  await render(<QuestionTemplatesPage api={asApi(api([OTHERS]))} />, "/?template=t2");
  expect(host.textContent).toContain("他の利用者のテンプレートは変更できません。");
  expect(document.querySelector('[data-testid="question-template-submit"]')).toBeNull();
  expect(button("引用して個人用に作成")).toBeUndefined();
});

it("ファイル名に使えない文字を除く", () => {
  expect(questionTemplateFileName('A/B: "合成"?\n', "docx")).toBe("A_B_ _合成___.docx");
});

// #7461
it("名前・種類・更新日時の見出しで、サーバーに並べ替えを頼む", async () => {
  const client = api([SHARED, OTHERS]);
  await render(<QuestionTemplatesPage api={client} />);
  const headers = [...document.querySelectorAll<HTMLButtonElement>("thead th button")];
  expect(headers.map((header) => header.textContent)).toEqual(["名前", "種類", "更新日時"]);
  expect(client.get.mock.calls.at(-1)![0]).not.toContain("sort=");
  await click(headers[2]);
  expect(client.get.mock.calls.at(-1)![0]).toContain("sort=updated_at&order=asc");
});
