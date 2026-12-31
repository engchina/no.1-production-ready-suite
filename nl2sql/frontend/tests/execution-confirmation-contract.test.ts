import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readWithShared } from "./shared-sources";

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

function sliceFrom(text: string, startMarker: string): string {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1);
  return text.slice(start);
}

// 確認語欄の見た目（中立の面・状態の色・フォーカス）は packages/ui の単体テスト
// （platform/packages/ui/tests/execution-confirmation-field.test.tsx）が守る（#379）。
test("ExecutionConfirmationField is the shared packages/ui component, not a product copy", () => {
  const dbAdminShared = readWithShared("features/nl2sql/components/DbAdminShared.tsx", "components/SqlFileInput.tsx");
  assert.doesNotMatch(dbAdminShared, /function ExecutionConfirmationField/u);

  const usages = [
    "../src/features/nl2sql/components/DbAdminShared.tsx",
    "../src/features/nl2sql/components/DbObjectManagementShared.tsx",
    "../src/features/nl2sql/pages/AdminSqlPage.tsx",
    "../src/features/nl2sql/pages/DataManagementPage.tsx",
    "../src/features/nl2sql/pages/ProfileManagementPage.tsx",
    "../src/features/nl2sql/pages/SampleDataPage.tsx",
    "../src/features/nl2sql/pages/TableManagementPage.tsx",
    "../src/features/nl2sql/SyntheticReview.tsx",
    "../src/features/security/SecurityDeepSecPage.tsx",
    // カードの本体は RAG と共通（#7005）。
    "../../../platform/packages/system-settings/src/oracle-credential/OracleCredentialCard.tsx",
  ];
  for (const path of usages) {
    const text = source(path);
    const uiImport = text.match(/import \{[^}]*\} from "@production-ready\/ui";/u)?.[0] ?? "";
    assert.match(uiImport, /\bExecutionConfirmationField\b/u, path);
    assert.match(text, /<ExecutionConfirmationField\b/u, path);
  }
});

test("Drop object dialog does not wrap the confirmation field in a second danger surface", () => {
  const sourceText = readWithShared("features/nl2sql/components/DbObjectManagementShared.tsx", "components/DbObjectPanel.tsx");
  const overlaySource = source("../src/components/ui/dialog-overlay.tsx");
  const component = sliceFrom(
    sourceText,
    "export function DropDbObjectDialog",
  );

  assert.doesNotMatch(sourceText, /fieldset className="grid gap-block rounded-md border border-danger-border bg-danger-subtle\/70 p-frame"/u);
  assert.match(component, /<DialogOverlayPortal className="p-frame sm:items-center">/u);
  assert.match(overlaySource, /createPortal/u);
  assert.match(overlaySource, /document\.body/u);
  assert.match(overlaySource, /fixed inset-0 z-\[var\(--z-dialog\)\]/u);
  assert.match(overlaySource, /bg-\[var\(--scrim\)\]/u);
  assert.match(component, /border border-border bg-surface-overlay shadow-\[var\(--shadow-dialog\)\]/u);
  assert.match(component, /border-b border-border bg-surface-overlay/u);
  assert.match(component, /border border-border bg-surface-sunken px-frame py-action/u);
  assert.match(component, /text-xs font-semibold text-fg/u);
  // 確認語の欄をまとめる fieldset は枠・地・余白を持たない（操作をまとめる入れ物。#6182）。対象の名前の表示は窪みのまま。
  assert.match(component, /fieldset className="grid gap-block"/u);
  // legend は fieldset の grid の項目にならず gap が効かないので、下の余白を legend が持つ。
  assert.match(component, /legend className="pb-block text-sm font-semibold text-fg"/u);
  assert.doesNotMatch(component, /border-l-4 border-l-danger/u);
  assert.doesNotMatch(component, /bg-danger-subtle/u);
});
