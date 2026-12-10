import assert from "node:assert/strict";
import test from "node:test";

// ファイルの判定（accept の規則・複数選択・重複の除去）は共有の部品の側にあり、その単体テストも共有の package に
// ある（platform/packages/system-settings/tests/file-dropzone.test.tsx。#6296）。ここでは NL2SQL の表形式の形式の
// 定数が、その判定で受け付けられることだけを確かめる。
import { fileMatchesAccept, type FileDropzoneFile } from "@production-ready/system-settings";

import {
  CORE_TABULAR_FILE_FORMATS,
  tabularFileFormatConfig,
  XLSX_TEMPLATE_FILE_FORMATS,
} from "../src/lib/tabular-file-formats.ts";

function file(
  name: string,
  type: string,
  size = 10,
  lastModified = 1
): FileDropzoneFile {
  return { name, type, size, lastModified };
}

test("tabular formats always expose CSV, XLSX, and XLS in the shared order", () => {
  assert.deepEqual(CORE_TABULAR_FILE_FORMATS, {
    accept: ".csv,.xlsx,.xls",
    formatLabel: ".CSV / .XLSX / .XLS",
  });
  assert.deepEqual(tabularFileFormatConfig([".XLSM", "txt", ".xls"]), {
    accept: ".csv,.xlsx,.xls,.xlsm,.txt",
    formatLabel: ".CSV / .XLSX / .XLS / .XLSM / .TXT",
  });
  assert.equal(
    fileMatchesAccept(file("legacy-data.XLS", "application/vnd.ms-excel"), CORE_TABULAR_FILE_FORMATS.accept),
    true
  );
});

test("template workbook format only exposes XLSX", () => {
  assert.deepEqual(XLSX_TEMPLATE_FILE_FORMATS, {
    accept: ".xlsx",
    formatLabel: ".XLSX",
  });
  assert.equal(
    fileMatchesAccept(file("template.xlsx", "application/octet-stream"), XLSX_TEMPLATE_FILE_FORMATS.accept),
    true
  );
  assert.equal(
    fileMatchesAccept(file("template.csv", "text/csv"), XLSX_TEMPLATE_FILE_FORMATS.accept),
    false
  );
});
