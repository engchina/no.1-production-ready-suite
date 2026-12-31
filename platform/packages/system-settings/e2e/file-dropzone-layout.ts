/**
 * 3 製品共通のファイルのドロップ領域（`FileDropzone`）が、文を切らずに出ることを確かめる（#6296）。
 *
 * - 広い幅（1280px）: 鍵・証明書の枠は 1 行で、高さは入力欄と同じ md（タッチ端末は 44px）。大きい枠は形式が主な文の下。
 * - 入らない幅（375px）: 文を「…」で切らず、形式・操作の表示を主な文の下へ回すか枠の中で折り返す。高さは md 以上で
 *   中身に合わせて伸び、ページは横にあふれない。
 *
 * 開いている画面の、`data-testid` が `dropzone` のドロップ領域を見る（合成のデータで開いた画面を渡す）。
 */
// platform に Playwright の依存を持たせず、製品から受け取る操作の形だけを宣言する。
import {
  findClippedFileDropzoneTexts,
  measureFileDropzones,
  measureHorizontalOverflow,
  type EvaluatePage,
} from "../../ui/e2e/layout-checks";

interface Page extends EvaluatePage {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
}
interface Assertions {
  (value: unknown, message?: string): {
    toBe(value: unknown): unknown;
    toEqual(value: unknown): unknown;
    toBeGreaterThanOrEqual(value: number): unknown;
    toBeLessThanOrEqual(value: number): unknown;
  };
  poll<T>(callback: () => T | Promise<T>, options?: { message?: string }): { toEqual(value: unknown): Promise<void> };
}

export async function expectFileDropzoneKeepsText(
  page: Page,
  expect: Assertions,
  dropzone: string,
  /** 主な文と、形式・操作の表示の期待する文（切れていないことを、文そのものでも確かめる）。 */
  texts: { main: string; action: string },
) {
  const measure = async () => (await measureFileDropzones(page)).find((zone) => zone.dropzone === dropzone);
  const clipped = async () => (await findClippedFileDropzoneTexts(page)).filter((found) => found.dropzone === dropzone);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(async () => {
    const zone = await measure();
    return zone ? { main: zone.main, action: zone.action } : null;
  }, { message: `${dropzone} の文` }).toEqual(texts);
  expect(await clipped()).toEqual([]);
  const wide = await measure();
  // 鍵・証明書の 1 行の枠（最小の高さを持つ）: 形式・操作の表示は主な文の右、高さは入力欄と同じ。
  // 大きい枠（最小の高さなし。D-7500）は、広い幅でも形式の表示が主な文の下。
  const compact = (wide?.minHeight ?? 0) > 0;
  expect(wide?.stacked, "1280px の並び").toBe(!compact);
  if (compact) expect(wide?.height, "1280px の高さは入力欄と同じ").toBe(wide?.minHeight);

  await page.setViewportSize({ width: 375, height: 812 });
  await expect.poll(clipped, { message: `375px の ${dropzone} の切れた文` }).toEqual([]);
  const narrow = await measure();
  expect({ main: narrow?.main, action: narrow?.action }).toEqual(texts);
  expect(narrow?.height ?? 0, "375px の高さは入力欄以上").toBeGreaterThanOrEqual(narrow?.minHeight ?? Number.NaN);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
}
