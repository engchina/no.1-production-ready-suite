import { BookOpen } from "lucide-react";

import type { DataTableSort } from "@production-ready/ui";

import { t } from "@/lib/i18n";
import { ScrollablePreviewText } from "../components/DbObjectManagementShared";
import { LearningMaterialPage } from "../components/LearningMaterialPage";
import type { LegacyLearningMaterialData } from "../types";

const termsOf = (data: LegacyLearningMaterialData) =>
  Object.entries(data.glossary).map(([term, definition]) => ({ term, definition }));

/** 既定は取り込んだファイルの順（番号の昇順）。見出しで並べ替えても、番号はファイルの順の位置のまま（#7461）。 */
const TERM_DEFAULT_SORT: DataTableSort = { key: "number", direction: "asc" };
const TERM_SORT_KEYS = ["number", "term"];

export function GlossaryRulesPage() {
  return (
    <LearningMaterialPage
      material={{
        resource: "terms",
        rowsOf: termsOf,
        icon: BookOpen,
        idPrefix: "glossary-rules",
        panelId: "glossary-rules-panel-globalTerms",
        fileTestId: "glossary-rules-panel-heading-file",
        disableExportWhileExporting: true,
        text: {
          title: t("nav.glossaryRules"),
          subtitle: t("glossary.subtitle"),
          panelTitle: t("glossary.globalTerms.title"),
          hint: t("glossary.globalTerms.hint"),
          workspace: t("glossary.globalTerms.workspace"),
          loading: t("glossary.globalTerms.loading"),
          import: t("glossary.globalTerms.import"),
          export: t("glossary.globalTerms.export"),
          unavailableTitle: t("glossary.unavailable.title"),
          unavailableHint: t("glossary.unavailable.hint"),
          loadError: t("glossary.error.load"),
          importError: t("glossary.error.importMaterial"),
          exportError: t("glossary.error.exportMaterial"),
          confirmTitle: t("glossary.importConfirm.title"),
          confirmDescription: (count, filename) => t("glossary.importConfirm.description", { count, filename }),
          confirmDescriptionUnknown: (filename) => t("glossary.importConfirm.descriptionUnknown", { filename }),
          confirmLabel: t("glossary.importConfirm.confirm"),
          imported: (terms) => t("glossary.message.legacyImported", { terms }),
        },
        table: {
          idPrefix: "glossary-terms",
          pagingField: "glossaryTermsPaging",
          sortKeys: TERM_SORT_KEYS,
          defaultSort: TERM_DEFAULT_SORT,
          empty: t("glossary.legacy.empty"),
          emptyHint: t("glossary.legacy.emptyHint"),
          scrollLabel: t("glossary.preview.scrollLabel"),
          paginationLabel: t("glossary.pagination.label"),
          columns: [
            {
              key: "number",
              header: t("glossary.preview.rowNumber"),
              sortable: true,
              sortValue: (row) => row.number,
              align: "right",
              headerClassName: "w-20",
              className: "tabular-nums text-fg-muted",
              render: (row) => <span data-testid="glossary-terms-row-number">{row.number}</span>,
            },
            {
              key: "term",
              header: "TERM",
              sortable: true,
              sortValue: (row) => row.term,
              headerClassName: "w-32 sm:w-56",
              className: "align-middle font-sans [overflow-wrap:anywhere]",
              render: (row) => <span data-testid="glossary-term-preview-cell">{row.term}</span>,
            },
            {
              key: "definition",
              header: "DEFINITION",
              className: "min-w-0 align-top text-sm",
              render: (row) => (
                <ScrollablePreviewText testId="glossary-definition-preview-text">{row.definition}</ScrollablePreviewText>
              ),
            },
          ],
        },
      }}
    />
  );
}
