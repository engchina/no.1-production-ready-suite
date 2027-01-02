import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ListRestart, RefreshCw } from "lucide-react";
import { MessageText, Banner, Button, CombinedBanner, Card, CardContent, CardHeader, CardTitle, DataTable, DEFAULT_PAGE_SIZE, FormStatus, INFORMATION_TABLE_VISIBLE_ROWS, SideSheet, ListToolbar, Pagination, SelectField, Skeleton, TimedLoadingState, useConfirm, usePagination } from "@production-ready/ui";

import { OperationErrorBanner } from "@/components/OperationErrorBanner";
import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { api, type IngestionJobPhase, type LanguagePackReleaseComparison } from "@/lib/api";
import { t } from "@/lib/i18n";
import { formatNumber } from "@production-ready/system-settings/rag-screens/lib/format";
import { listCountLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { useSelection } from "@/lib/useSelection";
import { LanguagePackComparison } from "@/components/settings/LanguagePackHistoryCard";
import { canStartFrom, phaseLabelKey } from "./DocumentWorkspace.logic";
import { ALL_START_PHASES, isUnreadableReleaseError, startPhaseForUnreadable } from "./LanguagePackUnreadable.logic";

export function LanguagePackBulkReprocess({ count, disabled, expectedReleaseId, loadDocumentIds }: { /** 選択中の文書の数（開くボタンに添える）。 */ count: number; disabled: boolean; expectedReleaseId?: string; loadDocumentIds: () => Promise<string[]> }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const selection = useSelection<string>();
  const [open, setOpen] = useState(false);
  const [chosenPhase, setPhase] = useState<IngestionJobPhase | "">("");
  const [reviewedKey, setReviewedKey] = useState<string | null>(null);
  const [size, setSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const prepare = useMutation({ mutationFn: async () => api.prepareLanguagePackReprocessing(await loadDocumentIds(), expectedReleaseId!), onSuccess: () => selection.clear() });
  const rows = prepare.data?.targets ?? [];
  const paging = usePagination(rows, size);
  const selectedRows = rows.filter(row => selection.isSelected(`${row.document_id}:${row.recipe_id}`));
  // 設定が変わった対象は、その設定の工程より後から始められない（backend の判定。#7700）。
  const blockedRows = (start: IngestionJobPhase) => selectedRows.filter(row => !canStartFrom(start, row.latest_start_phase));
  const blockedReason = (start: IngestionJobPhase) => {
    const [first, ...others] = blockedRows(start);
    if (!first) return undefined;
    const name = `${first.file_name} / ${t("documents.recipes.name", { slot: first.slot_no })}`;
    return others.length ? t("settings.language.release.startBlockedMany", { name, count: others.length }) : t("settings.language.release.startBlocked", { name });
  };
  const phase = chosenPhase && blockedRows(chosenPhase).length === 0 ? chosenPhase : "";
  const usedReleaseIds = [...new Set(selectedRows.flatMap(row => row.used_release_id ? [row.used_release_id] : []))].sort();
  const reviewKey = JSON.stringify([prepare.data?.current_release.id, selectedRows.map(row => [row.document_id, row.recipe_id, row.config_revision])]);
  const comparisons = useQuery({ queryKey: ["language-pack-bulk-comparisons", prepare.data?.current_release.id, usedReleaseIds], enabled: reviewedKey === reviewKey && selectedRows.length > 0, retry: false, queryFn: async () => {
    // 同じ使用版はまとめ、原文の比較を一度に大量送信しない。
    const results: LanguagePackReleaseComparison[] = [];
    const unreadableIds: string[] = [];
    for (const id of usedReleaseIds) {
      try {
        results.push(await api.compareLanguagePackReleases(id, prepare.data!.current_release.id));
      } catch (error) {
        // 現在の契約で読めない版は比較できない。送信は止めず、その行を抽出から再処理する。
        if (!isUnreadableReleaseError(error)) throw error;
        unreadableIds.push(id);
      }
    }
    return { results, unreadableIds };
  } });
  const unreadableIds = new Set(comparisons.data?.unreadableIds ?? []);
  const isUnreadableRow = (row: { used_release_id: string | null }) => row.used_release_id !== null && unreadableIds.has(row.used_release_id);
  const unreadableRows = selectedRows.filter(isUnreadableRow);
  const reviewed = reviewedKey === reviewKey && comparisons.isSuccess && !comparisons.isFetching;
  const execute = useMutation({ mutationFn: async () => {
    if (!prepare.data || !phase) throw new Error(t("settings.language.release.selectPhase"));
    return api.enqueueLanguagePackReprocessing(prepare.data.current_release.id, rows.filter(row => selection.isSelected(`${row.document_id}:${row.recipe_id}`)).map(row => ({ document_id: row.document_id, recipe_id: row.recipe_id, phase: isUnreadableRow(row) ? startPhaseForUnreadable(phase) : phase, expected_config_revision: row.config_revision })));
  }, onSuccess: () => { void qc.invalidateQueries({ queryKey: ["documents"] }); selection.clear(); } });
  const submit = async () => {
    const targets = rows.filter(row => selection.isSelected(`${row.document_id}:${row.recipe_id}`));
    if (!phase || !prepare.data || !targets.length || !reviewed) return;
    const forced = targets.filter(isUnreadableRow).length;
    const description = t("settings.language.release.bulkConfirm", { documents: new Set(targets.map(row => row.document_id)).size, recipes: targets.length, version: prepare.data.current_release.version, phase: t(phaseLabelKey(phase)) });
    const ok = await confirm({ title: t("settings.language.release.reprocessTitle"), description: forced ? `${description} ${t("settings.language.release.unreadableBulkConfirm", { count: forced, phase: t(phaseLabelKey(startPhaseForUnreadable(phase))) })}` : description, confirmLabel: t("flow.reprocess.confirm"), tone: "warning" });
    if (ok) execute.mutate();
  };
  return <>
    <Button variant="secondary" size="sm" icon={ListRestart} disabled={disabled || !expectedReleaseId || execute.isPending} aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(true); if (!prepare.data) { execute.reset(); prepare.mutate(); } }}>{`${t("settings.language.release.prepareTargets")} (${formatNumber(count)})`}</Button>
    <SideSheet open={open} onClose={() => setOpen(false)} side="right" size="wide" initialFocus="dialog" title={t("settings.language.release.prepareTargets")} closeLabel={t("common.dismiss")} bodyClassName="flex min-h-0 flex-col overflow-hidden" data-testid="language-pack-bulk-reprocess">
    <div className="min-h-0 flex-1 space-y-block overflow-y-auto">
    {prepare.isPending ? <TimedLoadingState label={t("settings.language.release.loadingTargets")} operationKey="language-reprocessing-targets"><Skeleton className="h-32 w-full" /></TimedLoadingState> : null}
    <OperationErrorBanner error={prepare.isError ? prepare.error : null} operation={t("settings.language.release.prepareError")} onRetry={() => prepare.mutate()} testId="language-pack-bulk-prepare-error" />
    {prepare.data ? <Card>
      <CardHeader><CardTitle>{t("settings.language.release.selectRecipes")}</CardTitle></CardHeader>
      <CardContent>
        <p className="text-sm">{t("settings.language.release.current", { version: prepare.data.current_release.version })}</p>
        {prepare.data.unavailable_count ? <Banner severity="warning" title={t("settings.language.release.unavailable", { count: prepare.data.unavailable_count })}>{t("settings.language.release.unavailableHelp")}</Banner> : null}
        <ListToolbar count={{ total: rows.length, labels: listCountLabels() }} />
        <DataTable ariaLabel={t("settings.language.release.selectRecipes")} rows={paging.pageItems} getRowKey={(row) => `${row.document_id}:${row.recipe_id}`} stickyHeader visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} columns={[
          { key: "select", header: <input type="checkbox" aria-label={t("fileList.selectAllAria")} checked={paging.pageItems.length > 0 && paging.pageItems.every(row => selection.isSelected(`${row.document_id}:${row.recipe_id}`))} onChange={() => selection.toggleAll(paging.pageItems.map(row => `${row.document_id}:${row.recipe_id}`))} disabled={execute.isPending} />, render: row => <input type="checkbox" aria-label={`${t("fileList.selectRowAria")} ${row.file_name} ${t("documents.recipes.name", { slot: row.slot_no })}`} checked={selection.isSelected(`${row.document_id}:${row.recipe_id}`)} onChange={() => selection.toggle(`${row.document_id}:${row.recipe_id}`)} disabled={execute.isPending} /> },
          { key: "document", header: t("fileList.col.fileName"), rowHeader: true, render: row => row.file_name },
          { key: "recipe", header: t("settings.language.release.recipe"), render: row => `${t("documents.recipes.name", { slot: row.slot_no })} / r${row.config_revision}` },
        ]} />
        <Pagination page={paging.page} totalPages={paging.totalPages} onPageChange={paging.setPage} range={paging.range} pageSize={size} onPageSizeChange={setSize} pageSizeOptions={[10,25,50,100]} />
        <div><Button variant="secondary" disabled={selection.count === 0 || execute.isPending} onClick={() => setReviewedKey(reviewKey)}>{t("settings.language.release.reviewSelected")}</Button></div>
        {reviewedKey === reviewKey && comparisons.isPending && selection.count > 0 ? <TimedLoadingState label={t("settings.language.history.loading")} operationKey="language-bulk-diff"><Skeleton className="h-20 w-full" /></TimedLoadingState> : null}
        {reviewedKey === reviewKey && comparisons.isError ? <ApiErrorState error={comparisons.error} fallback={t("settings.language.history.loadError")} onRetry={() => void comparisons.refetch()} /> : null}
        {reviewed ? <>{/* 見比べた結果の案内は 1 つの枠（messaging.md §3.4.3。#5183）。 */}<CombinedBanner items={[
          selectedRows.some(row => !row.used_release_id) ? { id: "unrecorded", severity: "warning", title: t("settings.language.release.relation.unrecorded"), children: t("settings.language.release.unrecordedHelp") } : null,
          unreadableRows.length ? { id: "unreadable", severity: "warning", title: t("settings.language.release.unreadableBulkTitle", { count: unreadableRows.length }), children: <div className="space-y-action">
            <p><MessageText text={t("settings.language.release.unreadableBulkHelp")} /></p>
            <p className="break-words text-xs">{unreadableRows.map(row => `${row.file_name} / ${t("documents.recipes.name", { slot: row.slot_no })}`).join("、")}</p>
          </div> } : null,
        ]} />{comparisons.data?.results.map(comparison => <section key={comparison.before_id} className="space-y-block" aria-label={t("settings.language.release.diff")}>
          <div className="space-y-text">
            <h3 className="text-sm font-semibold">{t("settings.language.release.sameVersionTargets", { count: selectedRows.filter(row => row.used_release_id === comparison.before_id).length })}</h3>
            <p className="break-words text-xs text-fg-muted">{selectedRows.filter(row => row.used_release_id === comparison.before_id).map(row => `${row.file_name} / ${t("documents.recipes.name", { slot: row.slot_no })}`).join("、")}</p>
          </div>
          <LanguagePackComparison comparison={comparison} />
        </section>)}</> : null}
        <SelectField id="language-bulk-start-phase" label={t("settings.language.release.startPhase")} value={phase} required options={[{ value: "", label: t("settings.language.release.selectPhase") }, ...ALL_START_PHASES.map(value => { const reason = blockedReason(value); return { value, label: t(phaseLabelKey(value)), disabled: reason !== undefined, disabledReason: reason }; })]} onValueChange={value => setPhase(value as IngestionJobPhase)} disabled={execute.isPending} />
        <p className="text-xs text-fg-muted">{t("settings.language.release.processingHelp")}</p>
      </CardContent>
    </Card> : null}
    </div>
    {prepare.data ? <div className="shrink-0 space-y-block border-t border-border pt-block">        <Button icon={RefreshCw} variant="secondary" loading={execute.isPending} disabled={!phase || selection.count === 0 || !reviewed} onClick={() => void submit()}>{t("flow.reprocess.confirm")} ({selection.count})</Button>
        <OperationErrorBanner error={execute.isError ? execute.error : null} operation={t("settings.language.release.reprocessError")} testId="language-pack-bulk-reprocess-error" />
        {execute.data ? <><FormStatus tone={execute.data.rejected_count ? "warning" : "success"} message={t("settings.language.release.bulkResult", { accepted: execute.data.accepted_count, rejected: execute.data.rejected_count })} />{execute.data.items.filter(item => item.outcome === "rejected").map(item => <p key={`${item.document_id}:${item.recipe_id}`} className="text-sm text-fg-muted">{rows.find(row => row.document_id === item.document_id && row.recipe_id === item.recipe_id)?.file_name ?? item.document_id}: {item.reason}</p>)}</> : null}
</div> : null}
    </SideSheet>
  </>;
}
