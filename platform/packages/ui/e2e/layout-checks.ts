/**
 * 3 製品の e2e が共通に使う、一覧・入力欄の見た目の検査（#1891）。
 *
 * - `measureHorizontalOverflow`: ページ（documentElement と main）の横あふれ（px）
 * - `measureShellHiddenOverflow`: `AppShell` の外枠の隠れたあふれ（px。本文の下端が画面の外に切れる原因）
 * - `findEscapedAbsoluteElements`: スクロール領域の外へ抜け出した absolute の要素（`sr-only` など。本文の末尾の空白の原因）
 * - `findClippedPlaceholders`: placeholder の文字の幅が欄の内側の幅を超える欄（切れて読めない placeholder）
 * - `findFieldsOffWidthScale`: 幅の段（xs 8rem / sm 12rem / md 20rem / lg 28rem）にも親の幅いっぱいにも当たらない欄と、
 *   `FormGrid` のセルからはみ出した欄（任意）
 * - `findNarrowFieldTexts`: 補足・エラーの文が置き場所の幅（横に並べる行では min(20rem, 置き場所の幅)）より狭く折り返す欄
 * - `jumpToPage`: ページ送り（共通の `Pagination`）のページ番号の入力で移る
 * - `setFormGridMaxWidth`: `FormGrid` の置き場所の幅を狭めて確かめる（`FORM_GRID_PROBE_WIDTHS_REM`）
 * - `findToolbarMisalignment`: 一覧のツールバー（`ListToolbar`）の同じ行の操作部品の高さ・縦の中心のずれ（#1933）
 * - `findToolbarFieldWidthMismatch`: 縦に積んだ（狭い）ツールバーで、検索欄と幅のそろわない絞り込みの欄（#1933）
 * - `measureSearchablePanels`: 開いた検索つきの複数選択のパネルの下部の行（1 行か・件数の折り返し・操作の組の分かれ）と位置（#2091）
 * - `findIconTextMisalignment`: 文字の横のアイコン（lucide の svg）のうち、縦の中心が隣の文字の 1 行目の中心から
 *   ずれたもの（px。#2371）
 * - `findFloatingFormActionBars`: 本文を上から下へスクロールして、画面に貼り付く・`PageHeader` の上に描かれる
 *   フォームの確定の行（`FormActionBar`。#2715）
 * - `findNarrowFormActionStatuses`: フォームの操作の行（`FormActionBar`）の状態・失敗の文のうち、min(20rem, 行の幅) より
 *   狭い所に折り返すもの（#7663）
 * - `measureRowTitleOffset`: 一覧の行の題名と、同じ行のほかのセルの、文字の大きさと縦の中心のずれ（#7673）
 * - `findHeaderBandGaps`: 表の縦スクロールバーのための溝で、表頭の帯が切れている一覧の表（#7667）
 * - `findSizeContainersInFieldsetBox`: 中に container query の入れ物（`FormGrid` など）があり、直下が常設の入れ物 1 つに
 *   なっていない `<fieldset>`（箱を作らない `contents` の fieldset も含む。#6065・#6083・#6339）
 * - `findEmptyStatesOffSurface`: 白い面の上に無い・箱が二重の空の表示（`EmptyState`。#6251）
 * - `findOffCenterEmptyStates`: 左右の中央に無い空の表示（`EmptyState`。#7185）
 * - `findMidSentenceWraps`: 1 行に入らないのに、文末（。）の後で改行していない文（#7190）
 * - `findClippedFileDropzoneTexts`: ファイルのドロップ領域（`FileDropzone`）の中で、切れた・枠の外へ出た文（#6296）
 * - `measureFileDropzones`: 見えているファイルのドロップ領域の高さ・最小の高さと、形式・操作の表示が主な文の下へ
 *   回っているか（#6296）
 * - `findToolbarLabelViolations`: 一覧のツールバー（`ListToolbar`）の中の見えるラベルの付いた欄と、読み上げの名前・
 *   placeholder の無い検索欄（#6298）
 * - `findNarrowTableViolations`: 狭い画面（48rem 未満）で、列を畳む一覧の表（`DataTable` の列の `narrow`）が横にあふれる・
 *   行の最後の列（行の操作・状態）が表か画面の外に出る（#6297）
 * - `findClippedNameTexts`: 共有の部品の中で切れてはいけない名前（集計の指標のラベル・候補の一覧の行の名前が
 *   バッジに幅を奪われたもの）の切れ（#6318・#6319）と、一覧の表のセルで全体を見る手段の無い省略（#6320）
 *
 * 製品の spec は相対パスで import し（RAG・Agent `../../platform/packages/ui/e2e/layout-checks`、NL2SQL
 * `../../../../platform/packages/ui/e2e/layout-checks`）、結果を製品の `expect` で確かめる:
 *
 * ```ts
 * expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
 * expect(await findClippedPlaceholders(page)).toEqual([]);
 * await jumpToPage(page.getByTestId("file-list-pagination"), 3);
 * expect(await findToolbarMisalignment(page)).toEqual([]);
 * ```
 *
 * `@playwright/test` の型は import しない（この file は platform にあり、製品の node_modules から解決できないため。
 * `platform/scripts/e2e-impact/fixture.ts` と同じ）。必要な形だけを下に書く。
 * page.evaluate に渡す関数は、ブラウザの中で実行されるので外の変数を参照しない（引数で渡す）。
 */

/** `page.evaluate` を持つもの（Playwright の `Page`）。 */
import { NUMBER_SPIN_BUTTON_WIDTH_PX } from "../src/components/ui/number-spin-button";

export interface EvaluatePage {
  evaluate<R, A>(pageFunction: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
}

/** ページ番号の入力欄とボタンを探せるもの（Playwright の `Locator`。ページ送りの `nav`）。 */
export interface PaginationLocator {
  getByRole(
    role: "textbox",
    options: { name: string; exact?: boolean }
  ): { fill(value: string): Promise<void>; press(key: string): Promise<void> };
}

/** ページ全体（documentElement と main）の横あふれ（px）。表などの意図的な横スクロールは各自の箱の中に閉じる前提。 */
export async function measureHorizontalOverflow(page: EvaluatePage): Promise<number> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const main = document.querySelector("main");
    return Math.max(root.scrollWidth - root.clientWidth, main ? main.scrollWidth - main.clientWidth : 0);
  }, undefined);
}

/** 共通の `AppShell` の外枠の、隠れたスクロールのあふれ（px）。 */
export interface ShellHiddenOverflow {
  vertical: number;
  horizontal: number;
}

/**
 * 共通の `AppShell` の外枠（`main#pr-main` の親。`fixed inset-0` + `overflow: hidden`）の隠れたあふれ（px）を返す。
 * 本文の absolute の要素（`sr-only` など）が main の外を包含ブロックにすると、main をスクロールしても動かずに外枠の
 * 外に残り、外枠が隠れてスクロールできる。`scrollIntoView`・ページ内検索・支援技術で外枠ごとずれ、本文の下端が
 * 画面の外に切れる（RAG の品質評価。#2064。#1116 と同じ型）。どちらも 1px 以内であること。外枠が無ければ 0。
 */
export async function measureShellHiddenOverflow(page: EvaluatePage): Promise<ShellHiddenOverflow> {
  return page.evaluate(() => {
    const shell = document.getElementById("pr-main")?.parentElement;
    if (!shell) return { vertical: 0, horizontal: 0 };
    return {
      vertical: Math.max(0, shell.scrollHeight - shell.clientHeight, shell.scrollTop),
      horizontal: Math.max(0, shell.scrollWidth - shell.clientWidth, shell.scrollLeft),
    };
  }, undefined);
}

/** スクロール領域の外へ抜け出した absolute の要素。 */
export interface EscapedAbsoluteElement {
  /** 要素（タグ・class・文字の先頭）。 */
  element: string;
  /** 抜け出したスクロール領域（タグ・class）。 */
  scrollArea: string;
}

/**
 * 本文（既定 `main`）の中の `position: absolute` の要素のうち、包含ブロック（位置を持つ祖先）がスクロール領域
 * （`overflow` が visible でない祖先）の外にあり、スクロール領域の見える範囲の外に出ているものを返す（#1116・#2064）。
 * 読み上げ専用の `sr-only` のラベル・ライブリージョンが表・一覧のスクロール領域から抜け出すと、スクロール領域で
 * 切り取られず、外側（main）のスクロールの範囲を伸ばして本文の末尾に大きな空白を作る。スクロール領域に `relative`
 * を付けて包含ブロックにする。
 */
export async function findEscapedAbsoluteElements(
  page: EvaluatePage,
  options: { root?: string } = {}
): Promise<EscapedAbsoluteElement[]> {
  return page.evaluate(
    ({ root }) => {
      const scope = document.querySelector(root) ?? document.body;
      const describe = (element: Element) =>
        `${element.tagName.toLowerCase()}.${(element.getAttribute("class") ?? "").trim().split(/\s+/).slice(0, 6).join(".")}`;
      const results: Array<{ element: string; scrollArea: string }> = [];
      for (const element of Array.from(scope.querySelectorAll("*"))) {
        if (getComputedStyle(element).position !== "absolute" || element.getClientRects().length === 0) continue;
        let scrollArea: Element | null = null;
        let ancestor = element.parentElement;
        while (ancestor) {
          const style = getComputedStyle(ancestor);
          // 包含ブロックに着いた（その中のスクロール領域は要素を切り取る）。transform なども包含ブロックになる。
          if (style.position !== "static" || style.transform !== "none" || style.contain.includes("layout") || style.contain.includes("paint")) {
            break;
          }
          if (!scrollArea && (style.overflowX !== "visible" || style.overflowY !== "visible") && ancestor !== scope) {
            scrollArea = ancestor;
          }
          if (ancestor === scope) break;
          ancestor = ancestor.parentElement;
        }
        if (!scrollArea) continue;
        const rect = element.getBoundingClientRect();
        const area = scrollArea.getBoundingClientRect();
        const outside =
          rect.bottom > area.bottom + 1 || rect.top < area.top - 1 || rect.right > area.right + 1 || rect.left < area.left - 1;
        if (!outside) continue;
        results.push({
          element: `${describe(element)} "${(element.textContent ?? "").trim().slice(0, 30)}"`,
          scrollArea: describe(scrollArea),
        });
      }
      return results;
    },
    { root: options.root ?? "main" }
  );
}

export interface ClippedPlaceholder {
  /** 欄の名前（label・aria-label・id）。 */
  name: string;
  placeholder: string;
  /** 文字の幅（px）。 */
  textWidth: number;
  /** 欄の内側の幅（px）。 */
  availableWidth: number;
  kind: "input" | "textarea" | "select";
}

export interface FieldScanOptions {
  /** 調べる範囲の CSS セレクタ（既定 `main`。無ければ body）。 */
  root?: string;
  /** 許容（px。既定 1）。 */
  tolerance?: number;
}

/**
 * placeholder が欄に収まらない入力欄・選択欄を返す（#1891）。
 *
 * - `input[placeholder]` / `textarea[placeholder]`（値が空で、見えているもの）: 欄の computed の font で
 *   canvas の measureText を測り、欄の内側の幅（padding・後置のボタンの分を除く）と比べる。textarea は折り返した行の
 *   高さで比べる。
 * - `SelectField` の未選択の表示（`[data-field-placeholder]`）: 1 行で切り詰めているので scrollWidth > clientWidth。
 * 収まらない placeholder は短い例にし、説明は欄の下の補足（helper）に移す（README §4「placeholder」）。
 */
