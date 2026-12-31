import {
  ApiErrorState,
  Button,
  type DataTableColumn,
  EmptyState,
  FormStatus,
  IdentifierText,
  ListToolbar,
  MessageText,
  PAGE_SIZE_OPTIONS,
  PagedDataTable,
  SearchableSelectField,
  SearchField,
  SideSheet,
  Skeleton,
  StatusBadge,
  TimedLoadingState,
  apiErrorMessage,
  matchesQuery,
  useConfirm,
} from "@production-ready/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRightLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { endOfSupportStatus } from "./endOfSupport";
import { searchableSelectLabels, t } from "./messages";
import {
  MODEL_SETTINGS_QUERY_KEY,
  type EnterpriseAiConfiguredModel,
  type ModelSettingsApi,
  type ModelUsageItem,
  type ModelUsageRef,
  type ModelUsageSwitchResult,
} from "./types";

type UsageRow = ModelUsageItem & {
  result?: ModelUsageSwitchResult;
  /** 切り替えが済んだか、この場所ではもう使っていない（結果だけを残す）。 */
  gone?: boolean;
};

/** 回答に使わない全体の既定（`default_model` の ID）。 */
const NOT_FOR_ANSWERS = new Set(["default_vision_model_id", "default_judge_model_id"]);

const usageKey = (item: ModelUsageRef) => JSON.stringify([item.kind, item.id, item.model_id]);
const switchable = (row: UsageRow) => !row.gone && !row.blocked_reason;

/**
 * 登録モデルを使っている所の一覧と、後継への切り替え（#7235）。
 *
 * - 一覧はこのモデルと、登録に無いモデルを指定したままの所
 * - 「まとめて切り替える」は対象・後継・ボタンを 1 つの枠に置く。結果は 1 件ずつ「状態」に出し、失敗した所は
 *   選んだまま残す（もう一度押せばやり直せる）
 * - 「手動で変更する」はまとめて切り替えられない所。同じ理由は一覧の上に 1 回だけ出し、名前から直す画面へ移る（#7430）
 * - 開くたびに `key` で作り直す（前の選択と結果を残さない）
 */
