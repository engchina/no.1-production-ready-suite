/**
 * テストの終わりに、狭い画面（48rem 未満）の一覧の表が横にあふれず、行の操作・状態が見えていることを確かめる（#6297）。
 *
 * 一覧の表は、主な列と行の操作を必ず見せ、残りの列を主な列の補足に畳む（`DataTable` の列の `narrow`）。畳む列の指定が
 * 足りない・列の幅の指定が広すぎると、表が横にスクロールし、行の操作が画面の外に出る。画面ごとに test を書かず、
 * すべてのテストの終わりの画面で `findNarrowTableViolations`（`layout-checks.ts`）を見る。
 *
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 見るのは列を畳む表（`data-narrow-layout="collapse"`）だけ。列を比べる表（`horizontalScroll`）は見ない。
 * - 直し方: 主な列・状態・行の操作のほかの列に `narrow: "summary"` を付ける。列の `w-*` / `min-w-*` は `md:` を付けて
 *   広い画面だけに効かせる。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { findNarrowTableViolations, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type NarrowTableFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { narrowTableCheck: NarrowTableFixture }): unknown;
}

export function withNarrowTableCheck<T>(base: T): T {
  const narrowTableCheck: NarrowTableFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findNarrowTableViolations>>;
      try {
        found = await findNarrowTableViolations(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (found.length === 0) return;
      throw new Error(
        "狭い画面の一覧の表が横にあふれるか、行の最後の列（行の操作・状態）が見えません（#6297）。主な列・状態・行の操作の" +
          "ほかの列に narrow: \"summary\" を付け、列の幅の指定は md: 以上に限ってください: " +
          JSON.stringify(found)
      );
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ narrowTableCheck }) as T;
}
