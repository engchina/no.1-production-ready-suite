import { Banner, resolveContentLang } from "@production-ready/ui";

import type { DocumentSectionRevisionSnapshot, DocumentSectionRevisionSummary } from "@/lib/api";
import { sectionPageLabel } from "@/lib/document-sections";
import { t } from "@/lib/i18n";
import { useClientListPaging } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import {
  documentSectionRevisionDiffQuery,
  useDocumentSectionRevisions,
  useRestoreDocumentSectionRevision,
} from "@/lib/queries";

import { RevisionHistorySheet } from "./RevisionHistorySheet";

/** 人が修正した章節の履歴（#4171）。編集中は開けないので、未保存の修正を失わない。 */
export function SectionRevisionHistory({
  documentId,
  recipeId,
  currentRevision,
  open,
  onClose,
}: {
  documentId: string;
  recipeId: string | null;
  /** 画面が読んだ今の版（修正が無ければ null）。 */
  currentRevision: number | null;
  open: boolean;
  onClose: () => void;
}) {
  const query = useDocumentSectionRevisions(documentId, recipeId, open);
  const restore = useRestoreDocumentSectionRevision(documentId);
  const paging = useClientListPaging("documents.sectionRevisionsPaging", documentId);
  return (
    <RevisionHistorySheet
      idPrefix="section-revision"
      targetId={documentId}
      labels={{
        title: "sections.revisions.title",
        scroll: "sections.revisions.scrollLabel",
        pagination: "sections.revisions.paginationLabel",
        restoreDescription: "sections.revisions.restoreDescription",
        restoreDescriptionBaseChanged: "sections.revisions.restoreDescriptionBaseChanged",
        noChanges: "sections.revisions.noChanges",
      }}
      kindLabels={{
        extracted: "sections.revisions.kind.extracted",
        edited: "documents.revisions.kind.edited",
        restored: "documents.revisions.kind.restored",
        reset: "sections.revisions.kind.reset",
      }}
      open={open}
      onClose={onClose}
      history={query.data}
      loading={query.isFetching}
      error={query.error}
      onRetry={() => void query.refetch()}
      paging={paging}
      rowNotes={revisionNotes}
      restore={restore}
      onRestore={(revisionNo, options) =>
        restore.mutate({ revisionNo, expectedRevision: currentRevision, recipeId }, options)
      }
      diff={{
        query: (revisionNo, options) => documentSectionRevisionDiffQuery(documentId, revisionNo, options),
        changeKey: (change) => change.section_id,
        renderValue: (section: DocumentSectionRevisionSnapshot) => {
          const pages = sectionPageLabel(section);
          return (
            <>
              <p lang={resolveContentLang(undefined, section.title)} className="break-words text-sm text-fg">
                {section.title}
              </p>
              <p className="tnum text-xs text-fg-muted">
                {t("sections.revisions.level", { level: section.level })}
                {pages ? ` ・ ${pages}` : null}
              </p>
            </>
          );
        },
      }}
    />
  );
}

/** 人の修正の基にした抽出が今の抽出と違うことの案内（自動では書き換えない）。 */
export function SectionBaseChangedNotice({ outlineChanged }: { outlineChanged: boolean }) {
  return (
    <div data-testid="sections-base-changed">
      <Banner
        severity={outlineChanged ? "warning" : "info"}
        title={t(outlineChanged ? "sections.base.outlineChangedTitle" : "sections.base.changedTitle")}
      >
        {t(outlineChanged ? "sections.base.outlineChangedDescription" : "sections.base.changedDescription")}
      </Banner>
    </div>
  );
}

function revisionNotes(row: DocumentSectionRevisionSummary): string[] {
  const notes: string[] = [];
  if (row.kind !== "extracted") {
    notes.push(t("sections.revisions.changedSections", { count: row.changed_section_count }));
  }
  if (row.kind === "edited" || row.kind === "restored") {
    if (row.base_extraction_recipe_id == null) {
      notes.push(t("sections.revisions.baseUnknown"));
    } else if (row.base_outline_changed) {
      notes.push(t("sections.revisions.baseOutlineChanged"));
    } else if (row.base_changed) {
      notes.push(t("sections.revisions.baseChanged"));
    }
  }
  return notes;
}
