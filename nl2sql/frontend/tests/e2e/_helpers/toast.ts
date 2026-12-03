import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 通知（Toast）の置き場所の e2e の確認（#1728）。3 製品の e2e に同じ内容の helper を置く
 * （RAG `e2e/_toast-placement.ts`・Agent `e2e/fixtures/toast-placement.ts`・NL2SQL `tests/e2e/_helpers/toast.ts`。内容をそろえる）。
 *
 * 通知は画面幅ごとに決まった 1 か所に出し、ページの内容（PageHeader の操作の有無・スクロール）で動かさない。
 * - desktop（md 以上）: 画面の右下。右端から 1rem、下端から `--toast-offset-bottom`（8rem）。下端に固定された入力欄
 *   （チャット）がそれより高い画面では、入力欄の上端から 1rem 上（`--toast-clear-bottom`。#2103）。
 * - 375px（md 未満）: 上端のバーに重ねる。上端から 0.5rem、右端から 1rem、左はメニューのボタンの後ろ（1rem + 44px）。
 * desktop のページの末尾は、通知の表示中、スクロールしきったときに通知の範囲に入る操作があるときだけ、`PageBody` がその操作を
 * 通知の上に出す高さを空ける（`--toast-reserve-bottom`。#5354・#5388・#6108）。
 * 通知が無いときは 1.5rem のまま（常に空けない）。
 */

type Box = { x: number; y: number; width: number; height: number };

export function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** md 以上の通知の幅の上限（`--toast-width-max`）。主操作と重ならないかは、最も広い通知で確かめる。 */
const TOAST_WIDTH_MAX_REM = 32;
/** 主操作と重ならないかを確かめる通知の高さ。本文と補足（description）の 1 件（約 72px）に余裕を見た高さ。 */
const TOAST_ZONE_HEIGHT_REM = 6;
/** `PageBody` の通常の下の余白（`py-6`）。通知が無いときはこれを超えない（#5388）。 */
const PAGE_BODY_RESTING_BOTTOM_REM = 1.5;

interface ToastGeometry {
  mode: string | undefined;
  rect: Box;
  rem: number;
  offset: number;
  /** 下端に固定された入力欄の上端から画面の下端までの高さ（`--toast-clear-bottom`。無ければ 0）。 */
  clear: number;
  vw: number;
  vh: number;
}

async function readToastGeometry(page: Page): Promise<ToastGeometry> {
  const region = page.getByRole("region", { name: "通知", exact: true });
  await expect(region).toBeAttached();
  return region.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;height:var(--toast-offset-bottom)";
    document.body.append(probe);
    const offset = probe.getBoundingClientRect().height;
    probe.style.height = "var(--toast-clear-bottom, 0px)";
    const clear = probe.getBoundingClientRect().height;
    probe.remove();
    return {
      mode: (element as HTMLElement).dataset.toastPlacement,
      rect: { x, y, width, height },
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      offset,
      clear,
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
    };
  });
}

/** 通知の領域が、画面幅ごとの決まった 1 か所にある（ページの内容によらない）。 */
export async function expectToastPlacement(page: Page) {
  const { mode, rect, rem, offset, clear, vw, vh } = await readToastGeometry(page);
  // 右端は画面の右端から 1rem（desktop・375px とも）。
  expect(Math.abs(vw - rem - (rect.x + rect.width))).toBeLessThanOrEqual(1);
  if (vw < 768) {
    expect(mode).toBe("top-bar");
    expect(Math.abs(rect.y - rem / 2)).toBeLessThanOrEqual(1);
    const menu = page.getByTestId("nav-drawer-trigger");
    if (await menu.count()) {
      const menuBox = (await menu.boundingBox())!;
      expect(rect.x).toBeGreaterThanOrEqual(menuBox.x + menuBox.width);
    }
    return;
  }
  expect(mode).toBe("bottom-right");
  // 下端は画面の下端から --toast-offset-bottom（8rem）。下端に固定された入力欄があれば、その上端から 1rem 上（#2103）。
  expect(Math.abs(offset - 8 * rem)).toBeLessThanOrEqual(1);
  expect(Math.abs(vh - Math.max(offset, clear + rem) - (rect.y + rect.height))).toBeLessThanOrEqual(1);
}

