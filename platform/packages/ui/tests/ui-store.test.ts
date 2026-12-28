import { afterEach, expect, it, vi } from "vitest";
import { UI_STORAGE_KEY, createUiStore } from "../src/store/ui-store";

afterEach(() => vi.unstubAllGlobals());

function stubBrowser(saved?: object) {
  const items = new Map<string, string>();
  const listeners: ((event: { key: string | null }) => void)[] = [];
  const localStorage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  };
  const save = (state: object) => localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ state, version: 0 }));
  if (saved) save(saved);
  vi.stubGlobal("window", {
    localStorage,
    matchMedia: () => ({ matches: false }),
    addEventListener: (_type: string, listener: (event: { key: string | null }) => void) => { listeners.push(listener); },
  });
  return { save, notify: () => listeners.forEach((listener) => { listener({ key: UI_STORAGE_KEY }); }) };
}

it("製品を移っても（別のストアでも）サイドバーの開閉と配色を引き継ぐ（#7351）", () => {
  stubBrowser();
  const rag = createUiStore();
  rag.getState().setSidebarCollapsed(true);
  rag.getState().setTheme("dark");
  rag.getState().setSectionCollapsed("nav.section.use", true);

  const agent = createUiStore().getState();
  expect(agent.sidebarCollapsed).toBe(true);
  expect(agent.theme).toBe("dark");
  expect(agent.collapsedSections).toEqual({ "nav.section.use": true });
});

it("別のタブで変えた値を取り込み、古い値で上書きしない（#7351）", () => {
  const browser = stubBrowser({ theme: "light", sidebarCollapsed: false, collapsedSections: {} });
  const store = createUiStore();
  browser.save({ theme: "dark", sidebarCollapsed: true, collapsedSections: {} });
  browser.notify();
  expect(store.getState().theme).toBe("dark");
  store.getState().setSectionCollapsed("nav.section.use", true);
  expect(createUiStore().getState()).toMatchObject({ theme: "dark", sidebarCollapsed: true });
});

it("保存済みのテーマが dark 以外（以前の system など）ならライトとして読む（#6255）", () => {
  for (const [saved, expected] of [["system", "light"], ["dark", "dark"], [undefined, "light"]] as const) {
    stubBrowser({ theme: saved });
    expect(createUiStore().getState().theme).toBe(expected);
  }
});
