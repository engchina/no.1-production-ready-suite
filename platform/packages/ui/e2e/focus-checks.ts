/**
 * 3 製品の e2e が共通に使う、キーボードのフォーカスの検査（WCAG 2.2 の 2.4.11 フォーカスが隠れない・2.4.2 ページのタイトル。#6303）。
 *
 * - `findObscuredFocus`: Tab（と Shift+Tab）でフォーカスを進め、フォーカスした要素の矩形が固定の帯（`position: sticky` /
 *   `fixed` で `z-index` を持つ要素。`PageHeader`・表の見出しの行・通知の領域など）の矩形と重なった所を返す。
 *   2.4.11 は「完全に隠れない」だが、部分の重なりも読めない・押し間違える原因なので、重なりそのものを違反にする
 *   （固定の帯の高さだけスクロールの余白を空ける共有の仕組みで、重ならない状態を保てる）。
 * - `readDocumentTitle`: document の `<title>` と、見えているページの見出し（`PageHeader` の h1）を読む。
 *
 * 製品の spec は相対パスで import する（`layout-checks.ts` と同じ。RAG・Agent `../../platform/packages/ui/e2e/focus-checks`、
 * NL2SQL `../../../../platform/packages/ui/e2e/focus-checks`）:
 *
 * ```ts
 * expect(await findObscuredFocus(page, { steps: 40 })).toEqual([]);
 * ```
 *
 * `@playwright/test` の型は import しない（`layout-checks.ts` と同じ理由）。
 */
import type { EvaluatePage } from "./layout-checks";

/** キーボードで操作できる Playwright の `Page`。 */
export interface KeyboardPage extends EvaluatePage {
  keyboard: { press(key: string): Promise<void> };
}

export interface ObscuredFocus {
  /** 何回目のキー（1 始まり）と向き。 */
  step: number;
  direction: "forward" | "backward";
  /** フォーカスした要素（tag・id・data-testid・読み上げの名前の先頭）。 */
  element: string;
  /** 重なった固定の帯（tag・data-* の目印・class の先頭）。 */
  band: string;
  /** 重なった高さと幅（px）。 */
  overlap: { width: number; height: number };
}

export interface ObscuredFocusOptions {
  /** 片道のキーの回数（既定 40）。 */
  steps?: number;
  /** 始める要素を探す範囲（既定は本文 `#pr-main`。サイドバーのナビを飛ばす）。 */
  root?: string;
}

/** フォーカスした要素と固定の帯の重なり（ブラウザの中で実行する。外の変数を参照しない）。 */
function measureFocusedOverlap(): { element: string; band: string; overlap: { width: number; height: number } } | null {
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || active === document.documentElement || active.id === "pr-main") return null;
  const describe = (node: HTMLElement) => {
    const parts = [node.tagName.toLowerCase()];
    if (node.id) parts.push(`#${node.id}`);
    const testId = node.getAttribute("data-testid");
    if (testId) parts.push(`[data-testid=${testId}]`);
    for (const name of node.getAttributeNames()) {
      if (name.startsWith("data-") && name !== "data-testid" && parts.length < 4) parts.push(`[${name}]`);
    }
    const label = (node.getAttribute("aria-label") ?? node.textContent ?? "").trim().slice(0, 30);
    if (label) parts.push(`"${label}"`);
    return parts.join("");
  };
  const clip = (rect: DOMRect) => ({
    left: Math.max(0, rect.left),
    top: Math.max(0, rect.top),
    right: Math.min(window.innerWidth, rect.right),
    bottom: Math.min(window.innerHeight, rect.bottom),
  });
  const target = clip(active.getBoundingClientRect());
  if (target.right - target.left < 1 || target.bottom - target.top < 1) return null;
  // 部品と帯の両方を含むスクロール領域（無ければ画面）の、見えている高さ。内側の表などの低い領域では測らない。
  const visibleHeight = (band: HTMLElement) => {
    for (let parent = active.parentElement; parent; parent = parent.parentElement) {
      if (!parent.contains(band) || parent.scrollHeight <= parent.clientHeight) continue;
      if (!/auto|scroll/.test(getComputedStyle(parent).overflowY)) continue;
      const port = clip(parent.getBoundingClientRect());
      return port.bottom - port.top;
    }
    return window.innerHeight;
  };
  for (const node of document.querySelectorAll<HTMLElement>("body *")) {
    if (node === active || node.contains(active) || active.contains(node)) continue;
    const style = getComputedStyle(node);
    if (style.position !== "sticky" && style.position !== "fixed") continue;
    if (style.zIndex === "auto") continue;
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) continue;
    // 閉じた <details> の中（content-visibility: hidden）など、描かれていない帯は見ない。
    if (!node.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) continue;
    const band = clip(node.getBoundingClientRect());
    const width = Math.min(target.right, band.right) - Math.max(target.left, band.left);
    const height = Math.min(target.bottom, band.bottom) - Math.max(target.top, band.top);
    // 帯を除いた見える範囲より背の高い部品（長いタブパネルなど）は、どこへ送っても上か下が隠れるので見ない（#7515）。
    // 画面を覆う大きい帯の下に小さい部品が隠れるのは違反のまま（帯より背の高い部品だけを外す）。
    const activeHeight = active.getBoundingClientRect().height;
    const bandHeight = band.bottom - band.top;
    if (activeHeight > bandHeight && activeHeight > visibleHeight(node) - bandHeight) continue;
    if (width > 1 && height > 1) {
      return { element: describe(active), band: describe(node), overlap: { width: Math.round(width), height: Math.round(height) } };
    }
  }
  return null;
}