export async function findClippedPlaceholders(
  page: EvaluatePage,
  options: FieldScanOptions = {}
): Promise<ClippedPlaceholder[]> {
  return page.evaluate(
    ({ root, tolerance, spinButtonWidth }) => {
      const scope = document.querySelector(root) ?? document.body;
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      const px = (value: string) => {
        const parsed = Number.parseFloat(value);
        return Number.isFinite(parsed) ? parsed : 0;
      };
      const visible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      };
      const nameOf = (element: HTMLElement) => {
        const labelled = element.getAttribute("aria-labelledby");
        const fromLabelledBy = labelled
          ? labelled
              .split(/\s+/)
              .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
              .join(" ")
              .trim()
          : "";
        const control = element as HTMLInputElement;
        const fromLabel = control.labels?.[0]?.textContent?.trim() ?? "";
        return element.getAttribute("aria-label") || fromLabelledBy || fromLabel || element.id || element.tagName.toLowerCase();
      };
      const results: Array<{
        name: string;
        placeholder: string;
        textWidth: number;
        availableWidth: number;
        kind: "input" | "textarea" | "select";
      }> = [];

      const fields = scope.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input[placeholder]:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea[placeholder]"
      );
      for (const field of fields) {
        if (!field.placeholder || field.value || !visible(field) || !context) continue;
        const style = getComputedStyle(field);
        context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        // input の clientWidth は Chromium 158 から左右の padding を含まない（#5286）。input は版に依らない offsetWidth から
        // 枠線と padding を引き、textarea は縦のスクロールバーを除くため clientWidth から padding を引く（部品の placeholder-fit と同じ）。
        // number の欄は上下の矢印の幅（DOM から測れない）も引く（#5402。部品の number-spin-button と同じ値・同じ条件）。
        const padding = px(style.paddingLeft) + px(style.paddingRight);
        const spin = field.type === "number" && style.appearance !== "textfield" ? spinButtonWidth : 0;
        const availableWidth =
          field instanceof HTMLTextAreaElement
            ? field.clientWidth - padding
            : field.offsetWidth - px(style.borderLeftWidth) - px(style.borderRightWidth) - padding - spin;
        if (availableWidth <= 0) continue;
        const lines = field.placeholder.split("\n").map((line) => context.measureText(line).width);
        const textWidth = Math.max(...lines);
        if (field instanceof HTMLTextAreaElement) {
          const lineHeight = px(style.lineHeight) || px(style.fontSize) * 1.5;
          const needed = lines.reduce((sum, width) => sum + Math.max(1, Math.ceil((width - 1) / availableWidth)), 0);
          const availableHeight = field.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
          if (needed * lineHeight > availableHeight + tolerance) {
            results.push({
              name: nameOf(field),
              placeholder: field.placeholder,
              textWidth: Math.round(textWidth),
              availableWidth: Math.round(availableWidth),
              kind: "textarea",
            });
          }
        } else if (textWidth > availableWidth + tolerance) {
          results.push({
            name: nameOf(field),
            placeholder: field.placeholder,
            textWidth: Math.round(textWidth),
            availableWidth: Math.round(availableWidth),
            kind: "input",
          });
        }
      }

      for (const span of scope.querySelectorAll<HTMLElement>("[data-field-placeholder]")) {
        if (!visible(span) || !span.textContent) continue;
        if (span.scrollWidth > span.clientWidth + tolerance) {
          const button = span.closest<HTMLElement>("button") ?? span;
          results.push({
            name: nameOf(button),
            placeholder: span.textContent,
            textWidth: span.scrollWidth,
            availableWidth: span.clientWidth,
            kind: "select",
          });
        }
      }
      return results;
    },
    { root: options.root ?? "main", tolerance: options.tolerance ?? 1, spinButtonWidth: NUMBER_SPIN_BUTTON_WIDTH_PX }
  );
}

export interface OffScaleField {
  name: string;
  /** 欄の幅（px）。 */
  width: number;
  /** 欄を入れている箱（欄より広い最初の祖先。セルからはみ出した欄はセル）の内側の幅（px）。 */
  containerWidth: number;
  /** `exceeds-cell`: `FormGrid` のセル（列の幅）からはみ出した欄（#1891 段 5）。省略は段の外の幅。 */
  reason?: "exceeds-cell";
}

/**
 * 幅の段（xs 8rem / sm 12rem / md 20rem / lg 28rem）にも、置き場所の幅いっぱい（`full`）にも当たらない入力欄・
 * 選択欄と、`FormGrid` のセルからはみ出した欄を返す（任意の検査。#1891）。段の幅は sm（640px）以上だけで効くので、
 * 375px では使わない。
 *
 * - 欄の幅 = 入力欄の枠（TextField は後置のボタンを含む枠、SelectField はボタン、textarea はそのもの）。
 * - 置き場所 = 欄より広い最初の祖先。欄の幅がその内側の幅と同じなら `full`、`FormGrid`（`[data-form-grid]`）の幅と
 *   同じなら `full`（フォームの最大幅まで。外枠は置き場所の全幅で、60rem で止まるのは中の grid。#5817）。
 * - 製品の画面固有の grid の列が `lg`（28rem）より狭く、欄がその列の幅いっぱいなら、段の幅が列で止められた
 *   （`max-w-full`）とみなして返さない（#1891 段 5）。`FormGrid` の列で止められた欄は返す（2 列は列が 28rem 以上の
 *   ときだけなので、止められたら `FormGrid` の誤り）。
 * - grid のセルいっぱいに伸びた欄（2 列のフォームの 770px の名前の欄など）は、段でも置き場所の幅でもないので返す。
 * - 段の幅でも、`FormGrid` のセル（列の幅）からはみ出した欄は `reason: "exceeds-cell"` で返す。
 * - 表の中・ページ送り・`[data-field-width-exempt]` の中は除く。
 */
