import { useId, useMemo, type ReactNode } from "react";
import { Info } from "lucide-react";
import { SelectField, StatusBadge } from "@production-ready/ui";

import { t } from "@/lib/i18n";
import { DbObjectName } from "../components/DbObjectName";
import { cardinalityShortLabel } from "./graphView";
import { ontologyRelationshipKindLabel, ontologyNodeDisplay } from "./nodeDisplay";
import { DefinitionFields, DetailFieldList } from "./ontologyResultPresentation";
import {
  ontologyRelationshipRows,
  type OntologyCardinality,
  type OntologyEdge,
  type OntologyGraph,
  type OntologyNode,
  type OntologyValidationStatus,
} from "./types";

/**
 * グラフで選んだノード・線（関係）の詳細。ノードも線も同じ 1 つのパネルに出し、見出しを選んだものに合わせる（#1788）。
 * オントロジー構築の接地確認と、SQL 生成の結果の接地確認の両方で使う。
 */

export function ontologyValidationVariant(status: OntologyValidationStatus) {
  if (status === "passed") return "success" as const;
  if (status === "warning") return "warning" as const;
  if (status === "blocked") return "danger" as const;
  return "neutral" as const;
}

export function ontologyValidationLabel(status: OntologyValidationStatus): string {
  if (status === "passed") return t("nl2sql.ontology.nodeValidation.passed");
  if (status === "warning") return t("nl2sql.ontology.nodeValidation.warning");
  if (status === "blocked") return t("nl2sql.ontology.nodeValidation.blocked");
  return t("nl2sql.ontology.nodeValidation.unreviewed");
}

function plainDefinition(item: { metadata?: Record<string, unknown> }): Record<string, unknown> | null {
  const definition = item.metadata?.definition;
  return definition && typeof definition === "object" && !Array.isArray(definition)
    ? (definition as Record<string, unknown>)
    : null;
}

function definitionString(definition: Record<string, unknown> | null, key: string): string {
  const value = definition?.[key];
  return typeof value === "string" ? value.trim() : "";
}

// 見出し・種類のバッジ・説明の段落に出す項目は、定義の項目の並びに重ねて出さない。
const TITLE_DEFINITION_KEYS = ["name_ja", "description_ja", "kind"];

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function OntologyNodeDetails({ node, graph }: { node: OntologyNode; graph: OntologyGraph }) {
  const children = new Set(graph.edges.filter((edge) => edge.kind === "contains" && edge.source_node_id === node.id).map((edge) => edge.target_node_id));
  const attributes = graph.nodes.filter((item) => children.has(item.id) && item.kind === "property");
  const display = ontologyNodeDisplay(node);
  const definition = plainDefinition(node);
  const description = node.description_ja || node.description || definitionString(definition, "description_ja");
  return (
    <div className="grid gap-2" data-testid="ontology-node-details">
      <div className="flex flex-wrap gap-2">
        <StatusBadge icon={false} variant="info" label={display.kindLabel} />
        <StatusBadge
          variant={ontologyValidationVariant(node.validation_status ?? "unreviewed")}
          label={ontologyValidationLabel(node.validation_status ?? "unreviewed")}
        />
      </div>
      <p className="break-words text-sm font-semibold text-fg">{node.business_name_ja}</p>
      {display.secondaryLabel ? (
        <p className="break-all font-mono text-xs leading-5 text-fg-muted">{display.secondaryLabel}</p>
      ) : null}
      {definition ? (
        <DefinitionFields definition={definition} hideEmpty omitKeys={TITLE_DEFINITION_KEYS} />
      ) : null}
      {description ? <p className="text-sm leading-6 text-fg-muted">{description}</p> : null}
      {attributes.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold text-fg">{t("ontologyPlayground.inspector.attributes")}</h4>
          <dl className="grid gap-2">
            {attributes.map((attribute) => (
              <div key={attribute.id}>
                <dt className="break-words text-sm">{attribute.business_name_ja}</dt>
                <dd className="break-all text-xs text-fg-muted">{ontologyNodeDisplay(attribute).secondaryLabel}</dd>
                {strings(attribute.metadata?.examples).length > 0 && (
                  <dd className="break-words text-xs text-fg-muted">{t("ontologyPlayground.inspector.examples")}{strings(attribute.metadata?.examples).join("、")}</dd>
                )}
              </div>
            ))}
          </dl>
        </div>
      )}
      {node.aliases?.length ? (
        <p className="text-xs leading-5 text-fg-muted">
          {t("ontologyPlayground.inspector.aliases")}: {node.aliases.join("、")}
        </p>
      ) : null}
    </div>
  );
}

