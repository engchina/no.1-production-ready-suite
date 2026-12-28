import type { ReactNode } from "react";
import { DataLoadFailureState, StaleDataNotice, TimedLoadingState, type DataLoadFailureLabels } from "@production-ready/ui";
import type { UseQueryResult } from "@tanstack/react-query";

import { formatDateTime } from "./format";
import { t } from "./messages";

const labels: DataLoadFailureLabels = {
  timeout: t("common.dataLoad.timeout"),
  unavailable: t("common.dataLoad.unavailable"),
  unavailableRestricted: t("common.dataLoad.unavailableRestricted"),
  retry: t("common.retry"),
  staleTitle: (time) => t("common.dataLoad.staleTitle", { time }),
  staleOther: t("common.dataLoad.staleOther"),
};

/**
 * 読み取りの状態で表示を分ける（messaging.md §3.6.1）。取り直しに失敗したときは前回の内容を残し、いつの内容かを示す。
 */
export function QueryView<T>({
  query,
  loadingLabel,
  skeleton,
  children,
}: {
  query: UseQueryResult<T>;
  loadingLabel: string;
  skeleton: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { data, error } = query;
  const retry = () => void query.refetch();
  if (data !== undefined) {
    return (
      <>
        {error ? (
          <StaleDataNotice
            error={error}
            updatedAt={formatDateTime(new Date(query.dataUpdatedAt).toISOString())}
            labels={labels}
            onRetry={retry}
            retrying={query.isFetching}
          />
        ) : null}
        {children(data)}
      </>
    );
  }
  if (error) {
    return (
      <DataLoadFailureState
        error={error}
        fallback={t("common.error.load")}
        labels={labels}
        onRetry={retry}
        retrying={query.isFetching}
      />
    );
  }
  return (
    <TimedLoadingState label={loadingLabel} testId="query-loading">
      {skeleton}
    </TimedLoadingState>
  );
}
