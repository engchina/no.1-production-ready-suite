import { t } from "./i18n";

/**
 * 見出しの階層の推定の記録（抽出結果の `parser_artifacts.heading_level_inference`。#6276）。
 * 値の正本は backend の `app/rag/heading_levels.py`（`status`・`reason`・`headings`・`unresolved_headings`）。
 */
export interface HeadingLevelInferenceRecord {
  status: string;
  reason: string;
  /** 今回の見出しの数（無い・整数でないときは null）。 */
  headings: number | null;
}

/** 章節ナビゲーションの上に出す 1 行。`warning` は推定に失敗したとき（警告の色とアイコン）。 */
export interface HeadingLevelInferenceNotice {
  message: string;
  tone: "neutral" | "warning";
}

/** `parser_artifacts` から推定の記録を取り出す。記録が無い（機能がオフ・以前の取込）なら null。 */
export function parseHeadingLevelInference(
  parserArtifacts: unknown
): HeadingLevelInferenceRecord | null {
  if (!isRecord(parserArtifacts)) return null;
  const source = parserArtifacts.heading_level_inference;
  if (!isRecord(source)) return null;
  const status = typeof source.status === "string" ? source.status : "";
  if (!status) return null;
  const headings = source.headings;
  return {
    status,
    reason: typeof source.reason === "string" ? source.reason : "",
    headings:
      typeof headings === "number" && Number.isInteger(headings) && headings >= 0 ? headings : null,
  };
}

/**
 * 推定の記録を表示の 1 行にする（文は Issue #6276 の表のとおり）。
 * 表に無い状態・理由（`no_layout_records` など）と、数を出す文で数が無い記録は、推測で文を作らず null。
 */
export function headingLevelInferenceNotice(
  record: HeadingLevelInferenceRecord | null
): HeadingLevelInferenceNotice | null {
  if (!record) return null;
  const withCount = (key: "sections.headingLevels.applied" | "sections.headingLevels.headingCount") =>
    record.headings === null ? null : t(key, { count: record.headings });
  let message: string | null = null;
  let tone: HeadingLevelInferenceNotice["tone"] = "neutral";
  switch (record.status) {
    case "applied":
      message = withCount("sections.headingLevels.applied");
      break;
    case "failed":
    case "invalid_response":
      message = t("sections.headingLevels.failed");
      tone = "warning";
      break;
    case "skipped":
      switch (record.reason) {
        case "outline_levels":
          message = t("sections.headingLevels.outlineLevels");
          break;
        case "numbering_resolves":
          message = t("sections.headingLevels.numberingResolves");
          break;
        case "engine_not_supported":
          message = t("sections.headingLevels.engineNotSupported");
          break;
        case "too_few_headings":
        case "too_many_headings":
          message = withCount("sections.headingLevels.headingCount");
          break;
      }
      break;
  }
  return message ? { message, tone } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
