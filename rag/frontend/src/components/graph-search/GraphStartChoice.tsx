import { Banner, Button, RadioOptionGroup, resolveContentLang, SideSheet } from "@production-ready/ui";
import { Route } from "lucide-react";
import { useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { GraphSource } from "./GraphSource";
import type { Node, Result } from "./graph";

export type StartChoice = { ids: string[]; kbId: string; submit: (id: string) => void };

type Props = {
  start: StartChoice;
  question: string;
  narrow: boolean;
  nodes: ReadonlyMap<string, Node>;
  evidence: Result["evidence"];
  headings: ReadonlyMap<string, string>;
};

export function GraphStartChoice({ start, question, narrow, nodes, evidence, headings }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  // 表示中の同じ KB・公開版の原文で全候補を照合できる場合だけ再送を許す。
  const options = [...new Set(start.ids)].flatMap((id, index) => {
    const node = nodes.get(id);
    if (!node || node.kb_id !== start.kbId || !/^n_[0-9a-f]{64}$/.test(id)) return [];
    const sources = evidence.filter((ref) => node.evidence_ids.includes(ref.id) &&
      ref.kb_id === node.kb_id && ref.build_id === node.build_id);
    if (!sources.length) return [];
    const label = t("graph.choice", { index: index + 1, label: node.label });
    const detail = [node.type_name, headings.get(sources[0].id)].filter(Boolean).join(" · ");
    return [{ value: id, label: <span lang={resolveContentLang(undefined, node.label)} className="break-all">{label}</span>,
      description: <span lang={resolveContentLang(undefined, detail)} className="break-all">{detail}</span>, sources }];
  });
  if (options.length < 2 || options.length !== start.ids.length) {
    return <Banner severity="info" title={t("graph.start.info")}>{t("graph.start.filtered")}</Banner>;
  }
  const selected = options.find((option) => option.value === choice);
  return <>
    <Banner severity="info" title={t("graph.start.info")} action={
      <Button ref={trigger} variant="secondary" size="sm" icon={Route} onClick={() => setOpen(true)}>
        {t("graph.start.open", { count: options.length })}
      </Button>
    } />
    <SideSheet inGraphScreen side={narrow ? "bottom" : "right"} size="md" open={open}
      title={t("graph.start.title")} closeLabel={t("graph.start.close")} initialFocus="dialog" returnFocusRef={trigger}
      onClose={() => { setOpen(false); setChoice(null); }}>
      {open && <div className="grid min-w-0 gap-4 text-sm">
        <div className="space-y-1">
          <p className="font-semibold">{t("graph.question")}</p>
          <p lang={resolveContentLang(undefined, question)} className="whitespace-pre-wrap break-all">{question}</p>
        </div>
        <RadioOptionGroup legend={t("graph.start.legend")} required helper={t("graph.start.help")}
          options={options} value={choice} onValueChange={setChoice} />
        {selected && <div className="min-w-0 space-y-2">
          <p className="font-semibold">{t("graph.evidence")}</p>
          {selected.sources.map((ref) => <div key={ref.id} className="min-w-0 space-y-1">
            <GraphSource heading={headings.get(ref.id)} source={ref} />
            <p lang={resolveContentLang(undefined, ref.text)} className="whitespace-pre-wrap break-all">{ref.text}</p>
          </div>)}
        </div>}
        <Banner severity="warning" title={t("graph.start.cost")} action={
          <Button disabled={!selected} icon={Route} wrap onClick={() => selected && start.submit(selected.value)}>
            {t("graph.start.run")}
          </Button>
        } />
      </div>}
    </SideSheet>
  </>;
}