export async function findFieldsOffWidthScale(
  page: EvaluatePage,
  options: FieldScanOptions = {}
): Promise<OffScaleField[]> {
  return page.evaluate(
    ({ root, tolerance }) => {
      const scope = document.querySelector(root) ?? document.body;
      const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
      const steps = [8, 12, 20, 28].map((rem) => rem * rootFont);
      const largestStep = steps[steps.length - 1];
      const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
      const contentWidth = (element: HTMLElement) => {
        const style = getComputedStyle(element);
        return element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      };
      const results: Array<{ name: string; width: number; containerWidth: number; reason?: "exceeds-cell" }> = [];
      const fields = scope.querySelectorAll<HTMLElement>(
        "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]):not([type=color]), textarea, button[role=combobox]"
      );
      for (const field of fields) {
        if (field.closest("table, [data-pagination], [data-field-width-exempt], [role=listbox], [data-searchable-select-popover]")) {
          continue;
        }
        const box =
          field instanceof HTMLInputElement && field.parentElement?.classList.contains("relative")
            ? field.parentElement
            : field;
        const rect = box.getBoundingClientRect();
        const width = rect.width;
        if (width <= 0) continue;
        const name =
          field.getAttribute("aria-label") ||
          (field as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
          field.id ||
          field.tagName.toLowerCase();
        const formGrid = box.closest<HTMLElement>("[data-form-grid]");
        const tracksOf = (grid: HTMLElement) =>
          getComputedStyle(grid)
            .gridTemplateColumns.split(" ")
            .map((value) => Number.parseFloat(value))
            .filter((value) => Number.isFinite(value) && value > 0);
        // FormGrid のセル（grid の直下の要素）からはみ出した欄。2 列にまたがるセル（col-span-full）は grid の幅まで。
        const formGridInner = formGrid?.firstElementChild instanceof HTMLElement ? formGrid.firstElementChild : null;
        let cell: HTMLElement | null = box;
        while (formGridInner && cell && cell.parentElement !== formGridInner) cell = cell.parentElement;
        if (formGridInner && cell) {
          const cellRect = cell.getBoundingClientRect();
          const columnWidth = Math.max(...tracksOf(formGridInner), 0);
          const spansAll = cellRect.width > columnWidth + tolerance;
          const limit = spansAll ? contentWidth(formGridInner) : columnWidth;
          if (
            rect.right > cellRect.right + tolerance ||
            rect.left < cellRect.left - tolerance ||
            (limit > 0 && width > limit + tolerance)
          ) {
            results.push({ name, width: Math.round(width), containerWidth: Math.round(limit), reason: "exceeds-cell" });
            continue;
          }
        }
        // 製品の画面固有の grid で、段の幅が列で止められた欄（列が lg より狭く、欄が列の幅いっぱい。`max-w-full`）は
        // 段の内とみなす。`FormGrid` の列では止めない（2 列は列が lg 以上のときだけなので、止められたら FormGrid の誤り）。
        // 列が lg より広いのに列いっぱいの欄（2 列のフォームの 770px の名前の欄）は、下の検査で返す。
        let gridAncestor: HTMLElement | null = box.parentElement;
        while (gridAncestor && gridAncestor !== scope && !getComputedStyle(gridAncestor).display.includes("grid")) {
          gridAncestor = gridAncestor.parentElement;
        }
        if (
          gridAncestor &&
          gridAncestor !== formGridInner &&
          getComputedStyle(gridAncestor).display.includes("grid") &&
          tracksOf(gridAncestor).some((track) => track < largestStep - tolerance && near(width, track))
        ) {
          continue;
        }
        if (steps.some((step) => near(width, step))) continue;
        // `full` の欄は FormGrid の grid の幅（60rem まで）。外枠（@container）は置き場所の全幅（#5817）。
        if (formGrid && near(width, contentWidth(formGrid))) continue;
        if (formGridInner && near(width, contentWidth(formGridInner))) continue;
        // 入力欄と操作の行（FieldActionRow）の `full` の欄は、行の幅から操作の幅を除いた残りに伸びる。
        // 行（の外枠）が置き場所の幅いっぱいなら `full` とみなす（#1891 段 4）。
        const actionRow = box.closest<HTMLElement>("[data-field-action-row]");
        const rowContainer = actionRow?.parentElement?.parentElement;
        if (actionRow && rowContainer && actionRow.getBoundingClientRect().width >= contentWidth(rowContainer) - tolerance) {
          continue;
        }
        let container: HTMLElement | null = box.parentElement;
        while (container && container.getBoundingClientRect().width <= width + tolerance) {
          container = container.parentElement;
        }
        if (!container) continue;
        const containerWidth = contentWidth(container);
        if (width >= containerWidth - tolerance) continue;
        results.push({ name, width: Math.round(width), containerWidth: Math.round(containerWidth) });
      }
      return results;
    },
    { root: options.root ?? "main", tolerance: options.tolerance ?? 1 }
  );
}

export interface NarrowFieldText {
  /** 欄の名前（label・aria-label・id）。 */
  name: string;
  /** 補足・エラーの文の id。 */
  textId: string;
  /** 文の幅（px）。 */
  width: number;
  /**
   * 期待する最小の幅（px）。置き場所が横に並べる行（flex）なら min(20rem, 外枠の親の内側の幅)、それ以外（block・grid の
   * セル）なら min(外枠の親の内側の幅, 60rem)。`FormGrid` の 2 列で行に 1 つの欄は、置き場所の行の右端までの幅（#5817）。
   */
  expectedMin: number;
}

/**
 * 欄の補足（helper）・エラーの文が、置き場所の幅より狭く折り返している欄を返す（#1891 段 5・#2063）。`xs`（8rem）・
 * `sm`（12rem）の欄の補足が欄の幅や 20rem で折り返し、右に余白があるのに 2〜6 行になるのを検出する。
 *
 * - 対象の文 = 入力欄・選択欄の `aria-describedby` が指す要素のうち、欄と同じ外枠の中にあるもの（外枠の直下の行で測る）。
 *   欄の外の説明（`describedBy` で結んだ別の場所の文）は対象にしない。
 * - 置き場所の幅 = 外枠の親の内側の幅（`FormGrid` のセルなら列の幅）。文はその幅（1 行はフォームの最大幅 60rem まで）で
 *   折り返す。置き場所が横に並べる行（flex・inline-flex）なら、外枠は中身の幅なので、読みやすい最小の幅
 *   `min(20rem, 置き場所の幅)` より狭くないことだけを見る。
 * - `FormGrid` の 2 列（`width="form"`）で行に 1 つの欄（行の全体にまたがる項目）は、60rem で止めず、置き場所
 *   （`FormGrid` の外枠 = カードの行）の右端まで折り返さないことを見る（同じカードの切り替えの行の説明と同じ幅。#5817）。
 * - 表の中・ページ送り・`[data-field-width-exempt]` の中は除く。sm（640px）未満は欄が全幅なので、どの幅でも使える。
 */
export async function findNarrowFieldTexts(
  page: EvaluatePage,
  options: FieldScanOptions = {}
): Promise<NarrowFieldText[]> {
  return page.evaluate(
    ({ root, tolerance }) => {
      const scope = document.querySelector(root) ?? document.body;
      const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
      const readable = 20 * rootFont;
      const formMax = 60 * rootFont;
      const contentWidth = (element: HTMLElement) => {
        const style = getComputedStyle(element);
        return element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      };
      // 外枠が grid の直下（外枠がセル）なら、そのセル（列。col-span なら複数の列と間）の幅。grid でなければ null。
      const gridAreaWidth = (box: HTMLElement, grid: HTMLElement): number | null => {
        const style = getComputedStyle(grid);
        if (!style.display.includes("grid")) return null;
        const tracks = style.gridTemplateColumns
          .split(" ")
          .map((value) => Number.parseFloat(value))
          .filter((value) => Number.isFinite(value) && value > 0);
        if (tracks.length === 0) return null;
        const gap = Number.parseFloat(style.columnGap) || 0;
        const gridLeft = grid.getBoundingClientRect().left + grid.clientLeft + Number.parseFloat(style.paddingLeft);
        const boxLeft = box.getBoundingClientRect().left;
        let start = 0;
        let position = gridLeft;
        while (start < tracks.length - 1 && boxLeft > position + tracks[start] + gap / 2) {
          position += tracks[start] + gap;
          start += 1;
        }
        const boxStyle = getComputedStyle(box);
        const end = boxStyle.gridColumnEnd;
        const spanMatch = /span (\d+)/.exec(end) ?? /span (\d+)/.exec(boxStyle.gridColumnStart);
        const span = end === "-1" ? tracks.length - start : spanMatch ? Number(spanMatch[1]) : 1;
        const used = tracks.slice(start, start + span);
        return used.reduce((sum, track) => sum + track, 0) + gap * Math.max(0, used.length - 1);
      };
      const results: Array<{ name: string; textId: string; width: number; expectedMin: number }> = [];
      const fields = scope.querySelectorAll<HTMLElement>("input[aria-describedby], textarea[aria-describedby], button[role=combobox][aria-describedby]");
      for (const field of fields) {
        if (field.closest("table, [data-pagination], [data-field-width-exempt], [role=listbox]")) continue;
        for (const textId of (field.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)) {
          // 文の行 = 外枠（欄を含む最初の祖先）の直下の要素（TextareaField の補足と文字数の行など、文を包む行ごと測る）。
          let block = document.getElementById(textId);
          for (let depth = 0; block?.parentElement && !block.parentElement.contains(field) && depth < 3; depth += 1) {
            block = block.parentElement;
          }
          const fieldBox = block?.parentElement;
          if (!block || !fieldBox || !fieldBox.contains(field) || !fieldBox.parentElement) continue;
          const width = block.getBoundingClientRect().width;
          if (width <= 0) continue;
          // 外枠の余白・枠線（ExecutionConfirmationField の枠など）の分は、文が使えない。
          const boxChrome = fieldBox.getBoundingClientRect().width - contentWidth(fieldBox);
          const placement = fieldBox.parentElement;
          const placementStyle = getComputedStyle(placement);
          const inRow = placementStyle.display.includes("flex");
          const available = (gridAreaWidth(fieldBox, placement) ?? contentWidth(placement)) - boxChrome;
          // FormGrid の 2 列（60rem）で行に 1 つの欄（行の全体にまたがる項目）は、置き場所（FormGrid の外枠）の行の
          // 右端（grid の右の余白の分を除く）まで（#5817）。
          const formGridBox = placement.parentElement;
          const loneRow =
            placement.hasAttribute("data-form-grid-lone") &&
            formGridBox?.getAttribute("data-form-grid-width") === "form" &&
            getComputedStyle(fieldBox).gridColumnEnd === "-1";
          const rowWidth =
            loneRow && formGridBox
              ? formGridBox.getBoundingClientRect().left +
                formGridBox.clientLeft +
                Number.parseFloat(getComputedStyle(formGridBox).paddingLeft) +
                contentWidth(formGridBox) -
                Number.parseFloat(placementStyle.paddingRight) -
                fieldBox.getBoundingClientRect().left -
                boxChrome
              : null;
          const expectedMin = inRow
            ? Math.min(readable, available)
            : rowWidth !== null
              ? Math.max(rowWidth, Math.min(available, formMax))
              : Math.min(available, formMax);
          if (width >= expectedMin - tolerance) continue;
          const name =
            field.getAttribute("aria-label") ||
            (field as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
            field.id ||
            field.tagName.toLowerCase();
          results.push({ name, textId, width: Math.round(width), expectedMin: Math.round(expectedMin) });
        }
      }
      return results;
    },
    { root: options.root ?? "main", tolerance: options.tolerance ?? 1 }
  );
}

/**
 * 共通のページ送りのページ番号の入力欄に `target` を入れて Enter で移る（#1891）。
 * 移ったことは呼び出し側が確かめる（例: `await expect(pagination).toContainText("3 / 5 ページ")`）。
 */
export async function jumpToPage(
  pagination: PaginationLocator,
  target: number,
  { inputName = "ページ番号", commit = "Enter" }: { inputName?: string; commit?: "Enter" | "Tab" } = {}
): Promise<void> {
  const input = pagination.getByRole("textbox", { name: inputName, exact: true });
  await input.fill(String(target));
  await input.press(commit);
}

/**
 * `FormGrid` を確かめる置き場所の幅（rem）。以前の 2 列の境（42rem）・その間・新しい境（57.5rem）の前後（#1891 段 5）。
 */
export const FORM_GRID_PROBE_WIDTHS_REM = [42, 50, 57, 58] as const;

/**
 * ページの `FormGrid`（`[data-form-grid]`）の最大幅を `rem` に狭め、置き場所が 42〜57rem の間の段組み・欄の幅・
 * 補足の折り返しを、画面の幅を変えずに確かめる（#1891 段 5）。`null` で元に戻す。
 */
export async function setFormGridMaxWidth(page: EvaluatePage, rem: number | null): Promise<void> {
  await page.evaluate((value) => {
    for (const grid of document.querySelectorAll<HTMLElement>("[data-form-grid]")) {
      grid.style.maxWidth = value === null ? "" : `${value}rem`;
    }
  }, rem);
}

export interface ToolbarControlBox {
  /** 部品の名前（aria-label・ラベル・文字・id）。 */
  name: string;
  /** 高さ（px）。 */
  height: number;
  /** 縦の中心（ページの上端からの px）。 */
  center: number;
}

export interface ToolbarMisalignment {
  /** ツールバーの `data-testid`（無ければ何番目か「#2」）。 */
  toolbar: string;
  /** 行の番号（上から 0 始まり）。 */
  row: number;
  /** 行の中の最も高い部品と最も低い部品の差（px）。 */
  heightDelta: number;
  /** 行の中の縦の中心の最大の差（px）。 */
  centerDelta: number;
  controls: ToolbarControlBox[];
}

/**
 * 一覧のツールバー（`[data-list-toolbar]`）の中で、同じ行に並ぶ操作部品（検索欄・選択欄・チップ・ボタン）の
 * 高さか縦の中心が `tolerance`（既定 1px）より大きくずれている行を返す（#1933）。
 *
 * - 部品: 入力欄（検索欄は枠の箱）、`button[role=combobox]`、ボタン（チップ・条件をクリア・操作）。検索欄の中の
 *   消去（×）・読み上げだけの要素・見えない要素は除く。
 * - 行: 縦の範囲が半分以上重なる部品をまとめる（折り返した 2 行目は別の行）。
 * - 規則: ツールバーの中の部品はすべて同じ高さ（md 36px・タッチ端末 44px）で、縦の中心がそろう
 *   （UX 契約 page-archetypes.md「一覧のツールバー」）。移行前の上のラベルの欄があると、中心がずれて返る。
 */
export async function findToolbarMisalignment(
  page: EvaluatePage,
  options: FieldScanOptions = {}
): Promise<ToolbarMisalignment[]> {
  return page.evaluate(
    ({ root, tolerance }) => {
      const scope = document.querySelector(root) ?? document.body;
      const results: Array<{
        toolbar: string;
        row: number;
        heightDelta: number;
        centerDelta: number;
        controls: Array<{ name: string; height: number; center: number }>;
      }> = [];
      const visible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 1 && rect.height > 1 && style.visibility !== "hidden" && style.display !== "none";
      };
      const nameOf = (element: HTMLElement) =>
        element.getAttribute("aria-label") ||
        (element as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
        element.textContent?.trim().slice(0, 40) ||
        element.id ||
        element.tagName.toLowerCase();
      const toolbars = Array.from(scope.querySelectorAll<HTMLElement>("[data-list-toolbar]"));
      toolbars.forEach((toolbar, toolbarIndex) => {
        if (!visible(toolbar)) return;
        const controls: Array<{ element: HTMLElement; top: number; bottom: number }> = [];
        const candidates = toolbar.querySelectorAll<HTMLElement>(
          "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), button, a[role=button]"
        );
        for (const element of candidates) {
          if (!visible(element)) continue;
          // 入力欄の中の消去（×）・後置のボタンは、入力欄の箱に含める（別の部品として数えない）。
          if (element.tagName === "BUTTON" && element.closest("[data-list-toolbar-search]")) continue;
          if (element.tagName !== "INPUT" && element.parentElement?.querySelector(":scope > input")) continue;
          let box: HTMLElement = element;
          if (element instanceof HTMLInputElement && element.parentElement?.classList.contains("relative")) {
            box = element.parentElement;
          }
          const rect = box.getBoundingClientRect();
          controls.push({ element: box, top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY });
        }
        controls.sort((a, b) => a.top - b.top);
        const rows: Array<typeof controls> = [];
        for (const control of controls) {
          const row = rows.find((candidate) =>
            candidate.some((other) => {
              const overlap = Math.min(other.bottom, control.bottom) - Math.max(other.top, control.top);
              const smaller = Math.min(other.bottom - other.top, control.bottom - control.top);
              return overlap >= smaller / 2;
            })
          );
          if (row) row.push(control);
          else rows.push([control]);
        }
        rows.forEach((row, rowIndex) => {
          if (row.length < 2) return;
          const heights = row.map((control) => control.bottom - control.top);
          const centers = row.map((control) => (control.top + control.bottom) / 2);
          const heightDelta = Math.max(...heights) - Math.min(...heights);
          const centerDelta = Math.max(...centers) - Math.min(...centers);
          if (heightDelta <= tolerance && centerDelta <= tolerance) return;
          results.push({
            toolbar: toolbar.dataset.testid || `#${toolbarIndex + 1}`,
            row: rowIndex,
            heightDelta: Math.round(heightDelta * 10) / 10,
            centerDelta: Math.round(centerDelta * 10) / 10,
            controls: row.map((control, index) => ({
              name: nameOf(control.element),
              height: Math.round(heights[index] * 10) / 10,
              center: Math.round(centers[index] * 10) / 10,
            })),
          });
        });
      });
      return results;
    },
    { root: options.root ?? "main", tolerance: options.tolerance ?? 1 }
  );
}

export interface ToolbarFieldWidthMismatch {
  /** ツールバーの `data-testid`（無ければ何番目か「#2」）。 */
  toolbar: string;
  /** 欄の名前。 */
  name: string;
  /** 欄の幅（px）。 */
  width: number;
  /** 縦に積んだ左の群れ（検索欄・絞り込み）の内側の幅（px）。 */
  expected: number;
}

/**
 * 縦に積んだ（置き場所が 28rem 未満の）一覧のツールバーで、左の群れの幅いっぱいでない欄（検索欄・選択・入力）を返す（#1933）。
 *
 * - 絞り込みの欄の幅の段は、画面ではなくツールバーの幅（container）で切り替える。狭い分割のペインでは、画面が広くても
 *   検索欄も絞り込みの欄も全幅にそろう（以前は検索欄だけ全幅で、隣の欄は画面の `sm:` で段の幅のままだった）。
 * - 1 行に並べている（広い）ツールバーは対象外（欄の幅は段。`findFieldsOffWidthScale`）。
 * - チップ・ボタンは対象外（文字の幅）。
 */
export async function findToolbarFieldWidthMismatch(
  page: EvaluatePage,
  options: FieldScanOptions = {}
): Promise<ToolbarFieldWidthMismatch[]> {
  return page.evaluate(
    ({ root, tolerance }) => {
      const scope = document.querySelector(root) ?? document.body;
      const results: Array<{ toolbar: string; name: string; width: number; expected: number }> = [];
      const toolbars = Array.from(scope.querySelectorAll<HTMLElement>("[data-list-toolbar]"));
      toolbars.forEach((toolbar, toolbarIndex) => {
        const start = toolbar.querySelector<HTMLElement>("[data-list-toolbar-start]");
        if (!start || start.getBoundingClientRect().width <= 1) return;
        if (getComputedStyle(start).flexDirection !== "column") return;
        const style = getComputedStyle(start);
        const expected =
          start.getBoundingClientRect().width -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight);
        const fields = start.querySelectorAll<HTMLElement>(
          "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), button[role=combobox], button[aria-haspopup=dialog][aria-labelledby]"
        );
        for (const field of fields) {
          const rect = field.getBoundingClientRect();
          if (rect.width <= 1 || rect.height <= 1) continue;
          const box =
            field instanceof HTMLInputElement && field.parentElement?.classList.contains("relative")
              ? field.parentElement
              : field;
          const width = box.getBoundingClientRect().width;
          if (Math.abs(width - expected) <= tolerance) continue;
          const name =
            field.getAttribute("aria-label") ||
            (field as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
            field.id ||
            field.tagName.toLowerCase();
          results.push({
            toolbar: toolbar.dataset.testid || `#${toolbarIndex + 1}`,
            name,
            width: Math.round(width),
            expected: Math.round(expected),
          });
        }
      });
      return results;
    },
    { root: options.root ?? "main", tolerance: options.tolerance ?? 1 }
  );
}

export interface SearchablePanelLayout {
  /** popover を開いたボタン（トリガー）の id。 */
  field: string;
  /** 下部の「N 件選択中」と操作の組が 1 行に並ぶ。 */
  footerOneRow: boolean;
  /** 「N 件選択中」（件数の文）が折り返している。 */
  countWrapped: boolean;
  /** 操作の組（表示中をすべて選択・クリア・完了）が 2 行に分かれている。 */
  actionsSplit: boolean;
  /** 操作の組の隣り合うボタンの間の最小の隙間（px。ボタンが 1 つ以下なら null。#5465）。 */
  actionGap: number | null;
  /** popover の左右の端（px）と画面の幅（documentElement の clientWidth）。 */
  left: number;
  right: number;
  viewport: number;
  /** popover とトリガーの幅（px）、トリガーの左端（px）。 */
  panelWidth: number;
  fieldWidth: number;
  fieldLeft: number;
  /** ルートの文字の大きさ（px。rem の換算）。 */
  rem: number;
}

/**
 * 開いている検索つきの複数選択（`SearchableMultiSelect`）の popover の下部の行と位置を測る（#2091・#5267）。
 *
 * 規則（README §4「検索して選ぶ選択欄の popover」）: popover はトリガーと同じ幅を 20〜40rem に収め、
 * 画面の左右の 1rem を空ける。下部の「N 件選択中」は折り返さず、操作の組（表示中をすべて選択・クリア・
 * 完了）は分けず、ボタンの間は 0.25rem 空ける（#5465）。幅が足りないときだけ件数の文と操作の組を 2 段にする。
 *
 * ```ts
 * const [panel] = await measureSearchablePanels(page);
 * expect(panel).toMatchObject({ countWrapped: false, actionsSplit: false });
 * expect(panel.left).toBeGreaterThanOrEqual(0);
 * expect(panel.right).toBeLessThanOrEqual(panel.viewport);
 * ```
 */
export async function measureSearchablePanels(page: EvaluatePage): Promise<SearchablePanelLayout[]> {
  return page.evaluate(() => {
    const results: Array<{
      field: string;
      footerOneRow: boolean;
      countWrapped: boolean;
      actionsSplit: boolean;
      actionGap: number | null;
      left: number;
      right: number;
      viewport: number;
      panelWidth: number;
      fieldWidth: number;
      fieldLeft: number;
      rem: number;
    }> = [];
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    for (const panel of Array.from(document.querySelectorAll<HTMLElement>("[data-searchable-select-popover]"))) {
      const trigger = document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(panel.id)}"]`);
      const footer = panel.querySelector<HTMLElement>("[data-searchable-panel-footer]");
      const actions = footer?.querySelector<HTMLElement>("[data-searchable-panel-actions]");
      const count = footer?.firstElementChild;
      if (!trigger || !footer || !actions || !(count instanceof HTMLElement) || count === actions) continue;
      const center = (rect: DOMRect) => rect.top + rect.height / 2;
      const countRect = count.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      const lineHeight = Number.parseFloat(getComputedStyle(count).lineHeight) || countRect.height;
      const buttons = Array.from(actions.children).map((child) => child.getBoundingClientRect());
      const tops = buttons.map((rect) => rect.top);
      const gaps = buttons.slice(1).map((rect, index) => rect.left - buttons[index].right);
      const panelRect = panel.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      results.push({
        field: trigger.id,
        footerOneRow: Math.abs(center(countRect) - center(actionsRect)) <= 2,
        countWrapped: countRect.height > lineHeight * 1.5,
        actionsSplit: tops.length > 0 && Math.max(...tops) - Math.min(...tops) > 1,
        actionGap: gaps.length > 0 ? Math.round(Math.min(...gaps) * 10) / 10 : null,
        left: Math.round(panelRect.left),
        right: Math.round(panelRect.right),
        viewport: document.documentElement.clientWidth,
        panelWidth: Math.round(panelRect.width),
        fieldWidth: Math.round(triggerRect.width),
        fieldLeft: Math.round(triggerRect.left),
        rem,
      });
    }
    return results;
  }, undefined);
}

/**
 * 検索つきの選択の popover の幅（#5893）。どの画面でもトリガーに合わせ、画面の左右の 1rem を空ける。
 */
export function expectedSearchablePopoverWidth(
  panel: Pick<SearchablePanelLayout, "fieldWidth" | "viewport" | "rem">
): number {
  const available = panel.viewport - panel.rem * 2;
  return Math.min(Math.floor(available), Math.max(20 * panel.rem, Math.min(40 * panel.rem, panel.fieldWidth)));
}

/** 文字の横のアイコンの縦の中心のずれ（`findIconTextMisalignment`）。 */
export interface IconTextMisalignment {
  /** 隣の文字の先頭（20 字まで）。 */
  text: string;
  /** アイコンの縦の中心 − 文字の 1 行目の縦の中心（px。正はアイコンが下）。 */
  delta: number;
  /** アイコンの高さ（px）と文字の大きさ（px）。 */
  iconSize: number;
  fontSize: number;
  /** アイコンに近い祖先の `data-testid`（無ければ要素名と class の先頭）。 */
  where: string;
  /** 文字の行の高さ（computed）・アイコンの親の箱の高さ・文字の字面の箱の高さ（px。原因を調べる手がかり）。 */
  lineHeight: string;
  box: string;
  textBox: string;
}

export interface IconTextScanOptions {
  /** 調べる範囲（CSS セレクタ。既定は body）。 */
  root?: string;
  /** 許すずれ（px。既定 1）。 */
  tolerance?: number;
}

/**
 * 文字の横に並ぶアイコン（lucide の `svg.lucide`）の縦の中心が、隣の文字の 1 行目の縦の中心にそろうかを確かめる（#2371）。
 *
 * - 対象: 見えている 8〜20px のアイコンのうち、祖先 3 段の中に同じ行（縦の範囲が重なり、横の隙間が 48px 以内）の文字が
 *   あるもの。操作（ボタン・リンク・summary・label）の中のアイコンは同じ操作の中の文字とだけ比べる（アイコンだけの
 *   ボタンの隣の文字とは比べない）。`Spinner`（`.pr-spinner`）・`[data-icon-align-skip]` の中・読み上げだけの文字は除く。
 * - 文字の中心は、最初の文字の字面の箱（Range の矩形）の中心。複数行に折り返した文字は 1 行目で比べる。
 * - 規則: アイコンの縦の中心は文字の 1 行目の中心にそろえる（README §3「文字の横のアイコン」）。ずれが `tolerance` を
 *   超えたものを返す。
 */
export async function findIconTextMisalignment(
  page: EvaluatePage,
  options: IconTextScanOptions = {}
): Promise<IconTextMisalignment[]> {
  return page.evaluate(
    ({ root, tolerance }) => {
      const scope = document.querySelector(root) ?? document.body;
      const results: Array<{
        text: string;
        delta: number;
        iconSize: number;
        fontSize: number;
        where: string;
        lineHeight: string;
        box: string;
        textBox: string;
      }> = [];
      const whereOf = (element: Element): string => {
        const tagged = element.closest("[data-testid]");
        const host = element.parentElement ?? element;
        const own = `${host.tagName.toLowerCase()}.${String(host.getAttribute("class") ?? "").split(/\s+/).slice(0, 3).join(".")}`;
        return tagged ? `${tagged.getAttribute("data-testid")} > ${own}` : own;
      };
      const firstCharRect = (node: Text): DOMRect | null => {
        const value = node.textContent ?? "";
        const start = value.search(/\S/);
        if (start < 0) return null;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + 1);
        const rect = range.getClientRects()[0];
        return rect && rect.width > 0 && rect.height > 0 ? rect : null;
      };
      for (const svg of Array.from(scope.querySelectorAll<SVGElement>("svg.lucide"))) {
        if (svg.closest(".pr-spinner, [data-icon-align-skip]") || svg.hasAttribute("data-icon-align-skip")) continue;
        const icon = svg.getBoundingClientRect();
        const style = getComputedStyle(svg);
        if (icon.width < 8 || icon.height < 8 || icon.height > 20 || style.visibility === "hidden") continue;
        const control = svg.closest("button, a, [role=button], summary, label");
        let match: { node: Text; rect: DOMRect } | null = null;
        let host: Element | null = svg.parentElement;
        for (let depth = 0; host && depth < 3 && !match; depth += 1, host = host.parentElement) {
          const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const parent = node.parentElement;
            if (!parent || parent.closest("svg")) continue;
            // 読み上げだけの文字（sr-only）と、アイコンだけの操作（ボタン・リンク）の外の文字は比べない。
            if (parent.getBoundingClientRect().width <= 1) continue;
            if (control && !control.contains(parent)) continue;
            const rect = firstCharRect(node as Text);
            if (!rect) continue;
            const overlaps = rect.bottom > icon.top && rect.top < icon.bottom;
            const gap = Math.max(rect.left - icon.right, icon.left - rect.right, 0);
            if (overlaps && gap <= 48) {
              match = { node: node as Text, rect };
              break;
            }
          }
        }
        if (!match) continue;
        const delta = icon.top + icon.height / 2 - (match.rect.top + match.rect.height / 2);
        if (Math.abs(delta) <= tolerance) continue;
        results.push({
          text: (match.node.textContent ?? "").trim().slice(0, 20),
          delta: Math.round(delta * 100) / 100,
          iconSize: Math.round(icon.height * 10) / 10,
          fontSize: Number.parseFloat(getComputedStyle(match.node.parentElement as Element).fontSize),
          where: whereOf(svg),
          lineHeight: getComputedStyle(match.node.parentElement as Element).lineHeight,
          box: `${Math.round((svg.parentElement?.getBoundingClientRect().height ?? 0) * 10) / 10}`,
          textBox: `${Math.round(match.rect.height * 10) / 10}`,
        });
      }
      return results;
    },
    { root: options.root ?? "body", tolerance: options.tolerance ?? 1 }
  );
}

