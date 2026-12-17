import { inspectThemeParity } from "./theme-contract";
import {
  findFieldsOffWidthScale, findToolbarFieldWidthMismatch, findToolbarMisalignment,
  type EvaluatePage,
} from "./layout-checks";

// フィールドがある全画面で共有の幅の段を検査する。段組みの判定は ListToolbar の仕様に従う。
export async function checkFieldLayout(page: EvaluatePage) {
  const [width, stacked, row] = await Promise.all([
    findFieldsOffWidthScale(page), findToolbarFieldWidthMismatch(page), findToolbarMisalignment(page),
  ]);
  if (width.length || stacked.length || row.length) {
    throw new Error("入力欄・ツールバーの配置 " + JSON.stringify({ width, stacked, row }));
  }
}

type MediaPage = EvaluatePage & {
  keyboard: { press(key: string): Promise<void> };
  emulateMedia(options: { forcedColors?: "active" | null; reducedMotion?: "reduce" | null }): Promise<void>;
};

// メニューは確認画面を開くと閉じるので、開いている時点の背景色を保存する。
export function menuSurface() {
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  if (!menu?.getClientRects().length) throw new Error("操作メニューが表示されていません");
  return getComputedStyle(menu).backgroundColor;
}

export function inspectControls({ name, theme, menu }: { name: string; theme: string; menu: string }) {
  const issues: string[] = [];
  const visible = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
    .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
  const selector = name === "navigation" ? "nav [aria-current=page]" :
    name === "dialog" ? '[role="alertdialog"]' : '[data-testid="appearance-theme-toggle"]';
  const group = visible(selector)[0];
  if (!group) throw new Error("操作の検査対象がありません: " + name);
  const icons = Array.from(group.querySelectorAll("svg"));
  if (name === "navigation" || name === "dialog") {
    const size = name === "navigation" ? 16 : 20;
    if (!icons.length) issues.push("アイコンがありません");
    for (const icon of icons) {
      const css = getComputedStyle(icon);
      if (css.width !== size + "px" || css.height !== size + "px") issues.push("アイコンの寸法 " + css.width + " / " + css.height);
    }
  }
  if (name === "form" || name === "dialog") {
    const buttons = Array.from(group.querySelectorAll("button"));
    if (buttons.length < 2 || new Set(buttons.map((el) => Boolean(el.querySelector("svg")))).size !== 1) {
      issues.push("同じ操作グループのアイコンの有無が混在しています");
    }
  }
  if (name === "dialog" && theme === "dark") {
    const card = visible("[data-page-body] > [data-card]")[0];
    if (!card) throw new Error("カードがありません");
    const colors = [getComputedStyle(card).backgroundColor, menu, getComputedStyle(group).backgroundColor];
    if (colors.some((color) => !color.startsWith("rgb(")) || new Set(colors).size !== colors.length) {
      issues.push("カード・メニュー・確認画面の暗色面を区別できません " + colors.join(" / "));
    }
  }
  return issues;
}

