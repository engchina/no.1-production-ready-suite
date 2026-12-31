import { MessageText, Disclosure, StatusBadge, ListScrollRegion } from "@production-ready/ui";
import { t } from "@/lib/i18n";
import { findingName, findingTarget, partitionFindings } from "./publicationSummary";
import type { OntologyFinding } from "@production-ready/system-settings/sql-screens/ontology/types";
import { listScrollLabel } from "@production-ready/system-settings/sql-screens/lib/pagination-labels";

interface FindingGroup { message: string; severity: string; items: OntologyFinding[] }

function groupFindings(findings: OntologyFinding[]): FindingGroup[] {
  const groups = new Map<string, FindingGroup>();
  for (const finding of findings) {
    const message = (finding.message_ja || finding.message || "").trim();
    if (!message) continue;
    const key = `${finding.severity}:${message.replace(/\s+/g, " ")}`;
    const group = groups.get(key);
    if (group) group.items.push(finding);
    else groups.set(key, { message, severity: finding.severity, items: [finding] });
  }
  return [...groups.values()].sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"));
}

/**
 * 診断の対象は業務の名前で出し、内部の ID・項目名・診断コードは「技術的な詳細」に畳む（#1729）。
 */
function FindingTargets({ items, names }: { items: OntologyFinding[]; names?: Map<string, string> }) {
  const targets = [...new Set(items.map(item => findingName(item, names)).filter(Boolean))];
  const technical = [...new Set(items.map(item => findingTarget(item)).filter(Boolean))];
  return <div className="grid min-w-0 gap-action">
    {targets.length > 0 && <p className="break-words text-xs text-fg-muted">{t("markdownOntology.findingTargetsLabel", { names: targets.join("、") })}</p>}
    {technical.length > 0 && <Disclosure variant="plain" size="sm" summary={t("ontologyUi.technicalDetails")}>
      <ul className="grid min-w-0 gap-text">
        {technical.map(target => <li key={target} className="break-all font-mono text-xs text-fg-muted">{target}</li>)}
      </ul>
    </Disclosure>}
  </div>;
}

/**
 * 公開を止めるエラーと警告は 1 件ずつのまとまりで出し、graph を作れるが補えば精度が上がる項目
 * （info）は 1 つの畳んだ領域にまとめる（#1720。同じ補足を何件も並べない）。
 * 表示だけを集約し、公開版に保存した対象・コード・原文は変更しない。
 */
export function OntologyFindings({ findings, label, names }: {
  findings: OntologyFinding[];
  label: string;
  names?: Map<string, string>;
}) {
  const { blocking, warnings, improvements } = partitionFindings(findings);
  const others = findings.filter(finding => !["error", "warning", "info"].includes(finding.severity));
  const groups = groupFindings([...blocking, ...warnings, ...others]);
  const improvementGroups = groupFindings(improvements);
  if (!groups.length && !improvementGroups.length) return null;
  return <div className="grid min-w-0 gap-block">
    {/* 診断の数だけ増えるので、高い行の一覧の高さで止める（手書きの max-h にしない。#4636）。 */}
    {groups.length > 0 && <ListScrollRegion size="card" label={label}
      className="rounded-md border border-border bg-surface p-frame">
      <ul className="grid min-w-0 gap-block">
        {groups.map(group => <li key={`${group.severity}:${group.message}`} className="grid min-w-0 gap-action border-b border-border pb-block last:border-b-0 last:pb-0">
          <div className="flex flex-wrap items-center gap-action">
            <StatusBadge variant={group.severity === "error" ? "danger" : "warning"}
              label={t(group.severity === "error" ? "markdownOntology.blockingError" : "markdownOntology.warning")} />
            <span className="text-xs text-fg-muted">{t("markdownOntology.occurrences", { count: group.items.length })}</span>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm">{group.message}</p>
          <FindingTargets items={group.items} names={names} />
        </li>)}
      </ul>
    </ListScrollRegion>}
    {improvementGroups.length > 0 && <Disclosure data-testid="ontology-improvement-findings"
      summary={t("markdownOntology.improvements")}
      meta={<span className="tnum text-xs text-fg-muted">{t("markdownOntology.occurrences", { count: improvements.length })}</span>}
      summaryClassName="font-medium">
      <p className="text-xs leading-relaxed text-fg-muted"><MessageText text={t("markdownOntology.improvementsHint")} /></p>
      <ListScrollRegion size="card" label={listScrollLabel(t("markdownOntology.improvements"))}>
      <ul className="grid min-w-0 gap-block">
        {improvementGroups.map(group => <li key={group.message} className="grid min-w-0 gap-text">
          <p className="whitespace-pre-wrap break-words text-sm">
            {group.message}{" "}
            <span className="text-xs text-fg-muted">{t("markdownOntology.occurrences", { count: group.items.length })}</span>
          </p>
          <FindingTargets items={group.items} names={names} />
        </li>)}
      </ul>
      </ListScrollRegion>
    </Disclosure>}
  </div>;
}