/** スクロールで画面に貼り付いた（または `PageHeader` の上に描かれた）フォームの確定の行（#2715）。 */
export interface FloatingFormActionBar {
  /** 行の読み上げ名（`FormActionBar` の `ariaLabel`）。 */
  label: string;
  /** 本文（`#pr-main`）のスクロールの位置（px）。 */
  scrollTop: number;
  /**
   * `positioned`: `position` が static / relative でない（sticky・fixed で画面に貼り付く）。
   * `over-page-header`: `PageHeader` の上に描かれた。`missing`: 確定の行が見つからない（検査が空振りしない）。
   */
  reason: "positioned" | "over-page-header" | "missing";
}

/**
 * 本文（`#pr-main`）を上端から下端まで半画面ずつスクロールし、フォームの確定の行（`[data-form-action-bar]`）が
 * 画面に貼り付く・`PageHeader`（`[data-page-header]`。lg 以上は上端に貼り付く）の上に描かれる所を探す（#2715）。
 * 確定の行はフォームの末尾のふつうの行で、内容と一緒にスクロールし、上端の `PageHeader` の下へ隠れる。
 * 重なりは、行と `PageHeader` の見えている範囲が重なる所の中央で `elementFromPoint` が行を指すかで確かめる。
 * 終わったら本文のスクロールを元の位置に戻す。
 */
