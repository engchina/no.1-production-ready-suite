import { inspectThemeParity } from "./theme-contract";
import { FONT_SANS_PREFIX } from "./font-checks";
import { findObscuredFocus, type KeyboardPage } from "./focus-checks";
import { measureHorizontalOverflow, measureShellHiddenOverflow } from "./layout-checks";

type Page = KeyboardPage & {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  url(): string;
};

// 対象は不透明な単色の sRGB。透過色などを誤って白として合格させない。
export function contrastRatio(first: string, second: string) {
  function luminance(color: string) {
    const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (!match) throw new Error("不透明な sRGB ではありません: " + color);
    const [r, g, b] = match.slice(1).map((value) => {
      const c = Number(value) / 255;
      if (c > 1) throw new Error("色の成分が範囲外です: " + color);
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function inspectPage({ name, product, font }: { name: string; product: string; font: string }) {
  const issues: string[] = [];
  const pairs: { label: string; fg: string; bg: string; minimum: number }[] = [];
  const one = (selector: string) => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el || !el.getClientRects().length) throw new Error("表示対象がありません: " + selector);
    return el;
  };
  const check = (label: string, actual: string | number, expected: string | number) => {
    if (actual !== expected) issues.push(label + ": " + actual + " / " + expected);
  };
  const header = one("[data-page-header] > :first-child");
  const title = one("[data-page-header] h1");
  const body = one("[data-page-body]");
  const card = one("[data-page-body] > [data-card]");
  check("文書名", document.title, title.textContent?.trim() + " - Production Ready " + product);
  check("ルート", getComputedStyle(document.documentElement).fontSize, "14px");
  for (const [el, size] of [[document.body, 14], [body, 14], [title, 24]] as const) {
    const css = getComputedStyle(el);
    check(el.tagName, css.fontSize, size + "px");
    if (!css.fontFamily.startsWith(font)) issues.push("書体: " + css.fontFamily);
  }
  check("見出しの太さ", getComputedStyle(title).fontWeight, "600");
  if (name === "list") check("表", getComputedStyle(one("[data-data-table] table")).fontSize, "12px");
  const gutter = innerWidth < 640 ? "14px" : innerWidth < 1024 ? "21px" : "28px";
  for (const el of [header, body]) {
    const css = getComputedStyle(el);
    check(el.tagName + " 左余白", css.paddingLeft, gutter);
    check(el.tagName + " 右余白", css.paddingRight, gutter);
    check(el.tagName + " 幅制限", css.maxWidth, "none");
  }
  if ([1280, 1920, 2560].includes(innerWidth)) {
    for (const section of body.querySelectorAll<HTMLElement>("[data-card] form, [data-card] [role=search], [data-card] [data-list-toolbar]")) {
      if (!section.getClientRects().length || section.closest("dialog, [role=dialog], [role=alertdialog]")) continue;
      check("カード内の幅制限 " + section.tagName, getComputedStyle(section).maxWidth, "none");
    }
  }
  check("本文上余白", getComputedStyle(body).paddingTop, "21px");
  check("見出しと本文の左端", title.getBoundingClientRect().left, card.getBoundingClientRect().left);
  check("本文の右端", card.getBoundingClientRect().right, body.getBoundingClientRect().right - parseFloat(gutter));
  const sample = (label: string, element: HTMLElement, surface: HTMLElement, border = false) => {
    const css = getComputedStyle(element);
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      if (Number(getComputedStyle(node).opacity) !== 1) {
        issues.push(label + " 透過した要素のコントラストは測定できません");
        return;
      }
    }
    const background = getComputedStyle(surface);
    if (background.backgroundImage !== "none") {
      issues.push(label + " 背景画像上のコントラストは測定できません");
      return;
    }
    const bg = background.backgroundColor;
    pairs.push({ label, fg: css.color, bg, minimum: 4.5 });
    if (border) pairs.push({ label: label + " 枠線", fg: css.borderTopColor, bg, minimum: 3 });
  };
  sample("本文", card, card);
  if (name === "list") {
    const input = one("#api-key-search");
    sample("一覧の検索欄", input, input, true);
    const hint = getComputedStyle(input, "::placeholder");
    if (hint.opacity !== "1") issues.push("入力例の不透明度が 1 ではありません");
    pairs.push({ label: "入力例", fg: hint.color, bg: getComputedStyle(input).backgroundColor, minimum: 4.5 });
  }
  if (name === "form") {
    const choice = one('[data-testid="appearance-theme-toggle"] button[aria-pressed="false"]');
    sample("未選択のボタン", choice, choice, true);
  }
  if (name === "dialog") {
    const buttons = one('[role="alertdialog"]').querySelectorAll("button");
    if (buttons.length !== 2) issues.push("確認操作が不足しています");
    buttons.forEach((button, i) => sample("確認画面 " + i, button, button, i === 0));
  }
  return { issues, pairs, width: innerWidth };
}

// スクリーンショットを撮影した後で画面幅を変える。別のテストへは持ち越さない。
export async function checkPageContract(page: Page, name: string, product: string, mobile: boolean) {
  await page.evaluate(inspectThemeParity, undefined);
  if (name !== "form" && name !== "list" && name !== "dialog") return;
  if (name === "form" || name === "list") {
    const before = page.url();
    await page.keyboard.press("Tab");
    await page.evaluate(() => {
      const link = document.activeElement;
      if (!link?.matches('a[href="#pr-main"]:focus-visible')) throw new Error("最初の Tab で本文へのリンクに移動できません");
      const rect = link.getBoundingClientRect();
      const css = getComputedStyle(link);
      if (rect.top < 0 || rect.bottom > innerHeight || css.outlineStyle === "none" ||
          !link.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
        throw new Error("本文へのリンクまたはフォーカス枠が見えません");
      }
    }, undefined);
    await page.keyboard.press("Enter");
    if (page.url() !== before || !(await page.evaluate(() => document.activeElement?.id === "pr-main", undefined))) {
      throw new Error("URL を変えずに本文へ移動できません");
    }
  }
  const sizes = mobile ? [[375, 812], [812, 375], [320, 568]] : [[1440, 900], [1280, 800], [1366, 768], [1920, 1200], [2560, 1440], [720, 450]];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    }, undefined);
    const result = await page.evaluate(inspectPage, { name, product, font: FONT_SANS_PREFIX });
    if (result.width !== width) throw new Error("画面幅の変更が反映されていません");
    for (const { label, fg, bg, minimum } of result.pairs) {
      const ratio = contrastRatio(fg, bg);
      if (ratio < minimum) result.issues.push(label + " コントラスト " + ratio + " < " + minimum);
    }
    const shell = await measureShellHiddenOverflow(page);
    if (Math.max(await measureHorizontalOverflow(page), shell.horizontal, shell.vertical) > 1) result.issues.push("画面外へのはみ出し");
    if (result.issues.length) throw new Error(name + " " + width + "px " + result.issues.join(" / "));
  }
  // 元のサイズに戻してから、後続のキー操作も従来と同じ幅で検証する。
  await page.setViewportSize({ width: sizes[0][0], height: sizes[0][1] });
  if (name === "list") {
    const obscured = await findObscuredFocus(page, { steps: 4 });
    if (obscured.length) throw new Error("フォーカスが隠れています " + JSON.stringify(obscured));
  }
}
