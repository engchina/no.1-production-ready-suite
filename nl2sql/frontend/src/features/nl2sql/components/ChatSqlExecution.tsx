import { useMemo, type ComponentProps } from "react";
import {
  ChatResultTable,
  toast,
  type ChatResultTableLabels,
  displayDateTimeFormat,
} from "@production-ready/ui";

import { t } from "@/lib/i18n";
import {
  chatResultCsvFilename,
  isIncompleteResult,
  lastExecutionText,
  toChatResultTable,
} from "../chatSqlExecution";
import type { QueryResults } from "../types";

// システムの設定の時間帯で書く（#3265）。
const executedAtFormatter = displayDateTimeFormat({
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** 共通の結果の表の文言のうち、NULL の表示は SQL 生成の画面の結果の表と同じ辞書の値にする。 */
const RESULT_TABLE_LABELS: Partial<ChatResultTableLabels> = {
  nullValue: t("queryResults.null"),
};

/**
 * チャットの回答の中の SELECT の結果の表（共通の `ChatResultTable`。要約・先頭の行のプレビュー・打ち切りの明示・
 * すべての行・CSV）。
 */
export function ChatQueryResult({
  results,
  rowLimit,
  cellsTruncated,
  maxCellChars,
  elapsedMs,
  executedAt,
  fullResult,
  testId,
}: {
  results: QueryResults;
  rowLimit?: number | null;
  cellsTruncated?: boolean;
  maxCellChars?: number;
  elapsedMs?: number | null;
  executedAt: string;
  fullResult: ComponentProps<typeof ChatResultTable>["fullResult"];
  testId: string;
}) {
  const table = useMemo(() => toChatResultTable(results), [results]);
  return (
    <ChatResultTable
      columns={table.columns}
      rows={table.rows}
      truncated={isIncompleteResult(results)}
      rowLimit={rowLimit ?? undefined}
      cellsTruncated={cellsTruncated}
      maxCellChars={maxCellChars}
      elapsedMs={elapsedMs ?? undefined}
      csvFilename={chatResultCsvFilename(executedAt)}
      onCsvDownloaded={() => toast.success(t("common.action.downloaded"))}
      fullResult={fullResult}
      labels={RESULT_TABLE_LABELS}
      testId={testId}
    />
  );
}

/** 前回の実行の日時の表示（前回の実行の要約と同じ書き方）。 */
export function formatLastExecutedAt(executedAt: string): string {
  return executedAtFormatter.format(executedAt);
}

/** 会話を開き直したときの前回の実行の要約（「前回の実行（…）: 12 行・5 列。…」。行は保存していない。#2319）。 */
export function ChatLastExecutionText({
  summary,
  readOnly,
  testId,
}: {
  summary: Parameters<typeof lastExecutionText>[0] & { executed_at: string };
  /** 他の利用者の会話を見ている（「もう一度実行」を案内しない。#3244）。 */
  readOnly?: boolean;
  testId: string;
}) {
  return (
    <p className="text-sm text-fg-muted" data-testid={testId}>
      {lastExecutionText(summary, executedAtFormatter.format(summary.executed_at), { readOnly })}
    </p>
  );
}