export async function findFloatingFormActionBars(page: EvaluatePage): Promise<FloatingFormActionBar[]> {
  return page.evaluate(() => {
    const results: { label: string; scrollTop: number; reason: "positioned" | "over-page-header" | "missing" }[] = [];
    const main = document.querySelector<HTMLElement>("#pr-main");
    const header = document.querySelector<HTMLElement>("[data-page-header]");
    const bars = Array.from(document.querySelectorAll<HTMLElement>("[data-form-action-bar]"));
    if (!main || bars.length === 0) return [{ label: "", scrollTop: 0, reason: "missing" as const }];
    const original = main.scrollTop;
    const step = Math.max(1, Math.floor(main.clientHeight / 2));
    const max = main.scrollHeight - main.clientHeight;
    const seen = new Set<string>();
    for (let top = 0; ; top = Math.min(max, top + step)) {
      main.scrollTop = top;
      const viewport = main.getBoundingClientRect();
      const head = header?.getBoundingClientRect();
      for (const bar of bars) {
        const label = bar.getAttribute("aria-label") ?? "";
        const position = getComputedStyle(bar).position;
        if (position !== "static" && position !== "relative" && !seen.has(`${label}:positioned`)) {
          seen.add(`${label}:positioned`);
          results.push({ label, scrollTop: main.scrollTop, reason: "positioned" });
        }
        if (!head) continue;
        const rect = bar.getBoundingClientRect();
        const left = Math.max(rect.left, head.left, viewport.left);
        const right = Math.min(rect.right, head.right, viewport.right);
        const upper = Math.max(rect.top, head.top, viewport.top);
        const lower = Math.min(rect.bottom, head.bottom, viewport.bottom);
        if (right - left < 1 || lower - upper < 1) continue;
        const hit = document.elementFromPoint((left + right) / 2, (upper + lower) / 2);
        if (hit && bar.contains(hit)) {
          results.push({ label, scrollTop: main.scrollTop, reason: "over-page-header" });
        }
      }
      if (top >= max) break;
    }
    main.scrollTop = original;
    return results;
  }, undefined);
}

/** 中に container query の入れ物があり、直下が常設の入れ物 1 つになっていない `<fieldset>`（#6065・#6083・#6339）。 */
export interface SizeContainerInFieldsetBox {
  /** fieldset の目印（`data-testid` → `aria-labelledby` → `id` → class の先頭）。 */
  fieldset: string;
  /** 中にある最初の入れ物の目印（`data-form-grid` なら `FormGrid`、それ以外は class の先頭）。 */
  container: string;
}

/**
 * `<fieldset>` のうち、中に container query の入れ物（`container-type` が `normal` 以外。`FormGrid` など）があり、
 * 直下が「`<legend>` と、箱を作る常設の入れ物（`data-fieldset-body`）1 つ」になっていないものを探す（fieldset ごとに
 * 最初の入れ物 1 つ。#6065・#6083・#6339）。
 *
 * Chromium は、fieldset の直下にレイアウトの箱が足される・外れると、fieldset の中のレイアウトを作り直す。それが
 * フォントの読み込み（初回の表示・新しい字の subset の読み込み）によるスタイルの再計算と重なると、中の入れ物の中身が
 * 作り直されず、欄が画面から消える（DOM にはあり、何かが描き直すまで戻らない）。fieldset が箱を作らない
 * （`display: contents`）ときも、直下で要素を出し入れすると起きる（DeepSec の DATA USER の欄で 120 回中 12 回。#6339）。
 * 直し方: fieldset の直下を `<legend>` と `<div data-fieldset-body>` 1 つだけにし、並びのクラス（`grid`・`space-y-*`）と
 * 中身はその `div` に置く（条件つきの要素の出し入れが `div` の中で起きる）。`div` は常に描き、`display: contents`
 * にしない（箱が無いと、中の要素が fieldset の直下に足される）。共有の `Fieldset` はこの形。枠も `legend` も持たない
 * 無効化の fieldset は `className="contents"` にしてよいが、直下はこの `div` 1 つにする。
 */
export async function findSizeContainersInFieldsetBox(page: EvaluatePage): Promise<SizeContainerInFieldsetBox[]> {
  return page.evaluate(() => {
    const classHead = (el: Element) => `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").split(/\s+/)[0]}`;
    const results: { fieldset: string; container: string }[] = [];
    for (const fieldset of Array.from(document.querySelectorAll("fieldset"))) {
      const children = Array.from(fieldset.children).filter((el) => el.tagName !== "LEGEND");
      const body = children.length === 1 && children[0].hasAttribute("data-fieldset-body") ? children[0] : null;
      const bodyDisplay = body ? getComputedStyle(body).display : "";
      if (body && bodyDisplay !== "contents" && bodyDisplay !== "none") continue;
      const container = Array.from(fieldset.querySelectorAll("*")).find(
        (el) => getComputedStyle(el).containerType !== "normal"
      );
      if (!container) continue;
      results.push({
        fieldset:
          fieldset.getAttribute("data-testid") ??
          fieldset.getAttribute("aria-labelledby") ??
          (fieldset.id || classHead(fieldset)),
        container: container.hasAttribute("data-form-grid") ? "FormGrid" : classHead(container),
      });
    }
    return results;
  }, undefined);
}

/** 白い面の上に無い・箱が二重の空の表示（`findEmptyStatesOffSurface`）。 */
export interface EmptyStateOffSurface {
  /** 空の表示の文（先頭 40 文字）。 */
  text: string;
  /** `canvas`: 灰色の地の上にそのまま出ている。`double`: 白い面の中で、さらに自分の箱を持っている。 */
  problem: "canvas" | "double";
  /** 後ろの面を塗っている要素（`data-testid` か、タグと先頭のクラス）。無ければ空。 */
  behind: string;
}

/**
 * 見えている空の表示（共有の `EmptyState`。`[data-empty-state]`）のうち、白い面の上に無いもの・箱が二重のものを返す
 * （#6251）。`EmptyState` は白い面の外では自分で白い箱になり、中では枠も面も持たない
 * （`src/styles/structure/empty-state.css`）。中か外かは面を塗る utility（`bg-surface` など）で決まるので、utility 以外で
 * 面を塗った入れ物の中（箱が二重）と、白い面の中の utility 以外で塗った灰色の区画（地の上）をここで見つける。
 * 直し方: 入れ物の面を `bg-surface`（灰色の区画は `bg-canvas` / `bg-surface-sunken`）の utility で塗る。
 *
 * 地と面の色が同じ場所は見ない（色で区別できない）: 強制カラー（`forced-colors`。`tokens/a11y.css` が地と面を同じ色に
 * する）と、token を差し替える区画（`[data-surface="inverted"]` など）の中。`bg-surface-sunken` の区画を地として
 * 扱えるのは、`--color-surface-sunken` が `--color-canvas` と同じ色だから（`tokens/colors.css`）。
 */
export async function findEmptyStatesOffSurface(page: EvaluatePage): Promise<EmptyStateOffSurface[]> {
  return page.evaluate(() => {
    if (matchMedia("(forced-colors: active)").matches) return [];
    // 透明の computed 値は `rgba(0, 0, 0, 0)` とは限らない（`rgba(255, 255, 255, 0)`・`color(srgb … / 0)`）。
    const painted = (el: Element) => {
      const color = getComputedStyle(el).backgroundColor;
      return color !== "transparent" && !/(,|\/)\s*0\)$/.test(color);
    };
    // その場所の token の色（面ごとに token を差し替える区画があるので、空の表示の中で解決する）。
    const tokenColor = (el: Element, token: string) => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = `var(${token})`;
      el.appendChild(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    };
    const label = (el: Element | null) =>
      el ? (el.getAttribute("data-testid") ?? `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").split(/\s+/)[0]}`) : "";
    const results: { text: string; problem: "canvas" | "double"; behind: string }[] = [];
    for (const el of Array.from(document.querySelectorAll("[data-empty-state]"))) {
      if (!(el as HTMLElement).checkVisibility()) continue;
      const canvas = tokenColor(el, "--color-canvas");
      if (canvas === tokenColor(el, "--color-surface")) continue;
      let behind = el.parentElement;
      while (behind && !painted(behind)) behind = behind.parentElement;
      const onCanvas = !behind || getComputedStyle(behind).backgroundColor === canvas;
      const boxed = painted(el);
      if (boxed === onCanvas) continue;
      results.push({
        text: (el.textContent ?? "").trim().slice(0, 40),
        problem: boxed ? "double" : "canvas",
        behind: label(behind),
      });
    }
    return results;
  }, undefined);
}

/** 左右の中央に無い空の表示（`findOffCenterEmptyStates`）。 */
export interface OffCenterEmptyState {
  /** 空の表示の文（先頭 40 文字）。 */
  text: string;
  /** 左の空きから右の空きを引いた幅（px）。負なら左に寄っている。 */
  px: number;
  /** 中を片側に寄せている入れ物（`data-testid` か、タグと先頭のクラス）。 */
  container: string;
}

/**
 * 見えている空の表示（共有の `EmptyState`）のうち、置いた領域の左右の中央に無いものを返す（#7185）。
 * `EmptyState` は幅いっぱいに広がって中を中央にそろえるので、入れ物が `justify-items-start`・`items-start` などで
 * 幅を縮めると片側に寄る。面を塗った入れ物か `main` まで外へたどり、左右の空きを比べる。横に並ぶ要素がある段は、
 * そこまでが空の表示の領域なので、それより外は見ない。
 * 直し方: 寄せたい部品（ボタンなど）だけに `justify-self-start` / `justify-self-end` を付ける。表の中は、共有の
 * `DataTable` の `empty` に渡せば見えている幅の中央に出る。
 */
