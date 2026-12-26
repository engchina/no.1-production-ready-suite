// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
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
async function render(node: ReactNode, url = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[url]}>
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
