import { describe, expect, it } from "vitest";

import { parseStructuredExtraction } from "./extraction";
import {
  headingLevelInferenceNotice,
  parseHeadingLevelInference,
} from "./heading-level-inference";

/** 抽出結果の API の応答（`payload.parser_artifacts`）から表示の 1 行を作る。 */
function noticeFor(record: Record<string, unknown> | undefined) {
  const parsed = parseStructuredExtraction({
    parser_artifacts: {
      parser_backend: "docling",
      ...(record ? { heading_level_inference: record } : {}),
    },
  });
  return headingLevelInferenceNotice(parsed.headingLevelInference);
}

// 文と状態の対応は Issue 6276 の表（決めたこと 2・3）。
describe("見出しの階層の推定の結果の表示", () => {
  it.each([
    [
      { status: "applied", reason: "planned", headings: 12, unresolved_headings: 9 },
      "見出しの階層: AI で推定（見出し 12 件）",
    ],
    [
      { status: "skipped", reason: "outline_levels", headings: 0, unresolved_headings: 0 },
      "見出しの階層: PDF のしおりを使用",
    ],
    [
      { status: "skipped", reason: "numbering_resolves", headings: 20, unresolved_headings: 3 },
      "見出しの階層: 番号から判定",
    ],
    [
      { status: "skipped", reason: "engine_not_supported", headings: 0, unresolved_headings: 0 },
      "見出しの階層: AI の推定の対象外（Docling 以外の解析エンジン）",
    ],
    [
      { status: "skipped", reason: "too_few_headings", headings: 2, unresolved_headings: 2 },
      "見出しの階層: AI の推定の対象外（見出し 2 件）",
    ],
    [
      { status: "skipped", reason: "too_many_headings", headings: 900, unresolved_headings: 800 },
      "見出しの階層: AI の推定の対象外（見出し 900 件）",
    ],
  ])("%o は「%s」（警告ではない）", (record, message) => {
    expect(noticeFor(record)).toEqual({ message, tone: "neutral" });
  });

  it.each(["failed", "invalid_response"])("%s は失敗の文を警告の色で出す", (status) => {
    expect(
      noticeFor({ status, reason: "planned", headings: 12, unresolved_headings: 9 })
    ).toEqual({
      message: "見出しの階層: AI の推定に失敗したため、解析の結果のまま",
      tone: "warning",
    });
  });

  it("機能がオフ・以前の取込（記録なし）では何も出さない", () => {
    expect(noticeFor(undefined)).toBeNull();
    expect(headingLevelInferenceNotice(parseStructuredExtraction({}).headingLevelInference)).toBeNull();
    expect(parseHeadingLevelInference(null)).toBeNull();
    expect(parseHeadingLevelInference({ heading_level_inference: "applied" })).toBeNull();
  });

  it("表に無い状態・理由は推測で文を作らず何も出さない", () => {
    expect(noticeFor({ status: "skipped", reason: "no_layout_records", headings: 0 })).toBeNull();
    expect(noticeFor({ status: "skipped", reason: "planned", headings: 3 })).toBeNull();
    expect(noticeFor({ status: "skipped" })).toBeNull();
    expect(noticeFor({ status: "running", reason: "planned", headings: 3 })).toBeNull();
    expect(noticeFor({ status: "", reason: "outline_levels" })).toBeNull();
  });

  it("見出しの数を出す文で数が無い・整数でない記録は何も出さない", () => {
    expect(noticeFor({ status: "applied", reason: "planned" })).toBeNull();
    expect(noticeFor({ status: "applied", reason: "planned", headings: "12" })).toBeNull();
    expect(noticeFor({ status: "skipped", reason: "too_few_headings", headings: 1.5 })).toBeNull();
    expect(noticeFor({ status: "skipped", reason: "too_many_headings", headings: -1 })).toBeNull();
  });
});
