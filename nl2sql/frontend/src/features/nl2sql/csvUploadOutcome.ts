import type { DbAdminCsvUploadData } from "./types";

export type CsvUploadOutcome = "success" | "partial" | "failure" | "not_executed";

/**
 * 既存テーブルへのアップロードの結果。印・案内・通知はすべてここから出す（#7690）。`executed` は「実行した」だけで、
 * 行が入ったかは件数で決まる（backend の監査の `outcome` と同じ区別）。
 */
export function csvUploadOutcome(
  result: Pick<DbAdminCsvUploadData, "executed" | "success_count" | "error_count">
): CsvUploadOutcome {
  if (!result.executed) return "not_executed";
  if (result.success_count === 0) return "failure";
  return result.error_count > 0 ? "partial" : "success";
}
