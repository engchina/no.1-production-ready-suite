import { History } from "lucide-react";

import { MessageText, Banner, Button, StatusBadge, resolveContentLang } from "@production-ready/ui";

import type {
  ExtractionRevisionHistory as ExtractionRevisionHistoryData,
  ExtractionRevisionSummary,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { useClientListPaging } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import {
  documentRecipeExtractionRevisionDiffQuery,
  useRestoreDocumentRecipeExtractionRevision,
} from "@/lib/queries";

import { RevisionHistorySheet } from "./RevisionHistorySheet";

/**
 * 抽出の修正の履歴（#2644）。
 *
 * 編集中の未保存の修正があるときは、復元で失わないよう止める。解析をやり直した後は、修正の前提が
 * 変わったことを示すだけで自動では書き換えない。
 */
export function ExtractionRevisionHistory({
  documentId,
  recipeId,
  open,
  onClose,
  history,
  loading,
  error,
  onRetry,
  canRestore,
  hasUnsavedEdits,
  currentExtractionRecipeId,
}: {
  documentId: string;
  recipeId: string;
  open: boolean;
  onClose: () => void;
  history: ExtractionRevisionHistoryData | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  /** レシピが確認待ち（修正できる状態）。 */
  canRestore: boolean;
  hasUnsavedEdits: boolean;
  currentExtractionRecipeId: string | null;
}) {
  const restore = useRestoreDocumentRecipeExtractionRevision();
  const paging = useClientListPaging("documents.extractionRevisionsPaging", `${documentId}:${recipeId}`);
  return (
    <RevisionHistorySheet
      idPrefix="extraction-revision"
      targetId={recipeId}
      labels={{
        title: "flow.review.revisions.title",
        scroll: "flow.review.revisions.scrollLabel",
        pagination: "flow.review.revisions.paginationLabel",
        restoreDescription: "flow.review.revisions.restoreDescription",
        restoreDescriptionBaseChanged: "flow.review.revisions.restoreDescriptionBaseChanged",
        noChanges: "flow.review.revisions.noChanges",
      }}
      kindLabels={{
        parsed: "flow.review.revisions.kind.parsed",
        edited: "documents.revisions.kind.edited",
        restored: "documents.revisions.kind.restored",
      }}
      open={open}
      onClose={onClose}
      history={history}
      loading={loading}
      error={error}
      onRetry={onRetry}
      paging={paging}
      retentionNote={canRestore ? null : t("flow.review.revisions.restoreOnlyInReview")}
      notices={
        <>
          {history?.reparsed_since_last_revision ? <ReparsedNotice /> : null}
          {canRestore && hasUnsavedEdits ? (
            <Banner severity="warning" title={t("flow.review.revisions.unsavedBlocked")} />
          ) : null}
        </>
      }
      renderBadge={(row) =>
        row.is_serving ? <StatusBadge variant="info" label={t("flow.review.revisions.serving")} /> : null
      }
      rowNotes={revisionNotes}
      canRestoreRow={(row) => canRestore && !row.settings_changed}
      restoreDisabled={hasUnsavedEdits}
      restore={restore}
      onRestore={
        currentExtractionRecipeId
          ? (revisionNo, options) =>
              restore.mutate(
                { id: documentId, recipeId, revisionNo, expectedExtractionRecipeId: currentExtractionRecipeId },
                options,
              )
          : undefined
      }
      diff={{
        query: (revisionNo, options) =>
          documentRecipeExtractionRevisionDiffQuery(documentId, recipeId, revisionNo, options),
        changeKey: (change) => change.element_id,
        renderMeta: (change) => (
          <>
            {change.page_number != null ? (
              <span className="tnum">{t("flow.review.revisions.page", { page: change.page_number })}</span>
            ) : null}
            <span className="break-all font-mono">{change.element_id}</span>
          </>
        ),
        renderValue: (text: string) => (
          <p lang={resolveContentLang(undefined, text)} className="whitespace-pre-wrap break-words text-sm text-fg">
            {text}
          </p>
        ),
        renderFooter: (change) =>
          change.truncated ? (
            <p className="text-xs text-fg-muted"><MessageText text={t("flow.review.revisions.truncated")} /></p>
          ) : null,
      }}
    />
  );
}

/** 解析をやり直した後で、修正の前提が変わったことの案内（自動では書き換えない）。 */
export function ReparsedNotice() {
  return (
    <Banner severity="warning" title={t("flow.review.revisions.reparsedTitle")}>
      {t("flow.review.revisions.reparsedDescription")}
    </Banner>
  );
}

function revisionNotes(row: ExtractionRevisionSummary): string[] {
  const notes: string[] = [];
  if (row.kind !== "parsed") {
    notes.push(t("flow.review.revisions.changedElements", { count: row.changed_element_count }));
  }
  if (row.settings_changed) {
    notes.push(t("flow.review.revisions.settingsChanged"));
  } else if (row.base_changed) {
    notes.push(t("flow.review.revisions.baseChanged"));
  }
  return notes;
}

/** 履歴を開くボタン。確認待ちの間と、版があるレシピで出す。 */
export function ExtractionRevisionHistoryButton({
  onOpen,
  count,
}: {
  onOpen: () => void;
  count: number;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={History}
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-controls="extraction-revision-history"
    >
      {count > 0
        ? t("flow.review.revisions.openWithCount", { count })
        : t("documents.revisions.open")}
    </Button>
  );
}