export async function checkMedia(page: MediaPage, name: string, theme: string, menu: string) {
  if (name === "navigation") await page.evaluate(inspectThemeParity, undefined);
  if (name === "list") {
    await page.evaluate(() => document.querySelector<HTMLInputElement>("#api-key-search")!.focus(), undefined);
    await page.keyboard.press("a");
    await page.keyboard.press("Tab");
    await page.evaluate(() => {
      const button = document.activeElement;
      if (!button?.matches('button[aria-controls="api-key-search"]') || !button.getAttribute("aria-label")?.trim()) {
        throw new Error("検索欄の消去ボタンに Tab で移動できません");
      }
    }, undefined);
    await page.keyboard.press("Enter");
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("#api-key-search");
      if (!input || input.value || document.activeElement !== input) throw new Error("消去後に入力欄へ戻れません");
    }, undefined);
  }
  const issues: string[] = name === "list" ? [] : await page.evaluate(inspectControls, { name, theme, menu });
  if (issues.length) throw new Error(issues.join(" / "));
  try {
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await page.evaluate(async (scenario) => {
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      if (!matchMedia("(forced-colors: active)").matches || !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        throw new Error("強制カラーと動きの抑制が反映されていません");
      }
      const selector = scenario === "list" ? 'input[type="search"]#api-key-search' :
        scenario === "navigation" ? 'nav [aria-current="page"]' :
        scenario === "dialog" ? '[role="alertdialog"] button' : '[data-testid="appearance-theme-toggle"] button';
      const targets = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((el) => el.getClientRects().length);
      if (!targets.length) throw new Error("強制カラーの検査対象がありません");
      for (const el of targets) {
        const css = getComputedStyle(el);
        if (css.visibility !== "visible" || Number(css.opacity) === 0 || css.backgroundColor === css.color) {
          throw new Error("強制カラーで操作を識別できません " + selector);
        }
        if (scenario === "navigation" && css.backgroundColor === "rgba(0, 0, 0, 0)") throw new Error("現在地の背景がありません");
      }
      if (scenario === "dialog") {
        const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
        // 共通 CSS の上限は 0.01ms。処理中のスピナーは検査に含めない。
        for (const el of [dialog.parentElement!, dialog, ...targets]) {
          const css = getComputedStyle(el);
          for (const seconds of [css.animationDuration, css.transitionDuration].join(",").split(",")) {
            if (!seconds.trim().endsWith("s") || !(parseFloat(seconds) <= 0.00001)) throw new Error("動きの抑制が効いていません " + seconds);
          }
        }
      }
    }, name);
  } finally {
    await page.emulateMedia({ forcedColors: null, reducedMotion: null });
  }
}

// アカウントのタブは URL と選択状態が同期する。変更後に最初のタブへフォーカスが戻らないことも確認する。
export async function checkAccountTabs(page: MediaPage) {
  const selected = '[data-page-header] [role="tab"][aria-selected="true"]';
  await page.evaluate((selector) => {
    const tab = document.querySelector<HTMLElement>(selector);
    if (!tab) throw new Error("選択中のタブがありません");
    tab.focus();
  }, selected);
  try {
    await page.emulateMedia({ forcedColors: "active" });
    for (const [key, index] of [["Home", 0], ["ArrowRight", 1], ["ArrowLeft", 0], ["End", 1]] as const) {
      await page.keyboard.press(key);
      await page.evaluate(async (expected) => {
        if (!matchMedia("(forced-colors: active)").matches) throw new Error("強制カラーではありません");
        const start = performance.now();
        while (performance.now() - start < 3000) {
          await new Promise(requestAnimationFrame);
          const tabs = Array.from(document.querySelectorAll<HTMLElement>('[data-page-header] [role="tab"]'));
          if (new URLSearchParams(location.search).get("tab") !== (expected === 0 ? "api-keys" : "password")) continue;
          if (tabs.length !== 2 || tabs[expected].getAttribute("aria-selected") !== "true") continue;
          if (document.activeElement !== tabs[expected] || tabs[expected].tabIndex !== 0 ||
              tabs[1 - expected].tabIndex !== -1 || tabs[1 - expected].getAttribute("aria-selected") !== "false") continue;
          const probe = document.createElement("span");
          probe.style.cssText = "forced-color-adjust:none;color:Highlight;background:Canvas";
          document.body.append(probe);
          try {
            const colors = getComputedStyle(probe);
            const active = getComputedStyle(tabs[expected]);
            const other = getComputedStyle(tabs[1 - expected]);
            if (active.borderBottomColor === colors.color && parseFloat(active.borderBottomWidth) > 0 &&
                other.borderBottomColor === colors.backgroundColor && colors.color !== colors.backgroundColor) return;
          } finally {
            probe.remove();
          }
        }
        throw new Error("タブの URL・選択・フォーカス・強制カラーの下線が一致しません " + expected);
      }, index);
    }
  } finally {
    await page.emulateMedia({ forcedColors: null });
  }
}
