/**
 * lg（1024px）未満のチャットの形（#7676）の操作と確認。3 製品のチャットと DB 管理チャットの e2e が共通で使う。
 * 広い画面では「設定」「会話の操作」が無く、`openChatSettings` は何もしない。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
interface Control {
  first(): Control;
  waitFor(): Promise<void>;
  count(): Promise<number>;
  click(): Promise<void>;
  focus(): Promise<void>;
  scrollIntoViewIfNeeded(): Promise<void>;
}
export interface NarrowChatPage {
  locator(selector: string): Control;
  viewportSize(): { width: number; height: number } | null;
}
interface NarrowPage extends NarrowChatPage {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  evaluate<R, A>(run: (argument: A) => R, argument: A): Promise<R>;
  keyboard: { press(key: string): Promise<void> };
}
type Expect = {
  (actual: unknown): { toEqual(expected: unknown): unknown; toBeGreaterThanOrEqual(expected: number): unknown };
  poll: (read: () => Promise<unknown>) => { toEqual(expected: unknown): Promise<void> };
};

const SETTINGS = '[data-testid="chat-settings-toggle"]';

/** 畳んだ「設定」を開く（質問テンプレート・回答するモデル・個人用の資料）。広い画面では何もしない。 */
export async function openChatSettings(page: NarrowChatPage) {
  if ((page.viewportSize()?.width ?? 0) >= 1024) return;
  await page.locator(SETTINGS).waitFor();
  const closed = page.locator(`details:not([open]) > ${SETTINGS}`);
  if (await closed.count()) await closed.click();
}

/** 会話の操作を「…」にまとめているか（狭い画面。`prefix` は `ChatLayout` の testid の接頭辞）。描かれるのを待ってから判定する。 */
export async function hasChatMenu(page: NarrowChatPage, prefix = "chat") {
  const menu = `[data-testid="${prefix}-menu-trigger"]`;
  await page.locator(`${menu}, [data-testid="chat-download-conversation"]`).first().waitFor();
  return (await page.locator(menu).count()) > 0;
}

/**
 * 会話を読む高さが画面の 4 割以上で、下に空きが無く、横にはみ出さない。低い横向きの画面ではページのスクロールで入力欄に届く。
 * 上端の行・「設定」・入力欄は押せる大きさを持つ。`prefix` は `ChatLayout` の testid の接頭辞。
 */
export async function expectNarrowChatLayout(page: NarrowPage, expect: Expect, prefix = "chat") {
  const measure = () =>
    page.evaluate((id) => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const [panel, log, toolbar] = ["panel", "conversation"].map((name) => box(`[data-testid="${id}-${name}"]`)).concat(box("[data-chat-toolbar]"));
      const main = document.querySelector("main")!;
      const controls = Array.from(
        document.querySelectorAll<HTMLElement>(`[data-chat-toolbar] button, [data-testid="chat-settings-toggle"], [data-testid="${id}-composer-region"] textarea`),
      ).filter((element) => element.checkVisibility());
      return {
        // 40dvh の小数を画素に丸めて比べる。
        reading: Math.round(log.height) / innerHeight,
        // 通常のページの下の余白（1.5rem）より多く空けない。
        gapBelow: Math.round(innerHeight - panel.bottom) <= 24,
        pageScrolls: main.scrollHeight > main.clientHeight + 1,
        overflowX: document.documentElement.scrollWidth > innerWidth,
        // 見出しは 1 段（押せる大きさ 1 つ分と上下の余白）。
        oneRow: toolbar.height < 72,
        minimumTarget: Math.min(...controls.map((element) => Math.round(element.getBoundingClientRect().height))),
      };
    }, prefix);
  const settled = async () => {
    const { reading, minimumTarget, ...rest } = await measure();
    return { ...rest, readable: reading >= 0.4, touchable: minimumTarget >= 44 };
  };
  const ok = { gapBelow: true, pageScrolls: false, overflowX: false, oneRow: true, readable: true, touchable: true };

  for (const [width, height] of [[375, 667], [375, 812], [768, 1024]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(settled).toEqual(ok);
  }

  // 低い横向きの画面は、ページ全体でスクロールして入力欄に届く。
  await page.setViewportSize({ width: 667, height: 375 });
  await expect.poll(settled).toEqual({ ...ok, pageScrolls: true });
  const composer = page.locator(`[data-testid="${prefix}-composer-region"] textarea`);
  await composer.scrollIntoViewIfNeeded();
  const reached = await page.evaluate((id) => {
    const box = document.querySelector(`[data-testid="${id}-composer-region"] textarea`)!.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight;
  }, prefix);
  expect(reached).toEqual(true);

  // 「設定」を開いても、読む高さは 4 割を下回らない（足りない分はページでスクロールする）。
  await page.setViewportSize({ width: 375, height: 667 });
  await openChatSettings(page);
  await expect.poll(async () => (await settled()).readable).toEqual(true);
  await page.locator(SETTINGS).click();
}

/** 「会話の操作」はキーボードで開き、Esc で閉じると元のボタンに戻る。できる操作がある会話で使う。 */
export async function expectChatMenuKeyboard(page: NarrowPage, expect: Expect, prefix = "chat") {
  const trigger = page.locator(`[data-testid="${prefix}-menu-trigger"]`);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.locator('[role="menu"]').waitFor();
  await page.keyboard.press("Escape");
  const focused = () =>
    page.evaluate(() => {
      const element = document.activeElement;
      return { name: element?.getAttribute("aria-label"), expanded: element?.getAttribute("aria-expanded") };
    }, undefined);
  await expect.poll(focused).toEqual({ name: "会話の操作", expanded: "false" });
}
