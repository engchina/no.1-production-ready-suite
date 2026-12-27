/**
 * チャットの入力欄が、入力の量に合わせて伸び縮みする操作（3 製品の e2e が共通で使う。#7299）。値はすべて合成。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Field {
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  hover(): Promise<void>;
  boundingBox(): Promise<Box | null>;
  evaluate<R>(run: (element: HTMLElement) => R): Promise<R>;
}
interface ComposerPage {
  locator(selector: string): Field;
  getByTestId(id: string): Field;
  mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>;
    down(): Promise<void>;
    up(): Promise<void>;
    wheel(x: number, y: number): Promise<void>;
  };
}
type Poll = {
  poll: (read: () => Promise<number>) => {
    toBe(expected: number): Promise<void>;
    toBeGreaterThan(expected: number): Promise<void>;
    toBeLessThanOrEqual(expected: number): Promise<void>;
  };
};

export const composerLines = (count: number) =>
  Array.from({ length: count }, (_, index) => `合成の条件 ${index + 1} を書きます。`).join("\n");

const height = (field: Field) => field.evaluate((element) => Math.round(element.getBoundingClientRect().height));
/** 欄に入りきらず、見えない高さ（枠線の 2px は入る扱い）。 */
const hiddenHeight = (field: Field) =>
  field.evaluate((element) => Math.max(0, element.scrollHeight - element.clientHeight - 2));
const distanceFromBottom = (log: Field) =>
  log.evaluate((element) => Math.round(element.scrollHeight - element.scrollTop - element.clientHeight));

/**
 * 書くと伸び、上限でスクロールし、消すと戻る。末尾を見ている会話は、伸びても末尾が見える。`log` は中身があふれる会話の
 * 欄。`mouse` はマウスのある画面で、つまみで変えた高さが続きを書いても保たれ、欄を空にすると自動に戻ることも確かめる。
 */
export async function expectComposerAutoGrow(
  page: ComposerPage,
  expect: Poll,
  { composer: selector, log: logId, mouse }: { composer: string; log: string; mouse: boolean },
) {
  const composer = page.locator(selector);
  const log = page.getByTestId(logId);
  await composer.fill("");
  await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(48);
  const minimum = await height(composer);

  await composer.fill(composerLines(5));
  await expect.poll(() => height(composer)).toBeGreaterThan(minimum + 20);
  await expect.poll(() => hiddenHeight(composer)).toBe(0);
  await expect.poll(() => distanceFromBottom(log)).toBeLessThanOrEqual(1);

  await composer.fill(composerLines(30));
  await expect.poll(() => hiddenHeight(composer)).toBeGreaterThan(100);
  const maximum = await height(composer);
  await composer.fill(composerLines(40));
  await expect.poll(() => height(composer)).toBe(maximum);
  await expect.poll(() => distanceFromBottom(log)).toBeLessThanOrEqual(1);
  // 会話の欄は、上限まで伸びても読める高さ（5 行より多く）を残す。
  await expect.poll(() => log.evaluate((element) => element.clientHeight)).toBeGreaterThan(120);

  await composer.fill("");
  await expect.poll(() => height(composer)).toBe(minimum);
  if (!mouse) return;

  // 会話の欄を操作して末尾へ戻った後も、伸びたときに末尾が見える。上を読んでいる間は動かさない。
  await log.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => distanceFromBottom(log)).toBeGreaterThan(300);
  // ホイールの動きが止まるのを待ってから、読んでいる位置を測る。
  let reading = -1;
  await expect
    .poll(async () => {
      const previous = reading;
      reading = await log.evaluate((element) => element.scrollTop);
      return reading - previous;
    })
    .toBe(0);
  await composer.fill(composerLines(8));
  await expect.poll(() => height(composer)).toBeGreaterThan(minimum + 60);
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(reading);
  await composer.fill("");
  await log.hover();
  await page.mouse.wheel(0, 10_000);
  await expect.poll(() => distanceFromBottom(log)).toBeLessThanOrEqual(1);
  await composer.fill(composerLines(8));
  await expect.poll(() => height(composer)).toBeGreaterThan(minimum + 60);
  await expect.poll(() => distanceFromBottom(log)).toBeLessThanOrEqual(1);

  // つまみで変えた高さは、続きを書いても自動の高さに変わらず、空にすると自動の高さに戻る。
  await composer.fill(composerLines(2));
  await expect.poll(() => height(composer)).toBe(minimum);
  const box = (await composer.boundingBox())!;
  const corner = { x: box.x + box.width - 5, y: box.y + box.height - 5 };
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  // 欄は画面の下端に固定されていて、伸びると上端が上がる。
  await page.mouse.move(corner.x, corner.y + 60, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => height(composer)).toBeGreaterThan(minimum + 10);
  const manual = await height(composer);
  await composer.press("End");
  await composer.fill(composerLines(3));
  await composer.fill(composerLines(40));
  await expect.poll(() => height(composer)).toBe(manual);
  await expect.poll(() => hiddenHeight(composer)).toBeGreaterThan(0);
  await composer.fill("");
  await expect.poll(() => height(composer)).toBe(minimum);
}
