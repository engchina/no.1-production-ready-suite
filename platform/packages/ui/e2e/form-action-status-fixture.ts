/**
 * テストの終わりに、フォームの操作の行（`FormActionBar`）の状態・失敗の文が、読める幅で出ていることを確かめる（#7663）。
 *
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 直し方: 文は `FormActionBar` の `status` に渡す。幅・折り返しの class を画面で足さない。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { findNarrowFormActionStatuses, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type FormActionStatusFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { formActionStatusCheck: FormActionStatusFixture }): unknown;
}

export function withFormActionStatusCheck<T>(base: T): T {
  const formActionStatusCheck: FormActionStatusFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findNarrowFormActionStatuses>>;
      try {
        found = await findNarrowFormActionStatuses(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (found.length === 0) return;
      throw new Error("フォームの操作の行の文が狭い所に折り返しています（#7663）: " + JSON.stringify(found));
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ formActionStatusCheck }) as T;
}
