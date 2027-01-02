// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { filterSearchableOptions, SEARCH_FIELD_DEBOUNCE_MS, targetOptions, TargetSelectField, type SelectTarget } from "../src";

// D-7501: 検索・回答プロファイル / 業務プロファイル / 業務 Agent を選ぶ欄の幅・並び・候補の中身を 3 製品でそろえる。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TARGETS: SelectTarget[] = [
  { id: "t10", name: "対象 10", description: "売上を集計する" },
  { id: "t2", name: "対象 2", description: "在庫を調べる", meta: "参照 KB 2 件" },
  { id: "default", name: "標準", description: "  ", isDefault: true },
  { id: "b", name: "対象 1", description: null },
  { id: "a", name: "対象 1" },
];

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
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("targetOptions（#7501）", () => {
  it("既定の対象を先頭にし、ほかは名前の順（同じ名前は id の順）に並べる", () => {
    expect(targetOptions(TARGETS).map((option) => option.value)).toEqual(["default", "a", "b", "t2", "t10"]);
    // 渡した一覧は並べ替えない（先頭を既定で選ぶ画面の選択を変えない）。
    expect(TARGETS[0].id).toBe("t10");
  });

  it("名前・説明・右端の補助情報を渡し、空の説明は出さない", () => {
    const options = targetOptions(TARGETS);
    expect(options.find((option) => option.value === "t2")).toEqual({
      value: "t2",
      label: "対象 2",
      description: "在庫を調べる",
      meta: "参照 KB 2 件",
    });
    expect(options[0].description).toBeUndefined();
  });

  it("同じ名前の対象が 2 つ以上あるときだけ、名前に ID を添える（#7989）", () => {
    expect(targetOptions(TARGETS).map((option) => option.label)).toEqual([
      "標準",
      "対象 1（a）",
      "対象 1（b）",
      "対象 2",
      "対象 10",
    ]);
    const notation = [{ id: "x", name: "ABC 窓口" }, { id: "y", name: "abc窓口" }];
    expect(targetOptions(notation).map((option) => option.label).sort()).toEqual(["ABC 窓口（x）", "abc窓口（y）"]);
  });

  it("名前と説明のどちらの文字でも絞り込める", () => {
    const values = (query: string) => filterSearchableOptions(targetOptions(TARGETS), query).map((option) => option.value);
    expect(values("売上")).toEqual(["t10"]);
    expect(values("対象 2")).toEqual(["t2"]);
  });
});

describe("TargetSelectField（#7501）", () => {
  function render(placement: "form" | "composer") {
    act(() =>
      root.render(
        <TargetSelectField
          id="target"
          label="対象"
          placement={placement}
          targets={TARGETS}
          value="t2"
          onValueChange={() => {}}
        />
      )
    );
    return host.querySelector<HTMLButtonElement>("#target")!;
  }

  it("form は上のラベル・md の高さ・lg の幅", () => {
    const button = render("form");
    expect(host.querySelector("[data-field-label]")?.getAttribute("data-field-label")).toBe("top");
    expect(button.className).toContain("--control-height-md");
    expect(button.className).toContain("--field-width-lg");
  });

  it("composer はラベルを読み上げだけにし、sm の高さ・全幅", () => {
    const button = render("composer");
    expect(host.querySelector("label")?.className).toContain("sr-only");
    expect(button.className).toContain("--control-height-sm");
    expect(button.className).not.toContain("--field-width-");
    expect(button.parentElement?.className).toContain("w-full");
  });

  it("開いた候補に説明を出し、説明の文字で絞り込む", () => {
    const button = render("form");
    act(() => button.click());
    const names = () => Array.from(document.querySelectorAll('[role="option"]'), (row) => row.getAttribute("data-value"));
    expect(names()).toEqual(["default", "a", "b", "t2", "t10"]);
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "売上");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      vi.advanceTimersByTime(SEARCH_FIELD_DEBOUNCE_MS);
    });
    expect(names()).toEqual(["t10"]);
    expect(document.querySelector('[role="option"]')?.textContent).toContain("売上を集計する");
  });
});