export async function findOffCenterEmptyStates(page: EvaluatePage): Promise<OffCenterEmptyState[]> {
  return page.evaluate(() => {
    const results: { text: string; px: number; container: string }[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-empty-state]"))) {
      if (!el.checkVisibility()) continue;
      for (let node: HTMLElement = el, parent = el.parentElement; parent; node = parent, parent = parent.parentElement) {
        // 横に固定した要素（表の空の行）は、広い親ではなく、見えているスクロール領域と比べる。
        if (getComputedStyle(node).position === "sticky") {
          while (parent.parentElement && getComputedStyle(parent).overflowX === "visible") parent = parent.parentElement;
        }
        const box = node.getBoundingClientRect();
        const beside = Array.from(parent.children).some((other) => {
          if (other.contains(node) || !other.checkVisibility()) return false;
          const at = other.getBoundingClientRect();
          return at.width > 0 && at.top < box.bottom - 1 && at.bottom > box.top + 1;
        });
        if (beside) break;
        const css = getComputedStyle(parent);
        const outer = parent.getBoundingClientRect();
        const left = outer.left + parent.clientLeft + parseFloat(css.paddingLeft);
        const right = outer.left + parent.clientLeft + parent.clientWidth - parseFloat(css.paddingRight);
        const px = Math.round(box.left - left - (right - box.right));
        // `display: contents` は箱を持たない。
        if (css.display !== "contents" && Math.abs(px) > 2) {
          results.push({
            text: (el.textContent ?? "").trim().slice(0, 40),
            px,
            container: parent.getAttribute("data-testid") ?? `${parent.tagName.toLowerCase()}.${(parent.getAttribute("class") ?? "").split(/\s+/)[0]}`,
          });
          break;
        }
        if (parent.tagName === "MAIN" || !/(,|\/)\s*0\)$|^transparent$/.test(css.backgroundColor)) break;
      }
    }
    return results;
  }, undefined);
}

/** 文末の後で改行していない文（`findMidSentenceWraps`）。 */
export interface MidSentenceWrap {
  /** 描かれている文の全体（空白は 1 つにそろえる）。 */
  text: string;
  /** 途中で折り返した 2 文目以降の文。 */
  sentence: string;
  /** 直接の入れ物（タグと先頭のクラス）。 */
  container: string;
}

/**
 * 見えている文のうち、「。」の後の文が同じ行から始まって途中で折り返しているものを返す（#7190。messaging.md §4.1）。
 * 1 行に入る 2 文・2 文目が次の行に収まる文は返さない。表のセル・ボタン・入力欄・コード・ログ・改行を保つ原文（pre-wrap）は見ない。
 * 半角の文末と、文の境目で text node が分かれている文も見ない。
 * 画面の文言か利用者のデータかは分けないので、呼ぶ側が選ぶ（`sentence-wrap-fixture.ts`）。
 * 直し方: 説明文を共有の `<MessageText text={...} />` で描く。
 */
export async function findMidSentenceWraps(page: EvaluatePage): Promise<MidSentenceWrap[]> {
  return page.evaluate(() => {
    const results: { text: string; sentence: string; container: string }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const line = (node: Text, start: number, end: number) => {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
      return { first: rects[0], last: rects[rects.length - 1] };
    };
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const value = node.data;
      const ends = Array.from(value.matchAll(/[。！？]+(?![」』）]+[ぁ-ん])[」』）]*(?=[\s\S]*\S)/g), (match) => match.index + match[0].length)
        .filter((end) => value.slice(end).trim() !== "");
      const parent = node.parentElement;
      if (ends.length === 0 || !parent || !parent.checkVisibility({ visibilityProperty: true })) continue;
      if (parent.closest("td, th, button, pre, code, textarea, option, [role=log]")) continue;
      // 改行に意味がある原文の置き場所（pre-wrap など）。
      if (getComputedStyle(parent).whiteSpace.startsWith("pre")) continue;
      const box = parent.getBoundingClientRect();
      // 読み上げだけの文（sr-only）。
      if (box.width <= 1 || box.height <= 1) continue;
      for (const [index, end] of ends.entries()) {
        const start = end + (value.slice(end).length - value.slice(end).trimStart().length);
        const stop = ends[index + 1] ?? value.trimEnd().length;
        const before = line(node, end - 1, end).last;
        const next = line(node, start, stop);
        if (!before || !next.first || !next.last) continue;
        if (Math.abs(before.top - next.first.top) < 2 && next.last.top - next.first.top > 2) {
          results.push({
            text: value.replace(/\s+/g, " ").trim(),
            sentence: value.slice(start, stop).trim(),
            container: `${parent.tagName.toLowerCase()}.${(parent.getAttribute("class") ?? "").split(/\s+/)[0]}`,
          });
          break;
        }
      }
    }
    return results;
  }, undefined);
}

/** 狭い画面で崩れた一覧の表（`findNarrowTableViolations`）。 */
export interface NarrowTableViolation {
  /** 表の名前（`aria-label` か、表頭の文字の先頭）。 */
  table: string;
  /** `overflow`: 表が横にあふれる（px）。`cell-outside`: 行の最後の列が表のスクロール領域か画面の右端の外にある（px）。 */
  problem: "overflow" | "cell-outside";
  px: number;
}

/**
 * 狭い画面（画面幅 48rem 未満）で、列を畳む一覧の表（`DataTable` の列に `narrow` があり、`data-narrow-layout="collapse"`）
 * のうち、横にあふれるもの・行の最後の列（行の操作・状態）が見えないものを返す（#6297）。
 * 一覧の表は主な列と行の操作を必ず見せ、残りの列は主な列の補足に畳む。横にスクロールさせてよいのは列を比べる表
 * （`horizontalScroll`。`data-narrow-layout="scroll"`）だけ。48rem 以上の画面では何も返さない。
 */
export async function findNarrowTableViolations(page: EvaluatePage): Promise<NarrowTableViolation[]> {
  return page.evaluate(() => {
    if (window.matchMedia("(min-width: 48rem)").matches) return [];
    const results: { table: string; problem: "overflow" | "cell-outside"; px: number }[] = [];
    for (const scroller of Array.from(document.querySelectorAll<HTMLElement>('[data-narrow-layout="collapse"]'))) {
      // 閉じた SideSheet は画面の外に残る（inert）。利用者に見えないので数えない（#7235）。
      if (scroller.closest('[role="dialog"][inert]') || !scroller.checkVisibility()) continue;
      const table = scroller.querySelector("table");
      if (!table) continue;
      const name =
        table.getAttribute("aria-label") ??
        Array.from(table.querySelectorAll("thead th"))
          .map((th) => (th.textContent ?? "").trim())
          .filter(Boolean)
          .join("|")
          .slice(0, 40);
      const overflow = Math.round(table.scrollWidth - scroller.clientWidth);
      if (overflow > 1) results.push({ table: name, problem: "overflow", px: overflow });
      const box = scroller.getBoundingClientRect();
      const right = Math.min(box.left + scroller.clientWidth, window.innerWidth);
      let outside = 0;
      for (const row of Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody > tr[data-row-kind="data"]'))) {
        const cells = Array.from(row.cells).filter((cell) => cell.checkVisibility());
        const last = cells[cells.length - 1];
        if (!last) continue;
        outside = Math.max(outside, Math.round(last.getBoundingClientRect().right + scroller.scrollLeft - right));
      }
      if (outside > 1) results.push({ table: name, problem: "cell-outside", px: outside });
    }
    return results;
  }, undefined);
}

/**
 * 一覧の行の最初のセルの題名（`RowTitleButton`）と、同じ行のほかのセルの文字との、文字の大きさと縦の中心のずれ（px）の最大
 * （#7673）。1 行の文字だけの行で使う。
 */
export async function measureRowTitleOffset(
  row: { evaluate<R>(pageFunction: (element: HTMLElement) => R): Promise<R> }
): Promise<{ fontSize: number; center: number }> {
  return row.evaluate((element) => {
    const texts = Array.from(element.querySelectorAll<HTMLElement>("th, td"))
      .filter((cell) => cell.checkVisibility())
      .flatMap((cell) => {
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          // 読み上げだけの文（1px の箱）は数えない。
          if (!node.textContent?.trim() || box.width < 2 || box.height < 2) continue;
          return [{ size: Number.parseFloat(getComputedStyle(node.parentElement!).fontSize), center: box.top + box.height / 2 }];
        }
        return [];
      });
    const [title, ...others] = texts;
    if (!title || others.length === 0) throw new Error("比べるセルがありません");
    return {
      fontSize: Math.max(...others.map((item) => Math.abs(item.size - title.size))),
      center: Math.max(...others.map((item) => Math.abs(item.center - title.center))),
    };
  });
}

/** 狭い所に折り返す、フォームの操作の行の状態の文（`findNarrowFormActionStatuses`）。 */
export interface NarrowFormActionStatus {
  text: string;
  width: number;
  expectedMin: number;
}

/**
 * フォームの操作の行（`FormActionBar`）の状態・失敗の文のうち、読める幅 min(20rem, 行の幅) より狭い所に置かれたものを返す
 * （#7663）。操作の横に残った幅まで縮むと、文が数文字ずつ折り返す。
 */
export async function findNarrowFormActionStatuses(page: EvaluatePage): Promise<NarrowFormActionStatus[]> {
  return page.evaluate(() => {
    const readable = 20 * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 14);
    const results: { text: string; width: number; expectedMin: number }[] = [];
    for (const status of Array.from(document.querySelectorAll<HTMLElement>("[data-form-action-status]"))) {
      const text = (status.textContent ?? "").trim();
      // 閉じた SideSheet は画面の外に残る（inert）。利用者に見えないので数えない。
      if (!text || !status.parentElement || status.closest("[inert]") || !status.checkVisibility()) continue;
      const width = status.getBoundingClientRect().width;
      const expectedMin = Math.min(readable, status.parentElement.clientWidth);
      if (width < expectedMin - 1) {
        results.push({ text: text.slice(0, 40), width: Math.round(width), expectedMin: Math.round(expectedMin) });
      }
    }
    return results;
  }, undefined);
}

/** `findHeaderBandGaps` に渡す page（画素を見るので撮影する）。 */
export interface ScreenshotPage extends EvaluatePage {
  screenshot(): Promise<{ toString(encoding: "base64"): string }>;
}

/**
 * 表の縦スクロールバーのための溝（`scrollbar-gutter`）で、表頭の帯の色が続いていない一覧の表を、溝の色と表頭の色で返す
 * （#7667）。スクロールバーが幅を取らない環境（無頭ブラウザーの既定）では何も返さないので、
 * `ignoreDefaultArgs: ["--hide-scrollbars"]` を付けた spec で使う。スクロールバーが出ている表は、溝が見えないので見ない。
 */
