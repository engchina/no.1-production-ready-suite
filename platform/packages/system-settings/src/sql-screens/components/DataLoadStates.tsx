import { DatabaseSettingsLink, SYSTEM_SETTINGS_PATHS } from "../../index";
import { DataLoadFailureState, StaleDataNotice, type DataLoadFailureLabels } from "@production-ready/ui";

import { formatDateTime } from "../lib/format";
import { t } from "../lib/i18n";
import { MENU_PERMISSIONS, useAuth } from "../lib/permissions";

function dataLoadLabels(): DataLoadFailureLabels {
  return {
    timeout: t("common.dataLoad.timeout"),
    unavailable: t("common.dataLoad.unavailable"),
    unavailableRestricted: t("common.dataLoad.unavailableRestricted"),
    retry: t("common.retry"),
    staleTitle: (time) => t("common.dataLoad.staleTitle", { time }),
    staleOther: t("common.dataLoad.staleOther"),
  };
}

/** データベース設定（3 製品で同じ path と権限）へのリンク。その画面を開ける利用者だけに出す（messaging.md §3.4.1）。 */
function useDatabaseAction() {
  return useAuth().hasPermission(MENU_PERMISSIONS.settingsDatabase) ? (
    <DatabaseSettingsLink routes={{ databaseSettings: SYSTEM_SETTINGS_PATHS.database }} />
  ) : undefined;
}

/**
 * 読み取りの失敗の表示（RAG・Agent の `DataLoadFailure` と同じ共有の部品。messaging.md §3.6.1。#4817）。
 * `layout="field"` は選択欄の候補・欄の値など、欄を支える読み取りの失敗（欄の直下の 1 行）。
 * 手書きの読み取り（文だけを持つ state）の失敗は、文を `error` に渡す（「詳細」に入る）。
 */
export function DataLoadFailure({
  error,
  fallback,
  onRetry,
  layout,
  testId,
  retrying,
}: {
  /** 取得の失敗（`ApiError` など）か、失敗の文。 */
  error: unknown;
  /** 何を読めなかったかの文（欄ごとの文）。 */
  fallback: string;
  onRetry: () => void;
  layout?: "region" | "field";
  testId?: string;
  retrying?: boolean;
}) {
  const databaseAction = useDatabaseAction();
  return (
    <DataLoadFailureState
      error={typeof error === "string" ? new Error(error) : error}
      fallback={fallback}
      labels={dataLoadLabels()}
      onRetry={onRetry}
      databaseAction={databaseAction}
      layout={layout}
      testId={testId}
      retrying={retrying}
    />
  );
}


/** 手書きの読み取りでも、前回の成功時刻を明示して古い内容と取得失敗を分ける。 */
export function DataLoadStaleNotice({
  error,
  dataUpdatedAt,
  onRetry,
  retrying,
}: {
  error: unknown;
  dataUpdatedAt: number;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const databaseAction = useDatabaseAction();
  return (
    <StaleDataNotice
      error={typeof error === "string" ? new Error(error) : error}
      updatedAt={formatDateTime(new Date(dataUpdatedAt).toISOString())}
      labels={dataLoadLabels()}
      onRetry={onRetry}
      retrying={retrying}
      databaseAction={databaseAction}
    />
  );
}
