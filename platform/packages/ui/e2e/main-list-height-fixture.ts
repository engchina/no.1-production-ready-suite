/**
 * テストの終わりに、広い画面の主な一覧の表が画面の下端まで伸びる指定（`growToViewport`）を持つことを確かめる（#7055）。
 *
 * 主な一覧の表に `visibleRows` だけを渡すと、画面の下に余白を残したまま 10 行で止まる。lint は「高さの指定があるか」しか
 * 見られず、主な一覧かどうかは画面の配置で決まるので、すべてのテストの終わりの画面で `findShortMainLists`
 * （`layout-checks.ts`。見ない表の条件もそこに書く）を見る。
 *
 * - `SideSheet` の最後の表も見る（footer があればその直上まで伸びる。#7430・#7462）。
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 逆に、伸びる表の下にページ送り以外の内容が続き、画面の外へ押し出されるのも見る（`findListsPushingContent`。#7541）。
 * - 直し方: 表に `growToViewport` を渡す（`DataTable`・`PagedDataTable`・`RunHistoryTable`）。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { findListsPushingContent, findShortMainLists, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type MainListHeightFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { mainListHeightCheck: MainListHeightFixture }): unknown;
}

export function withMainListHeightCheck<T>(base: T): T {
  const mainListHeightCheck: MainListHeightFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findShortMainLists>>;
      let pushing: Awaited<ReturnType<typeof findListsPushingContent>>;
      try {
        found = await findShortMainLists(page);
        pushing = await findListsPushingContent(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (pushing.length > 0) {
        throw new Error(
          "画面の下端まで伸びる表が、下に続く内容を画面の外へ押し出します（#7541）。内容が続く間は growToViewport を渡さないか、続く 1 行の操作に data-list-trailing-row を付けてください: " +
            JSON.stringify(pushing)
        );
      }
      if (found.length === 0) return;
      throw new Error(
        "広い画面の主な一覧の表が、下に余白があるのに 10 行で止まります（#7055）。表に growToViewport を渡してください" +
          "（docs/agents/ui.md「一覧」。後ろに保存などの操作がある表・詳細の中の小さな表は対象外）: " +
          JSON.stringify(found)
      );
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ mainListHeightCheck }) as T;
}