export function ModelUsageSheet({
  api,
  modelId,
  models,
  today,
  unsaved,
  open,
  onClose,
  onSwitched,
  usageHref,
}: {
  api: ModelSettingsApi;
  modelId: string;
  /** 保存済みの登録モデル。 */
  models: EnterpriseAiConfiguredModel[];
  today: string | undefined;
  /** モデル設定に未保存の変更がある（切り替えた後に読み直すので、切り替えない）。 */
  unsaved: boolean;
  open: boolean;
  onClose: () => void;
  /** 1 件以上を切り替えた後。設定を読み直し終わるまで待つ。 */
  onSwitched: () => Promise<void>;
  /** 使っている所を直す画面の URL（製品の経路）。無ければ名前だけを出す。 */
  usageHref?: (item: ModelUsageItem) => string | undefined;
}) {
  const confirm = useConfirm();
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [successor, setSuccessor] = useState("");
  const [results, setResults] = useState<ReadonlyMap<string, UsageRow>>(new Map());
  const [search, setSearch] = useState("");
  const statusRef = useRef<HTMLDivElement>(null);
  const query = useQuery({
    queryKey: [...MODEL_SETTINGS_QUERY_KEY, "usages", modelId],
    queryFn: ({ signal }) => api.listModelUsages(modelId, { signal }),
    enabled: open && Boolean(modelId),
  });
  const current: UsageRow[] = (query.data?.items ?? []).map((item) => ({
    ...item,
    result: results.get(usageKey(item))?.result,
  }));
  const currentKeys = new Set(current.map(usageKey));
  const rows = [
    ...current,
    ...[...results].filter(([key]) => !currentKeys.has(key)).map(([, row]) => ({ ...row, gone: true })),
  ];
  // 切り替えの結果がある所は、手で直す所に変わっても、結果を出した一覧に残す。
  const manual = rows.filter((row) => row.blocked_reason && !row.result && !row.gone);
  const batch = rows.filter((row) => !manual.includes(row));
  const reasons = new Set(manual.map((row) => row.blocked_reason));
  const matched = manual.filter((row) => matchesQuery(search, row.name));
  const selectable = batch.filter(switchable);
  const selected = selectable.filter((row) => !excluded.has(usageKey(row)));

  const mutation = useMutation({
    mutationFn: async (targets: UsageRow[]) => {
      const data = await api.switchModelUsages({
        model_id: modelId,
        successor_model_id: successor,
        items: targets.map(({ kind, id, model_id }) => ({ kind, id, model_id })),
      });
      const byKey = new Map(data.results.map((result) => [usageKey(result), result]));
      setResults((previous) => {
        const next = new Map(previous);
        for (const row of targets) next.set(usageKey(row), { ...row, result: byKey.get(usageKey(row)) });
        return next;
      });
      if (data.results.some((result) => result.status === "switched")) await onSwitched();
      await query.refetch();
      return data.results;
    },
  });
  const failed = mutation.data?.filter((result) => result.status === "failed").length ?? 0;
  const done = (mutation.data?.length ?? 0) - failed;

  // 切り替えた後は対象が無くなってボタンを押せなくなるので、結果へフォーカスを移す（buttons.md §8）。
  useEffect(() => {
    if (mutation.isSuccess && selectable.length === 0) statusRef.current?.focus();
  }, [mutation.isSuccess, selectable.length]);

  const visionOf = (id: string) => models.find((model) => model.model_id === id)?.vision_enabled ?? false;
  const nameOf = (id: string) => models.find((model) => model.model_id === id)?.display_name.trim() || id;

  const submit = async () => {
    // 影響は 1 文にまとめ、失うもの（画像）だけを 2 文目にする（messaging.md §4.4）。
    const notes = [...new Set(selected.map((row) => row.switch_note).filter(Boolean))].join("、");
    // 選んだモデルだけで答えるので、画像対応でなければ根拠の画像も渡らない（#3444）。
    // 既定の画像対応モデルと判定モデルは、回答に使わない。
    const losesImages =
      visionOf(modelId) &&
      !visionOf(successor) &&
      selected.some((row) => row.model_id === modelId && !NOT_FOR_ANSWERS.has(row.id));
    const ok = await confirm({
      title: t("settings.model.usage.confirmTitle", { count: selected.length, model: nameOf(successor) }),
      description:
        (notes ? t("settings.model.usage.confirmNotes", { notes }) : "") +
        (losesImages ? t("settings.model.usage.confirmNoVision") : ""),
      confirmLabel: t("settings.model.usage.confirmAction"),
      tone: "warning",
    });
    if (ok) mutation.mutate(selected);
  };

  const setSelected = (keys: string[], value: boolean) =>
    setExcluded((previous) => {
      const next = new Set(previous);
      for (const key of keys) {
        if (value) next.delete(key);
        else next.add(key);
      }
      return next;
    });

  const kindColumn: DataTableColumn<UsageRow> = {
    key: "kind_label",
    header: t("settings.model.usage.columnKind"),
    narrow: "summary",
  };
  const stateColumn: DataTableColumn<UsageRow> = {
    key: "state",
    header: t("settings.model.usage.columnState"),
    render: (row) => <UsageState row={row} reason={row.result?.message || (reasons.size > 1 || row.result ? row.blocked_reason : "")} />,
  };
  const batchColumns: DataTableColumn<UsageRow>[] = [
    {
      key: "select",
      className: "w-10",
      header: (
        <input
          type="checkbox"
          className="h-4 w-4 align-middle accent-accent-emphasis"
          aria-label={t("settings.model.usage.selectAll")}
          checked={selectable.length > 0 && selected.length === selectable.length}
          disabled={selectable.length === 0 || mutation.isPending}
          onChange={(event) => setSelected(selectable.map(usageKey), event.target.checked)}
        />
      ),
      render: (row) =>
        switchable(row) ? (
          <input
            type="checkbox"
            className="h-4 w-4 align-middle accent-accent-emphasis"
            aria-label={t("settings.model.usage.selectOne", { name: row.name })}
            checked={!excluded.has(usageKey(row))}
            disabled={mutation.isPending}
            onChange={(event) => setSelected([usageKey(row)], event.target.checked)}
          />
        ) : null,
    },
    { key: "name", header: t("settings.model.usage.columnName"), rowHeader: true, className: "min-w-28" },
    kindColumn,
    // 出すことがあるときだけ列を置く。
    ...(batch.some((row) => row.result || !row.registered) ? [stateColumn] : []),
  ];
  const manualColumns: DataTableColumn<UsageRow>[] = [
    {
      key: "name",
      header: t("settings.model.usage.columnName"),
      rowHeader: true,
      className: "min-w-28",
      render: (row) => {
        // 結果をシートの中に出すので、処理中は画面を移らせない（閉じないのと同じ）。
        const href = mutation.isPending ? undefined : usageHref?.(row);
        return href ? (
          <Link
            to={href}
            className="inline-flex min-h-6 items-center text-accent-fg underline underline-offset-2 [overflow-wrap:anywhere]"
          >
            {row.name}
          </Link>
        ) : (
          row.name
        );
      },
    },
    kindColumn,
    ...(reasons.size > 1 || manual.some((row) => !row.registered) ? [stateColumn] : []),
  ];

  return (
    <SideSheet
      open={open}
      onClose={() => {
        // 結果をシートの中に出すので、処理中は閉じない。
        if (!mutation.isPending) onClose();
      }}
      title={t("settings.model.usage.title", { model: nameOf(modelId) })}
      closeLabel={t("settings.model.usage.close")}
      side="right"
      size="wide"
      initialFocus="dialog"
      data-testid="model-usage-sheet"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-block text-sm">
        <p className="text-fg-muted">
          <MessageText
            text={
              t("settings.model.usage.otherProducts") +
              (query.data?.restricted_labels.length
                ? t("settings.model.usage.restricted", { kinds: query.data.restricted_labels.join("・") })
                : "")
            }
          />
        </p>
        {query.data ? (
          rows.length === 0 ? (
            <EmptyState title={t("settings.model.usage.empty")} />
          ) : (
            <>
              {batch.length > 0 ? (
                <section aria-labelledby="model-usage-batch-title" className="grid grid-cols-[minmax(0,1fr)] gap-action">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-block gap-y-text">
                    <h3 id="model-usage-batch-title" className="text-sm font-semibold text-fg">
                      {t("settings.model.usage.batchTitle")}
                    </h3>
                    {selectable.length > 0 ? (
                      <p className="tnum text-xs text-fg-muted">
                        {t("settings.model.usage.selected", { count: selected.length, total: selectable.length })}
                      </p>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-block rounded-md border border-border bg-surface-sunken p-frame">
                    <PagedDataTable
                      rows={batch}
                      columns={batchColumns}
                      getRowKey={usageKey}
                      ariaLabel={t("settings.model.usage.batchTitle")}
                      testId="model-usage-list"
                      // 後ろに「手動で変更する」が続くときは、行の数で止める。
                      growToViewport={manual.length === 0}
                    />
                    <div ref={statusRef} tabIndex={-1} className="min-w-0 empty:hidden">
                      {mutation.isPending ? null : mutation.isError ? (
                        <FormStatus
                          tone="danger"
                          message={apiErrorMessage(mutation.error, t("settings.model.usage.switchError"))}
                        />
                      ) : mutation.isSuccess ? (
                        <FormStatus
                          tone={failed ? "warning" : "success"}
                          message={
                            failed
                              ? t("settings.model.usage.partial", { count: done, failed })
                              : t("settings.model.usage.done", { count: done })
                          }
                        />
                      ) : unsaved ? (
                        <FormStatus tone="warning" message={t("settings.model.usage.unsaved")} />
                      ) : null}
                    </div>
                    {selectable.length > 0 ? (
                      <div
                        role="group"
                        aria-label={t("settings.model.usage.actions")}
                        className="flex min-w-0 flex-wrap items-end gap-action"
                      >
                        <SearchableSelectField
                          id="model-usage-successor"
                          label={t("settings.model.usage.successor")}
                          value={successor}
                          width="md"
                          placeholder={t("settings.model.usage.successorPlaceholder")}
                          labels={searchableSelectLabels()}
                          options={models
                            .filter((model) => model.model_id && model.model_id !== modelId)
                            .map((model) => {
                              const label = t(
                                model.vision_enabled
                                  ? "settings.model.usage.successorVision"
                                  : "settings.model.usage.successorText",
                                { model: nameOf(model.model_id) },
                              );
                              return {
                                value: model.model_id,
                                label:
                                  endOfSupportStatus(model.end_of_support_date, today)?.variant === "danger"
                                    ? t("settings.model.usage.successorExpired", { model: label })
                                    : label,
                                description: model.model_id,
                              };
                            })}
                          disabled={mutation.isPending}
                          onValueChange={setSuccessor}
                        />
                        <Button
                          type="button"
                          icon={ArrowRightLeft}
                          loading={mutation.isPending}
                          disabled={!successor || selected.length === 0 || unsaved}
                          onClick={() => void submit()}
                          data-testid="model-usage-submit"
                        >
                          {t("settings.model.usage.submit", { count: selected.length })}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : null}
              {manual.length > 0 ? (
                <section aria-labelledby="model-usage-manual-title" className="grid grid-cols-[minmax(0,1fr)] gap-action">
                  <h3 id="model-usage-manual-title" className="text-sm font-semibold text-fg">
                    {t("settings.model.usage.manualTitle")}
                  </h3>
                  {reasons.size === 1 ? (
                    <p className="text-xs text-fg-muted">
                      <MessageText text={manual[0].blocked_reason} />
                    </p>
                  ) : null}
                  <ListToolbar
                    search={
                      <SearchField
                        id="model-usage-search"
                        label={t("settings.model.usage.search")}
                        placeholder={t("settings.model.usage.search")}
                        value={search}
                        onSearch={setSearch}
                        clearLabel={t("searchableSelect.clearSearch")}
                      />
                    }
                    count={{ total: manual.length, matched: search.trim() ? matched.length : undefined }}
                  />
                  <PagedDataTable
                    rows={matched}
                    columns={manualColumns}
                    getRowKey={usageKey}
                    ariaLabel={t("settings.model.usage.manualTitle")}
                    testId="model-usage-manual-list"
                    pageSizeOptions={PAGE_SIZE_OPTIONS}
                    resetKey={search}
                    growToViewport
                    empty={<EmptyState title={t("settings.model.usage.noMatch")} />}
                  />
                </section>
              ) : null}
            </>
          )
        ) : query.error ? (
          <ApiErrorState
            error={query.error}
            fallback={t("settings.model.usage.loadError")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <TimedLoadingState label={t("settings.model.usage.loading")} testId="model-usage-loading">
            <Skeleton className="h-48 w-full" />
          </TimedLoadingState>
        )}
      </div>
    </SideSheet>
  );
}

function UsageState({ row, reason }: { row: UsageRow; reason: string }) {
  const { result } = row;
  if (result?.status === "switched") {
    return <StatusBadge variant="success" label={t("settings.model.usage.switched")} />;
  }
  return (
    <div className="space-y-text">
      {result ? <StatusBadge variant="danger" label={t("settings.model.usage.failed")} /> : null}
      {reason ? (
        <p className="text-xs text-fg-muted">
          <MessageText text={reason} />
        </p>
      ) : null}
      {row.registered ? null : (
        <div className="space-y-text">
          <StatusBadge variant="danger" label={t("settings.model.usage.unregistered")} />
          <p className="text-xs text-fg-muted">
            <IdentifierText value={row.model_id} />
          </p>
        </div>
      )}
    </div>
  );
}
