import { MessageText, Disclosure, ListScrollRegion } from "@production-ready/ui";
import { t } from "@/lib/i18n";
import { summarizeOntologyGraph, type PublicationDefinition } from "./publicationSummary";
import { listScrollLabel } from "@production-ready/system-settings/sql-screens/lib/pagination-labels";

/**
 * 公開前の確認で、graph として何ができたか（オブジェクト・関係・プロパティ）を示す（#1720）。
 * 概念ごとの差分の一覧は利用者に目的が分からないため出さない（#1729）。
 */
export function PublicationGraphSummary({ definitions }: { definitions: PublicationDefinition[] }) {
  const summary = summarizeOntologyGraph(definitions);
  const counts = [
    { key: "objects", label: t("markdownOntology.graph.objects"), value: summary.objectCount },
    { key: "links", label: t("markdownOntology.graph.links"), value: summary.linkCount },
    { key: "properties", label: t("markdownOntology.graph.properties"), value: summary.propertyCount },
    ...(summary.otherCount ? [{ key: "others", label: t("markdownOntology.graph.others"), value: summary.otherCount }] : []),
  ];
  return <section className="grid min-w-0 gap-block rounded-md border border-border bg-surface p-frame" aria-label={t("markdownOntology.graph.title")} data-testid="ontology-publication-graph">
    <h4 className="text-sm font-semibold">{t("markdownOntology.graph.title")}</h4>
    <dl className="grid min-w-0 grid-cols-2 gap-block sm:grid-cols-4">
      {counts.map(count => <div key={count.key} className="grid min-w-0 gap-text">
        <dt className="text-xs text-fg-muted">{count.label}</dt>
        <dd className="tnum text-xl font-semibold">{count.value}</dd>
      </div>)}
    </dl>
    {summary.objectCount > 0 && summary.linkCount === 0 && <p className="text-xs leading-relaxed text-fg-muted"><MessageText text={t("markdownOntology.graph.noLinks")} /></p>}
    {/* オブジェクトの数（≒表の数）だけ増えるので、高い行の一覧の高さで止める（件数は上の dl。#4636）。 */}
    {summary.objects.length > 0 && <ListScrollRegion size="card" label={listScrollLabel(t("markdownOntology.graph.objectList"))}><ul className="grid min-w-0 gap-action" aria-label={t("markdownOntology.graph.objectList")}>
      {summary.objects.map(object => <li key={object.apiName} className="min-w-0">
        <Disclosure variant="plain" size="sm"
          summary={<span className="grid min-w-0 gap-text">
            <span className="break-words">{object.label}</span>
            {object.physical && <span className="break-all font-mono text-xs font-normal text-fg-muted">{object.physical}</span>}
            <span className="tnum text-xs font-normal text-fg-muted">{t("markdownOntology.graph.objectCounts", { properties: object.properties.length, links: object.links.length })}</span>
          </span>}>
          <dl className="grid min-w-0 gap-action text-sm">
            <div className="grid min-w-0 gap-text">
              <dt className="text-xs text-fg-muted">{t("markdownOntology.graph.properties")}</dt>
              <dd className="break-words">{object.properties.join("、") || t("markdownOntology.noConcept")}</dd>
            </div>
            <div className="grid min-w-0 gap-text">
              <dt className="text-xs text-fg-muted">{t("markdownOntology.graph.links")}</dt>
              <dd className="break-words">{object.links.length ? <ul className="grid gap-text">{object.links.map(link => <li key={link}>{link}</li>)}</ul> : t("markdownOntology.noConcept")}</dd>
            </div>
          </dl>
        </Disclosure>
      </li>)}
    </ul></ListScrollRegion>}
  </section>;
}
