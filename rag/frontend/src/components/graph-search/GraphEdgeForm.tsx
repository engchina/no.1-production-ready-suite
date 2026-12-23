import { Banner, Button, resolveContentLang, SelectField, TextField } from "@production-ready/ui";
import { Check } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { connector, directionLabel, isDirected } from "./direction";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { GraphReferencePicker, type Candidate } from "./GraphReferencePicker";
import { GraphWriteResult } from "./GraphWriteResult";
import type { IdentityOptions } from "./IdentityFields";

export type EditType = { id: string; name: string; directed?: boolean };

export type EdgeOptions = IdentityOptions & {
  build_id: string; item_id: string; publication: "automatic" | "manual";
  reference_suggestions?: boolean;
  ai_suggested?: boolean;
  requires_proof?: boolean;
  proof_sources?: IdentityOptions["identifier_sources"];
  manual?: boolean; directed?: boolean; relation_label?: string | null; source_label?: string | null; target_label?: string | null;
  relation_choices?: (NonNullable<IdentityOptions["merge_choices"]>[number] & { allowed_type_ids?: string[] | null })[];
  relation_types?: EditType[]; entities_only?: boolean;
};

export function edgeSummary(source: EdgeOptions, relation?: EditType) {
  if (!source.manual && !source.ai_suggested) return null;
  const direction = relation ?? source;
  return [t(source.ai_suggested ? "graph.edge.suggested" : "graph.edge.manual"), directionLabel(direction),
    [source.source_label, relation?.name ?? source.relation_label ?? t("graph.inheritType"), source.target_label].join(connector(direction)),
    t(source.requires_proof ? "graph.edge.deferred" : "graph.edge.proof"),
    ...(source.requires_proof ? [] : source.identifier_sources ?? []).map((s) => s.text)].filter(Boolean).join("\n");
}