export async function findHeaderBandGaps(page: ScreenshotPage): Promise<{ table: string; gutter: string; header: string }[]> {
  const image = (await page.screenshot()).toString("base64");
  return page.evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${data}`;
    await picture.decode();
    const canvas = document.createElement("canvas");
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas を使えません");
    context.drawImage(picture, 0, 0);
    const scale = picture.width / window.innerWidth;
    const color = (x: number, y: number) =>
      Array.from(context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data.slice(0, 3)).join(",");
    const results: { table: string; gutter: string; header: string }[] = [];
    for (const scroller of Array.from(document.querySelectorAll<HTMLElement>("[data-data-table]"))) {
      const head = scroller.querySelector("thead");
      const gutter = scroller.offsetWidth - scroller.clientWidth - scroller.clientLeft * 2;
      if (!head || gutter < 2 || scroller.scrollHeight > scroller.clientHeight) continue;
      const box = scroller.getBoundingClientRect();
      const band = head.getBoundingClientRect();
      const gutterX = box.right - scroller.clientLeft - gutter / 2;
      // 帯の中ほどと、下の 1px の線。表頭の左の余白（文字の無い所）の色と比べる。
      for (const y of [band.top + band.height / 2, band.bottom - 0.5]) {
        const header = color(band.left + 3, y);
        const found = color(gutterX, y);
        if (found !== header) {
          results.push({ table: scroller.querySelector("table")?.getAttribute("aria-label") ?? "", gutter: found, header });
        }
      }
    }
    return results;
  }, image);
}

/** 画面の下端まで伸びない主な一覧の表（`findShortMainLists`）。 */
export interface ShortMainList {
  /** 表の名前（`aria-label` か、表頭の文字の先頭）。 */
  table: string;
  /** 表の上端から、ページ送りの場所を残した画面の下端までの高さ（px）。 */
  roomPx: number;
}

/**
 * 広い画面（48rem 以上）で、画面の下端まで伸びない（`growToViewport` の無い）主な一覧の表を返す（#7055）。
 *
 * 主な一覧の表は、画面の本文（`PageBody`）の最後にあり、後ろにはページ送り・「さらに読み込む」しか無く、本文の幅いっぱいの
 * `DataTable`。下に画面の余白があるのに表示行数で止まると、余白を残したまま表の中だけがスクロールする。行の数に関わらず
 * 指定の有無を見るので、行の少ない mock でも見つかる。
 *
 * `SideSheet` の本文の最後の表も同じに見る（下端は本文の下端。固定の footer〔`[data-side-sheet-footer]`〕があればその直上。#7430・#7462）。
 *
 * 見ないもの（UX 契約 page-archetypes.md「一覧の型と、基準から外す例外」）: 詳細・編集の画面（「一覧へ戻る」がある）、
 * ダイアログの中、左右に分けた列の中（`ListDetailLayout` の 2 ペインを含む）、後ろに操作や別の区画がある表、
 * 表示行数を使わない表（セルの高い表の `INFORMATION_LIST_SCROLL_CLASS`）、伸ばしても行が増えない位置の表。
 * タブの中と、1 ペインの `ListDetailLayout`（詳細を開くと一覧と入れ替わる）の一覧は見る（#7524）。
 */
export async function findShortMainLists(page: EvaluatePage): Promise<ShortMainList[]> {
  return page.evaluate(() => {
    if (!window.matchMedia("(min-width: 48rem)").matches) return [];
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
    const results: { table: string; roomPx: number }[] = [];
    // ページ送り・「さらに読み込む」だけの要素（それだけを包む枠を含む）。
    const onlyPager = (node: Element): boolean => {
      if (node.matches("[data-pagination], [data-load-more-footer]")) return true;
      const shown = Array.from(node.children).filter((child) => (child as HTMLElement).checkVisibility());
      return shown.length > 0 && shown.every(onlyPager);
    };
    const scrollers = '[data-page-body] [data-table-height="rows"], [data-state="open"] > [data-side-sheet-body] [data-table-height="rows"]';
    for (const scroller of Array.from(document.querySelectorAll<HTMLElement>(scrollers))) {
      if (!scroller.checkVisibility()) continue;
      const sheet = scroller.closest<HTMLElement>("[data-side-sheet-body]");
      if (scroller.closest('[data-list-detail-layout="split"]')) continue;
      if (!sheet && scroller.closest('[role="dialog"]')) continue;
      const body = sheet ?? scroller.closest<HTMLElement>("[data-page-body]")!;
      if (!sheet && document.querySelector("[data-page-header-back]")?.checkVisibility()) continue;
      if (scroller.getBoundingClientRect().width < body.getBoundingClientRect().width * 0.8) continue;
      let last = true;
      // 表の下に残る高さ（ページ送りと、置き場所の余白・枠）。部品の計算（lib/room-to-bottom.ts）と同じく実測する。
      let below = 0;
      for (let node: Element = scroller; last && node !== body; node = node.parentElement!) {
        const { bottom: nodeBottom } = node.getBoundingClientRect();
        let end = nodeBottom;
        for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
          const box = next.getBoundingClientRect();
          if (!(next as HTMLElement).checkVisibility() || box.height <= 1) continue;
          if (!onlyPager(next)) last = false;
          end = Math.max(end, box.bottom);
        }
        const inset = node.parentElement === body ? null : getComputedStyle(node.parentElement!);
        below += end - nodeBottom + (inset ? Number.parseFloat(inset.paddingBottom) + Number.parseFloat(inset.borderBottomWidth) : 0);
      }
      if (!last) continue;
      const table = scroller.querySelector("table");
      if (!table) continue;
      let pageScroll = window.scrollY;
      for (let parent = scroller.parentElement; parent; parent = parent.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) pageScroll += parent.scrollTop;
      }
      const bottom = sheet ? sheet.getBoundingClientRect().bottom : window.innerHeight;
      const roomPx = Math.round(bottom - scroller.getBoundingClientRect().top - pageScroll - below - 1.5 * rem);
      // 表示行数の高さ（行が足りない表は、表頭と 10 行の最小の高さで見積もる）より 1 行も伸びない位置なら、伸ばす意味が無い。
      const rowPx = 40;
      const cap = Math.max(scroller.offsetHeight, (table.tHead?.getBoundingClientRect().height ?? 0) + 10 * rowPx);
      if (roomPx < cap + rowPx) continue;
      const name =
        table.getAttribute("aria-label") ??
        Array.from(table.querySelectorAll("thead th"))
          .map((th) => (th.textContent ?? "").trim())
          .filter(Boolean)
          .join("|")
          .slice(0, 40);
      results.push({ table: name, roomPx });
    }
    return results;
  }, undefined);
}

/** 下端まで伸びて、下に続く内容を画面の外へ押し出す表（`findListsPushingContent`）。 */
export interface ListPushingContent {
  /** 表の名前（`aria-label` か、表頭の文字の先頭）。 */
  table: string;
  /** 表の下に続く内容（`data-testid` か、文字の先頭）。 */
  content: string;
}

/**
 * 広い画面（48rem 以上）で、画面の下端まで伸びる（`growToViewport`）表のうち、下にページ送り以外の内容が続くものを返す（#7541）。
 *
 * 表が下端まで伸びると、下に続く詳細・操作が画面の外へ出る。`findShortMainLists` の逆の向きの検査で、行の数・画面の高さに
 * 関わらず指定と配置だけを見る。表の右に並ぶ内容（一覧と詳細の 2 列）は、下に続かないので数えない。
 * シートの中の表は、部品が下に続く内容の高さを残す（#7430）ので見ない。
 * 続く 1 行の操作（合計で 4rem まで）は、表がその高さを残す（#7569）ので数えない。それより高い内容は、残すと表が 10 行まで縮む。
 * 直し方: 内容が続く間は `growToViewport` を渡さない。
 */
export async function findListsPushingContent(page: EvaluatePage): Promise<ListPushingContent[]> {
  return page.evaluate(() => {
    if (!window.matchMedia("(min-width: 48rem)").matches) return [];
    const rowPx = 4 * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 14);
    const results: { table: string; content: string }[] = [];
    const isPager = (node: Element): boolean => {
      if (node.matches("[data-pagination], [data-load-more-footer]")) return true;
      const shown = Array.from(node.children).filter((child) => (child as HTMLElement).checkVisibility());
      return shown.length > 0 && shown.every(isPager);
    };
    for (const scroller of Array.from(document.querySelectorAll<HTMLElement>('[data-page-body] [data-table-height="viewport"]'))) {
      if (!scroller.checkVisibility() || scroller.closest("[data-side-sheet-body]")) continue;
      const body = scroller.closest("[data-page-body]")!;
      const bottom = scroller.getBoundingClientRect().bottom;
      // 低い要素がいくつも続くと表が縮むので、高さは合計で見る。
      let total = 0;
      const contents: string[] = [];
      for (let node: Element = scroller; node !== body; node = node.parentElement!) {
        for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
          if (!(next as HTMLElement).checkVisibility() || isPager(next)) continue;
          const box = next.getBoundingClientRect();
          // 画面に重ねて出すもの（シート・通知）は押し出されない。
          if (box.height <= 1 || box.top < bottom - 1 || getComputedStyle(next).position === "fixed") continue;
          total += box.height;
          contents.push(next.getAttribute("data-testid") ?? (next.textContent ?? "").trim().slice(0, 40));
        }
      }
      if (total <= rowPx) continue;
      results.push({
        table: scroller.querySelector("table")?.getAttribute("aria-label") ?? (scroller.querySelector("thead")?.textContent ?? "").trim().slice(0, 40),
        content: contents.join(" / "),
      });
    }
    return results;
  }, undefined);
}

/** 主な一覧の表の高さの実測（`measureMainList`）。 */
export interface MainListMeasure {
  /** 表のスクロール領域の高さと、その中身の高さ（px）。 */
  height: number;
  contentHeight: number;
  /** 表頭と先頭 5 行の高さ（狭い画面の表示行数。枠を含む）。 */
  fiveRowsHeight: number;
  /** 表の下端から画面の下端まで（px）と、ページ送りの下端から画面の下端まで（ページ送りが無ければ null）。 */
  belowTable: number;
  belowPager: number | null;
}

/** ページの最初の `DataTable` と、その下のページ送りの位置を測る（#7055）。 */
export async function measureMainList(page: EvaluatePage): Promise<MainListMeasure | null> {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-page-body] [data-data-table]");
    const table = scroller?.querySelector("table");
    if (!scroller || !table) return null;
    const rows = Array.from(table.tBodies[0]?.rows ?? []).filter((row) => row.dataset.rowKind === "data");
    const fifth = rows[Math.min(rows.length, 5) - 1];
    const pager = document.querySelector("[data-page-body] [data-pagination]");
    const top = table.getBoundingClientRect().top;
    return {
      height: scroller.offsetHeight,
      contentHeight: scroller.scrollHeight,
      fiveRowsHeight: (fifth?.getBoundingClientRect().bottom ?? top) - top + scroller.offsetHeight - scroller.clientHeight,
      belowTable: window.innerHeight - scroller.getBoundingClientRect().bottom,
      belowPager: pager ? window.innerHeight - pager.getBoundingClientRect().bottom : null,
    };
  }, undefined);
}

/** 一覧のツールバーの欄のラベルの規則に合わない欄（`findToolbarLabelViolations`）。 */
export interface ToolbarLabelViolation {
  /** ツールバーの `data-testid`（無ければ何番目か「#2」）。 */
  toolbar: string;
  /** 欄の名前（ラベルの文・placeholder・id の先頭 40 文字）。 */
  field: string;
  /**
   * `visible-label`: 欄に見えるラベルが付いている。`no-name`: 検索欄に読み上げの名前が無い。
   * `no-placeholder`: 検索欄に placeholder（絞り込む対象）が無い。
   */
  problem: "visible-label" | "no-name" | "no-placeholder";
}

/**
 * 見えている一覧のツールバー（`[data-list-toolbar]`）の中で、欄のラベルの規則に合わないものを返す（#6298）。
 *
 * 規則（UX 契約 page-archetypes.md「一覧のツールバー」「一覧の絞り込みの検索」）: ツールバーの中の欄は見えるラベルを
 * 持たない。検索欄（`SearchField`）は読み上げの名前（`label`）と、絞り込む対象を書いた placeholder を持ち、選択は
 * 欄の中に「ラベル: 値」を出す（`FilterSelect`）。ラベルの有無が画面ごとに分かれると、同じ一覧の型で検索欄の位置が
 * 1 行ずれる。
 *
 * - 見えるラベル: 入力欄・選択欄に結び付いた `<label>` のうち、箱が 1px より大きいもの（`sr-only` は 1px）。共有の部品を
 *   使わない手書きの欄も DOM で見つける。チェックボックス・ラジオ・ファイルの選択の `<label>` は欄の横の文なので数えない。
 * - 検索欄: `ListToolbar` の `search` に入れた入力欄（`[data-list-toolbar-search]`）。
 * - 直し方: 検索欄は `SearchField`（見えるラベルを持たない）、選択は `FilterSelect` / `FilterChipGroup`。欄の上に見出しが
 *   要るなら、ツールバーの外に見出しを置く（`ListPicker` は `title`）。
 */
export async function findToolbarLabelViolations(page: EvaluatePage): Promise<ToolbarLabelViolation[]> {
  return page.evaluate(() => {
    const visible = (element: Element) => {
      if (!(element as HTMLElement).checkVisibility()) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    };
    const text = (value: string | null | undefined) => (value ?? "").trim().slice(0, 40);
    const BESIDE_LABEL_TYPES = ["checkbox", "radio", "file", "range", "color", "hidden"];
    const results: { toolbar: string; field: string; problem: "visible-label" | "no-name" | "no-placeholder" }[] = [];
    const toolbars = Array.from(document.querySelectorAll<HTMLElement>("[data-list-toolbar]"));
    toolbars.forEach((toolbar, index) => {
      if (!visible(toolbar)) return;
      const name = toolbar.getAttribute("data-testid") || `#${index + 1}`;
      for (const label of Array.from(toolbar.querySelectorAll("label"))) {
        if (!visible(label)) continue;
        const control = label.control;
        if (!control) continue;
        if (control instanceof HTMLInputElement && BESIDE_LABEL_TYPES.includes(control.type)) continue;
        if (control.getAttribute("role") === "switch") continue;
        results.push({ toolbar: name, field: text(label.textContent), problem: "visible-label" });
      }
      for (const input of Array.from(toolbar.querySelectorAll<HTMLInputElement>("[data-list-toolbar-search] input"))) {
        if (!visible(input) || BESIDE_LABEL_TYPES.includes(input.type)) continue;
        const labelledBy = (input.getAttribute("aria-labelledby") ?? "")
          .split(/\s+/)
          .map((id) => (id ? document.getElementById(id)?.textContent : ""))
          .join("");
        const accessibleName =
          text(input.getAttribute("aria-label")) ||
          text(labelledBy) ||
          text(Array.from(input.labels ?? []).map((label) => label.textContent).join(""));
        const field = accessibleName || text(input.placeholder) || input.id || "input";
        if (!accessibleName) results.push({ toolbar: name, field, problem: "no-name" });
        if (!text(input.placeholder)) results.push({ toolbar: name, field, problem: "no-placeholder" });
      }
    });
    return results;
  }, undefined);
}