/**
 * 要素の入る `PageBody` の下の余白のうち、通常の 1.5rem を超える分（md 以上で通知の表示中だけ空ける通知の領域の高さ。
 * #5354・#5388。通知が無いとき・md 未満は 0）。スクロールしきった末尾の操作の下端の位置を比べるときに引く。
 */
export async function pageEndToastReserve(target: Locator) {
  return target.evaluate((element, restingRem) => {
    const body = element.closest("[data-page-body]");
    if (!body) return 0;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    return Math.max(0, Number.parseFloat(getComputedStyle(body).paddingBottom) - restingRem * rem);
  }, PAGE_BODY_RESTING_BOTTOM_REM);
}

/** 通知が無いとき、ページの末尾に通知の分の余白が空いていない（すべての `PageBody` の下の余白が 1.5rem 以下。#5388）。 */
export async function expectNoToastReserveWithoutToast(page: Page) {
  const region = page.getByRole("region", { name: "通知", exact: true });
  await expect(region.locator(":scope > *"), "通知が出ていない").toHaveCount(0);
  await expect
    .poll(
      () =>
        page.evaluate((restingRem) => {
          const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
          return Array.from(document.querySelectorAll("[data-page-body]"))
            .map((body) => Number.parseFloat(getComputedStyle(body).paddingBottom))
            .filter((padding) => padding > restingRem * rem + 1)
            .map((padding) => Math.round(padding));
        }, PAGE_BODY_RESTING_BOTTOM_REM),
      { message: "通知が無いときに 1.5rem を超える PageBody の下の余白（px）" }
    )
    .toEqual([]);
}

/** `<Toaster/>` が md 以上で通知の領域を測って書く、ページの末尾に空ける高さ（`--toast-reserve-bottom`）。通知が無ければ空。 */
function toastReserveVar(page: Page) {
  return page.evaluate(() => document.documentElement.style.getPropertyValue("--toast-reserve-bottom"));
}

/**
 * 通知の領域に、最も広く高い通知（幅 `--toast-width-max`・本文と補足の 1 件に余裕を見た 6rem）と同じ大きさの箱を出す。
 * md 以上の `<Toaster/>` は通知の領域の実際の位置を測り、覆う操作があるときだけページの末尾に場所を空ける
 * （`useToastBottomReserve`）ので、どの画面でも本物の通知と同じ仕組みで確かめられる。戻り値で取り除く。
 */
async function showToastProbe(page: Page) {
  const region = page.getByRole("region", { name: "通知", exact: true });
  await expect(region).toBeAttached();
  await region.evaluate((element, size) => {
    const probe = document.createElement("div");
    probe.dataset.e2eToastProbe = "";
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = `flex:none;width:${size.width}rem;max-width:100%;height:${size.height}rem`;
    element.append(probe);
  }, { width: TOAST_WIDTH_MAX_REM, height: TOAST_ZONE_HEIGHT_REM });
  // md 以上は `<Toaster/>` が通知の領域を測ってページの末尾に空ける高さを待つ（md 未満は通知が上端なので空けない）。
  // `<Toaster/>` が通知の領域を測り終えるのを待つ（ResizeObserver は描画の前に届く。覆う操作が無ければ何も空けない。#6108）。
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return async () => {
    await region.evaluate((element) => element.querySelector(":scope > [data-e2e-toast-probe]")?.remove());
    await expect.poll(() => toastReserveVar(page), { message: "通知を消した後に残るページの末尾の高さ" }).toBe("");
  };
}