export function GraphEdgeForm({ source, name, url, close, reload, onPublish }: {
  source: EdgeOptions; name: string; url: string; close: () => void; reload: () => void; onPublish: () => void;
}) {
  const cache = useQueryClient();
  const [reference, setReference] = useState<Candidate>();
  const [finding, setFinding] = useState(false);
  const [target, setTarget] = useState("");
  const [proof, setProof] = useState("");
  const [kind, setKind] = useState("");
  const [review, setReview] = useState(false);
  const access = useGraphPermissions();
  const defer = proof === "defer";
  const manual = defer || !access.publish || source.publication === "manual";
  const targets = (source.relation_choices ?? []).filter((n) => n.item_id !== source.item_id);
  const types = source.relation_types ?? [];
  const sources = source.identifier_sources ?? [];
  const to = targets.find((n) => n.item_id === target);
  const evidence = sources.find((s) => s.source_id === proof);
  const allowed = to?.allowed_type_ids;
  const compatible = allowed == null ? types : types.filter((type) => allowed.includes(type.id));
  const selected = compatible.find((type) => type.id === kind);
  const relation = types.length ? selected?.name : kind.trim();
  const direction = selected ?? {};
  const valid = !source.entities_only && !!to && (defer || !!evidence?.text.trim()) && !!relation;
  const write = useMutation({
    retry: false,
    // 別の画面へ移動した後に、再接続で追加や公開を実行しない。
    networkMode: "always",
    mutationFn: async () => {
      if (!navigator.onLine) throw new ApiError(0, [t("graph.writeOffline")]);
      return request<EdgeOptions>(url + "/edges", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ build_id: source.build_id, source: source.item_id, target, ...(defer ? { defer_proof: true, source_id: null } : { source_id: proof }),
          ...(types.length ? { type_id: kind } : { label: kind.trim() }),
          expected_publication: source.publication, confirmed: true }),
      });
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["kb-graph-quality", url] });
      void cache.invalidateQueries({ queryKey: [url, "changes"] });
      if (!manual) onPublish();
    },
  });
  if (write.isError) return <ApiErrorState error={write.error} fallback={t("graph.editStale")} onRetry={reload} />;
  if (write.isSuccess) return <>
    <GraphWriteResult draft={manual} />
    <p className="whitespace-pre-wrap">{edgeSummary(write.data)}</p>
    <Button variant="secondary" onClick={close}>{t("graph.edge.back")}</Button>
  </>;
  if (finding && source.reference_suggestions) return <>
    <h4 className="font-semibold">{t("graph.refs.open")}</h4>
    <p>{t("graph.from")} · {name}</p>
    <GraphReferencePicker source={source} url={url} cancel={() => setFinding(false)}
      choose={(item, type) => {
        setReference(item);
        setTarget(item.target);
        setKind(type);
        setProof(item.source_id);
        setFinding(false);
        setReview(true);
      }} />
  </>;
  const excerpt = reference ? <div className="space-y-1">
    <h4 className="font-semibold">{reference.target_title}</h4>
    <p>{t("graph.refs.quote", { text: reference.quote })}</p>
    <p lang={resolveContentLang(undefined, reference.target_text)} className="whitespace-pre-wrap">{reference.target_text}</p>
  </div> : to?.excerpt && <div className="space-y-1">
    <h4 className="font-semibold">{t("graph.edge.targetExcerpt")}</h4>
    <p>{to.excerpt}</p>
  </div>;
  return <>
    <h4 className="font-semibold">{t("graph.edge.add")}</h4>
    {!review && <p>{t("graph.from")} · {name}</p>}
    {!targets.length || !sources.length ? <Banner severity="warning" title={t("graph.edge.empty")} /> :
      review ? <>
        <p className="font-semibold">{[name, relation, to?.label].join(connector(direction))} · {directionLabel(direction)}</p>
        {excerpt}
        <h4 className="font-semibold">{t("graph.edge.proof")}</h4>
        {defer ? <p>{t("graph.edge.deferred")}</p> :
          <p lang={resolveContentLang(undefined, evidence?.text ?? "")} className="whitespace-pre-wrap">{evidence?.text}</p>}
        <Banner severity="warning" title={t(manual ? "graph.confirmDraft" : "graph.edge.confirmLive")} />
      </> : <>
        {source.reference_suggestions && <Button variant="secondary" onClick={() => setFinding(true)}>{t("graph.refs.open")}</Button>}
        {source.choices_partial && <Banner severity="warning" title={t("graph.edge.partial")} />}
        <SelectField id="edge-target" width="full" label={t("graph.to")} value={target} onValueChange={(id) => {
          setTarget(id);
          if (types.length && id !== target) setKind("");
        }}
          options={[{ value: "", label: t("graph.edge.pickTarget") }, ...targets.map((n) => ({
            value: n.item_id, label: targets.some((other) => other.item_id !== n.item_id && other.label === n.label)
              ? [n.label, n.excerpt].filter(Boolean).join(" · ") : n.label,
          }))]} />
        {excerpt}
        {types.length ? <SelectField id="edge-type" width="full" label={t("graph.edge.type")} disabled={!to || !compatible.length} value={kind} onValueChange={setKind}
          options={[{ value: "", label: t("graph.edge.pickType") }, ...compatible.map((type) => ({ value: type.id, label: [type.name, directionLabel(type)].join(" · ") }))]} /> :
          <TextField id="edge-label" width="full" label={t("graph.edge.name")} maxLength={256}
            value={kind} onChange={(event) => setKind(event.target.value)} />}
        {to && types.length > 0 && !compatible.length &&
          <Banner severity="warning" title={t("graph.edge.incompatible")} />}
        <SelectField id="edge-source" width="full" label={t("graph.edge.proof")} value={proof} onValueChange={setProof}
          options={[{ value: "", label: t("graph.edge.pickSource") }, { value: "defer", label: t("graph.edge.defer") }, ...sources.map((s, i) => ({
            value: s.source_id, label: t("graph.edge.excerpt", { index: i + 1, text: Array.from(s.text).slice(0, 60).join("") }),
          }))]} />
        {evidence && <p lang={resolveContentLang(undefined, evidence.text)} className="whitespace-pre-wrap">{evidence.text}</p>}
        {defer ? <Banner severity="warning" title={t("graph.edge.deferred")} /> :
          <p className="text-fg-muted">{t(isDirected(direction) ? "graph.edge.hint" : "graph.edge.undirectedHint")}</p>}
      </>}
    <div className="flex flex-wrap gap-2">
      {review ? <Button icon={Check} disabled={!valid} loading={write.isPending} onClick={() => write.mutate()}>
        {t(manual ? "graph.saveDraft" : "graph.saveLive")}
      </Button> : <Button disabled={!valid} onClick={() => setReview(true)}>{t("graph.edge.review")}</Button>}
      <Button variant="secondary" disabled={write.isPending} onClick={() => { setReference(undefined); if (review) setReview(false); else close(); }}>{t("common.cancel")}</Button>
    </div>
  </>;
}