// 関係を理解するのに要る項目（結合のキー・起点・終点・多重度）は先に出すので、定義の並びからは外す。
const EDGE_SUMMARY_DEFINITION_KEYS = [
  ...TITLE_DEFINITION_KEYS,
  "join_expression_sql",
  "source",
  "target",
  "cardinality",
];

function edgeKindLabel(edge: OntologyEdge, definition: Record<string, unknown> | null): string {
  const kind = definitionString(definition, "kind") || (edge.kind ?? "").trim();
  return ontologyRelationshipKindLabel(kind);
}

function OntologyEdgeDetails({ graph, edge }: { graph: OntologyGraph; edge: OntologyEdge }) {
  const row = useMemo(() => ontologyRelationshipRows({ ...graph, edges: [edge] })[0], [graph, edge]);
  const definition = plainDefinition(edge);
  const left = strings(edge.metadata?.source_columns);
  const right = strings(edge.metadata?.target_columns);
  const columns = left.length === right.length ? left.map((name, index) => name + " = " + right[index]).join(" AND ") : "";
  const evidence = strings(edge.metadata?.evidence);
  const joinKey = columns || definitionString(definition, "join_expression_sql") || row?.join_condition || "";
  const cardinality = cardinalityShortLabel(
    edge.cardinality ?? (definitionString(definition, "cardinality") as OntologyCardinality)
  );
  const description = (edge.description_ja ?? "").trim() || definitionString(definition, "description_ja");
  const validationStatus = row?.validation_status ?? edge.validation_status ?? "unreviewed";
  const summary: { key: string; label: string; value: ReactNode }[] = [];
  if (joinKey) {
    summary.push({
      key: "join",
      label: t("ontologyPlayground.inspector.detailJoin"),
      value: (
        <code className="block break-all rounded-sm bg-surface-sunken px-2 py-1 font-mono text-xs leading-5 text-fg">
          {joinKey}
        </code>
      ),
    });
  }
  summary.push(
    { key: "source", label: t("ontologyPlayground.inspector.edgeSource"), value: row?.source_label ?? edge.source_node_id },
    { key: "target", label: t("ontologyPlayground.inspector.edgeTarget"), value: row?.target_label ?? edge.target_node_id }
  );
  if (typeof edge.metadata?.verified === "boolean") {
    summary.push({
      key: "verified",
      label: t("ontologyPlayground.inspector.verification"),
      value: t(edge.metadata.verified ? "ontologyPlayground.inspector.verified" : "ontologyPlayground.inspector.unverified"),
    });
  }
  if (cardinality) {
    summary.push({ key: "cardinality", label: t("ontologyResults.field.cardinality"), value: cardinality });
  }
  if (!joinKey && row?.detail_kind === "physical") {
    summary.push({
      key: "physical",
      label: t("ontologyPlayground.inspector.detailPhysical"),
      value: <DbObjectName value={row.detail_text} size="xs" className="leading-5" />,
    });
  }
  return (
    <div className="grid gap-2" data-testid="ontology-edge-details">
      <div className="flex flex-wrap gap-2">
        <StatusBadge icon={false} variant="info" label={edgeKindLabel(edge, definition)} />
        {(typeof edge.metadata?.verified !== "boolean" || validationStatus === "blocked" || validationStatus === "warning") && (
          <StatusBadge variant={ontologyValidationVariant(validationStatus)} label={ontologyValidationLabel(validationStatus)} />
        )}
      </div>
      <p className="break-words text-sm font-semibold text-fg">{edge.relationship_name_ja}</p>
      <DetailFieldList items={summary} />
      {evidence.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold text-fg">{t("ontologyPlayground.inspector.joinEvidence")}</h4>
          <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
            {evidence.map((entry, index) => <li key={index} className="break-words">{entry}</li>)}
          </ul>
        </div>
      )}
      {definition ? (
        <DefinitionFields definition={definition} hideEmpty omitKeys={EDGE_SUMMARY_DEFINITION_KEYS} />
      ) : null}
      {description ? <p className="text-sm leading-6 text-fg-muted">{description}</p> : null}
    </div>
  );
}

