/**
 * 3 製品の e2e が共通に使う、等幅の識別子（共有の `IdentifierText`）の折り返しの検査（#6299）。
 *
 * - `findIdentifierWrapViolations`: 画面に出ている識別子のうち、決めた見せ方を外れたもの
 *   - 1 行の識別子（`truncate`）: 2 行以上になった・省略したのに全体（`title`）が無い・幅がつぶれて読めない
 *     （省略する識別子は置き場所の幅を広げないので、置き場所に幅が無いとつぶれる）
 *   - 折る識別子（既定）: 語（英数字の並び）の途中で折れた（区切り `IDENTIFIER_WRAP_DELIMITERS`・空白の直後は折ってよい）
 * - `countIdentifiers`: 検査の対象になる識別子の数（0 件のまま検査が通らないように、spec で数を確かめる）
 * - `chromiumAccessibleNames`: Chromium の読み上げ名（名前を持つ要素の中の識別子が `<wbr>` で空白に切れないか。#6353）
 *
 * 製品の spec は相対パスで import し、結果を製品の `expect` で確かめる:
 *
 * ```ts
 * expect(await countIdentifiers(page, "table")).toBeGreaterThan(0);
 * expect(await findIdentifierWrapViolations(page, "table")).toEqual([]);
 * ```
 *
 * `@playwright/test` の型は import しない（layout-checks.ts と同じ）。page.evaluate に渡す関数はブラウザの中で
 * 実行されるので、外の変数を参照しない（引数で渡す）。
 */
import { IDENTIFIER_WRAP_DELIMITERS } from "../src/components/ui/identifier-text";

import type { EvaluatePage } from "./layout-checks";

export interface IdentifierWrapViolation {
  /** 識別子の全体。 */
  text: string;
  /** `lines`: 1 行のはずが複数行 / `title`: 省略したのに全体が無い / `collapsed`: 幅がつぶれた / `mid-word`: 語の途中で折れた。 */
  kind: "lines" | "title" | "collapsed" | "mid-word";
  /** 行の数（`lines`）、幅の px（`collapsed`）、または折れた位置の前後（`mid-word`。「前|後」）。 */
  detail: string;
}

/** `scope`（CSS セレクタ。既定はページ全体）の中の、画面に出ている識別子の数。 */
export async function countIdentifiers(page: EvaluatePage, scope = "body"): Promise<number> {
  return page.evaluate((selector) => {
    let count = 0;
    for (const root of Array.from(document.querySelectorAll(selector))) {
      for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-identifier]"))) {
        if (element.getClientRects().length > 0) count += 1;
      }
    }
    return count;
  }, scope);
}

/** `scope`（CSS セレクタ。既定はページ全体）の中の識別子のうち、決めた見せ方を外れたもの。 */
export async function findIdentifierWrapViolations(
  page: EvaluatePage,
  scope = "body"
): Promise<IdentifierWrapViolation[]> {
  return page.evaluate(
    ({ selector, delimiters }) => {
      const violations: IdentifierWrapViolation[] = [];
      const seen = new Set<Element>();
      for (const root of Array.from(document.querySelectorAll(selector))) {
        for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-identifier]"))) {
          if (seen.has(element) || element.getClientRects().length === 0) continue;
          seen.add(element);
          // 読み上げ用の元の値（`inAccessibleName` の `sr-only`。#6353）は見た目の文字ではないので数えない。
          const isLabel = (node: Node) => Boolean(node.parentElement?.closest("[data-identifier-label]"));
          const visibleText = (root: HTMLElement) => {
            let value = "";
            const textWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let node = textWalker.nextNode(); node; node = textWalker.nextNode()) {
              if (!isLabel(node)) value += node.nodeValue ?? "";
            }
            return value;
          };
          const text = visibleText(element);
          if (element.dataset.identifier === "truncate") {
            const style = getComputedStyle(element);
            const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
            const lines = Math.round(element.getBoundingClientRect().height / lineHeight);
            if (lines > 1) violations.push({ text, kind: "lines", detail: String(lines) });
            if (element.scrollWidth - element.clientWidth > 1 && element.getAttribute("title") !== text) {
              violations.push({ text, kind: "title", detail: element.getAttribute("title") ?? "" });
            }
            // 省略していても、先頭の数文字（6 文字分）は読める幅が要る。
            const width = element.getBoundingClientRect().width;
            if (element.scrollWidth - element.clientWidth > 1 && width < Number.parseFloat(style.fontSize) * 0.6 * 6) {
              violations.push({ text, kind: "collapsed", detail: String(Math.round(width)) });
            }
            continue;
          }
          // 文字ごとの位置を取り、行が変わった所の直前の文字が区切りか空白かを確かめる。
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          let previous: { char: string; top: number; height: number } | null = null;
          let before = "";
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (isLabel(node)) continue;
            const value = node.nodeValue ?? "";
            for (let index = 0; index < value.length; index += 1) {
              range.setStart(node, index);
              range.setEnd(node, index + 1);
              const rect = range.getClientRects()[0];
              if (!rect || rect.width === 0) {
                before += value[index];
                continue;
              }
              // 語（英数字の並び）の途中だけを数える。区切り・空白・日本語の文字の直後は折ってよい。
              if (
                previous &&
                rect.top - previous.top > previous.height / 2 &&
                !delimiters.includes(previous.char) &&
                /[A-Za-z0-9]/.test(previous.char) &&
                /[A-Za-z0-9]/.test(value[index])
              ) {
                violations.push({ text, kind: "mid-word", detail: `${before.slice(-12)}|${value.slice(index, index + 12)}` });
              }
              previous = { char: value[index], top: rect.top, height: rect.height };
              before += value[index];
            }
          }
        }
      }
      return violations;
    },
    { selector: scope, delimiters: IDENTIFIER_WRAP_DELIMITERS }
  );
}

/** CDP の session（Playwright の `CDPSession`）。 */
interface AccessibilityCdpSession {
  send(method: "Accessibility.enable"): Promise<unknown>;
  send(method: "Accessibility.getFullAXTree"): Promise<unknown>;
  detach(): Promise<void>;
}

/** CDP の session を開けるもの（Playwright の `Page`。`page.context().newCDPSession(page)`）。 */
export interface CdpPage {
  context(): { newCDPSession(page: never): Promise<AccessibilityCdpSession> };
}

/**
 * Chromium の読み上げ名（CDP の `Accessibility.getFullAXTree`）で、`role` の要素の名前を返す（#6344・#6353）。
 * Playwright の `getByRole` の名前は自前の計算で、Chromium が `<wbr>` の位置ごとに入れる空白を再現しないので、
 * 名前を持つ要素の中の識別子（`IdentifierText` の `inAccessibleName`）の読み上げ名はこちらで確かめる。
 */
export async function chromiumAccessibleNames(page: CdpPage, role: string): Promise<string[]> {
  const client = await page.context().newCDPSession(page as never);
  try {
    await client.send("Accessibility.enable");
    const { nodes } = (await client.send("Accessibility.getFullAXTree")) as {
      nodes: Array<{ ignored?: boolean; role?: { value?: string }; name?: { value?: string } }>;
    };
    return nodes.filter((node) => !node.ignored && node.role?.value === role).map((node) => String(node.name?.value ?? ""));
  } finally {
    await client.detach();
  }
}
