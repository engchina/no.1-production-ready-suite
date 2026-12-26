import { AUDIT_LOG_MESSAGES as m } from "./messages";
import type { AuditLogItem } from "./types";

export const auditCount = (value: number) => value.toLocaleString("ja-JP");

/** 所要時間（1 秒未満はミリ秒）。記録が無ければ null。 */
export function auditDuration({ detail }: AuditLogItem): string | null {
  const ms = detail.duration_ms;
  if (ms === undefined) return null;
  return ms < 1000
    ? m.milliseconds.replace("{value}", auditCount(ms))
    : m.seconds.replace("{value}", (ms / 1000).toLocaleString("ja-JP", { maximumFractionDigits: 1 }));
}

/** 管理 SQL の行の補足（文の種類と影響行数）。 */
export function auditSqlSummary({ detail }: AuditLogItem): string {
  const types = [...new Set(detail.statement_types ?? [])].join("、");
  const rows = detail.affected_rows === undefined ? "" : m.detailRows.replace("{count}", auditCount(detail.affected_rows));
  return [types, rows].filter(Boolean).join("・");
}