/**
 * 主操作が通知の範囲と重ならない。
 * 1. 通知が無いとき、ページの末尾に通知の分の余白が空いていない（`expectNoToastReserveWithoutToast`。#5388）。
 * 2. 通知（最も広く高い 1 件と同じ大きさ。`showToastProbe`）を出し、2 つの状態で確かめる。範囲は出した通知の実際の位置。
 *    - 開いたまま（スクロールの前）: PageHeader のページの操作・FormActionBar・ObjectActionBar・チャットの入力欄と送信。
 *    - すべてのスクロールの領域を末尾までスクロールした後: ページの末尾の操作（本文の最後のボタン。それ以上スクロール
 *      できないので画面の下端に来る）・チャットの入力欄と送信と、画面の下半分にある上の 3 種の操作と表の行メニュー
 *      （`RowActionMenu` の起動のボタン `[data-row-action-menu]`。#5354）。画面の上半分へスクロールで動いた操作は、
 *      スクロールを戻せば通知から離れるので対象にしない（375px の通知は上端）。
 *    desktop は通知の表示中、スクロールしきったときに通知の範囲に入る操作があるときだけページの末尾に高さ
 *    （`--toast-reserve-bottom`）が空くので、スクロールしきると通知の範囲の下に操作が来ない（`PageBody`。#6108）。
 *    通知を出してもページは自動でスクロールしない。
 * 3. 通知を消すと、余白が 1.5rem に戻る。
 */
export async function expectMainActionsClearOfToast(page: Page) {
  await expectNoToastReserveWithoutToast(page);
  const hideProbe = await showToastProbe(page);
  const { rect: zone } = await readToastGeometry(page);
  const collect = (scrolledToEnd: boolean) =>
    page.evaluate((atEnd) => {
      const visible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return null;
        if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) return null;
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || style.display === "none") return null;
        return rect;
      };
      const describe = (element: Element) =>
        (element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.textContent || element.tagName)
          .trim()
          .slice(0, 40);
      const all = (selector: string) => Array.from(document.querySelectorAll(selector));
      const actions = all("[data-page-header-actions] :is(button, a[href]), [data-form-action-id], [data-entity-action-id]");
      const composer = all('[data-testid$="composer-region"] [data-field-action-row] :is(textarea, button)');
      const targets = new Set<Element>(composer);
      const inLowerHalf = (element: Element) => {
        const rect = visible(element);
        return rect !== null && rect.top + rect.height / 2 >= window.innerHeight / 2;
      };
      for (const element of actions) {
        if (visible(element) && (!atEnd || inLowerHalf(element))) targets.add(element);
      }
      if (atEnd) {
        // 表の行メニュー（#5354）: 画面の下半分にある、見えている起動のボタンのすべて。
        for (const element of all("main [data-row-action-menu]")) {
          if (inLowerHalf(element)) targets.add(element);
        }
        // ページの末尾の操作: 本文（main）の中で DOM の最後の、見えているボタン（画面の下半分にあるとき。
        // 末尾にボタンの無いページでは、上の方の操作が最後のボタンになる）。
        const last = all("main button").filter((element) => visible(element)).at(-1);
        if (last && inLowerHalf(last)) targets.add(last);
      }
      return Array.from(targets).flatMap((element) => {
        const rect = visible(element);
        return rect ? [{ name: describe(element), box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }] : [];
      });
    }, scrolledToEnd);
  const covered = (items: { name: string; box: Box }[]) => items.filter((item) => overlaps(item.box, zone)).map((item) => item.name);

  const before = covered(await collect(false));
  await page.evaluate(() => {
    for (const element of [document.scrollingElement, ...Array.from(document.querySelectorAll("*"))]) {
      if (!element) continue;
      if (element === document.scrollingElement || /(auto|scroll)/.test(getComputedStyle(element).overflowY)) {
        element.scrollTop = element.scrollHeight;
      }
    }
  });
  const after = covered(await collect(true));
  expect({ before, after }, "通知の範囲と重なる主操作").toEqual({ before: [], after: [] });
  await hideProbe();
  await expectNoToastReserveWithoutToast(page);
}
