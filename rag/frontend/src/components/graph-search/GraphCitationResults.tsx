import {
  CombinedBanner, Button, Card, ListScrollRegion, resolveContentLang, TabPanel, Tabs, useMediaQuery,
} from "@production-ready/ui";
import { GraphExplorer, GraphInspector, GraphInspectorHeader, graphRoleColors } from "@production-ready/ui/graph-explorer";
import { ArrowLeft, List, Network, PanelRightOpen } from "lucide-react";
import { useMemo, useState } from "react";
import { explorerLabels, layoutLabels } from "@/components/graph-labels";
import { useAuth } from "@/components/security/AuthProvider";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { GraphAnswerPanel } from "./GraphAnswerPanel";
import { t } from "@/lib/i18n";
import { INSPECTOR_COLUMNS } from "./GraphResults";
import { SourceQuote } from "./GraphSource";

export type CitationResult = {
  strategy: "manual" | "select_ai" | "suggestions";
  counts?: { ambiguous: number; unresolved: number };
  sources: { source_id?: string | null; kb_id?: string | null; index: number; heading?: string; file_name: string | null; section_path: string | null; text: string }[];
  edges: { source: number; target: number; label: string; start?: number; end?: number }[];
  unresolved: { source: number; label: string }[];
  truncated: boolean;
};

type Props = {
  data: CitationResult; names: Map<string, string>; full: boolean; onBack: () => void;
  profileId?: string; answerLimit?: number; question?: string;
};

const labels = explorerLabels(t("graph.citationResult.title"));
const nodeKinds = [
  { id: "origin", label: t("graph.citationResult.origin"), size: 48, ...graphRoleColors.primary },
  { id: "linked", label: t("graph.citationResult.linked"), size: 40, ...graphRoleColors.detail },
];
const edgeKinds = [{ id: "reference", label: t("graph.citationResult.reference"), labelled: false }];
const number = (index: number) => t("graph.references.number", { number: index + 1 });

function citationGraph(data: CitationResult, names: Map<string, string>) {
  // 同じ文書・節に複数の原文があっても、応答内の番号で区別する。
  const nodes = data.sources.map(({ kb_id, index, file_name, section_path, heading: alternate, text }) => {
    const kb = kb_id ? names.get(kb_id) || kb_id : "";
    const heading = [kb, file_name, section_path || alternate].filter(Boolean).join(" · ");
    const label = [number(index), kb].filter(Boolean).join(" ");
    return {
      id: String(index), kind: index === 0 ? "origin" : "linked", index, heading, text,
      label: label.length > 36 ? Array.from(label).slice(0, 35).join("") + "…" : label,
      title: [number(index), heading].filter(Boolean).join(" · "),
    };
  });
  const edges = data.edges.map(({ source, target, label, start, end }, index) => ({
    id: "edge-" + index, start, end, source: String(source), target: String(target), kind: "reference",
    title: t("graph.references.step", { source: number(source), target: number(target), label }),
  }));
  return { nodes, edges };
}

// 応答内の番号は図の表示専用。原文の識別子が欠けた場合も図と一覧は閲覧できる。
function answerSources(data: CitationResult, nodes: { title: string }[]) {
  const headings = new Map<string, string>();
  const evidence = [];
  for (const [i, source] of data.sources.entries()) {
    const id = source.source_id;
    if (!id || !/^s_[0-9a-f]{64}$/.test(id) || headings.has(id)) return;
    headings.set(id, nodes[i].title);
    evidence.push({ id, text: source.text });
  }
  if (evidence.length) return { evidence, headings };
}

