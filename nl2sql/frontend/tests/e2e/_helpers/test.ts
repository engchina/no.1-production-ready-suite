/**
 * e2e の `test` / `expect`（#885）。spec は `@playwright/test` ではなくここから import する。
 * nightly で spec ごとの実行範囲を記録する fixture（platform/scripts/e2e-impact/fixture.ts）を足している。
 * 記録は `E2E_IMPACT_DIR` があるときだけで、それ以外は `@playwright/test` と同じ。
 * 名前の末尾で画面幅を決めるテスト（`(desktop)` / `(mobile)` / `(375px)` など）は、合わない project で
 * skip する（platform/scripts/e2e-impact/viewport-project.ts。#1488）。
 * 処理の経過の API（`.../trace`。#3226 の案 A）は、mock の span の表（`job-progress.ts`）から答える route を
 * context ごとに入れる（spec の mock が記録の応答を作るときに span の表へ書く）。
 * テストの終わりに、container query の入れ物を持つ `<fieldset>`（`contents` を含む）の直下が `<legend>` と
 * `<div data-fieldset-body>` 1 つであることを確かめる（platform/packages/ui/e2e/fieldset-box-fixture.ts。#6083・#6339）。
 * 同じくテストの終わりに、空の表示（`EmptyState`）が白い面の上にあり、箱が二重でなく、左右の中央にあることを
 * 確かめる（platform/packages/ui/e2e/empty-state-surface-fixture.ts。#6251・#7185）。
 * 同じくテストの終わりに、ファイルのドロップ領域（`FileDropzone`）の文が切れていないことを確かめる
 * （platform/packages/ui/e2e/file-dropzone-text-fixture.ts。#6296）。
 * 同じくテストの終わりに、一覧のツールバーの欄に見えるラベルが無く、検索欄が読み上げの名前と placeholder を持つことを
 * 確かめる（platform/packages/ui/e2e/toolbar-label-fixture.ts。#6298）。
 * 同じくテストの終わりに、狭い画面の一覧の表が横にあふれず、行の操作・状態が見えることを確かめる
 * （platform/packages/ui/e2e/narrow-table-fixture.ts。#6297）。
 * 同じくテストの終わりに、集計の指標のラベルと候補の一覧の行の名前が切れていないことを確かめる
 * （platform/packages/ui/e2e/name-text-fixture.ts。#6318・#6319）。
 * 同じくテストの終わりに、広い画面の主な一覧の表が画面の下端まで伸びることを確かめる
 * （platform/packages/ui/e2e/main-list-height-fixture.ts。#7055）。
 * 同じくテストの終わりに、フォームの操作の行の状態・失敗の文が読める幅で出ていることを確かめる
 * （platform/packages/ui/e2e/form-action-status-fixture.ts。#7663）。
 */
import { test as base } from "@playwright/test";

import { withEmptyStateSurfaceCheck } from "../../../../../platform/packages/ui/e2e/empty-state-surface-fixture";
import { withFieldsetBoxCheck } from "../../../../../platform/packages/ui/e2e/fieldset-box-fixture";
import { withFormActionStatusCheck } from "../../../../../platform/packages/ui/e2e/form-action-status-fixture";
import { withMainListHeightCheck } from "../../../../../platform/packages/ui/e2e/main-list-height-fixture";
import { withNarrowTableCheck } from "../../../../../platform/packages/ui/e2e/narrow-table-fixture";
import { withSentenceWrapCheck } from "../../../../../platform/packages/ui/e2e/sentence-wrap-fixture";
import { withFileDropzoneTextCheck } from "../../../../../platform/packages/ui/e2e/file-dropzone-text-fixture";
import { withNameTextCheck } from "../../../../../platform/packages/ui/e2e/name-text-fixture";
import { withToolbarLabelCheck } from "../../../../../platform/packages/ui/e2e/toolbar-label-fixture";
import { withImpactCoverage } from "../../../../../platform/scripts/e2e-impact/fixture";
import { withViewportProject } from "../../../../../platform/scripts/e2e-impact/viewport-project";
import { isTraceRequest, resetMockTraces, routeMockTraces } from "./job-progress";

export * from "@playwright/test";
export const test = withNameTextCheck(
  withMainListHeightCheck(
    withNarrowTableCheck(
      withToolbarLabelCheck(
        withFileDropzoneTextCheck(withSentenceWrapCheck(withEmptyStateSurfaceCheck(withFieldsetBoxCheck(withFormActionStatusCheck(withViewportProject(withImpactCoverage(base)))))))
      )
    )
  )
).extend<{ mockTraces: void }>({
  mockTraces: [
    async ({ context, page }, use) => {
      resetMockTraces();
      await routeMockTraces(context);
      // 画面の表示の記録（監査ログ。#7231）。どの画面でも送るので、mock の無い spec に 404 のエラーを出さない。
      await context.route("**/api/audit-logs/page-views", (route) =>
        route.fulfill({ json: { data: { recorded: true } } }),
      );
      // spec の広い pattern の mock（`history**`・`**/api/**` など）が処理の経過の API に答えないよう、page の route は
      // 処理の経過の要求を context の mock の span の表へ回す（page の route は context の route より先に当たる）。
      const route = page.route.bind(page);
      page.route = ((url, handler, options) =>
        route(
          url,
          (request, ...rest) => (isTraceRequest(request) ? request.fallback() : handler(request, ...rest)),
          options,
        )) as typeof page.route;
      await use();
    },
    { auto: true },
  ],
});
