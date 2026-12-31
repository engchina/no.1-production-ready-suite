import { useId } from "react";
import { Table2 } from "lucide-react";
import {
  Banner, DataTable, INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS,
  ListScrollRegion, ListToolbar, StatusBadge,
} from "@production-ready/ui";
import { t } from "../lib/i18n";
import { listCountLabels, listScrollLabel } from "../lib/pagination-labels";
import { DbObjectName } from "../components/DbObjectName";
import type { OntologyErDetails, OntologyErKeyRole } from "./erDetails";

function erKeyRoleLabel(role: OntologyErKeyRole): string {
  switch (role) {
    case "pk":
      return t("ontologyPlayground.erKeyRolePk");
    case "fk":
      return t("ontologyPlayground.erKeyRoleFk");
    case "pk_fk":
      return t("ontologyPlayground.erKeyRolePkFk");
    case "none":
    default:
      return t("ontologyPlayground.erKeyRoleNone");
  }
}

function erObjectTypeLabel(type: OntologyErDetails["objectType"]): string {
  if (type === "table") return t("nl2sql.ontology.nodeKind.table");
  if (type === "view") return t("nl2sql.ontology.nodeKind.view");
  return t("nl2sql.ontology.nodeKind.unknown");
}

export function OntologyErDetailsPanel({ details }: { details: OntologyErDetails }) {
  const titleId = useId();
  return (
    <section
      className="grid gap-block rounded-md border border-border bg-surface p-frame"
      aria-labelledby={titleId}
      data-testid="ontology-er-details-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-block">
        <div className="min-w-0 space-y-text">
          <h3
            id={titleId}
            className="flex items-center gap-action text-sm font-semibold text-fg"
          >
            <Table2 size={16} className="text-accent-fg" aria-hidden="true" />
            {t("ontologyPlayground.erDetailsTitle")}
          </h3>
          <p className="leading-5">
            <DbObjectName value={details.objectName} size="xs" data-testid="ontology-er-detail-object-name" />
          </p>
        </div>
        <div className="flex flex-wrap gap-action" aria-label={t("ontologyPlayground.erSummary")}>
          <StatusBadge icon={false} variant="neutral" label={erObjectTypeLabel(details.objectType)} />
        </div>
      </div>

      {details.columns.length > 0 ? (
        // 列の件数は表の上のツールバーの ListCount 1 か所（見出しのバッジにしない。#4636）。
        <div className="grid min-w-0 gap-action">
        <ListToolbar count={{ total: details.columns.length, labels: listCountLabels() }} testId="ontology-er-columns-toolbar" />
        <DataTable
          columns={[
            {
              key: "columnName",
              header: t("ontologyPlayground.erColumnName"),
              headerClassName: "w-[23%]",
              className: "break-all py-frame font-mono leading-5",
              render: (column) => column.columnName,
            },
            {
              key: "dataType",
              header: t("ontologyPlayground.erDataType"),
              headerClassName: "w-[15%]",
              className: "break-all py-frame font-mono leading-5 text-fg-muted",
              render: (column) => column.dataType,
            },
            {
              key: "keyRole",
              header: t("ontologyPlayground.erKeyRole"),
              headerClassName: "w-[9%]",
              className: "py-frame",
              render: (column) => erKeyRoleLabel(column.keyRole),
            },
            {
              key: "businessNameJa",
              header: t("ontologyPlayground.erBusinessName"),
              headerClassName: "w-[23%]",
              className: "break-words py-frame",
              render: (column) => column.businessNameJa,
            },
            {
              key: "descriptionJa",
              header: t("ontologyPlayground.erDescription"),
              headerClassName: "w-[30%]",
              className: "break-words py-frame text-fg-muted",
              render: (column) => column.descriptionJa || "-",
            },
          ]}
          rows={details.columns}
          getRowKey={(column) => column.id}
          rowProps={(column) => ({ className: INFORMATION_TABLE_ROW_CLASS, "data-testid": `ontology-er-column-${column.id}` })}
          tableClassName="w-full min-w-[36rem] table-fixed"
          className="[&_th]:px-action [&_td]:px-action"
          scrollTestId="ontology-er-columns"
          scrollAriaLabel={listScrollLabel(t("ontologyPlayground.erDetailsTitle"))}
          stickyHeader
          visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
        />
        </div>
      ) : (
        <Banner severity="info">{t("ontologyPlayground.erColumnsEmpty")}</Banner>
      )}

      <div className="grid gap-action" data-testid="ontology-er-joins">
        <h4 className="text-xs font-semibold text-fg-muted">
          {t("ontologyPlayground.erJoinConditions")}
        </h4>
        {details.joins.length > 0 ? (
          <ListScrollRegion label={listScrollLabel(t("ontologyPlayground.erJoinConditions"))} className="grid gap-action">
            {details.joins.map((join) => (
              <div
                key={join.id}
                className="grid gap-text rounded-md border border-border bg-surface px-frame py-action"
                data-testid={`ontology-er-join-${join.id}`}
              >
                <div className="flex flex-wrap items-center gap-action">
                  <span className="text-sm font-semibold text-fg">
                    {join.relationshipNameJa}
                  </span>
                  <span className="text-xs text-fg-muted">{join.cardinality}</span>
                </div>
                <p className="text-xs leading-5 text-fg-muted">
                  {join.sourceLabel} → {join.targetLabel}
                </p>
                <code data-surface-tint="neutral" className="break-all rounded-sm bg-surface-hover px-action py-text font-mono text-xs leading-5 text-fg">
                  {join.joinCondition}
                </code>
              </div>
            ))}
          </ListScrollRegion>
        ) : (
          <p className="text-sm leading-6 text-fg-muted">{t("ontologyPlayground.erJoinsEmpty")}</p>
        )}
      </div>
    </section>
  );
}
