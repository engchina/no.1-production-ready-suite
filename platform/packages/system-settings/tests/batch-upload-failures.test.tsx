import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BatchUploadFailureList, groupUploadFailures } from "../src/rag-screens/upload/BatchUploadFailureList";

const failed = (file_name: string, message: string, status_code = 0) => ({ file_name, message, status_code, source_profile: null });

describe("アップロードの失敗の一覧（#7971）", () => {
  it("理由ごとに、出た順のまままとめる", () => {
    const groups = groupUploadFailures([failed("a", "理由 1"), failed("b", "理由 2", 415), failed("c", "理由 1")]);
    expect(groups.map((group) => group.map((item) => item.file_name))).toEqual([["a", "c"], ["b"]]);
  });

  it("同じ理由は 1 回だけ、件数つきで出す", () => {
    const items = Array.from({ length: 60 }, (_, index) => failed(`file-${index}.txt`, "接続できませんでした。"));
    const html = renderToStaticMarkup(<BatchUploadFailureList failedItems={items} allFailed />);
    expect(html.split("接続できませんでした。")).toHaveLength(2);
    expect(html).toContain("対象のファイル（60 件）");
    expect(html).toContain("file-59.txt");
    // 応答が無い通信断では「HTTP 0」を出さない。
    expect(html).not.toContain("HTTP 0");
  });
});