/** 本文の中の Tab で届く要素のうち、最初か最後のものへフォーカスを移す（ブラウザの中で実行する）。 */
function focusEdgeTabbable({ root, last }: { root: string; last: boolean }): boolean {
  const container = document.querySelector<HTMLElement>(root);
  if (!container) return false;
  const selector =
    'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]';
  const tabbables = Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (node) => node.tabIndex >= 0 && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden" && !node.closest("[inert]")
  );
  const target = last ? tabbables[tabbables.length - 1] : tabbables[0];
  if (!target) return false;
  target.focus();
  return true;
}

/**
 * 本文（既定 `#pr-main`）の最初の要素から Tab で `steps` 回進め、次に本文の最後の要素から Shift+Tab で `steps` 回
 * 戻りながら、フォーカスした要素が固定の帯と重なった所を返す。進む向きでは下から入る要素（下部の固定の行・通知）、
 * 戻る向きでは上から入る要素（貼り付いた見出し・表の見出しの行）を確かめる。最初と最後の要素へのフォーカスも測る。
 * フォーカスが本文の外（サイドバー・ドロワー）へ出ても続ける。帯を除いた見える範囲に収まらない背の高い部品は対象外。
 */
export async function findObscuredFocus(page: KeyboardPage, options: ObscuredFocusOptions = {}): Promise<ObscuredFocus[]> {
  const steps = options.steps ?? 40;
  const root = options.root ?? "#pr-main";
  const found: ObscuredFocus[] = [];
  const measure = async (step: number, direction: ObscuredFocus["direction"]) => {
    // フォーカスに伴うスクロールが描画に反映されてから測る。
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      undefined
    );
    const result = await page.evaluate(measureFocusedOverlap, undefined);
    if (result) found.push({ step, direction, ...result });
  };
  for (const direction of ["forward", "backward"] as const) {
    if (!(await page.evaluate(focusEdgeTabbable, { root, last: direction === "backward" }))) continue;
    await measure(0, direction);
    for (let step = 1; step <= steps; step += 1) {
      await page.keyboard.press(direction === "forward" ? "Tab" : "Shift+Tab");
      await measure(step, direction);
    }
  }
  return found;
}

export interface DocumentTitleState {
  /** document の `<title>`。 */
  title: string;
  /** 見えている `PageHeader` の見出し（h1）の文字。無ければ空。 */
  heading: string;
}

/** document の `<title>` と、見えているページの見出しを読む。 */
export async function readDocumentTitle(page: EvaluatePage): Promise<DocumentTitleState> {
  return page.evaluate(() => {
    const heading = Array.from(document.querySelectorAll<HTMLElement>("[data-page-header] h1")).find(
      (node) => node.getClientRects().length > 0
    );
    return { title: document.title, heading: heading?.textContent?.trim() ?? "" };
  }, undefined);
}
