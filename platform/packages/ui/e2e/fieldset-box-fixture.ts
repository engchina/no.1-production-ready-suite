/**
 * テストの終わりに、container query の入れ物を持つ `<fieldset>` が安全な形であることを確かめる（#6083）。
 *
 * Chromium は、`<fieldset>` の直下にレイアウトの箱が足される・外れると、fieldset の中のレイアウトを作り直す。
 * それがフォントの読み込みによるスタイルの再計算と重なると、中の container query の入れ物（`FormGrid` など）の中身が
 * 作り直されず、欄が画面から消える（#6065。箱を作らない `contents` の fieldset でも起きる。#6339）。起きるかは読み込みの
 * 時機しだいなので、原因の構造（`layout-checks.ts` の `findSizeContainersInFieldsetBox`）が無いことを、すべてのテストの
 * 終わりの画面で確かめる。
 *
 * - 見るのはテストの `page` の、終わったときの画面だけ（途中の画面は、その画面で終わるテストが見る）。
 * - 失敗したテストには重ねない（元の失敗を隠さない）。閉じたページ・遷移の途中は見ない。
 * - 直し方: fieldset の直下を `<legend>` と `<div data-fieldset-body>` 1 つだけにして並びと中身をその `div` に置く。
 *   無効化だけの fieldset を `className="contents"` にするときも同じ（`docs/agents/ui.md`）。
 *
 * 3 製品の `test`（RAG・Agent `e2e/fixtures/test.ts`、NL2SQL `tests/e2e/_helpers/test.ts`）がこの関数で包む。
 * 置き場所は `layout-checks.ts` と同じ package にする（`platform/scripts/` は CommonJS として読まれ、そこから読むと
 * 製品の spec の `layout-checks` の import が壊れる）。`@playwright/test` の型は import しない（platform から製品の
 * node_modules を解決できないため）。
 */
import { findSizeContainersInFieldsetBox, type EvaluatePage } from "./layout-checks";

interface FieldsetBoxPage extends EvaluatePage {
  isClosed(): boolean;
}

interface FieldsetBoxTestInfo {
  status?: string;
  expectedStatus: string;
}

type FieldsetBoxFixture = [
  (
    args: { page: FieldsetBoxPage },
    use: (value: undefined) => Promise<void>,
    testInfo: FieldsetBoxTestInfo
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { fieldsetBoxCheck: FieldsetBoxFixture }): unknown;
}

export function withFieldsetBoxCheck<T>(base: T): T {
  const fieldsetBoxCheck: FieldsetBoxFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findSizeContainersInFieldsetBox>>;
      try {
        found = await findSizeContainersInFieldsetBox(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (found.length === 0) return;
      throw new Error(
        "container query の入れ物を持つ <fieldset> の直下が、<legend> と <div data-fieldset-body> 1 つになっていません" +
          "（#6065・#6083・#6339。Chromium で中身が描かれなくなることがあります）。並びと中身を常に描く" +
          " <div data-fieldset-body> に置いてください（className=\"contents\" の fieldset も同じ）: " +
          JSON.stringify(found)
      );
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ fieldsetBoxCheck }) as T;
}
