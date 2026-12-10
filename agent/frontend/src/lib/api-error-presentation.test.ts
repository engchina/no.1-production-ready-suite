import { presentApiError } from "@production-ready/ui";
import { describe, expect, it } from "vitest";

import { ApiError } from "./api";

describe("ApiError の要約（Issue 6223）", () => {
  it("理由の無い応答の代用の文は要約にせず、画面の既定の文にする。状態コードは詳細にだけ出す", () => {
    const error = new ApiError(502, []);
    expect(error.message).toBe("API エラー (502)");
    const presented = presentApiError(error, "承認の判断を送れませんでした");
    expect(presented.summary).toBe("承認の判断を送れませんでした");
    expect(presented.details).toEqual([{ label: "HTTP ステータス", value: "502" }]);
    expect(presentApiError(new ApiError(409, ["同じ名前があります。"]), "既定").summary).toBe("同じ名前があります。");
  });
});
