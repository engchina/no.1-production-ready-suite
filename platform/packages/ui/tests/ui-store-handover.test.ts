// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

import { UI_STORAGE_KEY, createUiStore } from "../src/store/ui-store";

// ローカルの開発のほかの製品（同じ host の別の port）への引き継ぎ（#7517）。
const HOST = `${window.location.protocol}//${window.location.hostname}`;

function click(href: string): void {
  const link = document.createElement("a");
  link.href = href;
  link.innerHTML = "<span>製品</span>";
  link.addEventListener("click", (event) => { event.preventDefault(); });
  document.body.append(link);
  link.querySelector("span")!.click();
  link.remove();
}

afterEach(() => {
  localStorage.clear();
  document.cookie = `${UI_STORAGE_KEY}=; Path=/; Max-Age=0`;
});

it("別の port の製品へ移ると、サイドバーの開閉を 1 回だけ渡す", async () => {
  const store = createUiStore();
  store.getState().setSidebarCollapsed(true);
  store.getState().setSectionCollapsed("nav.section.use", true);
  click(`${HOST}:3999/`);

  // 移った先は origin が違うので、localStorage は別（前の値が残っている）。
  localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ state: { sidebarCollapsed: false }, version: 0 }));
  expect(createUiStore().getState()).toMatchObject({ sidebarCollapsed: true, collapsedSections: { "nav.section.use": true } });
  // happy-dom は Max-Age=0 の Cookie を、同じミリ秒の間だけ残す。
  await vi.waitFor(() => { expect(document.cookie).not.toContain(UI_STORAGE_KEY); });
});

it("同じ origin の製品と、外部のサイトへのリンクでは Cookie を書かない", () => {
  createUiStore().getState().setSidebarCollapsed(true);
  click("/rag/");
  click("https://example.com/");
  expect(document.cookie).not.toContain(UI_STORAGE_KEY);
});

it("壊れた値を受け取っても、自分の保存値で動く", () => {
  createUiStore().getState().setSidebarCollapsed(true);
  document.cookie = `${UI_STORAGE_KEY}=%E0%A4%A; Path=/`;
  expect(createUiStore().getState().sidebarCollapsed).toBe(true);
});