/** ファイルのドロップ領域の中で、切れた・枠の外へ出た文（`findClippedFileDropzoneTexts`）。 */
export interface ClippedFileDropzoneText {
  /** ドロップ領域の目印（`data-testid`。無ければ空）。 */
  dropzone: string;
  /** 文の種類（`main`: 主な文。`action`: 形式・操作の表示）。 */
  part: string;
  /** 切れた文（先頭 40 文字）。 */
  text: string;
  /** `clipped`: 文が自分の箱より広い（「…」で切れる・隠れる）。`outside`: 文の箱がドロップ領域の枠の外へ出ている。 */
  problem: "clipped" | "outside";
  /** 文の箱の内側の幅（px）。 */
  clientWidth: number;
  /** 文そのものの幅（px）。 */
  scrollWidth: number;
}

/**
 * 見えているファイルのドロップ領域（共有の `FileDropzone`。`[data-file-dropzone]`）の中の文
 * （`[data-file-dropzone-text]`。主な文と、形式・操作の表示）のうち、切れているもの・枠の外へ出たものを返す（#6296）。
 *
 * ドロップ領域の文は切らない: 1 行に入らない幅（375px・狭い列・長いファイル名）では、形式・操作の表示を主な文の下へ
 * 回し、それでも入らない文は枠の中で折り返す（高さは中身に合わせて伸びる）。`truncate`・固定の高さ・固定の最大幅を
 * 戻すと、ここで見つかる。
 */
export async function findClippedFileDropzoneTexts(page: EvaluatePage): Promise<ClippedFileDropzoneText[]> {
  return page.evaluate(() => {
    const results: {
      dropzone: string;
      part: string;
      text: string;
      problem: "clipped" | "outside";
      clientWidth: number;
      scrollWidth: number;
    }[] = [];
    for (const zone of Array.from(document.querySelectorAll<HTMLElement>("[data-file-dropzone]"))) {
      if (!zone.checkVisibility()) continue;
      const frame = zone.getBoundingClientRect();
      for (const el of Array.from(zone.querySelectorAll<HTMLElement>("[data-file-dropzone-text]"))) {
        if (!el.checkVisibility()) continue;
        const rect = el.getBoundingClientRect();
        const clipped = el.scrollWidth > el.clientWidth + 1;
        const outside =
          rect.left < frame.left - 1 ||
          rect.right > frame.right + 1 ||
          rect.top < frame.top - 1 ||
          rect.bottom > frame.bottom + 1;
        if (!clipped && !outside) continue;
        results.push({
          dropzone: zone.getAttribute("data-testid") ?? "",
          part: el.getAttribute("data-file-dropzone-text") ?? "",
          text: (el.textContent ?? "").trim().slice(0, 40),
          problem: clipped ? "clipped" : "outside",
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
        });
      }
    }
    return results;
  }, undefined);
}

/** 見えているファイルのドロップ領域の大きさと並び（`measureFileDropzones`）。 */
export interface FileDropzoneLayout {
  /** ドロップ領域の目印（`data-testid`。無ければ空）。 */
  dropzone: string;
  /** ドロップ領域の高さ（px）。 */
  height: number;
  /** 最小の高さ（px。入力欄と同じ md。タッチ端末は 44px）。1 行のときの高さ。 */
  minHeight: number;
  /** 形式・操作の表示が、主な文の下へ回っている（1 行に入らない幅）。 */
  stacked: boolean;
  /** 主な文と、形式・操作の表示の文。 */
  main: string;
  action: string;
}

/**
 * 見えているファイルのドロップ領域（共有の `FileDropzone`。`[data-file-dropzone]`）の高さと並びを返す（#6296）。
 * 1 行に入る幅では `stacked` が false で、高さは `minHeight`（入力欄と同じ）。入らない幅では形式・操作の表示が主な文の
 * 下へ回り（`stacked`）、高さが伸びる。
 */
export async function measureFileDropzones(page: EvaluatePage): Promise<FileDropzoneLayout[]> {
  return page.evaluate(() => {
    const results: {
      dropzone: string;
      height: number;
      minHeight: number;
      stacked: boolean;
      main: string;
      action: string;
    }[] = [];
    for (const zone of Array.from(document.querySelectorAll<HTMLElement>("[data-file-dropzone]"))) {
      if (!zone.checkVisibility()) continue;
      const main = zone.querySelector<HTMLElement>('[data-file-dropzone-text="main"]');
      const action = zone.querySelector<HTMLElement>('[data-file-dropzone-text="action"]');
      if (!main || !action) continue;
      results.push({
        dropzone: zone.getAttribute("data-testid") ?? "",
        height: zone.getBoundingClientRect().height,
        minHeight: Number.parseFloat(getComputedStyle(zone).minHeight) || 0,
        stacked: action.getBoundingClientRect().top >= main.getBoundingClientRect().bottom - 1,
        main: (main.textContent ?? "").trim(),
        action: (action.textContent ?? "").trim(),
      });
    }
    return results;
  }, undefined);
}

/** 切れてはいけない名前（`findClippedNameTexts`）。 */
export interface ClippedNameText {
  /**
   * 名前の種類（`metric-label`: 集計の指標のラベル。`list-picker-label`: 候補の一覧の行の名前。
   * `table-cell-text`: 一覧の表のセルで、全体を見る手段の無いまま省略した文）。
   */
  kind: "metric-label" | "list-picker-label" | "table-cell-text";
  /** 切れた名前（先頭 40 文字）。 */
  text: string;
  /** 名前の箱の幅（px。`table-cell-text` で行数の省略なら箱の高さ）。 */
  clientWidth: number;
  /** 名前そのものの幅（px。`table-cell-text` で行数の省略なら文の高さ）。 */
  scrollWidth: number;
  /** 行の幅（px。`list-picker-label` だけ。ほかは 0）。 */
  rowWidth: number;
}

/**
 * 共有の部品の中で、切れてはいけない名前が切れているものを返す（#6318・#6319）。
 *
 * - 集計の指標のタイル（`MetricTile`。`[data-metric-label]`）のラベルは切らない（入らなければ折り返す）。
 *   横に切れていれば返す。
 * - 候補の一覧（`ListPicker`。`[data-list-picker-label]`）の行の名前は、行の高さが固定なので 1 行で省略してよい
 *   （全体は `title`）が、右端の状態・理由のバッジに幅を奪われて行の幅の半分より狭く切れていれば返す
 *   （狭い一覧ではバッジを補足の行へ回し、名前に行の幅をすべて渡す）。
 * - 一覧の表（`DataTable`。`[data-data-table]`）のセルの中で、`text-overflow: ellipsis`（`truncate`）か行数
 *   （`line-clamp-*`）で実際に省略している文のうち、規則で省略を許した所の外にあるものを返す（#6320）。許すのは、
 *   照合・コピー用の識別子（`IdentifierText` の `data-identifier="truncate"`）・行の題名（`RowTitleButton`。切り詰めると
 *   Tooltip、全文は詳細）・共有の `ClampedText`（全文は詳細）・選択欄（`role="combobox"`・`select`。開くと全体が見える）・
 *   理由を書いて印を付けた所（`data-clip-allowed`。その場で開ける・別の画面で全件を見る など）の中だけ。`title` が
 *   あるだけでは許さない（タッチ・キーボードで出ない）。名前は省略せずに折り返す。
 */
export async function findClippedNameTexts(page: EvaluatePage): Promise<ClippedNameText[]> {
  return page.evaluate(() => {
    const results: {
      kind: "metric-label" | "list-picker-label" | "table-cell-text";
      text: string;
      clientWidth: number;
      scrollWidth: number;
      rowWidth: number;
    }[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-metric-label]"))) {
      if (!el.checkVisibility() || el.scrollWidth <= el.clientWidth + 1) continue;
      results.push({
        kind: "metric-label",
        text: (el.textContent ?? "").trim().slice(0, 40),
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        rowWidth: 0,
      });
    }
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-list-picker-label]"))) {
      if (!el.checkVisibility() || el.scrollWidth <= el.clientWidth + 1) continue;
      const row = el.closest<HTMLElement>("[data-list-picker-row]");
      const rowWidth = row?.clientWidth ?? 0;
      if (rowWidth === 0 || el.clientWidth >= rowWidth / 2) continue;
      results.push({
        kind: "list-picker-label",
        text: (el.textContent ?? "").trim().slice(0, 40),
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        rowWidth,
      });
    }
    for (const cell of Array.from(document.querySelectorAll<HTMLElement>("[data-data-table] td, [data-data-table] tbody th"))) {
      for (const el of Array.from(cell.querySelectorAll<HTMLElement>("*"))) {
        const style = getComputedStyle(el);
        const ellipsis = style.textOverflow === "ellipsis" && style.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1;
        const clampValue = style.getPropertyValue("-webkit-line-clamp");
        const lineClamped = clampValue !== "" && clampValue !== "none" && el.scrollHeight > el.clientHeight + 1;
        if (!ellipsis && !lineClamped) continue;
        if (!el.checkVisibility() || !(el.textContent ?? "").trim()) continue;
        // 規則で省略を許した所だけを外す（docs/agents/ui.md「切れてはいけない文字」）。title だけでは許さない。
        if (
          el.closest(
            "[data-identifier='truncate'], [data-row-title-button], [data-clamped-text], [role='combobox'], select, [data-clip-allowed]"
          )
        ) {
          continue;
        }
        results.push({
          kind: "table-cell-text",
          text: (el.textContent ?? "").trim().slice(0, 40),
          clientWidth: ellipsis ? el.clientWidth : el.clientHeight,
          scrollWidth: ellipsis ? el.scrollWidth : el.scrollHeight,
          rowWidth: 0,
        });
      }
    }
    return results;
  }, undefined);
}
