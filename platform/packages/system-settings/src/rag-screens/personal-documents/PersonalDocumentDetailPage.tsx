import { Banner, PageBody, PageHeader, Skeleton } from "@production-ready/ui";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { DocumentReadOnlyView } from "../documents/DocumentReadOnlyView";
import { selectDocumentRecipe } from "../documents/select-document-recipe";
import { EditorTargetState } from "../layout/EntityLayout";
import { StatusBadge } from "../StatusBadge";
import { lowConfidenceHeaderSheets } from "../lib/excel-header-review";
import { formatBytes, formatDateTime } from "../lib/format";
import { t } from "../lib/i18n";
import { useDocumentRecipes, usePersonalDocument } from "../lib/queries";
import { deletedUserLabel } from "../../users-roles/userDisplayName";
import { RAG_SCREEN_PATHS } from "../lib/screen-paths";
import { isUningestedDuplicate } from "./uningested-duplicate";

/** 個人用の資料 1 件（#7274）。見出しは文書の詳細と同じ構成、本文は「文書の閲覧」と同じ読み取りだけの表示。 */
export function PersonalDocumentDetailPage({ documentId }: { documentId: string }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const query = usePersonalDocument(documentId);
  const recipesQuery = useDocumentRecipes(documentId);
  const listLabel = t("nav.personalDocuments");
  const backToList = () => void navigate(RAG_SCREEN_PATHS.personalDocuments);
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
  const recipe = selectDocumentRecipe(recipesQuery.data, null);
  // 個人用の資料は抽出の確認で止めずに検索できるまで進めるので、止める理由があったことを結果に出す（D-7274）。
  const unreadHeaderSheets = lowConfidenceHeaderSheets(recipe?.review_warnings ?? []);
  return (
    <div>
      <PageHeader
        title={doc.file_name}
        status={<StatusBadge status={doc.status} />}
        meta={
          <span className="tnum flex flex-wrap gap-x-block gap-y-text">
            <span>{formatBytes(doc.file_size_bytes)}</span>
            <span>{t("documents.detail.meta.uploaded", { date: formatDateTime(doc.uploaded_at) })}</span>
            {!doc.owned && (doc.owner_deleted || doc.owner_display_name) ? (
              <span>{t("personalDocuments.col.owner")}: {doc.owner_display_name || deletedUserLabel()}</span>
            ) : null}
          </span>
        }
        back={{
          label: t("common.backToList"),
          ariaLabel: t("editor.backToListOf", { list: listLabel }),
          onClick: backToList,
          testId: "editor-back",
        }}
      />
      <PageBody>
        {doc.status === "ERROR" && doc.error_message ? (
          <Banner severity="danger" title={t("personalDocuments.detail.failed")}>{doc.error_message}{doc.owned ? ` ${t("personalDocuments.ingest.askAdmin")}` : ""}</Banner>
        ) : isUningestedDuplicate(doc) ? (
          <Banner severity="warning" title={t("personalDocuments.detail.duplicate")}>
            {doc.duplicate_source ? (
              <>
                {t("personalDocuments.detail.duplicateSource")}{" "}
                <Link to={`${RAG_SCREEN_PATHS.personalDocuments}/${doc.duplicate_source.id}`} className="font-medium text-accent-fg [overflow-wrap:anywhere] hover:underline">
                  {doc.duplicate_source.file_name}
                </Link>
              </>
            ) : null}
          </Banner>
        ) : unreadHeaderSheets.length > 0 ? (
          <Banner severity="warning" title={t("personalDocuments.detail.headerUnread")}>
            {t("personalDocuments.detail.headerUnreadBody", { sheets: unreadHeaderSheets.join("、") })}
          </Banner>
        ) : null}
        <DocumentReadOnlyView
          document={doc}
          recipe={recipe}
          recipesQuery={recipesQuery}
          focusPage={Number(searchParams.get("page")) || null}
        />
      </PageBody>
    </div>
  );
}
