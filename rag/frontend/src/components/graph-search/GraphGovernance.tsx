import { Banner, Button, OffsetPagination, SelectField, SideSheet, Skeleton, Switch, TextareaField, TextField, useMediaQuery } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deletedUserLabel } from "@production-ready/system-settings";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError, request } from "@/lib/api";
import { paginationLabels } from "@/lib/pagination-labels";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n";

import { directionLabel } from "./direction";
import { GraphDeferredProof } from "./GraphDeferredProof";
import { GraphEdgeForm, type EditType, edgeSummary, type EdgeOptions } from "./GraphEdgeForm";
import { GraphWriteResult } from "./GraphWriteResult";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { AliasFields, aliasSummary, validAliasProofs, type Aliases } from "./AliasFields";
import { IdentityFields, identitySummary, validIdentity, type Identity } from "./IdentityFields";

import { AssessmentFields, assessmentText, assessed, initialReview, validQuote, type Assessment } from "./AssessmentFields";

type Edit = Identity & Aliases & { assessment?: Assessment | null; name: string | null; type_id: string | null; description: string | null; hidden: boolean };
export type GovernanceItem = { item_id: string; label: string; kind: "node" | "edge"; build_id?: string };
type RecordData = EdgeOptions & {
  assessment_context?: string | null;
  item_id: string; build_id: string; revision: number; kind: GovernanceItem["kind"]; publication: "manual" | "automatic";
  types: EditType[]; published: Edit | null; draft: Edit | null;
  history_total?: number;
  history: { revision: number; state: "REVIEW" | "PUBLISHED"; actor_display_name: string | null; created_at: string; edit: Edit }[];
};
type Changes = { items: (GovernanceItem & { hidden: boolean; has_draft: boolean; revision: number })[]; partial: boolean };
type Target = { kbId: string; item?: GovernanceItem; onClose: () => void; onPublish: () => void };
const empty: Edit = { merge_into: null, identifier: null, name: null, type_id: null, description: null, aliases: [], hidden: false };

export function GraphGovernance({ kbId, item, onClose, onPublish }: Target) {
  const narrow = useMediaQuery("(max-width: 64rem)");
  const [selected, select] = useState(item);
  const url = `/api/knowledge-bases/${encodeURIComponent(kbId)}/graph/governance`;
  const access = useGraphPermissions(kbId);
  if (!access.governance) return null;
  return <SideSheet inGraphScreen size="md" side={narrow ? "bottom" : "right"} open onClose={onClose}
    title={t("graph.corrections")} closeLabel={t("wiki.search.closeDetail")} initialFocus="dialog">
    <div className="min-h-0 space-y-3 overflow-auto break-all p-4 text-sm">
      {selected ? <>
        {!item && <Button size="sm" variant="ghost" onClick={() => select(undefined)}>{t("graph.backToChanges")}</Button>}
        <h3 className="font-semibold">{selected.label}</h3>
        <ReadEdit key={selected.item_id} url={url} item={selected} onPublish={onPublish} />
      </> : <ChangeList url={url} select={select} />}
    </div>
  </SideSheet>;
}

function ChangeList({ url, select }: { url: string; select: (item: GovernanceItem) => void }) {
  const query = useQuery({
    queryKey: [url, "changes"], gcTime: 0, retry: false,
    queryFn: ({ signal }) => request<Changes>(url + "/changes", { signal }),
  });
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("graph.error")} onRetry={() => void query.refetch()} />;
  if (query.isPending) return <Skeleton className="h-32" />;
  return <>
    {query.data.partial && <Banner severity="warning" title={t("graph.editPartial")} />}
    {!query.data.items.length && <p>{t("graph.noChanges")}</p>}
    {query.data.items.map((row) => <Button key={row.item_id} wrap variant="secondary" className="w-full justify-start" onClick={() => select(row)}>
      <span className="min-w-0 break-all text-left"><span className="block text-xs text-fg-muted">
        {t(row.kind === "edge" ? "graph.relations" : "graph.entity")} · {t(row.has_draft ? "graph.editDraft" : "graph.editLive")}
        {row.hidden && t("graph.editHidden")}</span>{row.label}</span>
    </Button>)}
  </>;
}

