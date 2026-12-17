import {
  Banner, Button, DataTable, DEFAULT_PAGE_SIZE, Disclosure, INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS,
  ListSkeleton, MetricTile, resolveContentLang, OffsetPagination, SideSheet, TimedLoadingState, useMediaQuery,
} from "@production-ready/ui";
import { useQuery } from "@tanstack/react-query";
import { ListChecks, RefreshCw } from "lucide-react";
import { useState } from "react";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { directionLabel } from "@/components/graph-search/direction";
import { GraphGovernance, type GovernanceItem } from "@/components/graph-search/GraphGovernance";
import type { Result } from "@/components/graph-search/graph";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { request } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";
import { paginationLabels } from "@/lib/pagination-labels";
import { GraphReviewConflicts } from "./GraphReviewConflicts";
import { graphPath } from "./kb-graph";

type Category = "nodes" | "edges" | "duplicates" | "similar_names" | "unclassified_nodes" | "unclassified_edges" | "missing_evidence" | "isolated" | "pending";
type Metric = { category: Category; count: number | null; reason: "NO_PUBLICATION" | "LIMIT" | "UNVERIFIABLE" | null };
type Row = GovernanceItem & { similar_to?: { item_id: string; label: string; type_name: string | null } | null; directed?: boolean; type_name: string | null; evidence_count: number };
type Quality = { build_id: string | null; category: Category; metrics: Metric[]; items: Row[]; offset: number; limit: number };
type Sources = { build_id: string; items: Result["evidence"]; total: number; offset: number; limit: number };
type Props = { id: string; onPublish: () => void };

export function GraphQuality({ id, onPublish }: Props) {
  const [open, setOpen] = useState(false);
  const access = useGraphPermissions(id);
  if (!access.governance) return null;
  return <Disclosure summaryProps={{ "data-surface-tint-hover": "neutral" }} icon={ListChecks} summary={t("graph.quality.title")} description={t("graph.quality.hint")}
    data-testid="graph-quality" open={open} onOpenChange={setOpen}>
    {open && <QualityList id={id} onPublish={onPublish} />}
  </Disclosure>;
}

function QualityList({ id, onPublish }: Props) {
  // 訂正によって対象が一覧から外れても、保存結果は閉じるまで表示する。
  const [review, setReview] = useState<GovernanceItem | "list">();
  const [editing, setEditing] = useState(false);
  const [category, setCategory] = useState<Category>("nodes");
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState<number>(DEFAULT_PAGE_SIZE);
  const url = graphPath(id) + "/governance/quality";
  const query = useQuery({
    enabled: !editing && !review,
    queryKey: ["kb-graph-quality", graphPath(id) + "/governance", category, offset, limit], gcTime: 0, retry: false,
    queryFn: ({ signal }) => request<Quality>(`${url}?category=${category}&limit=${limit}&offset=${offset}`, { signal }),
  });
  function refresh() {
    if (offset) setOffset(0);
    else void query.refetch();
  }
  function closeReview() {
    setReview(undefined);
    setEditing(false);
  }
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("graph.quality.failed")} onRetry={refresh} />;
  if (query.isPending) return <TimedLoadingState operationKey={url} label={t("knowledgeBases.graph.loading")}>
    <ListSkeleton rows={4} /></TimedLoadingState>;
  const data = query.data;
  const metric = data.metrics.find((m) => m.category === category);
  const label = t(`graph.quality.${category}`);
  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-fg-muted">{t("graph.quality.notice")}</p>
      <Button size="sm" variant="secondary" icon={RefreshCw} loading={query.isFetching} onClick={refresh}>{t("graph.quality.refresh")}</Button>
    </div>
    {!data.build_id ? <EmptyState title={t("graph.quality.NO_PUBLICATION")} /> : <>
      <Button variant="secondary" onClick={() => setReview("list")}>{t("graph.conflicts.title")}</Button>
      {review === "list" ? <GraphReviewConflicts id={id} build={data.build_id} select={setReview}
        close={closeReview} /> :
        review && (editing ? <GraphGovernance kbId={id} item={review} onPublish={onPublish}
          onClose={() => { setEditing(false); setReview("list"); }} /> :
          <SourceSheet kbId={id} row={review} url={url} build={data.build_id} close={() => setReview("list")}
            edit={() => setEditing(true)} refresh={closeReview} />)}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {data.metrics.map((m) => {
          const title = t(`graph.quality.${m.category}`);
          const known = m.count != null && !m.reason;
          const count = m.count == null || m.reason ? "—" : formatNumber(m.count);
          return <MetricTile key={m.category} label={title}
            value={known ? <Button type="button" size="sm" variant={m.category === category ? "primary" : "secondary"}
              aria-label={t("graph.quality.show", { title, count })} aria-pressed={m.category === category}
              onClick={() => { setCategory(m.category); setOffset(0); }}>{count}</Button> : count}
            detail={!known ? t(`graph.quality.${m.reason ?? "UNVERIFIABLE"}`) : t(`graph.quality.note.${m.category}`)} />;
        })}
      </div>
      <h3 className="font-semibold">{label}</h3>
      {metric?.count == null || metric.reason || category !== data.category ?
        <Banner severity="warning" title={t(`graph.quality.${metric?.reason ?? "UNVERIFIABLE"}`)} /> :
        !data.items.length ? <EmptyState title={t(offset ? "graph.quality.stale" : "graph.quality.none")} /> :
          <Records key={JSON.stringify([data.build_id, category, offset, limit])}
            editing={editing} setEditing={setEditing} id={id} url={url} build={data.build_id} items={data.items} label={label} refresh={refresh} onPublish={onPublish} />}
      {!!offset && !data.items.length && <Button variant="secondary" onClick={refresh}>{t("graph.quality.first")}</Button>}
      {metric?.count != null && !metric.reason && !!data.items.length &&
        <OffsetPagination total={metric.count} offset={offset} count={data.items.length} limit={limit}
          labels={paginationLabels()} ariaLabel={label} onPageChange={(_, next) => setOffset(next)}
          onPageSizeChange={(size) => { setOffset(0); setLimit(size); }} />}
    </>}
  </div>;
}

