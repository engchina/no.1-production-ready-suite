// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Database } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  filterSearchableOptions,
  SEARCH_FIELD_DEBOUNCE_MS,
  SearchableMultiSelect,
  type SearchableMultiSelectProps,
  SearchableSelectField,
  type SearchableSelectFieldProps,
  type SearchableSelectOption,
} from "../src";

// #578: 数百件の選択肢を検索して選ぶ部品（単一・複数）。キーボード・IME・読み上げを確かめる。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const OPTIONS: SearchableSelectOption[] = Array.from({ length: 300 }, (_, index) => ({
  value: `kb-${index + 1}`,
  label: index === 0 ? "利用できるすべてのナレッジベースを対象にする、とても長い名前のナレッジベース" : `ナレッジベース-${index + 1}`,
  meta: `${index} 文書`,
  hideable: index % 2 === 1,
}));

const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

function type(input: HTMLInputElement, value: string, { composing = false } = {}) {
  act(() => {
    valueSetter.call(input, value);
    const event = new Event("input", { bubbles: true });
    Object.defineProperty(event, "isComposing", { value: composing });
    input.dispatchEvent(event);
  });
}

function keydown(target: Element, key: string, { composing = false, shiftKey = false } = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, shiftKey });
  Object.defineProperty(event, "isComposing", { value: composing });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function composition(input: HTMLInputElement, name: "compositionstart" | "compositionend") {
  act(() => {
    input.dispatchEvent(new Event(name, { bubbles: true }));
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function click(element: Element) {
  act(() => {
    (element as HTMLElement).click();
  });
}

function focus(element: HTMLElement) {
  act(() => {
    element.focus();
  });
}

function options() {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

function MultiHarness({
  initial = [],
  onChange,
  ...props
}: { initial?: string[]; onChange?: (value: string[]) => void } & Partial<SearchableMultiSelectProps>) {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <SearchableMultiSelect
      id="kb"
      label="ナレッジベース"
      options={OPTIONS}
      {...props}
      value={value}
      onValueChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

function mountMulti(props: Parameters<typeof MultiHarness>[0] = {}) {
  act(() => root.render(<MultiHarness {...props} />));
  return host.querySelector<HTMLButtonElement>("#kb")!;
}

/** ボタンを押して popover を開き、最上部の検索欄を返す。 */
function openMulti(button: HTMLButtonElement) {
  click(button);
  return searchInput();
}

function buttonByText(text: string) {
  return Array.from(document.querySelectorAll("button")).find((button) => button.textContent === text)!;
}

describe("filterSearchableOptions", () => {
  it("全角半角・大文字小文字を区別せず、空白で区切った語をすべて含む候補を残す", () => {
    const items = [
      { value: "a", label: "Sales Report", description: "営業" },
      { value: "b", label: "ｓａｌｅｓ 2026" },
      { value: "c", label: "人事" },
    ];
    expect(filterSearchableOptions(items, "SALES").map((item) => item.value)).toEqual(["a", "b"]);
    expect(filterSearchableOptions(items, "sales 営業").map((item) => item.value)).toEqual(["a"]);
    expect(filterSearchableOptions(items, "  ")).toBe(items);
  });
});

describe("SearchableMultiSelect", () => {
  it("onOpenChange は開いたときと閉じたときに 1 回ずつ呼び、選んでいる間は呼ばない（#7187）", () => {
    const onOpenChange = vi.fn();
    const button = mountMulti({ onOpenChange });
    openMulti(button);
    expect(onOpenChange.mock.calls).toEqual([[true]]);
    click(document.querySelectorAll<HTMLElement>('[role="option"]')[0]);
    click(document.querySelectorAll<HTMLElement>('[role="option"]')[1]);
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    click(buttonByText("完了"));
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
    // 外側を押して閉じたときも同じ。閉じている間に外側を押しても呼ばない。
    openMulti(button);
    act(() => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    act(() => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(onOpenChange.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it("creatable は候補に無い検索語を選択の末尾に足し、検索語を消す（#4733）", () => {
    const onChange = vi.fn();
    const input = openMulti(mountMulti({ creatable: true, initial: ["kb-1"], onChange }));
    type(input, "独自の値");
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    click(buttonByText("「独自の値」を追加"));
    expect(onChange).toHaveBeenLastCalledWith(["kb-1", "独自の値"]);
    expect(input.value).toBe("");
  });

  it("creatable でなければ追加のボタンを出さない（#4733）", () => {
    const input = openMulti(mountMulti());
    type(input, "独自の値");
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    expect(document.body.textContent).not.toContain("を追加");
  });

  it("閉じた欄は単一選択と同じボタンで、ラベルと要約で読み上げ、必須はラベルのタグで伝える（#5267）", () => {
    const button = mountMulti({ required: true });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // ボタンは aria-required を持てない（axe の aria-allowed-attr）。必須はラベルのタグとして読む（#1595）。
    expect(button.hasAttribute("aria-required")).toBe(false);
    const [labelId, valueId] = button.getAttribute("aria-labelledby")!.split(" ");
    expect(document.getElementById(labelId)?.textContent).toBe("ナレッジベース必須");
    expect(document.getElementById(valueId)?.textContent).toBe("未選択");
    // 開くまで検索欄・一覧は無い（下の内容を押さない）。
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.querySelector('input[role="combobox"]')).toBeNull();
  });

  it("開くと上の層（body の popover）に検索欄・一覧を出し、検索欄へフォーカスする。ボタンの中身は変わらない", () => {
    const button = mountMulti();
    const before = button.innerHTML;
    const input = openMulti(button);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][data-searchable-select-popover]')!;
    expect(dialog.parentElement).toBe(document.body);
    expect(host.contains(dialog)).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBe(dialog.id);
    expect(document.activeElement).toBe(input);
    // 検索欄は popover の最上部。
    expect(dialog.firstElementChild?.contains(input)).toBe(true);
    const listbox = document.querySelector('[role="listbox"]')!;
    expect(input.getAttribute("aria-controls")).toBe(listbox.id);
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(listbox.getAttribute("aria-multiselectable")).toBe("true");
    expect(listbox.getAttribute("aria-label")).toBe("ナレッジベース");
    expect(dialog.textContent).toContain("300 / 300 件");
    // 開閉の印の向き（class）以外のボタンの中身は変わらない。
    expect(button.querySelector("[data-searchable-summary]")?.outerHTML).toBe(
      new DOMParser().parseFromString(before, "text/html").querySelector("[data-searchable-summary]")?.outerHTML
    );
  });

  it("入力が止まって 300ms で画面側を絞り込み、件数を読み上げる", () => {
    const onQueryChange = vi.fn();
    const input = openMulti(mountMulti({ onQueryChange }));
    type(input, "-12");
    advance(SEARCH_FIELD_DEBOUNCE_MS - 1);
    expect(options()).toHaveLength(300);
    advance(1);
    // -12, -120〜-129 の 11 件
    expect(options()).toHaveLength(11);
    expect(onQueryChange).toHaveBeenLastCalledWith("-12");
    const status = document.querySelector('[role="status"][data-search-field-status]');
    expect(status?.textContent).toBe("11 / 300 件");
  });

  it("↑↓ で強調を動かし（aria-activedescendant）、Enter で選択を切り替える。選んでも開いたまま", () => {
    const onChange = vi.fn();
    const button = mountMulti({ onChange });
    const input = openMulti(button);
    expect(input.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    keydown(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options()[1].id);
    const enter = keydown(input, "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(["kb-2"]);
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    keydown(input, "ArrowUp");
    keydown(input, "Enter");
    expect(onChange).toHaveBeenLastCalledWith(["kb-2", "kb-1"]);
    keydown(input, "Enter");
    expect(onChange).toHaveBeenLastCalledWith(["kb-2"]);
  });

  it("IME の変換中は絞り込まず、変換を確定する Enter・矢印では候補を操作しない", () => {
    const onChange = vi.fn();
    const onQueryChange = vi.fn();
    const input = openMulti(mountMulti({ onChange, onQueryChange }));
    composition(input, "compositionstart");
    type(input, "なれ", { composing: true });
    advance(SEARCH_FIELD_DEBOUNCE_MS * 2);
    expect(onQueryChange).not.toHaveBeenCalled();
    const arrow = keydown(input, "ArrowDown", { composing: true });
    expect(arrow.defaultPrevented).toBe(false);
    keydown(input, "Enter", { composing: true });
    expect(onChange).not.toHaveBeenCalled();
    composition(input, "compositionend");
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    expect(onQueryChange).toHaveBeenLastCalledWith("なれ");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("Esc で popover だけを閉じてボタンへ戻り（囲むダイアログへ伝えない）、検索語は次に開いたとき残らない", () => {
    const outer = vi.fn();
    const onQueryChange = vi.fn();
    const button = mountMulti({ onQueryChange });
    document.addEventListener("keydown", outer);
    const input = openMulti(button);
    type(input, "abc");
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    const escape = keydown(input, "Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
    expect(onQueryChange).toHaveBeenLastCalledWith("");
    expect(openMulti(button).value).toBe("");
    document.removeEventListener("keydown", outer);
  });

  it("ボタンは選択を 1 行で要約し（名前 2 件と「他 N 件」）、下の chip は名前を切らずに出して 1 件ずつ外せる", () => {
    const onChange = vi.fn();
    const button = mountMulti({
      initial: ["kb-1", "kb-archived", "kb-unknown"],
      onChange,
      selectedOptions: [{ value: "kb-archived", label: "旧規程", badge: "アーカイブ済み" }],
    });
    const summary = button.querySelector<HTMLElement>("[data-searchable-summary]")!;
    expect(summary.textContent).toBe(`${OPTIONS[0].label}、旧規程他 1 件`);
    // 名前は 1 行で省略し、「他 N 件」は省略しない。全文は title。
    expect(summary.firstElementChild?.className).toContain("truncate");
    expect(summary.lastElementChild?.className).toContain("shrink-0");
    expect(summary.title).toBe(`${OPTIONS[0].label}、旧規程、kb-unknown`);
    const chips = host.querySelector('ul[aria-label="選択中のナレッジベース"]')!;
    expect(chips.textContent).toContain(OPTIONS[0].label);
    expect(chips.querySelector("span")?.className).not.toContain("truncate");
    expect(chips.textContent).toContain("旧規程アーカイブ済み");
    expect(chips.textContent).toContain("kb-unknown");
    click(host.querySelector('[aria-label="旧規程 を選択から外す"]')!);
    expect(onChange).toHaveBeenLastCalledWith(["kb-1", "kb-unknown"]);
    expect(summary.textContent).toBe(`${OPTIONS[0].label}、kb-unknown`);
  });

  it("labelHidden と labelledBy では、見出しとボタンの要約で名前を付ける（自分のラベルを二重に置かない）", () => {
    act(() =>
      root.render(
        <>
          <h3 id="kb-heading">参照先</h3>
          <MultiHarness labelHidden labelledBy="kb-heading" />
        </>
      )
    );
    const button = host.querySelector<HTMLButtonElement>("#kb")!;
    const [nameId] = button.getAttribute("aria-labelledby")!.split(" ");
    expect(nameId).toBe("kb-heading");
    expect(host.querySelectorAll("label")).toHaveLength(0);
  });

  it("hideable な候補は既定で隠し（選択済みは残す）、チェックを外すと出す", () => {
    openMulti(
      mountMulti({
        initial: ["kb-2"],
        labels: { hideHideable: "空のKBを隠す", hiddenCount: (count) => `空 ${count} 件を非表示中` },
      })
    );
    // 奇数番目（kb-2, kb-4, …）が hideable。kb-2 は選択済みなので残る。
    expect(options()).toHaveLength(151);
    expect(document.body.textContent).toContain("空 149 件を非表示中");
    click(document.querySelector('[role="dialog"] input[type="checkbox"]')!);
    expect(options()).toHaveLength(300);
  });

  it("サーバー側の検索（remote）では画面側で絞り込まず、「さらに表示」と最後の候補からの ↓ で続きを読む", () => {
    const onLoadMore = vi.fn();
    const onQueryChange = vi.fn();
    const page = OPTIONS.slice(0, 50);
    const input = openMulti(
      mountMulti({
        options: page,
        onQueryChange,
        remote: { total: 300, hasMore: true, loadingMore: false, searching: false, onLoadMore },
      })
    );
    expect(options()).toHaveLength(50);
    expect(document.body.textContent).toContain("50 / 300 件");
    type(input, "存在しない");
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    // 絞り込みは呼び出し側（サーバー）が行う。
    expect(onQueryChange).toHaveBeenLastCalledWith("存在しない");
    expect(options()).toHaveLength(50);
    click(buttonByText("さらに表示"));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    for (let step = 0; step < 49; step += 1) keydown(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options()[49].id);
    keydown(input, "ArrowDown");
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it("スクロール領域へフォーカスが移っても開いたままで、Esc でボタンへ戻る", () => {
    const onChange = vi.fn();
    const button = mountMulti({ initial: ["kb-1"], onChange });
    openMulti(button);
    const list = document.querySelector<HTMLElement>('[role="listbox"]')!;
    focus(list);
    expect(document.activeElement).toBe(list);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    keydown(list, "Escape");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("「完了」で閉じてボタンへ戻る", () => {
    const button = mountMulti();
    openMulti(button);
    click(buttonByText("完了"));
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });

  it("Shift+Tab は検索欄からボタンへ戻り、最後の操作（完了）からの Tab は閉じてボタンへ戻す（既定の Tab で次へ進む）", () => {
    const button = mountMulti();
    const input = openMulti(button);
    const back = keydown(input, "Tab", { shiftKey: true });
    expect(back.defaultPrevented).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);

    openMulti(button);
    const done = buttonByText("完了");
    focus(done);
    const forward = keydown(done, "Tab");
    expect(forward.defaultPrevented).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });

  it("外側を押すと閉じ（検索語も消す）、ボタンの下の chip を押しても閉じない", () => {
    const onQueryChange = vi.fn();
    const button = mountMulti({ initial: ["kb-1", "kb-2"], onQueryChange });
    type(openMulti(button), "-1");
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    act(() => {
      host.querySelector('[aria-label="ナレッジベース-2 を選択から外す"]')!.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true })
      );
    });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(onQueryChange).toHaveBeenLastCalledWith("");
  });
});

function SingleHarness({
  initial = "",
  onChange,
  ...props
}: { initial?: string; onChange?: (value: string) => void } & Partial<SearchableSelectFieldProps>) {
  const [value, setValue] = useState(initial);
  return (
    <SearchableSelectField
      id="kb-filter"
      label="ナレッジベース"
      options={OPTIONS}
      {...props}
      value={value}
      onValueChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

function mountSingle(props: Parameters<typeof SingleHarness>[0] = {}) {
  act(() => root.render(<SingleHarness {...props} />));
  return host.querySelector<HTMLButtonElement>("#kb-filter")!;
}

function searchInput() {
  return document.querySelector<HTMLInputElement>('[role="dialog"] input[role="combobox"]')!;
}

describe("SearchableSelectField", () => {
  it("ボタンは選択中の名前を切らずに出し、ラベルと値の両方で読み上げる", () => {
    const button = mountSingle({ initial: "kb-1" });
    const [labelId, valueId] = button.getAttribute("aria-labelledby")!.split(" ");
    expect(document.getElementById(labelId)?.textContent).toBe("ナレッジベース");
    expect(document.getElementById(valueId)?.textContent).toBe(OPTIONS[0].label);
    expect(document.getElementById(valueId)?.className).not.toContain("truncate");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("required はボタンに aria-required を付けず（role=button は持てない）、ラベルの「必須」のタグを読み上げる（#1595）", () => {
    const button = mountSingle({ initial: "kb-1", required: true });
    expect(button.hasAttribute("aria-required")).toBe(false);
    const [labelId] = button.getAttribute("aria-labelledby")!.split(" ");
    const label = document.getElementById(labelId)!;
    expect(label.textContent).toBe("ナレッジベース必須");
    expect(label.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it("閉じたボタンは値と開閉の印だけで虫眼鏡を持たず、虫眼鏡は開いたパネルの検索欄だけにある（#1771）", () => {
    const button = mountSingle({ placeholder: "ナレッジベースを検索して選択…" });
    // ボタンの svg は開閉の印（chevron）だけ。
    const icons = Array.from(button.querySelectorAll("svg"));
    expect(icons.map((icon) => icon.getAttribute("class"))).toEqual([expect.stringContaining("lucide-chevron-down")]);
    expect(button.querySelector("svg.lucide-search")).toBeNull();
    click(button);
    advance(20);
    const panel = document.querySelector<HTMLElement>("[data-searchable-select-popover]")!;
    expect(panel.querySelectorAll("svg.lucide-search")).toHaveLength(1);
    expect(searchInput().parentElement?.querySelector("svg.lucide-search")).not.toBeNull();
    expect(button.querySelector("svg.lucide-search")).toBeNull();
  });

  it("leadingIcon（対象の種類のアイコン）はボタンの先頭に読み上げない 16px のアイコンを出し、ボタンの名前を変えない（#635）", () => {
    const button = mountSingle({ leadingIcon: Database, placeholder: "データベースを選択…" });
    const icon = button.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.getAttribute("width")).toBe("16");
    // 先頭のアイコンは値の前（最後の svg は開閉の印）。
    expect(button.querySelectorAll("svg")).toHaveLength(2);
    const [, valueId] = button.getAttribute("aria-labelledby")!.split(" ");
    expect(document.getElementById(valueId)?.textContent).toBe("データベースを選択…");
  });

  it("選択中が候補（検索結果のページ）に無いときは selectedOption の名前を出す", () => {
    const button = mountSingle({
      initial: "kb-999",
      selectedOption: { value: "kb-999", label: "遠くのナレッジベース" },
    });
    expect(button.textContent).toContain("遠くのナレッジベース");
  });

  it("開くと検索欄へ移り、選択中を強調する。↓ と Enter で選んで閉じ、ボタンへ戻る", () => {
    const onChange = vi.fn();
    const button = mountSingle({ initial: "kb-3", onChange });
    click(button);
    advance(20);
    const input = searchInput();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("ナレッジベース");
    expect(input.getAttribute("aria-label") ?? document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe(
      "ナレッジベースを検索"
    );
    expect(input.getAttribute("aria-activedescendant")).toBe(options()[2].id);
    expect(options()[2].getAttribute("aria-selected")).toBe("true");
    keydown(input, "ArrowDown");
    const enter = keydown(input, "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith("kb-4");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("入力で絞り込み、IME の変換中は絞り込まず Enter でも選ばない", () => {
    const onChange = vi.fn();
    const button = mountSingle({ onChange });
    click(button);
    const input = searchInput();
    composition(input, "compositionstart");
    type(input, "ないれ", { composing: true });
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    expect(options()).toHaveLength(300);
    keydown(input, "Enter", { composing: true });
    expect(onChange).not.toHaveBeenCalled();
    composition(input, "compositionend");
    type(input, "-25");
    advance(SEARCH_FIELD_DEBOUNCE_MS);
    // -25, -250〜-259
    expect(options()).toHaveLength(11);
  });

  it.each(["listbox", "dialog"])("%s にフォーカスがあるときも Esc と Tab で閉じてボタンへ戻る", (role) => {
    for (const key of ["Escape", "Tab"]) {
      const button = mountSingle();
      click(button);
      const region = document.querySelector<HTMLElement>(`[role="${role}"]`)!;
      focus(region);
      expect(document.activeElement).toBe(region);
      keydown(region, key);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(button);
    }
  });

  it("Esc で閉じてボタンへ戻り、囲むダイアログへ伝えない。検索語は次に開いたとき残らない", () => {
    const outer = vi.fn();
    const button = mountSingle();
    document.addEventListener("keydown", outer);
    click(button);
    const input = searchInput();
    type(input, "-7");
    const escape = keydown(input, "Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button);
    click(button);
    expect(searchInput().value).toBe("");
    expect(options()).toHaveLength(300);
    document.removeEventListener("keydown", outer);
  });

  it("Tab で閉じてボタンへ戻る（Shift+Tab はボタンに止まる）", () => {
    const button = mountSingle();
    click(button);
    const shiftTab = keydown(searchInput(), "Tab", { shiftKey: true });
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("サーバー側の検索（remote）では、最後の候補から ↓ で続きを読む", () => {
    listHeights({ scrollHeight: 600, clientHeight: 300 }); // 一覧があふれている（自動では読まない）
    const onLoadMore = vi.fn();
    const button = mountSingle({
      options: OPTIONS.slice(0, 3),
      remote: { total: 300, hasMore: true, loadingMore: false, searching: false, onLoadMore },
    });
    click(button);
    const input = searchInput();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("3 / 300 件");
    keydown(input, "ArrowDown");
    keydown(input, "ArrowDown");
    expect(onLoadMore).not.toHaveBeenCalled();
    keydown(input, "ArrowDown");
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("読み込んだ候補が一覧の高さに満たず続きがあるときは、スクロールを待たずに続きを読む（#1708）", () => {
    listHeights({ scrollHeight: 150, clientHeight: 150 }); // 3 件で一覧がスクロールしない
    const onLoadMore = vi.fn();
    const remote = { total: null as number | null, hasMore: true, loadingMore: false, searching: false, onLoadMore };
    const button = mountSingle({ options: OPTIONS.slice(0, 3), remote: { ...remote, total: 300 } });
    expect(onLoadMore).not.toHaveBeenCalled(); // 開くまでは読まない
    click(button);
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // 読み込み中は待ち、読み終えて候補が増えても一覧に満たなければ、もう一度読む。
    act(() => root.render(<SingleHarness options={OPTIONS.slice(0, 3)} remote={{ ...remote, total: 300, loadingMore: true }} />));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    act(() => root.render(<SingleHarness options={OPTIONS.slice(0, 5)} remote={{ ...remote, total: 300 }} />));
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    // 続きを読んでも候補が増えなければ、自動では繰り返さない。
    act(() => root.render(<SingleHarness options={OPTIONS.slice(0, 5)} remote={{ ...remote, total: 300, loadingMore: true }} />));
    act(() => root.render(<SingleHarness options={OPTIONS.slice(0, 5)} remote={{ ...remote, total: 300 }} />));
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    // 続きが無ければ読まない。
    act(() => root.render(<SingleHarness options={OPTIONS.slice(0, 7)} remote={{ ...remote, total: 7, hasMore: false }} />));
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it("検索中は自動で続きを読まない", () => {
    listHeights({ scrollHeight: 150, clientHeight: 150 });
    const onLoadMore = vi.fn();
    const button = mountSingle({
      options: OPTIONS.slice(0, 3),
      remote: { total: 300, hasMore: true, loadingMore: false, searching: true, onLoadMore },
    });
    click(button);
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it("選択肢が無いまま取得中は、一覧の先頭に左寄せの読み込み中の行と選択肢の形の Skeleton を出す（#2510）", () => {
    const button = mountSingle({
      options: [],
      remote: { total: 0, hasMore: false, loadingMore: false, searching: true, onLoadMore: vi.fn() },
    });
    click(button);
    const loading = document.querySelector('[data-testid="select-list-loading"]')!;
    expect(loading).not.toBeNull();
    expect(loading.querySelector(".pr-spinner")).not.toBeNull();
    expect(loading.querySelector('[data-skeleton="list"]')).not.toBeNull();
    expect(loading.className).not.toContain("text-center");
  });
});

/** happy-dom はレイアウトしないので、一覧の高さを決めて「あふれているか」を再現する。 */
function listHeights({ scrollHeight, clientHeight }: { scrollHeight: number; clientHeight: number }) {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(scrollHeight);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(clientHeight);
}

describe("チャットの対象のコンパクトな選択", () => {
  it("選択名は一行に収め、読み上げ名に欄名と必須を保持する", () => {
    act(() => root.render(<SearchableSelectField id="synthetic-target" label="対象" required labelPlacement="compact" size="sm" value="kb-1" options={OPTIONS} onValueChange={() => {}} />));
    const button = host.querySelector<HTMLButtonElement>("#synthetic-target")!;
    const ids = button.getAttribute("aria-labelledby")!.split(" ");
    // 読み上げ名は「欄名 値 必須」の順（#4560）。
    expect(ids.map(id => document.getElementById(id)?.textContent)).toEqual(["対象", OPTIONS[0].label, "必須"]);
    // 選んだ後の「必須」は見せず（ボタンの文字は値だけ）、読み上げ名にだけ入れる。
    expect(button.textContent).toBe(OPTIONS[0].label);
    expect(document.getElementById(ids[2])?.hidden).toBe(true);
    expect(host.querySelector("[data-filter-select-label]")).toBeNull();
    expect(document.getElementById(ids[1])?.getAttribute("title")).toBe(OPTIONS[0].label);
    act(() => button.click());
    expect(document.querySelector("[role=dialog]")?.getAttribute("aria-label")).toBe("対象");
  });
  it("読み上げだけの「必須」をボタンの後ろに置かない（外枠の space-y でボタンの下に余白が付く。#4656）", () => {
    act(() => root.render(<SearchableSelectField id="synthetic-last" label="対象" required labelPlacement="compact" size="sm" value="kb-1" options={OPTIONS} onValueChange={() => {}} />));
    const button = host.querySelector<HTMLButtonElement>("#synthetic-last")!;
    expect(button.parentElement?.lastElementChild).toBe(button);
  });
  it("未選択では見えている「値 必須」を読み上げ名の末尾に同じ並びで含め、ラベルに必須を重ねない（#4560）", () => {
    act(() => root.render(<SearchableSelectField id="synthetic-empty" label="対象" required labelPlacement="compact" size="sm" value="" placeholder="未選択" options={OPTIONS} onValueChange={() => {}} />));
    const button = host.querySelector<HTMLButtonElement>("#synthetic-empty")!;
    const ids = button.getAttribute("aria-labelledby")!.split(" ");
    expect(ids.map(id => document.getElementById(id)?.textContent)).toEqual(["対象", "未選択", "必須"]);
    const badge = document.getElementById(ids[2])!;
    expect(button.contains(badge)).toBe(true);
    expect(badge.closest("[aria-hidden]")).toBeNull();
    expect(badge.hidden).toBe(false);
    expect(host.querySelector("label")?.textContent).toBe("対象");
    // 「必須」は値の直後（同じまとまりの中）に置き、矢印だけを右端に残す（#5384）。
    expect(badge.previousElementSibling?.id).toBe(ids[1]);
    expect(badge.parentElement?.parentElement).toBe(button);
    expect(button.children).toHaveLength(2);
  });
});
