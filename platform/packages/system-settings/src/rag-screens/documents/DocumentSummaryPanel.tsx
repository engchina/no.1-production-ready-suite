import { MessageText, Button, CopyButton, CombinedBanner, ProcessingIndicator, Skeleton, StatusBadge, TimedLoadingState } from "@production-ready/ui";
import { RefreshCw, Sparkles } from "lucide-react";

import { ApiErrorState } from "../StateViews";
import { ApiError } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { t } from "../lib/i18n";

import type { useDocumentSummary } from "./useDocumentSummary";
import { IndexBadge } from "./extraction-bits";
import { documentSummaryView } from "./DocumentSummaryPanel.logic";

/**
 * 文書の詳細の「文書の要約」（#4793）。取込の後に 1 文書 1 回の LLM で作った文書全体の説明を出す。
 *
 * - 要約は AI が作った説明で、原文ではないことを見出しの説明で示す。
 * - 作成中は `ProcessingIndicator`、失敗は理由と「作り直す」、まだ無い文書は「要約を作る」。
 * - `canRegenerate` は検索に出している索引があるか（無い文書は作れない）。
 */
export function DocumentSummaryPanel({
  documentId,
  controller: { query, regenerate },
  canRegenerate,
  fallbackText,
  chunkNumber,
}: {
  documentId: string;
  controller: ReturnType<typeof useDocumentSummary>;
  canRegenerate: boolean;
  fallbackText?: string;
  chunkNumber?: number;
}) {
  const state = query.data;
  const view = state ? documentSummaryView(state) : null;
  const summary = state?.summary ?? null;
  const text = query.isSuccess ? summary?.text : fallbackText;
  const busy = regenerate.isPending || view?.kind === "generating" || (view?.kind === "ready" && view.regenerating);
  const action =
    state?.enabled && canRegenerate && view ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        icon={view.kind === "empty" ? Sparkles : RefreshCw}
        loading={regenerate.isPending}
        disabled={busy}
        onClick={() => regenerate.mutate(documentId)}
      >
        {view.kind === "empty" ? t("documents.summary.create") : t("documents.summary.regenerate")}
      </Button>
    ) : null;

  return (
    <section className={chunkNumber ? "space-y-block" : "space-y-block rounded-md border border-border bg-surface p-frame"} data-testid="document-summary" aria-labelledby="document-summary-title">
      <div className="flex flex-wrap items-center justify-between gap-action">
        <h3 id="document-summary-title" className="flex items-center gap-action text-sm font-semibold text-fg">
          {chunkNumber ? <IndexBadge>#{chunkNumber}</IndexBadge> : null}
          {t("documents.summary.title")}
        </h3>
        {text ? <CopyButton text={text} variant="ghost" size="sm" label={t("flow.chunks.copy")}
          copiedMessage={t("flow.chunks.copied")} failedMessage={t("flow.chunks.copyFailed")} /> : null}
      </div>
      <p className="text-xs text-fg-muted">{t("documents.summary.description")}</p>
      {!query.isSuccess && fallbackText ? <p className="whitespace-pre-wrap break-words text-sm">{fallbackText}</p> : null}
      {query.isPending ? (
        <TimedLoadingState label={t("documents.summary.loading")} operationKey={`document-summary-${documentId}`}>
          <Skeleton className="h-16 w-full" />
        </TimedLoadingState>
      ) : query.isError || !state || !view ? (
        <ApiErrorState error={query.error} fallback={t("documents.summary.loadError")} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {regenerate.isPending || view.kind === "generating" || (view.kind === "ready" && view.regenerating) ? (
            <ProcessingIndicator
              active
              label={view.kind === "ready" || regenerate.isPending ? t("documents.summary.regenerating") : t("documents.summary.generating")}
              operationKey={`document-summary-generate-${documentId}`}
              // 「作り直す」のボタンが回っている間は、動く印を 1 つにする。
              activityIcon={regenerate.isPending ? "none" : "spinner"}
              testId="document-summary-generating"
            />
          ) : null}
          {/* 作り直しの失敗と、前回の生成の失敗は 1 つの枠（messaging.md §3.4.3。#5183）。 */}
          <CombinedBanner
            testId="document-summary-notice"
            items={[
              regenerate.isError
                ? {
                    id: "regenerate-error",
                    severity: "danger",
                    title: t("documents.summary.regenerateError"),
                    children:
                      regenerate.error instanceof ApiError ? regenerate.error.message : t("documents.summary.failure.unknown"),
                  }
                : null,
              view.kind === "ready" && summary && view.failure && !busy
                ? {
                    id: "regenerate-failed",
                    severity: "warning",
                    title: t("documents.summary.regenerateFailedTitle"),
                    children: t(view.failure),
                  }
                : null,
              view.kind === "failed" && !busy
                ? {
                    id: "failed",
                    severity: "warning",
                    title: t("documents.summary.failedTitle"),
                    children: (
                      <div className="space-y-text">
                        <p><MessageText text={t(view.failure)} /></p>
                        {state.enabled && canRegenerate ? <p><MessageText text={t("documents.summary.failedHint")} /></p> : null}
                      </div>
                    ),
                  }
                : null,
            ]}
          />
          {view.kind === "ready" && summary ? (
            <div className="space-y-block">
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg" data-testid="document-summary-text">
                {summary.text}
              </p>
              {summary.topics.length > 0 ? (
                <ul className="flex flex-wrap gap-action" aria-label={t("documents.summary.topics")}>
                  {summary.topics.map((topic) => (
                    <li key={topic} className="max-w-full">
                      <StatusBadge variant="neutral" label={topic} icon={false} />
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-action border-t border-border pt-action text-xs text-fg-muted">
                {summary.generated_at ? (
                  <p className="tnum">{t("documents.summary.generatedAt", { time: formatDateTime(summary.generated_at) })}</p>
                ) : null}
                {action}
                {summary.input_truncated ? <p>{t("documents.summary.truncated")}</p> : null}
              </div>
            </div>
          ) : view.kind === "failed" ? null : view.kind === "empty" && !busy ? (
            <p className="text-sm text-fg-muted" data-testid="document-summary-empty">
              <MessageText text={!state.enabled
                ? t("documents.summary.disabled")
                : canRegenerate
                  ? t("documents.summary.empty")
                  : t("documents.summary.emptyBeforeIndex")} />
            </p>
          ) : null}
        </>
      )}
      {view?.kind !== "ready" ? action : null}
    </section>
  );
}
