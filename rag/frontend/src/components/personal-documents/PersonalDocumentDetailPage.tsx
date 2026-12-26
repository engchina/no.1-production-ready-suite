import { Banner, PageBody, PageHeader, Skeleton } from "@production-ready/ui";
import { useNavigate, useSearchParams } from "react-router-dom";

import { DocumentReadOnlyView } from "@/components/documents/DocumentReadOnlyView";
import { selectDocumentRecipe } from "@/components/documents/DocumentWorkspace.logic";
import { EditorTargetState } from "@/components/layout/EntityLayout";
import { StatusBadge } from "@/components/StatusBadge";
import { formatBytes, formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useDocumentRecipes, usePersonalDocument } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";

/** 個人用の資料 1 件（#7274）。見出しは文書の詳細と同じ構成、本文は「文書の閲覧」と同じ読み取りだけの表示。 */
export function PersonalDocumentDetailPage({ documentId }: { documentId: string }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const query = usePersonalDocument(documentId);
  const recipesQuery = useDocumentRecipes(documentId);
  const listLabel = t("nav.personalDocuments");
  const backToList = () => void navigate(APP_ROUTES.personalDocuments);
  const doc = query.data;
  if (!doc) {
    return (
      <EditorTargetState
        id={documentId}
        listLabel={listLabel}
        error={query.isError ? query.error : null}
        loadingLabel={t("documents.detail.loading")}
        loadingTestId="personal-document-loading"
        errorFallback={t("workspace.notFound")}
        skeleton={<Skeleton className="h-80 w-full rounded-lg" />}
        onBack={backToList}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <div>
      <PageHeader
        wide
        title={doc.file_name}
        status={<StatusBadge status={doc.status} />}
        meta={
          <span className="tnum flex flex-wrap gap-x-3 gap-y-1">
            <span>{formatBytes(doc.file_size_bytes)}</span>
            <span>{t("documents.detail.meta.uploaded", { date: formatDateTime(doc.uploaded_at) })}</span>
            {doc.owner_deleted ? <span>{t("personalDocuments.owner.deleted")}</span> : null}
            {!doc.owned && doc.owner_display_name ? <span>{t("personalDocuments.col.owner")}: {doc.owner_display_name}</span> : null}
          </span>
        }
        back={{
          label: t("common.backToList"),
          ariaLabel: t("editor.backToListOf", { list: listLabel }),
          onClick: backToList,
          testId: "editor-back",
        }}
      />
      <PageBody wide>
        {doc.status === "ERROR" && doc.error_message ? (
          <Banner severity="danger" title={t("personalDocuments.detail.failed")}>{doc.error_message}{doc.owned ? ` ${t("personalDocuments.ingest.askAdmin")}` : ""}</Banner>
        ) : null}
        <DocumentReadOnlyView
          document={doc}
          recipe={selectDocumentRecipe(recipesQuery.data, null)}
          recipesQuery={recipesQuery}
          focusPage={Number(searchParams.get("page")) || null}
        />
      </PageBody>
    </div>
  );
}
