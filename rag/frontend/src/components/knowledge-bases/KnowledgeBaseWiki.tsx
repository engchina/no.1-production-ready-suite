import { MessageText, Button, Card, CardContent, CardHeader, CardTitle, DataTable, Disclosure, FormSkeleton, FormStatus, INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS, OffsetPagination, PAGE_SIZE_OPTIONS, StatusBadge, TimedLoadingState, type StatusVariant } from "@production-ready/ui";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CircleCheck, Clock, FileText, History, Hourglass, type LucideIcon } from "lucide-react";

import { DataLoadFailure } from "@production-ready/system-settings/rag-screens/DataLoadStates";
import { useAuth } from "@/components/security/AuthProvider";
import { api, type KnowledgeBaseWikiData, type KnowledgeBaseWikiDocument, type Page } from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { useClientListPaging } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { operationErrorMessage } from "@/lib/operation-error";
import { paginationLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { CAPABILITY_PERMISSIONS } from "@/lib/permissions";
import { KnowledgeBaseGraphView } from "./KnowledgeBaseGraphView";

/** 構築状態の並び（凡例と一覧の表示の順）と、バッジの形。色だけにしないよう状態ごとにアイコンも変える。 */
const WIKI_STATUSES: { status: string; variant: StatusVariant; icon: LucideIcon | true }[] = [
  { status: "READY", variant: "success", icon: CircleCheck },
  { status: "RUNNING", variant: "info", icon: Hourglass },
  { status: "QUEUED", variant: "neutral", icon: Clock },
  { status: "STALE", variant: "warning", icon: History },
  { status: "NOT_BUILT", variant: "neutral", icon: true },
  { status: "FAILED", variant: "danger", icon: true },
];

function WikiStatusBadge({ status, count }: { status: string; count?: number }) {
  const badge = WIKI_STATUSES.find((item) => item.status === status) ?? WIKI_STATUSES[4];
  const label = t(`wiki.status.${badge.status}` as I18nKey);
  return <StatusBadge variant={badge.variant} icon={badge.icon} label={count == null ? label : t("wiki.legendItem", { label, count })} />;
}

/** 待機・構築中の文書の数。 */
function activeCount(data: KnowledgeBaseWikiData | undefined): number {
  const counts = data?.counts ?? {};
  return (counts.QUEUED ?? 0) + (counts.RUNNING ?? 0);
}

function failureReason(code: string | null | undefined): string {
  if (!code) return "—";
  const key = `wiki.failure.${code}`;
  // 未知のコードは汎用の説明にする（backend が理由を足しても画面が壊れない）。
  return t((["timeout", "build_failed", "authorization_changed"].includes(code) ? key : "wiki.failure.build_failed") as I18nKey);
}

/** KB の Wiki の構築の操作（#7162）と、所属文書の構築状態（#5466）と、最下部の Wiki の図（#5502）。 */
export function KnowledgeBaseWiki({ id, name, editable }: { id: string; name: string; editable: boolean }) {
  const cache = useQueryClient();
  const canBuild = useAuth().hasPermission(CAPABILITY_PERMISSIONS.wikiBuild);
  // 文書ごとの状態は server 側で名前の順にページングする。表示件数とページは KB ごとに保つ。
  const paging = useClientListPaging("knowledgeBases.wikiDocumentsPaging", id);
  const limit = paging.pageSize;
  const offset = (paging.page - 1) * limit;
  const key = ["knowledge-base-wiki", id, offset, limit];
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.getKnowledgeBaseWiki(id, offset, limit),
    placeholderData: keepPreviousData,
    // 構築は背景で進むので、待機・構築中の文書がある間は短い間隔で読み直す。無い間も、取込を終えた
    // 文書が対象に入り、ボタンを押せるようになるよう、長い間隔で読み直す（構築は始めない）。
    refetchInterval: (current) => (activeCount(current.state.data) > 0 ? 5000 : 30000),
  });
  const build = useMutation({
    mutationFn: () => api.buildKnowledgeBaseWiki(id, offset, limit),
    // 応答は待機に入れた後の状態。押した直後に件数と一覧が変わる。
    onSuccess: (data) => cache.setQueryData(key, data),
  });
  const data = query.data;
  const counts = data?.counts ?? {};
  const failed = counts.FAILED ?? 0;
  const ready = counts.READY ?? 0;
  const total = data?.documents?.total ?? 0;
  const targets = (counts.NOT_BUILT ?? 0) + (counts.STALE ?? 0) + failed;
  const progressLabel = failed > 0 ? t("wiki.progressFailed", { ready, total, failed }) : t("wiki.progress", { ready, total });
  return <Card data-testid="knowledge-base-wiki">
    <CardHeader><CardTitle className="flex items-center gap-2 text-base"><BookOpen className="size-4 text-fg-muted" aria-hidden />{t("wiki.title")}</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      {!data && query.isPending ? <TimedLoadingState label={t("wiki.loading")}><FormSkeleton fields={1} actions={false} /></TimedLoadingState> : null}
      {!data && query.isError ? <DataLoadFailure error={query.error} fallback={t("wiki.loadError")} onRetry={() => void query.refetch()} retrying={query.isFetching} /> : null}
      {data ? <>
        <div className="space-y-2">
          <div id={`wiki-build-help-${id}`} className="space-y-1 text-xs text-fg-muted">
            <p>{t("wiki.buildHelp")}</p>
            {canBuild ? null : <p>{t("wiki.buildDenied")}</p>}
            {total > 0 ? <p className="tnum"><MessageText text={targets > 0 ? t("wiki.buildTargets", { count: targets }) : t(activeCount(data) > 0 ? "wiki.buildActive" : "wiki.buildNoTargets")} /></p> : null}
          </div>
          <div>
            <Button variant="secondary" size="sm" icon={BookOpen} aria-describedby={`wiki-build-help-${id}`} loading={build.isPending} disabled={!editable || !canBuild || (targets === 0 && !build.isPending)} onClick={() => build.mutate()}>{t("wiki.build")}</Button>
          </div>
          {build.data?.queued_count ? <FormStatus tone="success" message={t("wiki.buildQueued", { count: build.data.queued_count })} /> : null}
          {build.isError ? <FormStatus tone="danger" message={operationErrorMessage(build.error, t("wiki.buildError"))} /> : null}
        </div>
        {total === 0 ? <p className="text-sm text-fg-muted">{t("wiki.empty")}</p> : (
          <div className="space-y-2 rounded-md border border-border bg-surface-sunken px-3 py-2" data-testid="knowledge-base-wiki-progress">
            <p aria-live="polite" className="tnum text-xs font-medium text-fg">{progressLabel}</p>
            <progress className="h-2 w-full" value={ready} max={total} aria-label={progressLabel} />
            <ul aria-label={t("wiki.legend")} className="flex flex-wrap gap-1.5">
              {WIKI_STATUSES.filter(({ status }) => (counts[status] ?? 0) > 0).map(({ status }) => <li key={status}><WikiStatusBadge status={status} count={counts[status]} /></li>)}
            </ul>
          </div>
        )}
        {total > 0 && data.documents ? <WikiDocuments page={data.documents} paging={paging} expanded={failed > 0 || !build.isIdle} /> : null}
      </> : null}
      {/* Wiki の図はカードの最下部に常に置く。構築の状態の読み込みと別に、開いたときだけ読む（#5502）。 */}
      <KnowledgeBaseGraphView knowledgeBaseId={id} name={name} />
    </CardContent>
  </Card>;
}

