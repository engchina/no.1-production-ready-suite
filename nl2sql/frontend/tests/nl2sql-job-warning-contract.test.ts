import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

import { readWithShared } from "./shared-sources";

const typesSource = readWithShared("features/nl2sql/types.ts");
const pollingSource = readFileSync(
  new URL("../../../platform/packages/system-settings/src/sql-screens/useNl2SqlJobPolling.ts", import.meta.url),
  "utf8"
);
const statusStripSource = readFileSync(
  new URL("../../../platform/packages/system-settings/src/sql-screens/components/OperationStatusStrip.tsx", import.meta.url),
  "utf8"
);
const i18nSource = readWithShared("lib/i18n.ts");

test("NL2SQL job data carries persistence warnings without converting them to errors", () => {
  assert.match(typesSource, /warning_message\?: string \| null;/);
  assert.match(pollingSource, /warning_message: null/);
  assert.match(statusStripSource, /const warningMessage = job\.warning_message\?\.trim\(\);/);
});

test("operation status strip renders done warnings as warning items beside red job errors in one notice (#5192)", () => {
  assert.match(
    statusStripSource,
    /const errorMessage = job\.status === "error" \? job\.error_message\?\.trim\(\) : "";/,
  );
  assert.equal(statusStripSource.includes("{job.error_message && ("), false);
  // 警告・中止・失敗は 1 つの枠（CombinedBanner）の項目。警告は warning、失敗は danger（messaging.md §3.4.3）。
  assert.match(statusStripSource, /<CombinedBanner/);
  assert.match(statusStripSource, /id: "warning", severity: "warning"/);
  assert.match(statusStripSource, /id: "failure",\s*severity: "danger"/);
  assert.match(statusStripSource, /<ChatProgress[\s\S]*active=\{active\}/);
  assert.doesNotMatch(statusStripSource, /role=\{job\.status === "error" \? "alert"/);
  assert.match(i18nSource, /nl2sql\.progress\.persistenceWarning/);
});
