import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

/**
 * サイドナビの開閉・配色テーマを保持する UI ストアの「ファクトリ」。
 *
 * 保存する localStorage の key は 3 製品で 1 つ。配備では 3 製品が同じ origin にあるので、製品を切り替えても
 * 開閉と配色が同じになる（#7351。ローカルの開発は port ごとに origin が違うため、製品ごとに持つ）。
 * パッケージ内の Sidebar はストアに依存せず props で値を受け取る。
 */
export const UI_STORAGE_KEY = "production-ready-suite.ui";

/** 配色テーマ。既定は "light"（OS の設定に追従する「自動」は持たない。#6255）。 */
export type ThemePreference = "light" | "dark";

export interface UiState {
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebarCollapsed: () => void;
  /**
   * サイドナビのセクション折りたたみの保存値。キーは NavSection.key、true で折りたたむ。
   * 未指定（キー無し）のセクションは NavSection.defaultCollapsed（既定は展開）に従う（#1563）。
   * 開閉の切り替えは既定を知る Sidebar が `setSectionCollapsed` で保存する。
   */
  collapsedSections: Record<string, boolean>;
  setSectionCollapsed: (key: string, collapsed: boolean) => void;
  /** 配色テーマの選好（永続化）。適用（html.dark 付与）はアプリ側で行う。 */
  theme: ThemePreference;
  setTheme: (theme: ThemePreference) => void;
}

/** 初期状態で畳む画面幅（px）。 */
const MOBILE_BREAKPOINT = 640;

const memoryStorage = new Map<string, string>();

const fallbackStorage: StateStorage = {
  getItem: (name) => memoryStorage.get(name) ?? null,
  setItem: (name, value) => memoryStorage.set(name, value),
  removeItem: (name) => memoryStorage.delete(name),
};

function resolveStorage(): StateStorage {
  if (typeof window === "undefined") {
    return fallbackStorage;
  }
  return window.localStorage;
}

function initialSidebarCollapsed(): boolean {
  return typeof window !== "undefined" && window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`).matches;
}

export function createUiStore() {
  // 戻り値の型は推論に委ねる（persist ミドルウェアが付与する `.persist` API を保持するため）。
  const store = create<UiState>()(
    persist(
      (set) => ({
        sidebarCollapsed: initialSidebarCollapsed(),
        setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
        toggleSidebarCollapsed: () =>
          set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
        collapsedSections: {},
        setSectionCollapsed: (key, collapsed) =>
          set((state) => ({
            collapsedSections: { ...state.collapsedSections, [key]: collapsed },
          })),
        theme: "light",
        setTheme: (theme) => set({ theme }),
      }),
      {
        name: UI_STORAGE_KEY,
        merge: (persisted, current) => {
          const saved = persisted && typeof persisted === "object"
            ? persisted as Partial<UiState> : {};
          // 保存済みの "dark" 以外（以前の "system" など）はライトとして読む（#6255）。
          const theme: ThemePreference = saved.theme === "dark" ? "dark" : "light";
          return { ...current, ...saved, collapsedSections: { ...saved.collapsedSections }, theme };
        },
        partialize: (state) => ({
          sidebarCollapsed: state.sidebarCollapsed,
          collapsedSections: state.collapsedSections,
          theme: state.theme,
        }),
        storage: createJSONStorage(resolveStorage),
      }
    )
  );
  // 別のタブ（ほかの製品を含む）で変えた値を取り込む。取り込まないと、次に保存するときに古い値で上書きする。
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.key === UI_STORAGE_KEY) void store.persist.rehydrate();
    });
  }
  return store;
}
