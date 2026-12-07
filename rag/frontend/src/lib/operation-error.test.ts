import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api";
import { operationErrorReason } from "@/lib/operation-error";

const OPERATION = "合成の対象を保存できませんでした。";

describe("operationErrorReason", () => {
  it("API が返した文を理由にする（複数は並べる）", () => {
    expect(operationErrorReason(new ApiError(409, ["同じ名前があります。", "名前を変えてください。"]), OPERATION)).toBe(
      "同じ名前があります。 名前を変えてください。",
    );
  });

  it("理由の無い応答・組み込みの例外・要約と同じ文は理由にしない", () => {
    expect(operationErrorReason(new ApiError(500, []), OPERATION)).toBeUndefined();
    expect(operationErrorReason(new TypeError("Failed to parse"), OPERATION)).toBeUndefined();
    expect(operationErrorReason(new ApiError(500, [OPERATION]), OPERATION)).toBeUndefined();
    expect(operationErrorReason(null, OPERATION)).toBeUndefined();
  });

  it("製品が日本語の文で投げた Error は理由にする", () => {
    expect(operationErrorReason(new Error("対象が多すぎます。"), OPERATION)).toBe("対象が多すぎます。");
  });
});