function ReadEdit({ url, item, onPublish }: { url: string; item: GovernanceItem; onPublish: () => void }) {
  const query = useQuery({
    queryKey: [url, item.item_id], retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => request<RecordData>(url + "?item_id=" + encodeURIComponent(item.item_id), { signal }),
  });
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("graph.error")} onRetry={() => void query.refetch()} />;
  if (query.isFetching || !query.data) return <Skeleton className="h-32" />;
  if (query.data.item_id !== item.item_id || query.data.kind !== item.kind || (item.build_id && item.build_id !== query.data.build_id)) {
    return <Banner severity="danger" title={t("graph.editStale")} />;
  }
  if (query.data.requires_proof) return <GraphDeferredProof source={query.data} url={url} reload={() => void query.refetch()} />;
  return <Editor name={item.label} data={query.data} url={url} reload={() => void query.refetch()} onPublish={onPublish} />;
}

function Editor({ data, name, url, reload, onPublish }: {
  name: string;
  data: RecordData; url: string; reload: () => void; onPublish: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const ask = useConfirm();
  const cache = useQueryClient();
  const [source, setSource] = useState(data);
  // 最初の表示を含め、ページを移動するたびに同じ公開版と訂正の版を照合する。
  const [offset, setOffset] = useState<number | null>(null);
  const total = source.history_total ?? source.history.length;
  const page = useQuery({
    queryKey: [url, source.item_id, source.build_id, source.revision, offset],
    enabled: offset !== null, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        item_id: source.item_id, expected_revision: String(source.revision), offset: String(offset), limit: "50",
      });
      const result = await request<RecordData>(url + "?" + params, { signal });
      if (result.item_id !== source.item_id || result.build_id !== source.build_id || result.kind !== source.kind ||
        result.revision !== source.revision || result.history_total !== total ||
        result.history.length !== Math.min(50, total - (offset ?? 0))) throw new ApiError(409, [t("graph.editStale")]);
      return result;
    },
  });
  const viewed = offset === null ? source : page.data;
  const initial = source.draft ?? source.published ?? empty;
  const [edit, setEdit] = useState(initial);
  const [reviewState, setReview] = useState(() => initialReview(initial.assessment));
  function changeEdit(next: Edit) {
    setEdit(next);
    setReview((state) => ({ ...state, decision: "" }));
  }
  const [aliases, setAliases] = useState(initial.aliases.join("\n"));
  const [confirm, setConfirm] = useState<"save" | "publish">();
  const node = source.kind === "node";
  const access = useGraphPermissions();
  const manual = !access.publish || source.publication === "manual";
  const names = aliases.split("\n").map((s) => s.trim()).filter(Boolean);
  const sources = source.identifier_sources ?? [];
  const value: Edit = {
    ...edit, name: edit.name?.trim() || null, description: edit.description?.trim() || null,
    aliases: names,
    ...(edit.alias_proofs && { alias_proofs: edit.alias_proofs.filter((p) => names.includes(p.value)) }),
  };
  const dirty = JSON.stringify(initial.alias_proofs ?? []) !== JSON.stringify(value.alias_proofs ?? []) ||
    (Object.keys(empty) as (keyof Edit)[]).some((key) => JSON.stringify(initial[key] ?? null) !== JSON.stringify(value[key] ?? null));
  const badAliases = names.length > 32 || new Set(names).size !== names.length || names.some((s) => Array.from(s).length > 256);
  const reviewing = !node && !value.hidden;
  const canAssess = !!source.assessment_context && /^[a-f0-9]{64}$/.test(source.assessment_context);
  const record = reviewing && canAssess ? assessed(reviewState) : null;
  const changedCondition = reviewing && JSON.stringify(reviewState.condition) !== JSON.stringify(initial.assessment?.condition ?? null);
  const changedReview = reviewing && (!!reviewState.decision || changedCondition);
  const needsDecision = reviewing && (changedCondition || (!!initial.assessment && dirty)) && !reviewState.decision;
  const latest = reviewing && !changedReview && !dirty ? initial.assessment : record;
  const reviewSummary = node ? null : assessmentText(sources, latest);
  const invalid = needsDecision || (!!latest && (!sources.length || !validQuote(sources, latest.condition))) || badAliases || !validIdentity(value) || (node && !validAliasProofs(sources, value, initial));
  const write = useMutation({
    retry: false,
    // 確定した操作を保留すると、画面を離れた後にも再接続で公開される。
    networkMode: "always",
    mutationFn: async (op: "save" | "publish") => {
      if (!navigator.onLine) throw new ApiError(0, [t("graph.writeOffline")]);
      return request<RecordData>(url + (op === "publish" ? "/publish" : ""), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ build_id: source.build_id, item_id: source.item_id, expected_revision: source.revision,
          ...(op === "save" ? { edit: { ...value, assessment: record ?? undefined },
            ...(record && { assess: true, assessment_context: source.assessment_context }), expected_publication: source.publication } : {}) }),
      });
    },
    onSuccess: (result) => {
      void cache.invalidateQueries({ queryKey: ["kb-graph-quality", url] });
      setOffset(null);
      setSource(result);
      setConfirm(undefined);
      const saved = result.draft ?? result.published ?? empty;
      setEdit(saved);
      setReview(initialReview(saved.assessment));
      setAliases(saved.aliases.join("\n"));
      if (!result.draft) onPublish();
    },
  });
  const written = useRef<HTMLDivElement>(null);
  // 全画面の確認から長い編集の欄へ戻ると、ボタンの直下の結果も画面の外になる。保存の成功 1 回につき 1 回だけ見える位置へ動かす。
  useEffect(() => { if (write.isSuccess) written.current?.scrollIntoView({ block: "nearest" }); }, [write.isSuccess]);
  if (offset !== null && page.isError) return <ApiErrorState error={page.error} fallback={t("graph.editStale")} onRetry={page.error instanceof ApiError && page.error.status === 409 ? reload : () => void page.refetch()} />;
  if (write.isError) return <ApiErrorState error={write.error} fallback={t("graph.editStale")} onRetry={reload} />;
  if (adding && access.edit) return <GraphEdgeForm source={source} name={source.published?.name || name} url={url}
    close={() => setAdding(false)} reload={reload} onPublish={onPublish} />;
  const relation = source.types.find((type) => type.id === value.type_id);
  const summary = edgeSummary(source, relation);
  if ((source.manual || source.ai_suggested) && (!source.source_label || !source.target_label || (source.manual && !source.relation_label) ||
    (value.type_id && !relation) || !source.identifier_sources?.length)) {
    return <Banner severity="warning" title={t("graph.edge.unavailable")} />;
  }
  const action = t(manual ? "graph.saveDraft" : "graph.saveLive");
  const identity = node && (value.merge_into || value.identifier || source.published?.merge_into || source.published?.identifier)
    ? identitySummary(source, value) : null;
  async function review(op: "save" | "publish") {
    const draft = op === "save" && manual;
    // 共通ダイアログは body 直下に出るため、全画面中だけは図の中の確認面を使う。
    if (document.querySelector("[data-graph-screen]")) {
      setConfirm(op);
      return;
    }
    const approved = await ask({
      title: t(draft ? "graph.confirmDraft" : value.hidden ? "graph.confirmHide" : "graph.confirmLive"),
      description: [
        !node && !summary && directionLabel(relation ?? source),
        summary,
        node && t("graph.editName") + "　" + (value.name || t("graph.inheritType")),
        t("graph.kind") + "　" + (source.types.find((type) => type.id === value.type_id)?.name || t("graph.inheritType")),
        t("graph.editDescription") + "　" + (value.description || t("graph.inheritType")),
        identity,
        reviewSummary,
        node ? t("graph.editAliases") + "　" + aliasSummary(sources, value) :
          t(value.hidden ? "graph.hideRelation" : "graph.showRelation"),
      ].filter(Boolean).join("\n"),
      confirmLabel: op === "save" ? action : t("graph.publishDraft"),
      tone: !draft && value.hidden ? "danger" : "warning",
    });
    if (approved) write.mutate(op);
  }
  return <>
    <p className="text-fg-muted">{t(!access.edit ? "graph.publishOnly" : !access.publish ? "graph.editOnly"
      : manual ? "graph.editManual" : "graph.editAuto")}</p>
    {!node && !summary && <p>{directionLabel(relation ?? source)}</p>}
    {summary && <p className="whitespace-pre-wrap">{summary}</p>}
    {access.edit && node && !confirm && !source.entities_only && source.relation_choices?.some((n) => n.item_id !== source.item_id) && <Button variant="secondary"
      disabled={dirty || write.isPending} onClick={() => setAdding(true)}>{t("graph.edge.add")}</Button>}
    {source.draft && <p className="font-semibold">{t("graph.editDraft")}</p>}
    {confirm || !access.edit ? <dl className="space-y-2 rounded-lg border border-border p-3">
      {reviewSummary && <div><dt className="text-xs text-fg-muted">{t("graph.review.title")}</dt>
        <dd className="whitespace-pre-wrap break-all">{reviewSummary}</dd></div>}
      {identity && <div><dt className="text-xs text-fg-muted">{t("graph.identity")}</dt><dd>{identity}</dd></div>}
      {node && <div><dt className="text-xs text-fg-muted">{t("graph.editName")}</dt><dd>{value.name || t("graph.inheritType")}</dd></div>}
      <div><dt className="text-xs text-fg-muted">{t("graph.kind")}</dt>
        <dd>{source.types.find((type) => type.id === value.type_id)?.name || t("graph.inheritType")}</dd></div>
      <div><dt className="text-xs text-fg-muted">{t("graph.editDescription")}</dt>
        <dd className="whitespace-pre-wrap">{value.description || t("graph.inheritType")}</dd></div>
      {node ? <div><dt className="text-xs text-fg-muted">{t("graph.editAliases")}</dt>
        <dd className="whitespace-pre-wrap">{aliasSummary(sources, value)}</dd></div> :
        <div><dt className="text-xs text-fg-muted">{t("graph.relations")}</dt>
          <dd>{t(value.hidden ? "graph.hideRelation" : "graph.showRelation")}</dd></div>}
    </dl> : <>
    {node && <TextField width="full" id="edit-name" label={t("graph.editName")} maxLength={256}
      value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}
    <SelectField width="full" id="edit-type" label={t("graph.kind")} disabled={!source.types.length}
      value={edit.type_id ?? ""} onValueChange={(id) => changeEdit({ ...edit, type_id: id || null })}
      options={[{ value: "", label: t("graph.inheritType") }, ...source.types.map((type) => ({ value: type.id, label: node ? type.name : [type.name, directionLabel(type)].join(" · ") }))]} />
    <TextareaField width="full" id="edit-description" label={t("graph.editDescription")}
      rows={3} maxLength={2000} value={edit.description ?? ""} onChange={(e) => changeEdit({ ...edit, description: e.target.value })} />
    {node ? <TextareaField width="full" id="edit-aliases" label={t("graph.editAliases")}
      rows={3} value={aliases} onChange={(e) => setAliases(e.target.value)} /> :
      <label className="flex items-center justify-between gap-2">{t("graph.hideRelation")}
        <Switch checked={edit.hidden} onCheckedChange={(hidden) => changeEdit({ ...edit, hidden })} />
      </label>}
    {reviewing && !canAssess && <p className="text-sm text-fg-muted">{t("graph.review.unavailable")}</p>}
    {reviewing && ((canAssess && sources.length > 0) || initial.assessment) && <AssessmentFields sources={sources} canAssess={canAssess} saved={initial.assessment}
      value={reviewState} update={setReview} changed={needsDecision} />}
    {node && !badAliases && <AliasFields sources={sources} data={value} initial={initial}
      update={(alias_proofs) => setEdit({ ...edit, alias_proofs })} />}
    {node && <IdentityFields options={source} value={edit} onChange={(next) => setEdit({ ...edit, ...next })} />}
    {badAliases && <Banner severity="warning" title={t("graph.invalidAliases")} />}
    </>}
    {confirm ? <div className="space-y-2">
      <Banner severity="warning" title={t(confirm === "save" && manual ? "graph.confirmDraft" :
        value.hidden ? "graph.confirmHide" : "graph.confirmLive")} />
      <div className="flex flex-wrap gap-2">
        <Button icon={Check} loading={write.isPending} onClick={() => write.mutate(confirm)}>{t("common.confirm")}</Button>
        <Button variant="secondary" disabled={write.isPending} onClick={() => setConfirm(undefined)}>{t("common.cancel")}</Button>
      </div>
    </div> : <div className="flex flex-wrap gap-2">
      {access.edit && <Button disabled={(!dirty && !changedReview) || invalid || write.isPending} onClick={() => void review("save")}>{action}</Button>}
      {access.publish && source.draft && <Button disabled={dirty || changedReview || invalid || write.isPending} onClick={() => void review("publish")}>{t("graph.publishDraft")}</Button>}
    </div>}
    {/* 結果は押したボタンの直下に出す。先頭に出すと、長い編集の面では画面の外になる（messaging.md §10.1。#7068）。 */}
    {write.isSuccess && !dirty && !changedReview && <div ref={written}><GraphWriteResult draft={!!source.draft} /></div>}
    <h4 className="border-t border-border pt-3 font-semibold">{t("graph.editHistory")}</h4>
    {total > 50 && <OffsetPagination total={total} offset={offset ?? 0} count={Math.min(50, total - (offset ?? 0))}
      limit={50} ariaLabel={t("graph.editHistory")} labels={paginationLabels()}
      disabled={page.isFetching || write.isPending} onPageChange={(_, next) => setOffset(next)} />}
    {!total && <p>{t("graph.noChanges")}</p>}
    {page.isFetching || !viewed ? <Skeleton className="h-32" /> : viewed.history.map((entry) => <article key={entry.revision} className="space-y-1 border-b border-border pb-2">
      <p>{t(entry.state === "REVIEW" ? "graph.editDraft" : "graph.editLive")} · {formatDateTime(entry.created_at)}</p>
      <p className="text-xs text-fg-muted">{t("graph.editedBy", { actor: entry.actor_display_name?.trim() || deletedUserLabel(), revision: entry.revision })}</p>
      {!node && <p className="whitespace-pre-wrap break-all">{t("graph.review.previous")} · {assessmentText(viewed.identifier_sources ?? [], entry.edit.assessment)}</p>}
      <p>{[entry.edit.name, viewed.types.find((type) => type.id === entry.edit.type_id)?.name,
        entry.edit.description, entry.edit.aliases.length > 0 && aliasSummary(viewed.identifier_sources ?? [], entry.edit), (entry.edit.merge_into || entry.edit.identifier) && identitySummary(viewed, entry.edit), entry.edit.hidden && t("graph.hideRelation")].filter(Boolean).join(" · ") || t("graph.inheritType")}</p>
    </article>)}
  </>;
}
