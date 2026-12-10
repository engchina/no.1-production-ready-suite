/**
 * テストの終わりに、共有の部品の中で切れてはいけない名前が切れていないことを確かめる（#6318・#6319）。
 *
 * - 集計の指標のタイル（`MetricTile`）のラベルは切らない（入らなければ折り返す）。
 * - 候補の一覧（`ListPicker`）の行の名前は 1 行で省略してよいが、右端の状態・理由のバッジに幅を奪われて、行の幅の
 *   半分より狭く切れてはいけない（狭い一覧ではバッジを補足の行へ回す）。
 * - 一覧の表（`DataTable`）のセルで省略してよいのは、規則で許した所（`IdentifierText` の省略・行の題名・`ClampedText`・
 *   選択欄・`data-clip-allowed`）だけ（#6320）。`title` だけでは許さない。名前は省略せずに折り返す。詳細で全文を読める
 *   長い文（説明・コメント）は `ClampedText` で省略する。
 *
 * 長い名前・狭い幅は画面ごとの test で作らないと通らないので、画面ごとに test を書かず、すべてのテストの終わりの画面で
 * `findClippedNameTexts` を見る（desktop と 375px の両方の project で実行される）。
 *
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 直し方: 指標のタイルは `MetricTile` を使い、ラベルに `truncate` を付けない。`ListPicker` の行の並び
 *   （`ITEM_ROW_LAYOUT_CLASS`）を製品の class で上書きしない。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { findClippedNameTexts, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type NameTextFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { nameTextCheck: NameTextFixture }): unknown;
}

export function withNameTextCheck<T>(base: T): T {
  const nameTextCheck: NameTextFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findClippedNameTexts>>;
      try {
        found = await findClippedNameTexts(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (found.length === 0) return;
      throw new Error(
        "切れてはいけない名前が切れています（#6318・#6319）。集計の指標のタイルは MetricTile を使い、ラベルに truncate を" +
          "付けないでください。候補の一覧（ListPicker）の行の並びを製品の class で上書きしないでください。一覧の表のセルの" +
          "名前は truncate で切らずに折り返し、詳細で全文を読める説明は ClampedText で省略してください（#6320）: " +
          JSON.stringify(found)
      );
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ nameTextCheck }) as T;
}
