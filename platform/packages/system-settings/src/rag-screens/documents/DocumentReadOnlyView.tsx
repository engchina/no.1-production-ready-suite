import type { ReactNode } from "react";

import { cn, InfoChip, Skeleton, SourceDownloadLink, TimedLoadingState } from "@production-ready/ui";

import { ApiErrorState } from "../StateViews";
import { api, type DocumentSummary, type DocumentRecipeView } from "../lib/api";
import { t } from "../lib/i18n";
import type { useDocumentRecipes } from "../lib/queries";
import { classificationSummary } from "./DocumentClassificationFields";
import { DocumentPreview } from "./DocumentPreview";
import { DocumentSummaryPanel } from "./DocumentSummaryPanel";
import { useDocumentSummary } from "./useDocumentSummary";

/**
 * 「文書の閲覧」だけの利用者に出す文書の詳細（#7272）。所属・分類・要約と、原本のプレビュー・ダウンロードだけを
 * 出す。使う API は backend の `DOCUMENT_VIEW_ROUTES` だけ（処理レシピの設定・工程・抽出の結果は読まない）。
 */
export function DocumentReadOnlyView({
  document,
  recipe,
  recipesQuery,
  focusPage,
}: {
  document: DocumentSummary;
  /** 変換したファイル（Office の PDF など）を出すためのレシピ。 */
  recipe: DocumentRecipeView | null;
  /** 読めるまでは変換したファイルの有無が分からないので、プレビューの代わりに読み込み中か失敗を出す。 */
  recipesQuery: ReturnType<typeof useDocumentRecipes>;
  focusPage: number | null;
}) {
  const summary = useDocumentSummary(document.id, false);
  // 要約が無い文書では欄を出さない（「作る」操作と設定の案内は、変更できる利用者だけ）。
  const showSummary = summary.query.isError || Boolean(summary.query.data?.summary?.text);
  const options = { disposition: "attachment" } as const;
  return (
    <div className="space-y-block" data-testid="document-read-only">
      {/* 個人用の資料には、所属も分類も無い（#7274）。 */}
      {document.personal ? null : (
        <dl className="grid grid-cols-1 gap-x-section gap-y-block sm:grid-cols-2 xl:grid-cols-3">
          <Fact label={t("documents.knowledgeBases.title")}>
            {document.knowledge_bases.length ? (
              <span className="flex flex-wrap gap-action">
                {document.knowledge_bases.map((base) => (
                  <InfoChip key={base.id} size="sm" className="font-medium text-fg">{base.name}</InfoChip>
                ))}
              </span>
            ) : "—"}
          </Fact>
          <Fact label={t("documents.classification.title")}>
            {document.classification ? classificationSummary(document.classification) : t("documents.classification.unset")}
          </Fact>
          {document.superseded_by_document_id ? (
            <Fact label={t("documents.version.title")}>
              {t("documents.version.replaced", {
                name: document.superseded_by_file_name || t("documents.version.hidden"),
              })}
            </Fact>
          ) : null}
        </dl>
      )}
      <div
        className={cn(
          "grid grid-cols-1 items-start gap-block",
          !document.personal && "border-t border-border pt-block",
          showSummary && "xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"
        )}
      >
        <section className="min-w-0 space-y-action" data-testid="document-preview-pane">
          <div className="flex flex-wrap items-center justify-between gap-action">
            <h3 className="text-sm font-semibold text-fg">{t("flow.preview")}</h3>
            <SourceDownloadLink
              href={
                recipe
                  ? api.documentRecipeContentUrl(document.id, recipe.recipe_id, options)
                  : api.documentContentUrl(document.id, options)
              }
            />
          </div>
          {recipesQuery.isPending ? (
            <TimedLoadingState label={t("documents.detail.loading")} operationKey={`document-recipes-${document.id}`}>
              <Skeleton className="h-80 w-full rounded-lg" />
            </TimedLoadingState>
          ) : recipesQuery.data === undefined ? (
            <ApiErrorState
              error={recipesQuery.error}
              fallback={t("flow.preview.loadError")}
              onRetry={() => void recipesQuery.refetch()}
            />
          ) : (
            <DocumentPreview
              documentId={document.id}
              recipeId={recipe?.recipe_id ?? null}
              fileName={document.file_name}
              sourceProfile={document.source_profile}
              preparedArtifact={recipe?.preprocess_artifact ?? null}
              extractionRevision={recipe?.active_extraction_recipe_id ?? null}
              showFallbackDownload={false}
              focusPage={focusPage}
              sizing="bounded"
            />
          )}
        </section>
        {showSummary ? (
          <DocumentSummaryPanel documentId={document.id} controller={summary} canRegenerate={false} />
        ) : null}
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-text">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="break-words text-sm text-fg">{children}</dd>
    </div>
  );
}
