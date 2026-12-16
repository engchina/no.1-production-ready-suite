import type { RefObject } from "react";
import { SideSheet, useMediaQuery } from "@production-ready/ui";
import { formatDateTime, formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { Build } from "./kb-graph";

export function graphCost(row: Build) {
  return row.actual_amount == null ? t("knowledgeBases.graph.unknown") : [row.actual_amount, row.currency].join(" ").trim();
}

export function GraphUsage({ row, onClose, trigger }: { row?: Build; onClose: () => void; trigger: RefObject<HTMLButtonElement | null> }) {
  const narrow = useMediaQuery("(max-width: 64rem)");
  return <SideSheet side={narrow ? "bottom" : "right"} size="md" returnFocusRef={trigger} open={!!row} onClose={onClose}
    title={t("knowledgeBases.graph.usageTitle")} closeLabel={t("wiki.search.closeDetail")} initialFocus="dialog">
    {row && <UsageDetails row={row} />}
  </SideSheet>;
}

function UsageDetails({ row }: { row: Build }) {
  const date = formatDateTime(row.created_at);
  const usage = row.relation_mapping_status === "REDACTED" ? null : row.usage;
  const missing = t("knowledgeBases.graph.usageUnavailable");
  return <div className="min-h-0 space-y-4 overflow-auto p-4 text-sm">
    <p className="tnum text-fg-muted">{t("knowledgeBases.graph.usageBuild", { date, revision: row.config_revision, attempt: row.attempt })}</p>
    <dl className="space-y-3">
      <div><dt className="text-xs text-fg-muted">{t("knowledgeBases.graph.actualCost")}</dt><dd className="tnum">{graphCost(row)}</dd></div>
      {usage && <>
        <div><dt className="text-xs text-fg-muted">{t("knowledgeBases.graph.usageDocs")}</dt>
          <dd className="tnum">{usage.document_count == null ? missing : formatNumber(usage.document_count)}</dd></div>
        <div><dt className="text-xs text-fg-muted">{t("knowledgeBases.graph.usageChars")}</dt>
          <dd className="tnum">{usage.input_characters == null ? missing : formatNumber(usage.input_characters)}</dd>
          <dd className="text-xs text-fg-muted">{t("knowledgeBases.graph.usageEstimate")}</dd></div>
        <div><dt className="text-xs text-fg-muted">{t("knowledgeBases.graph.usageConsent")}</dt>
          <dd>{usage.accepted_unknown_cost == null ? missing
            : usage.accepted_unknown_cost ? t("knowledgeBases.graph.usageYes") : t("knowledgeBases.graph.usageNo")}</dd></div>
        <div><dt className="text-xs text-fg-muted">{t("knowledgeBases.graph.usageExtraction")}</dt>
          <dd className="break-all">{usage.extraction_model?.trim() || missing}</dd></div>
        <div><dt className="text-xs text-fg-muted">{t("knowledgeBases.graph.usageEmbedding")}</dt>
          <dd className="break-all">{usage.embedding_model?.trim() || missing}</dd></div>
      </>}
    </dl>
    {!usage && <p>{t("knowledgeBases.graph.usageMissing")}</p>}
  </div>;
}
