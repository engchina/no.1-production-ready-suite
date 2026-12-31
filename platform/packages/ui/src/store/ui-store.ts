import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

/**
 * サイドナビの開閉・配色テーマを保持する UI ストアの「ファクトリ」。
 *
 * 保存する localStorage の key は 3 製品で 1 つ。配備では 3 製品が同じ origin にあるので、製品を切り替えても
 * 開閉と配色が同じになる（#7351）。ローカルの開発は port ごとに origin が違うため、移るときに Cookie で渡す（#7517）。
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

/**
 * 同じ host の別の port（ローカルの開発のほかの製品）へのリンクを押したら、保存値を短い間だけの Cookie に置く。
 * Cookie は port で分かれないので、移った先が `takeHandedOver` で受け取る。配備は同じ origin なので何もしない（#7517）。
 */
function handOver(event: MouseEvent): void {
  const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
  if (!link || link.hostname !== window.location.hostname || link.origin === window.location.origin) return;
  const saved = resolveStorage().getItem(UI_STORAGE_KEY);
  if (typeof saved === "string") {
    document.cookie = `${UI_STORAGE_KEY}=${encodeURIComponent(saved)}; Path=/; Max-Age=60; SameSite=Lax`;
  }
}

/** 渡された保存値があれば、自分の保存に移して Cookie を消す。 */
function takeHandedOver(): void {
  if (typeof document === "undefined") return;
  const prefix = `${UI_STORAGE_KEY}=`;
  const cookie = document.cookie.split("; ").find((item) => item.startsWith(prefix));
  if (!cookie) return;
  document.cookie = `${prefix}; Path=/; Max-Age=0; SameSite=Lax`;
  try {
    void resolveStorage().setItem(UI_STORAGE_KEY, decodeURIComponent(cookie.slice(prefix.length)));
  } catch {
    // 壊れた値・使えない storage では、自分の保存値のまま動く。
  }
}

export function createUiStore() {
  takeHandedOver();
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
    // 未保存の確認（document の capture で止める）より先に受け取るので、window の capture で待つ。
    window.addEventListener("click", handOver, true);
  }
  return store;
}
