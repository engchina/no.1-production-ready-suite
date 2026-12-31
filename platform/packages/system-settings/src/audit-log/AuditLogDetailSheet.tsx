import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiErrorState, ChatSqlBlock, SideSheet, Skeleton, StatusBadge, TimedLoadingState } from "@production-ready/ui";

import { auditCount, auditDuration } from "./format";
import { AUDIT_LOG_MESSAGES as m } from "./messages";
import { AUDIT_LOG_QUERY_KEY, type AuditLogApi, type AuditLogDetail, type AuditLogItem } from "./types";

const OUTCOMES = {
  success: { variant: "success", label: m.resultSuccess },
  partial: { variant: "warning", label: m.outcomePartial },
  failure: { variant: "danger", label: m.resultFailure },
  blocked: { variant: "danger", label: m.outcomeBlocked },
} as const;

/** 管理 SQL の 1 件の詳細。SQL の全文・理由・エラーは、backend がシステム管理者のときだけ返す（#7232）。 */
export function AuditLogDetailSheet({
  api,
  item,
  onClose,
}: {
  api: AuditLogApi;
  item: AuditLogItem | null;
  onClose: () => void;
}) {
  const path = `/api/audit-logs/${encodeURIComponent(item?.log_id ?? "")}`;
  const query = useQuery({
    queryKey: [...AUDIT_LOG_QUERY_KEY, "detail", path],
    queryFn: ({ signal }) => api.get(path, { signal }),
    enabled: item !== null,
  });
  return (
    <SideSheet
      open={item !== null}
      onClose={onClose}
      title={m.detailTitle}
      closeLabel={m.detailClose}
      side="right"
      size="md"
      initialFocus="dialog"
      fullScreenBelowSm
      data-testid="audit-log-detail"
    >
      {query.data ? (
        <Detail log={query.data} />
      ) : query.error ? (
        <ApiErrorState
          error={query.error}
          fallback={m.detailLoadFailed}
          retryLabel={m.retry}
          onRetry={() => void query.refetch()}
        />
      ) : item ? (
        <TimedLoadingState label={m.detailLoading} testId="audit-log-detail-loading">
          <Skeleton className="h-48 w-full" />
        </TimedLoadingState>
      ) : null}
    </SideSheet>
  );
}

function Detail({ log }: { log: AuditLogDetail }) {
  const { detail, restricted } = log;
  const outcome = OUTCOMES[detail.outcome ?? log.result];
  const rows: [string, ReactNode][] = [
    [m.columnOperation, log.operation],
    [m.columnScreen, log.screen],
    [m.columnTarget, log.target_name || log.target_id],
    [m.columnUser, log.user_name || log.login_user_id || m.unknownUser],
    [m.columnResult, <StatusBadge key="outcome" variant={outcome.variant} label={outcome.label} />],
    [m.detailStatementTypes, [...new Set(detail.statement_types ?? [])].join("、")],
    [
      m.detailStatements,
      detail.statement_count
        ? m.detailStatementsValue
            .replace("{success}", auditCount(detail.success_count ?? 0))
            .replace("{count}", auditCount(detail.statement_count))
        : "",
    ],
    [
      m.detailAffectedRows,
      detail.affected_rows === undefined ? "" : m.detailRows.replace("{count}", auditCount(detail.affected_rows)),
    ],
    [m.detailTransaction, detail.committed ? m.detailCommitted : detail.rolled_back ? m.detailRolledBack : ""],
    [m.columnDuration, auditDuration(log)],
    [m.detailReason, restricted?.reason],
    [m.detailError, restricted?.error_message],
  ];
  return (
    <div className="space-y-block">
      <dl className="grid gap-x-block gap-y-block text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
        {rows.map(([label, value]) =>
          value ? (
            <div key={label} className="grid gap-text sm:contents">
              <dt className="font-medium text-fg-muted">{label}</dt>
              <dd className="min-w-0 break-words text-fg">{value}</dd>
            </div>
          ) : null
        )}
      </dl>
      {restricted?.sql ? (
        <section className="space-y-action">
          <ChatSqlBlock
            sql={restricted.sql}
            badges={<h3 className="text-sm font-medium text-fg">{m.detailSql}</h3>}
            testId="audit-log-detail-sql"
          />
        </section>
      ) : log.has_restricted && restricted === null ? (
        <p className="text-sm text-fg-muted">{m.detailRestricted}</p>
      ) : null}
    </div>
  );
}
