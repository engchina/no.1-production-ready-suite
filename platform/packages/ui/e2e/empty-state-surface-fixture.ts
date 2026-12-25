/**
 * テストの終わりに、見えている空の表示（`EmptyState`）が白い面の上にあり、箱が二重でないこと（#6251）と、
 * 左右の中央にあること（#7185）を確かめる。
 *
 * `EmptyState` は白い面の外では自分で白い箱になり、中では枠も面も持たない（`src/styles/structure/empty-state.css`）。
 * 中か外かは面を塗る utility（`bg-surface` など）で決まるので、utility 以外で面を塗った入れ物・灰色の区画の中だけ
 * 形が崩れる。画面ごとに test を書かず、すべてのテストの終わりの画面で `findEmptyStatesOffSurface` と
 * `findOffCenterEmptyStates` を見る。
 *
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 直し方: 入れ物の面を `bg-surface`（灰色の区画は `bg-canvas` / `bg-surface-sunken`）の utility で塗る。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { findEmptyStatesOffSurface, findOffCenterEmptyStates, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type EmptyStateSurfaceFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { emptyStateSurfaceCheck: EmptyStateSurfaceFixture }): unknown;
}

export function withEmptyStateSurfaceCheck<T>(base: T): T {
  const emptyStateSurfaceCheck: EmptyStateSurfaceFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findEmptyStatesOffSurface>>;
      let offCenter: Awaited<ReturnType<typeof findOffCenterEmptyStates>>;
      try {
        found = await findEmptyStatesOffSurface(page);
        offCenter = await findOffCenterEmptyStates(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      if (offCenter.length > 0) {
        throw new Error(
          "空の表示（EmptyState）が左右の中央にありません（#7185）。入れ物の justify-items-start などをやめ、寄せたい部品だけに " +
            "justify-self-start / justify-self-end を付けてください。横にスクロールする表の中なら、表の最小の幅（min-w-*）を " +
            "狭い画面では外してください（md:min-w-*）: " +
            JSON.stringify(offCenter)
        );
      }
      if (found.length === 0) return;
      throw new Error(
        "空の表示（EmptyState）が白い面の上に無いか、箱が二重です（#6251）。入れ物の面を bg-surface（灰色の区画は " +
          "bg-canvas / bg-surface-sunken）の utility で塗ってください: " +
          JSON.stringify(found)
      );
    },
    { auto: true },
  ];
  return (base as unknown as Extendable).extend({ emptyStateSurfaceCheck }) as T;
}
