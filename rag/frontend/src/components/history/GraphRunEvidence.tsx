import { Banner, Button, Disclosure } from "@production-ready/ui";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { BookOpen, Route } from "lucide-react";
import { isDirected } from "@/components/graph-search/direction";
import type { Result } from "@/components/graph-search/graph";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";

export function GraphRunEvidence({ runId }: { runId: string }) {
  const proof = useMutation({
    mutationFn: () => request<Result>(`/api/graph/runs/${encodeURIComponent(runId)}/evidence`, { cache: "no-store" }),
    gcTime: 0,
    retry: false,
  });
  const result = proof.data;
  const nodes = new Map(result?.nodes.map((node) => [node.id, node]));
  const edges = new Map(result?.edges.map((edge) => [edge.id, edge]));
  const sources = new Map(result?.evidence.map((item, i) => [item.id, i + 1]));
  const names = new Map(result?.nodes.map((node) => [node.kb_id, node.kb_name]));
  const prefix = useId();
  const [expanded, setExpanded] = useState<string>();
  function labels(refs: string[]) {
    return refs.map((id) => <Button key={id} size="sm" variant="ghost" className="text-accent-fg"
      aria-label={t("history.graph.openSource", { number: sources.get(id) ?? "" })}
      onClick={() => {
        setExpanded(id);
        requestAnimationFrame(() => {
          const target = document.getElementById(prefix + id);
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({ block: "center" });
        });
      }}>[{sources.get(id)}]</Button>);
  }
  const denied = proof.error instanceof ApiError && [403, 404].includes(proof.error.status);
  return <div className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
    <p className="text-fg-muted">{t("history.graph.proofHint")}</p>
    <Button size="sm" variant="secondary" icon={BookOpen} loading={proof.isPending}
      onClick={() => { setExpanded(undefined); if (result) proof.reset(); else proof.mutate(); }}>
      {t(result ? "history.graph.closeProof" : "history.graph.loadProof")}
    </Button>
    {proof.isError && <Banner severity="warning" title={t(denied ? "history.graph.expired" : "history.graph.failed")} />}
    {result && <div className={result.paths.length ? "grid gap-4 lg:grid-cols-2" : ""} data-testid="graph-history-proof">
      {result.paths.length > 0 && <section className="min-w-0 space-y-2">
        <h4 className="font-semibold">{t("graph.paths")}</h4>
        {result.paths.map((path, i) => <Disclosure key={i} icon={Route} defaultOpen={i === 0}
          summary={t("graph.path", { number: i + 1 })}
          description={path.nodes.map((id) => nodes.get(id)?.label).join(" · ")}>
          <ol className="space-y-1">{path.nodes.map((key, step) => {
            const node = nodes.get(key);
            const edge = edges.get(path.edges[step - 1]);
            return node && <li key={step}>
              {edge && <p className="text-fg-muted">
                {!isDirected(edge) ? "—" : edge.target === key ? "↓" : "↑"}{" "}
                {edge.same_identity ? t("graph.sameIdentity") : edge.type_name || t("graph.relations")} {labels(edge.evidence_ids)}
              </p>}
              <strong>{node.label}</strong> · {node.kb_name} {labels(node.evidence_ids)}
            </li>;
          })}</ol>
        </Disclosure>)}
      </section>}
      <section className="min-w-0 space-y-2">
        <h4 className="font-semibold">{t("graph.evidence")}</h4>
        {result.evidence.map((item, index) => <Disclosure key={item.id} icon={BookOpen}
          open={expanded === item.id} onOpenChange={(open) => setExpanded(open ? item.id : undefined)}
          summaryProps={{ id: prefix + item.id }}
          summary={`[${index + 1}] ${names.get(item.kb_id) ?? ""}`}
          description={t("graph.source", { document: item.document_id, chunk: item.chunk_id })}>
          <p className="whitespace-pre-wrap">{item.text}</p>
        </Disclosure>)}
      </section>
    </div>}
  </div>;
}
