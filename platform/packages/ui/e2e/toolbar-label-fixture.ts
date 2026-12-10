/**
 * テストの終わりに、見えている一覧のツールバー（`ListToolbar`）の欄に見えるラベルが無く、検索欄が読み上げの名前と
 * placeholder を持つことを確かめる（#6298）。
 *
 * 一覧の絞り込みの検索欄は「見えるラベルなし・placeholder に絞り込む対象・読み上げの名前あり」で、選択は欄の中に
 * 「ラベル: 値」を出す（UX 契約 page-archetypes.md「一覧のツールバー」）。共有の `SearchField` は見えるラベルを持たないが、
 * 包む部品・手書きの欄・ほかの入力欄はツールバーに見えるラベルを持ち込めるので、画面ごとに test を書かず、
 * すべてのテストの終わりの画面で `findToolbarLabelViolations` を見る。
 *
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 直し方: 検索欄は `SearchField`、選択は `FilterSelect` / `FilterChipGroup`。欄の上に見出しが要るなら、ツールバーの外に
 *   見出しを置く（`ListPicker` は `title`）。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { findToolbarLabelViolations, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type ToolbarLabelFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { toolbarLabelCheck: ToolbarLabelFixture }): unknown;
}

export function withToolbarLabelCheck<T>(base: T): T {
  const toolbarLabelCheck: ToolbarLabelFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findToolbarLabelViolations>>;
      try {
        found = await findToolbarLabelViolations(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (found.length === 0) return;
      throw new Error(
        "一覧のツールバー（ListToolbar）の欄に見えるラベルがあるか、検索欄に読み上げの名前・placeholder がありません（#6298）。" +
          "検索欄は SearchField（label は読み上げの名前、placeholder に絞り込む対象）、選択は FilterSelect / FilterChipGroup を" +
          "使い、欄の上の見出しはツールバーの外に置いてください: " +
          JSON.stringify(found)
      );
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ toolbarLabelCheck }) as T;
}
