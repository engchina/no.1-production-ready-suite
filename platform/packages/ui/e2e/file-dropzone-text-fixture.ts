/**
 * テストの終わりに、見えているファイルのドロップ領域（共有の `FileDropzone`）の文が切れていないことを確かめる（#6296）。
 *
 * ドロップ領域の文（主な文と、形式・操作の表示）は切らない。1 行に入らない幅（375px・狭い列・長いファイル名）では、
 * 形式・操作の表示を主な文の下へ回し、それでも入らない文は枠の中で折り返す。画面ごとに test を書かず、すべての
 * テストの終わりの画面で `findClippedFileDropzoneTexts` を見る（desktop と 375px の両方の project で実行される）。
 *
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 直し方: 文の要素に `truncate`・固定の最大幅を付けない。ドロップ領域の高さを固定しない（最小の高さだけ）。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { findClippedFileDropzoneTexts, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type FileDropzoneTextFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { fileDropzoneTextCheck: FileDropzoneTextFixture }): unknown;
}

export function withFileDropzoneTextCheck<T>(base: T): T {
  const fileDropzoneTextCheck: FileDropzoneTextFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findClippedFileDropzoneTexts>>;
      try {
        found = await findClippedFileDropzoneTexts(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (found.length === 0) return;
      throw new Error(
        "ファイルのドロップ領域（FileDropzone）の文が切れているか、枠の外へ出ています（#6296）。文の要素に truncate・" +
          "固定の最大幅を付けず、ドロップ領域の高さを固定しないでください: " +
          JSON.stringify(found)
      );
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ fileDropzoneTextCheck }) as T;
}