export function GraphCitationResults({ data, names, full, onBack, profileId, answerLimit, question }: Props) {
  const auth = useAuth();
  const narrow = useMediaQuery("(max-width: 64rem)");
  const [view, setView] = useState("graph");
  const [selected, setSelected] = useState<string[]>(["0"]);
  const [inspector, setInspector] = useState(true);
  const [sheet, setSheet] = useState(false);
  const [tab, setTab] = useState("original");
  const { nodes, edges } = useMemo(() => citationGraph(data, names), [data, names]);
  const sources = useMemo(() => answerSources(data, nodes), [data, nodes]);
  const edge = edges.find((item) => item.id === selected[0]);
  const originals = (edge ? [edge.source, edge.target] : selected)
    .flatMap((id) => nodes.filter((node) => node.id === id));
  const passage = data.counts && edge && edge.start !== undefined && edge.end !== undefined
    ? Array.from(data.sources[0].text) : undefined;
  const open = !narrow && inspector;
  const fill = full && view === "list";
  const column = fill ? "flex min-h-0 flex-1 flex-col" : "";
  const region = fill ? "min-h-36 flex-1 max-h-none md:max-h-none" : undefined;
  function choose(ids: string[]) {
    setSelected(ids);
    if (ids.length) {
      if (ids.join() !== selected.join()) setTab("original");
      setInspector(true);
      if (narrow) setSheet(true);
    }
  }

  const origin = originals.length === 1 ? originals[0] : undefined;
  const name = (item: { index: number }) => item.index === 0 ? t("graph.references.start", { name: number(0) }) : number(item.index);
  const detail = !originals.length ? <>
    <GraphInspectorHeader as="h2" />
    <p className="pr-graph-inspector-body text-sm text-fg-muted">{t("graph.choose")}</p>
  </> : <>
    {edge ? <GraphInspectorHeader as="h2" kind={t("graph.citationResult.reference")} title={edge.title} /> : origin ?
      <GraphInspectorHeader as="h2" kind={t("graph.citationResult.original")} title={name(origin)}
        meta={<span lang={resolveContentLang(undefined, origin.heading)}>{origin.heading}</span>} /> :
      <GraphInspectorHeader as="h2" title={t("wiki.graph.multiSelected", { count: originals.length })} />}
    <Tabs className="pr-graph-inspector-tabs" idPrefix="citation-detail" ariaLabel={t("graph.details")} value={tab} onChange={setTab} items={[
      { id: "original", label: t("graph.citationResult.original") },
      { id: "relations", label: t("graph.relations"), count: edges.length },
    ]} />
    <div key={JSON.stringify([tab, selected])} className="pr-graph-inspector-body text-sm [overflow-wrap:anywhere]">
      <TabPanel idPrefix="citation-detail" id="original" value={tab} className="space-y-3">
        {originals.map((item) => <article key={item.id} className="space-y-2 border-b border-border pb-3 last:border-0">
          {!origin && <>
            <strong>{name(item)}</strong>
            <p lang={resolveContentLang(undefined, item.heading)} className="text-xs text-fg-muted">{item.heading}</p>
          </>}
          <SourceQuote lang={resolveContentLang(undefined, item.text)}>{passage && edge && item.index === 0
            ? <>{passage.slice(0, edge.start).join("")}<mark>{passage.slice(edge.start, edge.end).join("")}</mark>{passage.slice(edge.end).join("")}</>
            : item.text}</SourceQuote>
        </article>)}
      </TabPanel>
      <TabPanel idPrefix="citation-detail" id="relations" value={tab} className="space-y-2">
        {edges.map((item) => <Button type="button" key={item.id} variant="ghost" data-surface-tint-hover="neutral"
          wrap className="w-full justify-start whitespace-normal text-left" onClick={() => choose([item.id])}>
          {data.counts ? [item.title, nodes.find((node) => node.id === item.target)?.heading].filter(Boolean).join(" · ") : item.title}
        </Button>)}
        {data.unresolved.map(({ source, label }, index) => <p key={index} className="text-fg-muted">
          {t("graph.references.unresolved", { source: number(source), label })}
        </p>)}
        {!edges.length && !data.unresolved.length && !data.truncated && <p>{t("graph.references.empty")}</p>}
        {data.truncated && <p>{t("graph.citationResult.truncated")}</p>}
      </TabPanel>
    </div>
  </>;

  const inspectorFrame = <GraphInspector label={t("graph.details")} closeLabel={t("wiki.search.closeDetail")} narrow={narrow}
    open={narrow ? sheet : inspector} onClose={() => narrow ? setSheet(false) : setInspector(false)}
    className={`pr-graph-inspector border-l border-border ${full || view === "graph" ? "" : "min-h-72 max-h-[75dvh]"}`}>{detail}</GraphInspector>;

  return <Card className={`@container min-w-0 overflow-clip ${column}`}>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 border-b border-border px-3">
      <Tabs idPrefix="citation-results" ariaLabel={t("graph.citationResult.title")} value={view} onChange={setView} items={[
        { id: "graph", label: t("wiki.search.graph"), icon: Network },
        { id: "list", label: t("wiki.search.list"), icon: List, count: nodes.length },
      ]} />
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
        {profileId && answerLimit && answerLimit > 0 && auth.hasPermission(MENU_PERMISSIONS.chat) && sources ?
          <GraphAnswerPanel profileId={profileId} question={question} limit={answerLimit}
            {...sources} narrow={narrow} disabled={false} /> : null}
        {!open && <Button variant="ghost" size="sm" iconOnly icon={PanelRightOpen} aria-label={t("graph.open")}
          onClick={() => narrow ? setSheet(true) : setInspector(true)} />}
        <Button type="button" variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>{t("graph.citationResult.back")}</Button>
      </div>
    </div>
    <div className={`pr-graph-workspace grid min-h-0 min-w-0 flex-1 ${full ? "overflow-auto" : ""} ${fill ? "grid-rows-1" : ""} ${open ? INSPECTOR_COLUMNS : "grid-cols-1"}`}>
      <div className={`pr-graph-main min-h-0 min-w-0 space-y-2 overflow-auto p-3 ${fill ? "flex flex-col" : ""}`}>
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <span>{t("graph.citationResult.stats", { sources: nodes.length, edges: edges.length })}</span>
          <span>{t(`graph.citationResult.${data.strategy}`)}</span>
          {data.counts && <span role="status">{t("graph.suggest.counts", data.counts)}</span>}
          {!!data.unresolved.length && <Button type="button" variant="secondary" size="sm" onClick={() => {
            // 番号に対応する原文が無い参照は、起点の原文の「関係」に出す。
            if (!originals.length) setSelected(["0"]);
            setTab("relations");
            if (narrow) setSheet(true);
            else setInspector(true);
          }}>{t("graph.citationResult.unresolved", { count: data.unresolved.length })}</Button>}
        </div>
        <CombinedBanner items={[
          data.counts && !edges.length && { id: "empty", severity: "info", title: t("graph.suggest.empty") },
          data.truncated && { id: "truncated", severity: "warning", title: t("graph.citationResult.truncated") },
        ]} />
        <TabPanel idPrefix="citation-results" id="graph" value={view} keepMounted>
          <GraphExplorer testId="citation-graph" nodes={nodes} edges={edges} nodeKinds={nodeKinds} edgeKinds={edgeKinds}
            layouts={{ labels: layoutLabels, defaultMode: "hierarchy" }} labels={labels}
            selectedIds={selected} onSelectionChange={choose} onOpen={(id) => choose([id])} />
        </TabPanel>
        <TabPanel idPrefix="citation-results" id="list" value={view} className={column}>
          <ListScrollRegion size="card" label={t("wiki.search.list")} className={region}>
            {nodes.map((item) => <article key={item.id} className="space-y-1 border-b border-border p-3 text-sm [overflow-wrap:anywhere]">
              <Button type="button" variant="ghost" data-surface-tint-hover="neutral" wrap
                className="w-full justify-start whitespace-normal text-left" onClick={() => choose([item.id])}>
                <span className="min-w-0">{item.index === 0 ? t("graph.references.start", { name: number(0) }) : number(item.index)}
                  <span lang={resolveContentLang(undefined, item.heading)} className="block text-xs font-normal text-fg-muted">{item.heading}</span>
                </span>
              </Button>
              <p lang={resolveContentLang(undefined, item.text)} className="whitespace-pre-wrap leading-relaxed">{item.text}</p>
            </article>)}
          </ListScrollRegion>
        </TabPanel>
      </div>
      {!narrow && inspectorFrame}
    </div>
    {narrow && inspectorFrame}
  </Card>;
}
