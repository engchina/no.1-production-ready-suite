import { Button, CombinedBanner, Disclosure, RadioOptionGroup, resolveContentLang, SideSheet, type CombinedBannerProps } from "@production-ready/ui";
import { Route } from "lucide-react";
import { useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { GraphSource } from "./GraphSource";
import { publishedAssessment, publishedDescription, type Edge, type Node, type Result } from "./graph";

export type StartChoice = { ids: string[]; kbId: string; submit: (id: string) => void };

type Props = {
  start: StartChoice;
  question: string;
  narrow: boolean;
  /** 同じ結果についてのほかの案内。起点の案内と同じ枠に並べる。 */
  notices: CombinedBannerProps["items"];
  nodes: ReadonlyMap<string, Node>;
  result: Result;
  edgeLabel: (edge: Edge) => string;
  headings: ReadonlyMap<string, string>;
};

function OriginalText({ source, quote }: {
  source: Result["evidence"][number];
  quote: ReturnType<typeof publishedDescription>;
}) {
  return <p lang={resolveContentLang(undefined, source.text)} className="whitespace-pre-wrap break-all">
    {quote?.source === source ? <>{quote.before}<mark>{quote.text}</mark>{quote.after}</> : source.text}
  </p>;
}

export function GraphStartChoice({ start, question, narrow, notices, nodes, result, edgeLabel, headings }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [compare, setCompare] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  // 表示中の同じ KB・公開版の原文で全候補を照合できる場合だけ再送を許す。
  const options = [...new Set(start.ids)].flatMap((id, index) => {
    const node = nodes.get(id);
    if (!node || node.kb_id !== start.kbId || !/^n_[0-9a-f]{64}$/.test(id)) return [];
    const sources = result.evidence.filter((ref) => node.evidence_ids.includes(ref.id) &&
      ref.kb_id === node.kb_id && ref.build_id === node.build_id);
    if (!sources.length) return [];
    const label = t("graph.choice", { index: index + 1, label: node.label });
    const detail = [node.type_name, headings.get(sources[0].id)].filter(Boolean).join(" · ");
    return [{ value: id, node, quote: publishedDescription(result, node), label: <span lang={resolveContentLang(undefined, node.label)} className="break-all">{label}</span>,
      description: <span lang={resolveContentLang(undefined, detail)} className="break-all">{detail}</span>, sources }];
  });
  if (options.length < 2 || options.length !== start.ids.length) {
    return <CombinedBanner className="mx-3 mt-3" items={[
      { id: "start", severity: "info", title: t("graph.start.info"), children: t("graph.start.filtered") }, ...notices]} />;
  }
  const selected = options.find((option) => option.value === choice);
  const quote = selected?.quote;
  // 同じ原文のどこを指すか判別できない場合は、今の表示範囲で人が確認した関係だけを補う。
  const ambiguous = selected && options.some((other) => other !== selected &&
    other.node.label === selected.node.label && other.node.type_name === selected.node.type_name &&
    other.sources.some((ref) => selected.sources.includes(ref)) &&
    (!quote || (quote.source === other.quote?.source && quote.before === other.quote.before && quote.text === other.quote.text)));
  const relations = ambiguous ? result.edges.filter((edge) =>
    (edge.source === selected.value || edge.target === selected.value) &&
    edge.kb_id === selected.node.kb_id && edge.build_id === selected.node.build_id &&
    nodes.has(edge.source) && nodes.has(edge.target) && publishedAssessment(result, edge)?.status === "verified") : [];
  return <>
    <CombinedBanner className="mx-3 mt-3" items={[{ id: "start", severity: "info", title: t("graph.start.info"), action:
      <Button ref={trigger} variant="secondary" size="sm" icon={Route} onClick={() => setOpen(true)}>
        {t("graph.start.open", { count: options.length })}
      </Button> }, ...notices]} />
    <SideSheet inGraphScreen side={narrow ? "bottom" : "right"} size="md" open={open}
      title={t("graph.start.title")} closeLabel={t("graph.start.close")} initialFocus="dialog" returnFocusRef={trigger}
      onClose={() => { setOpen(false); setChoice(null); setCompare(false); }}>
      {open && <div className="grid min-w-0 gap-4 text-sm">
        <div className="space-y-1">
          <p className="font-semibold">{t("graph.question")}</p>
          <p lang={resolveContentLang(undefined, question)} className="whitespace-pre-wrap break-all">{question}</p>
        </div>
        <Disclosure summary={t("graph.start.compare")} open={compare} onOpenChange={setCompare}>
          {compare && <>
            <p className="text-fg-muted">{t("graph.start.clarify")}</p>
            {options.map((option) => <article key={option.value} className="space-y-2 border-t border-border pt-3">
              <h3 className="font-semibold">{option.label}</h3>
              {option.sources.map((ref) => <div key={ref.id} className="space-y-1">
                <GraphSource heading={headings.get(ref.id)} source={ref} />
                <OriginalText source={ref} quote={option.quote} />
              </div>)}
            </article>)}
          </>}
        </Disclosure>
        <RadioOptionGroup legend={t("graph.start.legend")} required helper={t("graph.start.help")}
          options={options} value={choice} onValueChange={setChoice} />
        {selected && <div className="min-w-0 space-y-2">
          {ambiguous && <div className="space-y-1">
            {relations.length > 0 && <p className="font-semibold">{t("graph.start.verified")}</p>}
            {relations.map((edge) => {
              const label = edgeLabel(edge);
              return <p key={edge.id} lang={resolveContentLang(undefined, label)} className="break-all">{label}</p>;
            })}
            <p>{t("graph.start.inspect")}</p>
          </div>}
          <p className="font-semibold">{t("graph.evidence")}</p>
          {selected.sources.map((ref) => <div key={ref.id} className="min-w-0 space-y-1">
            <GraphSource heading={headings.get(ref.id)} source={ref} />
            {quote?.source === ref && <>
              <p className="font-semibold">{t("graph.descriptionQuote")}</p>
              <p lang={resolveContentLang(undefined, quote.text)} className="whitespace-pre-wrap break-all">{quote.text}</p>
            </>}
            <OriginalText source={ref} quote={quote} />
          </div>)}
        </div>}
        <Button disabled={!selected} icon={Route} wrap onClick={() => selected && start.submit(selected.value)}>
          {t("graph.start.run")}
        </Button>
      </div>}
    </SideSheet>
  </>;
}