/**
 * 選んだノード・線の詳細のパネル。何も選んでいないときは `emptyContent` を出す。
 * ノードと線が両方選ばれているとき（質問の接地の直後）はノードを出す。クリックで選ぶ側は、片方を選んだら他方を外す。
 */
export function OntologySelectionDetailsPanel({
  graph,
  node,
  edge,
  emptyContent,
  embedded = false,
  members,
  sqlMatches,
  onSelectEdge,
  testId = "ontology-selection-details-panel",
}: {
  graph: OntologyGraph;
  node: OntologyNode | null;
  edge: OntologyEdge | null;
  emptyContent?: ReactNode;
  embedded?: boolean;
  members?: readonly string[];
  sqlMatches?: readonly string[];
  onSelectEdge?: (id: string, members?: readonly string[]) => void;
  testId?: string;
}) {
  const titleId = useId();
  const parallel = useMemo(() => {
    if (!edge || node || !members?.includes(edge.id)) return [];
    const ids = new Set(members);
    return graph.edges.filter((item) => ids.has(item.id));
  }, [graph.edges, edge, node, members]);
  const sqlLabel = (id: string) => t(sqlMatches?.includes(id) ? "nl2sql.ontology.sqlRelationMatched" : "nl2sql.ontology.sqlRelationContext");
  const title = node
    ? t("ontologyPlayground.inspector.nodeDetails")
    : edge
      ? t("ontologyPlayground.inspector.edgeDetails")
      : t("ontologyPlayground.inspector.details");
  return (
    <section
      className={embedded ? "grid min-w-0 gap-3 p-3" : "grid gap-3 rounded-md border border-border bg-surface p-3"}
      aria-labelledby={titleId}
      data-testid={testId}
      data-selection-kind={node ? "node" : edge ? "edge" : "none"}
    >
      <div className={embedded && !node && !edge ? "sr-only" : "flex items-center gap-2"}>
        <Info size={16} className="text-accent-fg" aria-hidden="true" />
        <h3 id={titleId} className="text-sm font-semibold text-fg">
          {title}
        </h3>
        {edge && !node && sqlMatches && <StatusBadge icon={false} variant={sqlMatches.includes(edge.id) ? "info" : "neutral"} label={sqlLabel(edge.id)} />}
      </div>
      {edge && parallel.length > 1 && onSelectEdge && <SelectField id={titleId + "-relations"} label={t("nl2sql.ontology.graphBundle", { count: parallel.length })}
        value={edge.id} width="full" onValueChange={(id) => onSelectEdge(id, members)} options={parallel.map((item) => ({
          value: item.id, label: [item.relationship_name_ja, cardinalityShortLabel(item.cardinality), sqlMatches ? sqlLabel(item.id) : null].filter(Boolean).join(" · "),
        }))} />}
      {node ? (
        <OntologyNodeDetails node={node} graph={graph} />
      ) : edge ? (
        <OntologyEdgeDetails graph={graph} edge={edge} />
      ) : (
        emptyContent
      )}
    </section>
  );
}
