import assert from "node:assert/strict";
import test from "node:test";

import { csvUploadOutcome } from "../src/features/nl2sql/csvUploadOutcome.ts";

test("アップロードの結果は、実行の有無ではなく入った行数で分ける（#7690）", () => {
  const outcome = (executed: boolean, success_count: number, error_count: number) =>
    csvUploadOutcome({ executed, success_count, error_count });
  assert.equal(outcome(true, 2, 0), "success");
  assert.equal(outcome(true, 1, 1), "partial");
  assert.equal(outcome(true, 0, 2), "failure");
  // データ行の無いファイルも、何も入っていない。
  assert.equal(outcome(true, 0, 0), "failure");
  assert.equal(outcome(false, 0, 0), "not_executed");
});
