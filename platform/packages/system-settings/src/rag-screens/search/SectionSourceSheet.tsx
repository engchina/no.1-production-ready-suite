import { SideSheet, Skeleton, TimedLoadingState } from "@production-ready/ui";

import { DocumentReadOnlyView } from "../documents/DocumentReadOnlyView";
import { selectDocumentRecipe } from "../documents/select-document-recipe";
import { ApiErrorState } from "../StateViews";
import type { UnreadSectionLink } from "../lib/answer-diagnostics";
import { t } from "../lib/i18n";
import { useDocument, useDocumentRecipes, usePersonalDocument } from "../lib/queries";

import { EVIDENCE_LABELS } from "./citation-evidence";

export type SectionSource = UnreadSectionLink & {
  /** 個人用の資料か（文書とは別の API で読む。#7274）。 */
  personal: boolean;
};

/**
 * 回答に使えなかった章節の原文を、同じ画面の右のサイドパネルで開く（#7518）。中身は「文書の閲覧」と同じ読み取りだけの
 * 表示で、章節の始まりの頁を出す。使う API は RAG 検索の権限で読めるので、文書の詳細を開けない利用者にも出す。
 */
export function SectionSourceSheet({ source, open, onClose }: { source: SectionSource; open: boolean; onClose: () => void }) {
  const Source = source.personal ? PersonalSource : DocumentSource;
  return (
    <SideSheet
      side="right"
      size="wide"
      initialFocus="dialog"
      open={open}
      onClose={onClose}
      title={source.label}
      closeLabel={EVIDENCE_LABELS.sourceClose}
      data-testid="section-source-sheet"
    >
      <Source key={`${source.documentId}:${source.page}`} documentId={source.documentId} page={source.page} />
    </SideSheet>
  );
}

function DocumentSource({ documentId, page }: { documentId: string; page: number | null }) {
  return <SourceBody documentId={documentId} page={page} query={useDocument(documentId)} />;
}

function PersonalSource({ documentId, page }: { documentId: string; page: number | null }) {
  return <SourceBody documentId={documentId} page={page} query={usePersonalDocument(documentId)} />;
}

function SourceBody({ documentId, page, query }: {
  documentId: string;
  page: number | null;
  query: ReturnType<typeof useDocument> | ReturnType<typeof usePersonalDocument>;
}) {
  const recipesQuery = useDocumentRecipes(documentId);
  if (!query.data) {
    return query.isError ? (
      <ApiErrorState error={query.error} fallback={t("search.previewSource.error")} onRetry={() => void query.refetch()} />
    ) : (
      <TimedLoadingState label={t("search.previewSource.loading")} operationKey={`section-source-${documentId}`}>
        <Skeleton className="h-80 w-full rounded-lg" />
      </TimedLoadingState>
    );
  }
  return (
    <DocumentReadOnlyView
      document={query.data}
      recipe={selectDocumentRecipe(recipesQuery.data, null)}
      recipesQuery={recipesQuery}
      focusPage={page}
    />
  );
}
