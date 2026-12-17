// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { contrastRatio } from "../e2e/page-contract";
import { Tabs } from "../src/components/ui/tabs";

it("コントラストの境界を丸めず、前景と背景を交換しても同じ値になる", () => {
  const white = "rgb(255, 255, 255)";
  const black = "rgb(0, 0, 0)";
  expect(contrastRatio(white, black)).toBe(21);
  expect(contrastRatio(black, white)).toBe(21);
  expect(contrastRatio(black, black)).toBe(1);
  expect(contrastRatio("rgb(119, 119, 119)", white)).toBeLessThan(4.5);
  expect(contrastRatio("rgb(118, 118, 118)", white)).toBeGreaterThan(4.5);
  expect(contrastRatio("rgb(149, 149, 149)", white)).toBeLessThan(3);
  expect(contrastRatio("rgb(148, 148, 148)", white)).toBeGreaterThan(3);
});

it("合成できない色や範囲外の色を合格にしない", () => {
  for (const color of ["", "transparent", "rgba(0, 0, 0, 0.5)", "rgb(256, 0, 0)"]) {
    expect(() => contrastRatio(color, "rgb(0, 0, 0)")).toThrow();
  }
});

it("タブの矢印・Home・End は無効な項目を飛ばし、フォーカスと選択と Tab 順をそろえる", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const items = ["先頭", "無効", "中央", "末尾"].map((label, i) => ({ label, id: String(i), disabled: i === 1 }));
  function Example() {
    const [value, select] = useState("0");
    return <Tabs items={items} value={value} onChange={select} ariaLabel="切り替え" />;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<Example />));
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs).toHaveLength(4);
    tabs[0].focus();
    for (const [key, index] of [["ArrowRight", 2], ["ArrowLeft", 0], ["ArrowLeft", 3],
      ["ArrowRight", 0], ["End", 3], ["Home", 0]] as const) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      act(() => { document.activeElement!.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(tabs[index]);
      expect(tabs.filter((el) => el.tabIndex === 0)).toEqual([tabs[index]]);
      expect(tabs.filter((el) => el.getAttribute("aria-selected") === "true")).toEqual([tabs[index]]);
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
