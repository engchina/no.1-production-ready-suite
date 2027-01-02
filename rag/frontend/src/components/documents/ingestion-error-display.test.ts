import { describe, expect, it } from "vitest";

import { splitErrorCode } from "./ingestion-error-display";

describe("splitErrorCode", () => {
  it("末尾のエラーコードを本文から分け、無ければ本文のまま返す", () => {
    expect(
      splitErrorCode("処理レシピで Unstructured に変えてください。 エラーコード: docling_adapter_source_unsupported")
    ).toEqual({
      message: "処理レシピで Unstructured に変えてください。",
      code: "docling_adapter_source_unsupported",
    });
    // 理由と行の番号を続けた code も、全体を本文から分ける（#7661）。
    expect(
      splitErrorCode("形式に合いません。 エラーコード: structured_records_invalid:unknown_schema@line1")
    ).toEqual({
      message: "形式に合いません。",
      code: "structured_records_invalid:unknown_schema@line1",
    });
    expect(splitErrorCode("取込に失敗しました。")).toEqual({
      message: "取込に失敗しました。",
      code: null,
    });
  });
});