function qualityType(row: GovernanceItem & { type_name?: string | null; directed?: boolean }) {
  const name = row.type_name ?? t("graph.quality.noType");
  return row.kind === "edge" ? [name, directionLabel(row)].join(" · ") : name;
}

function Records({ id, editing, setEditing, url, build, items, label, refresh, onPublish }: Props & {
  editing: boolean; setEditing: (next: boolean) => void;
  url: string; build: string; items: Row[]; label: string; refresh: () => void;
}) {
  const [selected, setSelected] = useState<string>();
  const peer = items.find((item) => item.similar_to?.item_id === selected)?.similar_to;
  const row = items.find((item) => item.item_id === selected) ?? (peer && { ...peer, kind: "node" as const });
  function close() { setSelected(undefined); setEditing(false); }
  return <>
    <DataTable<Row> stickyHeader visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} rows={items} getRowKey={(r) => r.item_id}
      ariaLabel={label} rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
      columns={[
        { key: "label", header: t("graph.quality.name"), rowHeader: true, render: (r) =>
          <div className="min-w-0">
          <Button type="button" wrap variant="ghost" className="w-full justify-start break-all text-left" onClick={() => setSelected(r.item_id)}>
            <span lang={resolveContentLang(undefined, r.label)}>{r.label}</span>
          </Button>
          {r.similar_to && <Button type="button" size="sm" wrap variant="secondary" className="break-all text-left"
            onClick={() => setSelected(r.similar_to?.item_id)}>
            <span>{t("graph.quality.compare")} · <span lang={resolveContentLang(undefined, r.similar_to.label)}>{r.similar_to.label}</span></span>
          </Button>}
          </div> },
        { key: "type", header: t("graph.kind"), className: "break-all", render: (r) => qualityType(r) },
        { key: "count", header: t("graph.evidence"), className: "tnum", render: (r) => formatNumber(r.evidence_count) },
      ]} />
    {row && (editing ? <GraphGovernance kbId={id} item={{ ...row, build_id: build }} onPublish={onPublish}
      onClose={close} /> :
      <SourceSheet key={row.item_id} kbId={id} url={url} build={build} row={row} close={close}
        edit={() => setEditing(true)} refresh={() => { close(); refresh(); }} />)}
  </>;
}

function SourceSheet({ kbId, row, build, url, close, edit, refresh }: {
  kbId: string; row: GovernanceItem & { type_name?: string | null }; build: string; url: string; close: () => void; edit: () => void; refresh: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const narrow = useMediaQuery("(max-width: 64rem)");
  const limit = 10;
  const query = useQuery({
    queryKey: [url, build, row.item_id, offset], retry: false, gcTime: 0,
    queryFn: ({ signal }) => request<Sources>(
      `${url}/sources?item_id=${encodeURIComponent(row.item_id)}&limit=${limit}&offset=${offset}`, { signal }),
  });
  const data = query.data;
  const stale = data && (data.build_id !== build || data.items.some((s) => s.build_id !== build || s.kb_id !== kbId));
  return <SideSheet side={narrow ? "bottom" : "right"} open size="md" title={t("graph.evidence")}
    closeLabel={t("wiki.search.closeDetail")} onClose={query.isError || stale ? refresh : close} initialFocus="dialog">
    <div className="min-h-0 space-y-3 overflow-auto break-all p-4 text-sm">
      {query.isError ? <>
        <ApiErrorState error={query.error} fallback={t("graph.quality.stale")} />
        <Button variant="secondary" onClick={refresh}>{t("graph.quality.refresh")}</Button>
      </> :
        !data ? <ListSkeleton rows={3} /> :
          stale ?
            <><Banner severity="warning" title={t("graph.quality.stale")} />
              <Button variant="secondary" onClick={refresh}>{t("graph.quality.refresh")}</Button></> :
            <>
              <h3 className="font-semibold">{row.label}</h3>
              <p>{t(row.kind === "node" ? "graph.entity" : "graph.relations")}{row.type_name !== undefined && <> · {qualityType(row)}</>}</p>
              <Button variant="secondary" onClick={edit}>{t("graph.corrections")}</Button>
              {!data.items.length && <p>{t("graph.emptyEvidence")}</p>}
              {data.items.map((item) => <article key={item.id} className="space-y-2 border-t border-border pt-3">
                <p className="text-xs text-fg-muted">{t("graph.source", { document: item.document_id, chunk: item.chunk_id })}</p>
                <p className="whitespace-pre-wrap">{item.text}</p>
              </article>)}
              {data.total > limit && <OffsetPagination limit={limit} offset={offset} count={data.items.length} total={data.total}
                labels={paginationLabels()} ariaLabel={t("graph.evidence")} onPageChange={(_, next) => setOffset(next)} />}
            </>}
    </div>
  </SideSheet>;
}