/**
 * 文書ごとの構築状態。失敗があるとき・構築を始めた後は開いた状態で出す（構築し直して失敗が待機に
 * 変わっても畳まず、変わった行を見せ続ける）。表は状態色の面に置かず、失敗は行の状態と理由・進捗の件数で示す。
 */
function WikiDocuments({ page, paging, expanded }: { page: Page<KnowledgeBaseWikiDocument>; paging: ReturnType<typeof useClientListPaging>; expanded: boolean }) {
  return <Disclosure
    key={expanded ? "expanded" : "collapsed"}
    defaultOpen={expanded}
    surface="sunken"
    icon={FileText}
    summary={t("wiki.documents.title")}
    meta={<span className="tnum text-xs text-fg-muted">{t("wiki.documents.count", { count: page.total })}</span>}
    data-testid="knowledge-base-wiki-documents"
  >
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <DataTable<KnowledgeBaseWikiDocument>
        stickyHeader
        visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
        rows={page.items}
        getRowKey={(row) => row.document_id}
        ariaLabel={t("wiki.documents.title")}
        rowProps={() => ({ "data-testid": "knowledge-base-wiki-document", className: INFORMATION_TABLE_ROW_CLASS })}
        columns={[
          { key: "file_name", header: t("wiki.documents.column.file"), rowHeader: true, className: "min-w-[10rem] break-all font-medium text-fg", render: (row) => row.file_name || row.document_id },
          { key: "status", header: t("wiki.documents.column.status"), className: "whitespace-nowrap", render: (row) => <WikiStatusBadge status={row.status} /> },
          { key: "failure", header: t("wiki.documents.column.failure"), className: "min-w-[12rem] break-words text-xs text-fg-muted", render: (row) => failureReason(row.failure_code) },
          { key: "updated_at", header: t("wiki.documents.column.updated"), className: "tnum whitespace-nowrap text-xs text-fg-muted", render: (row) => (row.updated_at ? formatDateTime(row.updated_at) : "—") },
        ]}
      />
      <OffsetPagination
        total={page.total}
        offset={page.offset}
        limit={page.limit}
        count={page.items.length}
        onPageChange={(next) => paging.onPageChange(next)}
        onPageSizeChange={paging.onPageSizeChange}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        ariaLabel={t("wiki.documents.pagination")}
        labels={paginationLabels()}
      />
    </div>
  </Disclosure>;
}
