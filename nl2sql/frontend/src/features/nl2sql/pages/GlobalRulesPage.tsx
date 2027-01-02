import { Layers3 } from "lucide-react";

import { t } from "@/lib/i18n";
import { ScrollablePreviewText } from "../components/DbObjectManagementShared";
import { LearningMaterialPage } from "../components/LearningMaterialPage";
import type { LegacyLearningMaterialData } from "../types";

const rulesOf = (data: LegacyLearningMaterialData) => data.rules.map((rule) => ({ rule }));

export function GlobalRulesPage() {
  return (
    <LearningMaterialPage
      material={{
        resource: "rules",
        rowsOf: rulesOf,
        icon: Layers3,
        idPrefix: "global-rules",
        panelId: "global-rules-panel",
        fileTestId: "global-rules-file",
        text: {
          title: t("globalRules.title"),
          subtitle: t("globalRules.subtitle"),
          panelTitle: t("globalRules.title"),
          hint: t("globalRules.hint"),
          workspace: t("globalRules.workspace"),
          loading: t("globalRules.loading"),
          import: t("globalRules.import"),
          export: t("globalRules.export"),
          unavailableTitle: t("globalRules.unavailable.title"),
          unavailableHint: t("globalRules.unavailable.hint"),
          loadError: t("globalRules.error.load"),
          importError: t("globalRules.error.import"),
          exportError: t("globalRules.error.export"),
          confirmTitle: t("globalRules.importConfirm.title"),
          confirmDescription: (count, filename) => t("globalRules.importConfirm.description", { count, filename }),
          confirmDescriptionUnknown: (filename) => t("globalRules.importConfirm.descriptionUnknown", { filename }),
          confirmLabel: t("globalRules.importConfirm.confirm"),
          imported: (count) => t("globalRules.message.imported", { count }),
        },
        table: {
          idPrefix: "global-rules",
          pagingField: "globalRulesPaging",
          empty: t("globalRules.empty"),
          emptyHint: t("globalRules.emptyHint"),
          scrollLabel: t("globalRules.preview.scrollLabel"),
          paginationLabel: t("globalRules.pagination.label"),
          columns: [
            {
              key: "number",
              header: t("glossary.preview.rowNumber"),
              align: "right",
              headerClassName: "w-12",
              className: "tabular-nums text-fg-muted",
              render: (row) => <span data-testid="global-rules-row-number">{row.number}</span>,
            },
            {
              key: "rule",
              header: "RULE",
              className: "min-w-0 align-top text-sm",
              render: ({ rule }) => (
                <ScrollablePreviewText testId="global-rules-preview-text">{rule}</ScrollablePreviewText>
              ),
            },
          ],
        },
      }}
    />
  );
}
