import { Banner, Button, Skeleton, StatusBadge } from "@production-ready/ui";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { ApiErrorState } from "@/components/StateViews";
import { request } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { graphPath, type Build } from "./kb-graph";

type Overview = {
  published: {
    generation: number; config_revision: number; published_at: string;
    document_count: number | null; node_count: number | null; edge_count: number | null;
  } | null;
  ready_count: number; document_count: number;
  added_count: number | null; removed_count: number | null; changed_count: number | null;
  change_reasons: ("CONTENT" | "MEMBERSHIP" | "CONFIG" | "MANIFEST")[];
  active_build: Build | null;
};

function count(value: number | null) {
  return value == null ? t("knowledgeBases.graph.unknown") : t("knowledgeBases.graph.overview.count", { value });
}

export function GraphOverview({ id, revision }: { id: string; revision: number }) {
  const query = useQuery({
    queryKey: ["kb-graph-overview", id, revision],
    queryFn: ({ signal }) => request<Overview>(`${graphPath(id)}/overview`, { signal }),
    retry: false,
    refetchOnMount: "always",
    refetchInterval: ({ state }) => state.data?.active_build && state.data.active_build.state !== "REVIEW" ? 5000 : false,
  });
  if (query.isPending) return <Skeleton className="h-24 w-full" />;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.overview.error")} onRetry={() => void query.refetch()} />;
  const { published, change_reasons: changes, active_build: active } = query.data;
  const stats = [
    [t("knowledgeBases.graph.overview.current"), t("knowledgeBases.graph.overview.ready", { ready: query.data.ready_count, total: query.data.document_count })],
    ...(published ? [
      [t("knowledgeBases.graph.overview.release"), formatDateTime(published.published_at)],
      [t("knowledgeBases.graph.overview.revision"), String(published.config_revision)],
      [t("knowledgeBases.graph.overview.documents"), count(published.document_count)],
      [t("knowledgeBases.graph.overview.entities"), count(published.node_count)],
      [t("knowledgeBases.graph.overview.relations"), count(published.edge_count)],
    ] : []),
  ];
  return <section aria-label={t("knowledgeBases.graph.overview.title")} className="space-y-3 rounded-lg border border-border p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="text-sm font-semibold">{t("knowledgeBases.graph.overview.title")}</h3>
      {published ? <StatusBadge icon variant="success" label={t("knowledgeBases.graph.overview.live", { version: published.generation })} />
        : <StatusBadge icon variant="neutral" label={t("knowledgeBases.graph.overview.empty")} />}
      {active && <StatusBadge icon variant={active.state === "REVIEW" ? "warning" : "info"} label={t(`knowledgeBases.graph.state.${active.state}`)} />}
      <Button size="sm" className="ml-auto" variant="secondary" icon={RefreshCw} loading={query.isFetching}
        onClick={() => void query.refetch()}>{t("knowledgeBases.graph.overview.refresh")}</Button>
    </div>
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {stats.map(([label, value]) => <div key={label}>
        <dt className="text-xs text-fg-muted">{label}</dt>
        <dd className="tnum mt-1 text-sm font-medium">{value}</dd>
      </div>)}
    </dl>
    {published && changes.length > 0 && <Banner severity="warning" title={t("knowledgeBases.graph.overview.changed", {
      changes: changes.map((reason) => t(`knowledgeBases.graph.overview.${reason}`)).join("・"),
    })}>{t("knowledgeBases.graph.overview.hint", {
      added: count(query.data.added_count), removed: count(query.data.removed_count), changed: count(query.data.changed_count),
    })}</Banner>}
  </section>;
}
