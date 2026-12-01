/**
 * e2e の `test` / `expect`（#885）。spec は `@playwright/test` ではなくここから import する。
 * nightly で spec ごとの実行範囲を記録する fixture（platform/scripts/e2e-impact/fixture.ts）を足している。
 * 記録は `E2E_IMPACT_DIR` があるときだけで、それ以外は `@playwright/test` と同じ。
 * テストの終わりに、箱を作る `<fieldset>` の中に container query の入れ物が無いことを確かめる
 * （platform/packages/ui/e2e/fieldset-box-fixture.ts。#6083）。
 */
import { test as base } from "@playwright/test";

import { withFieldsetBoxCheck } from "../../../../platform/packages/ui/e2e/fieldset-box-fixture";
import { withImpactCoverage } from "../../../../platform/scripts/e2e-impact/fixture";

export * from "@playwright/test";
export const test = withFieldsetBoxCheck(withImpactCoverage(base));
