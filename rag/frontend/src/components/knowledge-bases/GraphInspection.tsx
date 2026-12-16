import { Button, Disclosure, ListSkeleton, SideSheet, TabPanel, Tabs, TimedLoadingState, useMediaQuery } from "@production-ready/ui";
import { FileSearch } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { GraphReviewNotice, isOutdatedReview } from "./GraphReviewNotice";
import { graphPath } from "./kb-graph";

type Item = {
  title: string;
  type_name: string | null;
  reason: "unknown_type" | "missing_endpoint" | "endpoint_type" | "entities_only" | null;
  excerpt: string;
  excerpt_truncated: boolean;
  source_row: number;
  source_count: number;
};
type Inspection = {
  build_id: string;
  entity_count: number;
  relation_count: number;
  entities: (Item | null)[];
  relations: (Item | null)[];
};

export function GraphInspection({ id, build, canCancel, disabled }: { id: string; build: string; canCancel: boolean; disabled: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const narrow = useMediaQuery("(max-width: 64rem)");
  const [open, setOpen] = useState(false);
  return <>
    <Button ref={button} type="button" variant="secondary" icon={FileSearch} disabled={disabled} onClick={() => setOpen(true)}>
      {t("knowledgeBases.graph.inspect")}
    </Button>
    <SideSheet side={narrow ? "bottom" : "right"} open={open} size="md" title={t("knowledgeBases.graph.inspection")}
      closeLabel={t("wiki.search.closeDetail")} onClose={() => setOpen(false)} initialFocus="dialog" returnFocusRef={button}>
      {open && <InspectionContents id={id} build={build} canCancel={canCancel} />}
    </SideSheet>
  </>;
}

function InspectionContents({ id, build, canCancel }: { id: string; build: string; canCancel: boolean }) {
  const prefix = useId();
  const [tab, setTab] = useState<"entities" | "relations">("entities");
  const url = graphPath(id) + "/builds/" + encodeURIComponent(build) + "/inspection";
  const query = useQuery({
    queryKey: [url], gcTime: 0, retry: false, refetchOnMount: "always", refetchOnWindowFocus: "always",
    queryFn: async ({ signal }) => {
      const data = await request<Inspection>(url, { signal });
      if (data.build_id !== build) throw new Error(t("knowledgeBases.graph.inspectionError"));
      return data;
    },
  });
  if (isOutdatedReview(query.error)) return <div className="min-h-0 overflow-auto p-4">
    <GraphReviewNotice canCancel={canCancel} />
  </div>;
  const data = query.data;
  return <>
    {query.isError ? <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.inspectionError")}
      onRetry={() => void query.refetch()} retrying={query.isFetching} /> :
      query.isFetching || !data ? <TimedLoadingState operationKey={url} label={t("knowledgeBases.graph.inspectionLoading")}>
        <ListSkeleton rows={3} /></TimedLoadingState> : <>
        <p className="px-4 py-3 text-sm text-fg-muted">{t("knowledgeBases.graph.inspectionHint")}</p>
        <Tabs idPrefix={prefix} value={tab} onChange={(next) => setTab(next === "relations" ? "relations" : "entities")} ariaLabel={t("knowledgeBases.graph.inspection")} items={[
          { id: "entities", label: t("knowledgeBases.graph.inspectionEntities"), count: data.entity_count },
          { id: "relations", label: t("knowledgeBases.graph.inspectionRelations"), count: data.relation_count },
        ]} />
        <TabPanel key={tab} idPrefix={prefix} id={tab} value={tab} className="min-h-0 flex-1 overflow-auto p-4 text-sm">
          <Items items={data[tab]} total={tab === "entities" ? data.entity_count : data.relation_count} />
        </TabPanel>
      </>}
  </>;
}

function Items({ items, total }: { items: (Item | null)[]; total: number }) {
  if (!items.length) return <EmptyState title={t("knowledgeBases.graph.inspectionEmpty")} />;
  return <div className="space-y-2 break-words">
    {items.length < total && <p className="text-fg-muted">
      {t("knowledgeBases.graph.inspectionSample", { count: items.length, total })}
    </p>}
    {items.map((item, index) => !item ?
      <p key={index} className="text-fg-muted">{t("knowledgeBases.graph.inspectionMasked")}</p> :
      <Disclosure summaryProps={{ "data-surface-tint-hover": "neutral" }} key={index} summary={item.title}
      description={[item.type_name || t("knowledgeBases.graph.trial.untyped"),
        t(`knowledgeBases.graph.inspectionReason.${item.reason ?? "allowed"}`)].join(" ・ ")}>
      <p className="mb-2 text-xs text-fg-muted">{t("knowledgeBases.graph.inspectionSource", {
        row: item.source_row, count: item.source_count,
      })}</p>
      <p className="whitespace-pre-wrap break-all">{item.excerpt}</p>
      {item.excerpt_truncated && <p className="mt-2 text-xs text-fg-muted">{t("knowledgeBases.graph.inspectionExcerpt")}</p>}
    </Disclosure>)}
  </div>;
}
