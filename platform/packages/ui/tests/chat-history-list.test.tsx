// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatHistoryList, type ChatHistoryListProps } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const labels = {
  list: "会話の履歴",
  loading: "会話を読み込んでいます",
  error: "会話の一覧を読み込めませんでした。",
  retry: "再試行",
  empty: "まだ会話がありません",
};
const items = [
  { id: "c1", title: "売上の推移", meta: "10/4 9:00・2 件" },
  { id: "c2", title: "在庫の一覧", meta: "10/3 18:00・1 件", badge: <span data-testid="badge">実行中</span> },
];

function render(props: Partial<ChatHistoryListProps> = {}) {
  act(() =>
    root.render(
      <ChatHistoryList
        items={items}
        onSelect={() => undefined}
        labels={labels}
        testIds={{ loading: "loading", error: "error", list: "list" }}
        {...props}
      />
    )
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("ChatHistoryList", () => {
  it("行は名前・補足・状態を出し、開いている会話に aria-current を付けて選べる", () => {
    const onSelect = vi.fn();
    render({ currentId: "c2", onSelect });
    const list = host.querySelector('[data-testid="list"]')!;
    expect(list.getAttribute("aria-label")).toBe("会話の履歴");
    const buttons = list.querySelectorAll("button");
    expect(buttons[0].textContent).toContain("売上の推移");
    expect(buttons[0].textContent).toContain("10/4 9:00・2 件");
    expect(buttons[0].getAttribute("aria-current")).toBeNull();
    expect(buttons[1].getAttribute("aria-current")).toBe("true");
    expect(buttons[1].querySelector('[data-testid="badge"]')).not.toBeNull();
    act(() => buttons[0].click());
    expect(onSelect).toHaveBeenCalledWith(items[0]);
  });

  it("2 ページ以上なら一覧の下に共通の件数と前へ / 次へを出し、1 ページなら出さない（#1265）", () => {
    const onPageChange = vi.fn();
    render({
      testIds: { list: "list", pagination: "pager" },
      pagination: { type: "offset", offset: 0, limit: 10, total: 14, count: 2, onPageChange, ariaLabel: "会話の履歴のページ" },
    });
    const pager = host.querySelector('[data-testid="pager"]')!;
    expect(pager.getAttribute("aria-label")).toBe("会話の履歴のページ");
    expect(pager.textContent).toContain("1–2 / 14 件");
    expect(pager.textContent).toContain("1 / 2 ページ");
    const buttonNamed = (name: string) =>
      Array.from(pager.querySelectorAll("button")).find((button) => button.textContent === name)!;
    expect(buttonNamed("前へ").disabled).toBe(true);
    act(() => buttonNamed("次へ").click());
    expect(onPageChange).toHaveBeenCalledWith(2, 10);

    render({
      testIds: { list: "list", pagination: "pager" },
      pagination: { type: "offset", offset: 0, limit: 10, total: 2, count: 2, onPageChange },
    });
    expect(host.querySelector('[data-testid="pager"]')).toBeNull();
  });

  it("カーソルの API は前へ / 次へで隣のページだけに移る（#1265）", () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    render({
      testIds: { list: "list", pagination: "pager" },
      pagination: { type: "cursor", depth: 1, total: 102, count: 2, nextCursor: null, onPrevious, onNext },
    });
    const pager = host.querySelector('[data-testid="pager"]')!;
    expect(pager.textContent).toContain("101–102 / 102 件");
    expect(pager.textContent).toContain("2 / 2 ページ");
    const [prev, next] = Array.from(pager.querySelectorAll("button"));
    expect(next.disabled).toBe(true);
    act(() => prev.click());
    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("選べない間は行を押せない", () => {
    render({ disabled: true });
    const button = host.querySelector<HTMLButtonElement>('[data-testid="list"] button')!;
    expect(button.disabled).toBe(true);
  });

  it("行の操作と、その場の編集の中身を出せる", () => {
    render({
      currentId: "c1",
      renderActions: (item, current) => (
        <button type="button" data-testid={`rename-${item.id}`} data-current={String(current)}>
          名前を変更
        </button>
      ),
      renderEditor: (item) => (item.id === "c2" ? <input data-testid="editor" /> : null),
    });
    expect(host.querySelector('[data-testid="rename-c1"]')!.getAttribute("data-current")).toBe("true");
    expect(host.querySelector('[data-testid="rename-c2"]')).toBeNull();
    expect(host.querySelector('[data-testid="editor"]')).not.toBeNull();
  });

  it("対象を待っている間は経過時間を出さず一覧の形だけを出し、0 件の文を出さない", () => {
    render({ waiting: true, items: [], testIds: { skeleton: "skeleton", loading: "loading" } });
    expect(host.querySelector('[data-testid="skeleton"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="loading"]')).toBeNull();
    expect(host.textContent).not.toContain("まだ会話がありません");
  });

  it("読み込み中は文言と行の形の Skeleton、失敗は文と再試行、0 件は短い文を出す", () => {
    render({ loading: true });
    expect(host.querySelector('[data-testid="loading"]')!.textContent).toContain("会話を読み込んでいます");
    expect(host.querySelector('[data-skeleton="list"]')).not.toBeNull();

    const onRetry = vi.fn();
    // 要約に使える文が無い失敗は `labels.error` を出す（API の文があればそれを出す。ApiErrorState）。
    render({ error: {}, onRetry });
    const error = host.querySelector('[data-testid="error"]')!;
    expect(error.textContent).toContain("会話の一覧を読み込めませんでした。");
    // 読み取りの失敗は領域の失敗の表示（帯）で出す（messaging.md §3.6。#5937）。
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.getAttribute("data-failure-layout")).toBe("region");
    const retry = Array.from(error.querySelectorAll("button")).find((b) => b.textContent === "再試行")!;
    act(() => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="list"]')).toBeNull();

    render({ items: [] });
    expect(host.textContent).toContain("まだ会話がありません");
    expect(host.querySelector('[data-testid="list"]')).toBeNull();
  });

  // #5937: 一覧の読み取りの失敗は「詳細」を閉じて出し、再試行の間は再試行のボタンを処理中にする。
  it("失敗の「詳細」は閉じて出し、再試行の間はボタンが処理中になる", () => {
    render({ error: new TypeError("Failed to fetch"), onRetry: () => undefined, retrying: true });
    const error = host.querySelector('[data-testid="error"]')!;
    const details = error.querySelector("details")!;
    expect(details.textContent).toContain("Failed to fetch");
    expect(details.hasAttribute("open")).toBe(false);
    const retry = Array.from(error.querySelectorAll("button")).find((b) => b.textContent === "再試行")!;
    expect(retry.getAttribute("aria-busy")).toBe("true");
  });

  describe("検索（#7301）", () => {
    const search = (value: string, onSearch = vi.fn()) => ({ search: { value, onSearch } });
    const match = {
      title_ranges: [[0, 2]] as [number, number][],
      excerpt: "先月の売上は前年より増えました",
      excerpt_ranges: [[3, 5]] as [number, number][],
      item_id: "m1",
    };

    it("一致した会話名と前後の文を強調し、一致の無い行には足さない", () => {
      render({ ...search("売上"), items: [{ ...items[0], match }, items[1]] });
      const rows = host.querySelectorAll('[data-testid="list"] li');
      expect([...rows[0].querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["売上", "売上"]);
      expect(rows[0].textContent).toContain(match.excerpt);
      expect(rows[1].querySelector("mark")).toBeNull();
    });

    it("一致が無いときは入れた語と「検索語をクリア」を出す", () => {
      const onSearch = vi.fn();
      render({ ...search("売上", onSearch), items: [], testIds: { noMatch: "no-match" } });
      const state = host.querySelector('[data-testid="no-match"]')!;
      expect(state.textContent).toContain("「売上」に一致する会話がありません");
      expect(host.textContent).not.toContain("まだ会話がありません");
      act(() => state.querySelector("button")!.click());
      expect(onSearch).toHaveBeenCalledWith("");
    });

    it("検索欄は、読み込み中・失敗・0 件のどれでも同じ欄のまま残す", () => {
      render(search("売上"));
      const input = host.querySelector("input");
      expect(input?.getAttribute("maxlength")).toBe("200");
      for (const props of [{ loading: true }, { error: new Error("x") }, { items: [] }, { waiting: true }]) {
        render({ ...search("売上"), ...props });
        expect(host.querySelector("input")).toBe(input);
      }
    });

    it("件数の読み上げの領域は取り直しの間も同じ要素で、結果が届いたら（0 件でも）件数を入れる", () => {
      render(search("売上"));
      const status = host.querySelector("[data-search-field-status]");
      expect(status?.getAttribute("role")).toBe("status");
      expect(status?.textContent).toBe("2 件が一致しました");
      for (const props of [{ stale: true }, { loading: true }, { error: new Error("x") }, { waiting: true }]) {
        render({ ...search("在庫"), ...props });
        expect(host.querySelector("[data-search-field-status]")).toBe(status);
        expect(status?.textContent).toBe("");
      }
      render({ ...search("在庫"), items: [] });
      expect(host.querySelector("[data-search-field-status]")).toBe(status);
      expect(status?.textContent).toBe("0 件が一致しました");
    });

    it("前の一覧が空のまま検索している間は、一致が無いと言わない", () => {
      render({ ...search("売上"), items: [], stale: true });
      expect(host.querySelector('[data-testid="loading"]')).not.toBeNull();
      expect(host.textContent).not.toContain("一致する会話がありません");
    });

    it("最後のページの会話が無くなったら、一致が無いと言わずに前のページへ寄せる", () => {
      const onPageChange = vi.fn();
      render({
        ...search("売上"),
        items: [],
        pagination: { type: "offset", offset: 100, limit: 100, total: 100, count: 0, onPageChange, ariaLabel: "p" },
      });
      expect(host.textContent).not.toContain("一致する会話がありません");
      expect(onPageChange).toHaveBeenCalledWith(1, 0);
    });
  });
});
