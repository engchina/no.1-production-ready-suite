import { Banner, Button, ListSkeleton, SideSheet, TimedLoadingState, useMediaQuery } from "@production-ready/ui";
import { useQuery } from "@tanstack/react-query";
import { ApiErrorState } from "@/components/StateViews";
import type { GovernanceItem } from "@/components/graph-search/GraphGovernance";
import { request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { graphPath } from "./kb-graph";

type Conflict = {
  kind: "node" | "edge";
  label: string;
  reason: "MISSING" | "AMBIGUOUS" | "CONFIG_CHANGED" | "MANUAL_REVIEW" | "REVALIDATE";
  candidates: { item_id: string; label: string }[];
};
type Preview = { build_id: string; conflicts?: Conflict[]; review_incomplete?: boolean; partial: boolean };

export function GraphReviewConflicts({ id, build, close, select }: {
  id: string; build: string; close: () => void; select: (item: GovernanceItem) => void;
}) {
  const narrow = useMediaQuery("(max-width: 64rem)");
  const url = graphPath(id) + "/governance/rematch";
  const query = useQuery({
    queryKey: [url, build], retry: false, gcTime: 0,
    queryFn: ({ signal }) => request<Preview>(url, { signal }),
  });
  const data = query.data;
  const stale = data && data.build_id !== build;
  const incomplete = data && (data.review_incomplete || data.partial || !data.conflicts);
  return <SideSheet side={narrow ? "bottom" : "right"} open size="md" title={t("graph.conflicts.title")}
    closeLabel={t("wiki.search.closeDetail")} onClose={close} initialFocus="dialog">
    <div className="min-h-0 space-y-4 overflow-auto break-all p-4 text-sm">
      {query.isError ? <ApiErrorState error={query.error} fallback={t("graph.quality.stale")} onRetry={() => void query.refetch()} retrying={query.isFetching} /> :
        query.isFetching || !data ? <TimedLoadingState operationKey={url} label={t("knowledgeBases.graph.loading")}>
          <ListSkeleton rows={3} /></TimedLoadingState> :
          stale ? <><Banner severity="warning" title={t("graph.quality.stale")} />
            <Button variant="secondary" onClick={close}>{t("graph.quality.refresh")}</Button></> : <>
            <p className="text-fg-muted">{t("graph.conflicts.scope")}</p>
            {incomplete && <Banner severity="warning" title={t("graph.conflicts.incomplete")} />}
            {!incomplete && !data.conflicts?.length && <p>{t("graph.conflicts.empty")}</p>}
            {!!data.conflicts?.length && <p className="text-fg-muted">{t("graph.conflicts.hint")}</p>}
            {data.conflicts?.map((row, index) => <article key={index} className="space-y-2 border-t border-border pt-3">
              <p className="text-xs text-fg-muted">{t(row.kind === "node" ? "graph.entity" : "graph.relations")}</p>
              <h3 className="font-semibold">{row.label}</h3>
              <p>{t(`graph.conflicts.${row.reason}`)}</p>
              {row.candidates.map((candidate, i) => <Button key={candidate.item_id} type="button" variant="secondary" wrap
                className="w-full justify-start" onClick={() => select({
                  build_id: build, item_id: candidate.item_id, kind: row.kind, label: candidate.label,
                })}>
                <span className="min-w-0 break-all text-left">
                  <span className="block text-xs text-fg-muted">{t("graph.conflicts.candidate", { index: i + 1 })}</span>
                  {candidate.label}
                </span>
              </Button>)}
            </article>)}
          </>}
    </div>
  </SideSheet>;
}
