"use client";

import {
  AlertCircle,
  Check,
  Circle,
  Clock3,
  Copy,
  Eye,
  History,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SearchCheck,
  Settings2,
  Trash2,
} from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";

import { DocumentProcessingConfigPanel } from "./DocumentProcessingConfigPanel";
import {
  canAddRecipe,
  canDeleteRecipe,
  recipeConfigLocked,
  recipeHasVersionInProgress,
  recipeIsActive,
  recipeReprocessingReason,
  recipeLayerRebuildSummary,
  recipeLayerStatuses,
  resolveSelectedRecipe,
  type RecipeLayerStatusView,
} from "./DocumentRecipeManager.logic";
import { phaseLabelKey } from "./DocumentWorkspace.logic";
import { useRecipeOperationError } from "./recipe-operation-error";
import { RecipeVersionHistory, ServingVersionNotice } from "./RecipeVersionHistory";
import { RetrievalComparison } from "./RetrievalComparison";
import { operationErrorMessage } from "@/lib/operation-error";
import {
  queueAheadText,
  queueElapsedText,
  queueReasonText,
  queueWaitLabel,
  recipeQueueWait,
  type QueueWaitView,
} from "@production-ready/system-settings/rag-screens/lib/ingestion-queue";
import { useNowMs } from "@/lib/use-now-ms";
import {
  MessageText,
  Banner,
  CombinedBanner,
  Button,
  type EntityAction,
  FormStatus,
  InfoTip,
  ObjectActionBar,
  RadioOptionGroup,
  SelectField,
  Skeleton,
  Spinner,
  TimedLoadingState,
  surfaceTintFor,
  useMediaQuery,
} from "@production-ready/ui";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  ApiError,
  type DocumentChunkSet,
  type DocumentProcessingConfigData,
  type DocumentLayerRebuildInput,
  type DocumentLayerStatusName,
  type DocumentRecipeStep,
  type DocumentRecipeView,
  type IngestionJobPhase,
} from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import {
  useApproveDocumentRecipe,
  useCreateDocumentRecipe,
  useDeleteDocumentRecipe,
  useEnqueueDocumentRecipeJob,
} from "@/lib/queries";
import { cn } from "@/lib/utils";

const PHASES: Array<{ phase: IngestionJobPhase; label: I18nKey; shortLabel: I18nKey }> = [
  {
    phase: "PREPROCESS",
    label: "flow.step.preprocess",
    shortLabel: "documents.recipes.phase.preprocess",
  },
  {
    phase: "EXTRACT",
    label: "flow.step.extract",
    shortLabel: "documents.recipes.phase.extract",
  },
  {
    phase: "CHUNK",
    label: "flow.step.chunk",
    shortLabel: "documents.recipes.phase.chunk",
  },
  {
    phase: "INDEX",
    label: "flow.step.indexing",
    shortLabel: "documents.recipes.phase.index",
  },
];

type AddMode = "clone" | "defaults";

export function DocumentRecipeManager({
  documentId,
  recipes,
  selectedRecipeId,
  onSelect,
  loading,
  error,
  onRetry,
  chunkSets,
  sourceModality = null,
  approveBlocked = false,
  reprocessActions = [],
  reprocessResult,
  languagePack,
}: {
  documentId: string;
  recipes: DocumentRecipeView[];
  selectedRecipeId: string | null;
  onSelect: (recipeId: string) => void;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  chunkSets?: DocumentChunkSet[];
  sourceModality?: string | null;
  /** 選んでいるレシピの承認を止める（抽出確認の未保存の修正がある。#944）。 */
  approveBlocked?: boolean;
  /** 選んでいるレシピの工程からの再処理（`menuOnly`）。「その他の操作」のメニューに工程の順で入れる（#5478）。 */
  reprocessActions?: EntityAction[];
  /** 工程からの再処理の投入の失敗。同じメニューの「処理」「削除」の失敗と同じ場所（レシピのカードの中）に出す（#6212）。 */
  reprocessResult?: ReactNode;
  /** 選んでいるレシピの言語資源の要約の行（#4566）。工程の下に置く。 */
  languagePack?: (recipe: DocumentRecipeView) => ReactNode;
}) {
  const selected = resolveSelectedRecipe(recipes, selectedRecipeId);
  const createRecipe = useCreateDocumentRecipe();
  const deleteRecipe = useDeleteDocumentRecipe();
  const enqueue = useEnqueueDocumentRecipeJob();
  const approve = useApproveDocumentRecipe();
  // 失敗は、失敗した操作のレシピを選んでいるときだけ出す（別のレシピの失敗として見せない。#944）。
  // 設定を保存した・処理が進んだ後は、前の失敗を出し続けない（#2639）。
  const processError = useRecipeOperationError(
    selected
      ? (enqueue.variables?.recipeId === selected.recipe_id ? enqueue.error : null) ??
          (approve.variables?.recipeId === selected.recipe_id ? approve.error : null)
      : null,
    selected
  );
  // 「処理」のボタンは状態で承認か工程の投入かに分かれるので、失敗の文も失敗した操作で分ける（#6212）。
  const processErrorOperation =
    processError != null && processError === enqueue.error
      ? t("flow.phase.startFailed", { phase: t(phaseLabelKey(enqueue.variables?.phase ?? "PREPROCESS")) })
      : t("flow.approveFailed");
  const confirm = useConfirm();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [addMode, setAddMode] = useState<AddMode>("clone");
  const [versionsOpen, setVersionsOpen] = useState(false);
  // 操作のボタンが縦に積まれる幅（sm 未満）では、段を増やさないように履歴をメニューに入れる。
  const narrow = useMediaQuery("(max-width: 639px)", false);
  const actionsRef = useRef<HTMLDivElement>(null);
  // メニューの項目は閉じると消えるので、履歴を閉じたときはメニューのボタンへ戻す（操作のボタンで開いたときは null）。
  const versionsReturnFocusRef = useRef<HTMLElement | null>(null);
  const actionsMenuButton = () =>
    actionsRef.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null;
  // レシピを切り替えても、処理設定の開閉は保つ（入力はレシピごとに作り直す）。
  const [configExpanded, setConfigExpanded] = useState(false);
  const configData = useMemo(
    () => (selected ? recipeConfigData(selected) : null),
    [selected]
  );

  const openAddDialog = () => {
    setAddMode(selected ? "clone" : "defaults");
    dialogRef.current?.showModal();
  };

  const active = selected ? recipeIsActive(selected) : false;
  const atMaximum = !canAddRecipe(recipes.length);
  const atMinimum = recipes.length <= 1;

  const handleCreate = () => {
    createRecipe.mutate(
      {
        id: documentId,
        copyFrom: addMode === "clone" ? selected?.recipe_id ?? null : null,
      },
      {
        onSuccess: (recipe) => {
          dialogRef.current?.close();
          onSelect(recipe.recipe_id);
        },
      }
    );
  };

  const handleDelete = async () => {
    if (!selected || !canDeleteRecipe(recipes.length, active)) return;
    const confirmed = await confirm({
      title: t("documents.recipes.deleteTitle"),
      description: t("documents.recipes.deleteDescription"),
      confirmLabel: t("common.delete"),
      tone: "danger",
    });
    if (!confirmed) return;
    deleteRecipe.mutate(
      { id: documentId, recipeId: selected.recipe_id },
      {
        onSuccess: () => {
          const fallback = recipes.find((recipe) => recipe.recipe_id !== selected.recipe_id);
          if (fallback) onSelect(fallback.recipe_id);
        },
      }
    );
  };

  const handleProcess = () => {
    if (!selected || active) return;
    if (["PREPROCESSED", "REVIEW", "CHUNKED"].includes(selected.status)) {
      if (approveBlocked) return;
      approve.mutate({ id: documentId, recipeId: selected.recipe_id });
      return;
    }
    enqueue.mutate({
      id: documentId,
      recipeId: selected.recipe_id,
      phase: selected.failed_phase ?? "PREPROCESS",
    });
  };

  const createDialog = (
    <dialog
      ref={dialogRef}
      className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-xl border border-border bg-surface-overlay p-0 text-fg shadow-[var(--shadow-dialog)] backdrop:bg-[var(--scrim)]"
      onClose={() => setAddMode("clone")}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialogRef.current?.close();
      }}
    >
      <div className="space-y-block p-card">
        <h2 className="text-base font-semibold">{t("documents.recipes.addTitle")}</h2>
        <RadioOptionGroup<AddMode>
          id="recipe-add-mode"
          legend={t("documents.recipes.addDescription")}
          options={[
            ...(selected
              ? [{ value: "clone" as const, label: t("documents.recipes.clone"), icon: Copy }]
              : []),
            { value: "defaults" as const, label: t("documents.recipes.defaults"), icon: Settings2 },
          ]}
          value={addMode}
          onValueChange={setAddMode}
        />
        {createRecipe.error ? (
          <FormStatus
            tone="danger"
            message={operationErrorMessage(createRecipe.error, t("documents.recipes.createFailed"))}
          />
        ) : null}
        <div className="flex justify-end gap-action">
          <Button type="button" variant="ghost" onClick={() => dialogRef.current?.close()}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={handleCreate} loading={createRecipe.isPending} icon={Plus}>
            {t("documents.recipes.create")}
          </Button>
        </div>
      </div>
    </dialog>
  );

  if (loading) {
    return (
      <section aria-label={t("documents.recipes.title")} className="space-y-block">
        <TimedLoadingState
          label={t("documents.recipes.loading")}
          operationKey="document-recipes-load"
          testId="document-recipes-loading"
        >
          <Skeleton className="h-9 w-48" />
          <div className="grid gap-block sm:grid-cols-2 xl:grid-cols-3">
            <Skeleton className="h-28" />
            <Skeleton className="hidden h-28 sm:block" />
          </div>
        </TimedLoadingState>
      </section>
    );
  }

  if (error) {
    return (
      <Banner severity="warning" title={t("documents.recipes.loadError")}>
        <div className="flex flex-wrap items-center justify-between gap-block">
          <p><MessageText text={error instanceof ApiError ? error.message : t("flow.buildConfig.loadErrorHint")} /></p>
          <Button type="button" variant="secondary" size="sm" onClick={onRetry} icon={RotateCcw}>
            {t("common.retry")}
          </Button>
        </div>
      </Banner>
    );
  }

  if (!selected) {
    return (
      <section aria-label={t("documents.recipes.title")} className="space-y-block">
        <div className="flex flex-wrap items-center justify-between gap-block">
          <FormStatus tone="info" message={t("documents.recipes.empty")} />
          <Button type="button" variant="secondary" size="sm" onClick={openAddDialog} icon={Plus}>
            {t("documents.recipes.add")}
          </Button>
        </div>
        {createDialog}
      </section>
    );
  }

  // 押したレシピの操作だけを回す。処理中に別のレシピを選んでも、そのレシピの操作は回さない（#819）。
  const processPending =
    (enqueue.isPending && enqueue.variables?.recipeId === selected.recipe_id) ||
    (approve.isPending && approve.variables?.recipeId === selected.recipe_id);
  const deletePending =
    deleteRecipe.isPending && deleteRecipe.variables?.recipeId === selected.recipe_id;
  const recipeOperationPending = enqueue.isPending || approve.isPending || deleteRecipe.isPending;
  // 削除の失敗（処理中・最少 1 件など）も操作の近くに出す。以前は確認ダイアログを閉じた後に何も出なかった（#281）。
  const deleteError =
    deleteRecipe.variables?.recipeId === selected.recipe_id ? deleteRecipe.error : null;
  const layerStatuses = recipeLayerStatuses(selected, chunkSets);
  const layerRebuild = recipeLayerRebuildSummary(layerStatuses);
  // 選択中のレシピの操作（buttons.md §5.1）。処理は非破壊の高頻度操作として表示し、工程からの再処理は
  // 「その他の操作」のメニューにだけ入れ（#5478）、削除は danger として最後に置き、確認ダイアログ（handleDelete）を通す。
  // 検索対象のレシピを最初から処理し直すのは「ファイル準備から再処理」と同じなので、処理のボタンは出さない。
  const processLabel = processButtonLabel(selected);
  const recipeActions: EntityAction[] = [
    {
      id: "process",
      label: processLabel ?? "",
      visible: processLabel != null,
      icon: selected.status === "ERROR" ? RotateCcw : Play,
      loading: processPending,
      disabled:
        active ||
        (recipeOperationPending && !processPending) ||
        (approveBlocked && ["PREPROCESSED", "REVIEW", "CHUNKED"].includes(selected.status)),
      onSelect: handleProcess,
    },
    {
      id: "versions",
      label: t("documents.versions.open"),
      visible: selected.active_chunk_set_id != null,
      menuOnly: narrow,
      icon: History,
      onSelect: () => {
        versionsReturnFocusRef.current = narrow ? actionsMenuButton() : null;
        setVersionsOpen(true);
      },
    },
    ...reprocessActions,
    {
      id: "delete",
      label: t("documents.recipes.delete"),
      ariaLabel: atMinimum ? t("documents.recipes.deleteDisabledMin") : undefined,
      icon: Trash2,
      tone: "danger",
      loading: deletePending,
      disabled: atMinimum || active || (recipeOperationPending && !deletePending),
      onSelect: handleDelete,
    },
  ];

  return (
    <section aria-label={t("documents.recipes.title")} className="space-y-block">
      <div className="flex flex-wrap items-start justify-between gap-block">
        <div className="space-y-text">
          <div className="flex items-center gap-action">
            <Settings2 size={16} className="text-accent-fg" aria-hidden />
            <h2 className="text-sm font-semibold text-fg">
              {t("documents.recipes.title")}
            </h2>
            <span data-surface-tint="neutral" className="tnum rounded-md bg-surface-hover px-action py-text text-xs font-medium text-fg-muted">
              {t("documents.recipes.count", { count: recipes.length })}
            </span>
          </div>
          <p className="text-xs text-fg-muted">
            {atMaximum ? t("documents.recipes.max") : t("documents.recipes.subtitle")}
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={openAddDialog}
          disabled={atMaximum}
          title={atMaximum ? t("documents.recipes.max") : undefined} icon={Plus}>
          {t("documents.recipes.add")}
        </Button>
      </div>

      <div className="sm:hidden">
        <SelectField
          id={`recipe-select-${documentId}`}
          width="lg"
          label={t("documents.recipes.select")}
          value={selected.recipe_id}
          options={recipes.map((recipe) => ({
            value: recipe.recipe_id,
            label: `${recipeName(recipe)} · ${recipeStatus(recipe).text}`,
          }))}
          onValueChange={onSelect}
        />
      </div>

      <div className="hidden gap-block sm:grid sm:grid-cols-2 xl:grid-cols-3">
        {recipes.map((recipe) => (
          <RecipeCard
            key={recipe.recipe_id}
            recipe={recipe}
            selected={recipe.recipe_id === selected.recipe_id}
            onSelect={() => onSelect(recipe.recipe_id)}
          />
        ))}
      </div>

      <div className="space-y-block rounded-lg border border-border bg-surface p-frame">
        <div className="flex flex-wrap items-start justify-between gap-block">
          <div className="space-y-text">
            <div className="flex flex-wrap items-center gap-action">
              <h3 className="text-sm font-semibold text-fg">{recipeName(selected)}</h3>
              {/* 実行中の工程のスピナーは下の工程の丸が出す（同じ処理のスピナーは 1 つ。#416）。 */}
              <RecipeStatusBadge recipe={selected} spin={false} />
              {selected.needs_reprocessing ? (
                <span className="inline-flex items-center gap-text">
                  <span data-surface-tint="warning" className="rounded-full bg-warning-subtle px-action py-text text-xs font-medium text-warning-fg">
                    {t("documents.recipes.reprocess")}
                  </span>
                  <InfoTip label={t("documents.recipes.reprocess.info")} content={recipeReprocessingReason(selected)} />
                </span>
              ) : null}
            </div>
            <RecipeLayerStatusChips statuses={layerStatuses} />
            <p className="text-xs text-fg-muted">
              {t("documents.recipes.updated", { time: formatDateTime(selected.updated_at) })}
            </p>
          </div>
          <div ref={actionsRef}>
            <ObjectActionBar
              actions={recipeActions}
              ariaLabel={t("common.objectActions.aria", { name: recipeName(selected) })}
              moreLabel={t("common.objectActions.more")}
              testId="document-recipe-actions"
            />
          </div>
        </div>

        <RecipeSteps recipe={selected} />
        <RecipeQueueWaitNote recipe={selected} />
        {languagePack?.(selected)}

        {/* 作成後に項目の定義などが変わったレイヤー（#550。自動では作り直さず、既存の「再処理」へ案内する）と、
            検索は旧出力で継続中という状況は、レシピの区画の 1 つの枠（messaging.md §3.4.3。#5183）。
            失敗の原因本文は上部の状態メッセージスロット(DocumentWorkspace)が正本(messaging-spec §9 P2)。
            再処理の job が順番待ち・実行中の間は、前回の失敗を出さない(#2687)。 */}
        <CombinedBanner
          items={[
            recipeHasVersionInProgress(selected)
              ? {
                  id: "version-in-progress",
                  severity: selected.candidate_chunk_set_id ? "warning" : "info",
                  testId: "recipe-version-in-progress",
                  children: <ServingVersionNotice documentId={documentId} recipe={selected} />,
                  action: selected.candidate_chunk_set_id ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={History}
                      onClick={(event) => {
                        versionsReturnFocusRef.current = event.currentTarget;
                        setVersionsOpen(true);
                      }}
                    >
                      {t("documents.versions.review")}
                    </Button>
                  ) : undefined,
                }
              : null,
            layerRebuild.layers.length
              ? {
                  id: "layer-rebuild",
                  severity: "warning",
                  testId: "recipe-layer-rebuild",
                  children: t("documents.recipes.layerRebuildBanner", {
                    layers: layerRebuild.layers
                      .map((layer) => t(LAYER_LABEL_KEYS[layer]))
                      .join(t("documents.recipes.layerRebuildJoin")),
                    inputs: rebuildInputLabels(layerRebuild.inputs),
                  }),
                }
              : null,
            selected.status === "ERROR" && selected.searchable && !recipeIsActive(selected)
              ? { id: "stale-error", severity: "warning", children: t("documents.recipes.staleError") }
              : null,
          ]}
        />
        {processError ? (
          <FormStatus tone="danger" message={operationErrorMessage(processError, processErrorOperation)} />
        ) : null}
        {deleteError ? (
          <FormStatus
            tone="danger"
            message={
              deleteError instanceof ApiError
                ? deleteError.message
                : t("documents.recipes.deleteFailed")
            }
          />
        ) : null}
        {reprocessResult ? <div data-testid="document-recipe-reprocess-result">{reprocessResult}</div> : null}

        <div>
          <DocumentProcessingConfigPanel
            key={selected.recipe_id}
            expanded={configExpanded}
            onExpandedChange={setConfigExpanded}
            documentId={documentId}
            recipeId={selected.recipe_id}
            data={configData}
            loading={false}
            error={null}
            onRetry={onRetry}
            disabled={recipeConfigLocked(selected)}
            sourceModality={sourceModality}
          />
        </div>
        <RecipeComparison documentId={documentId} recipes={recipes} />
      </div>

      {createDialog}
      <RecipeVersionHistory
        key={selected.recipe_id}
        documentId={documentId}
        recipe={selected}
        open={versionsOpen}
        onClose={() => {
          // 確認待ちの案内のボタンは、版を切り替えるか破棄すると無くなる。そのときはメニューへ戻す。
          if (versionsReturnFocusRef.current?.isConnected === false) {
            versionsReturnFocusRef.current = actionsMenuButton();
          }
          setVersionsOpen(false);
        }}
        returnFocusRef={versionsReturnFocusRef}
      />
    </section>
  );
}

function RecipeCard({
  recipe,
  selected,
  onSelect,
}: {
  recipe: DocumentRecipeView;
  selected: boolean;
  onSelect: () => void;
}) {
  const completed = completedStepCount(recipe);
  return (
    <button
      data-surface-tint={selected ? "accent" : undefined}
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "min-w-0 space-y-action rounded-lg border p-frame text-left transition-colors",
        selected
          ? "border-accent-emphasis bg-accent-subtle shadow-sm"
          : "border-border bg-surface hover:border-accent-emphasis hover:bg-surface-hover"
      )}
    >
      <div className="flex items-start justify-between gap-action">
        <span className="font-semibold text-fg">{recipeName(recipe)}</span>
        <span className="tnum text-xs font-medium text-fg-muted">{completed}/4</span>
      </div>
      <div className="flex items-center gap-action">
        {/* 選んでいるレシピは、下の詳細の工程の丸がスピナーを出す（同じ処理のスピナーは 1 つ。#416）。 */}
        <RecipeStatusBadge recipe={recipe} spin={!selected} />
      </div>
      {/* 完了した工程の数は上の「{completed}/4」で読める（role のない div の aria-label は読み上げられない）。 */}
      <div className="grid grid-cols-4 gap-text">
        {PHASES.map(({ phase }) => {
          const step = recipe.steps.find((item) => item.phase === phase);
          return (
            <span
              key={phase}
              className={cn(
                "h-1.5 rounded-full",
                step?.status === "FAILED"
                  ? "bg-danger-emphasis"
                  : step?.status === "RUNNING"
                    ? "bg-info-emphasis"
                    : step?.status === "SUCCEEDED"
                      ? "bg-success-emphasis"
                      : step?.status === "NEEDS_REVIEW"
                        ? "bg-warning-emphasis"
                        : "bg-border"
              )}
            />
          );
        })}
      </div>
    </button>
  );
}

function RecipeSteps({ recipe }: { recipe: DocumentRecipeView }) {
  return (
    <ol className="grid grid-cols-4 gap-text" aria-label={t("documents.recipes.title")}>
      {PHASES.map(({ phase, label, shortLabel }, index) => {
        const step = recipe.steps.find((item) => item.phase === phase);
        return (
          <li key={phase} className="space-y-action relative min-w-0 text-center">
            {index > 0 ? (
              <span className="absolute right-1/2 top-3 h-px w-full bg-border" aria-hidden />
            ) : null}
            <span
              className={cn(
                "relative z-10 mx-auto flex size-6 items-center justify-center rounded-full border bg-surface",
                stepTone(step)
              )}
            >
              <StepIcon step={step} />
            </span>
            <span className="block min-h-7 px-text text-xs leading-3 text-fg-muted sm:text-xs sm:leading-4">
              <span className="sm:hidden">{t(shortLabel)}</span>
              <span className="hidden sm:inline">{t(label)}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * 順番待ちの工程の説明（#2026）: 「〈工程〉の順番待ち · 前に N 件 · 同時に処理できる数（M）の空きを待っています ·
 * 経過 mm:ss」。人がすることは無く、システムが worker の空きを待っていることを、理由と順番で示す。
 * 経過は毎秒変わるため live region にしない（状態の変化はバッジが示す）。
 */
function RecipeQueueWaitNote({ recipe }: { recipe: DocumentRecipeView }) {
  const wait = recipeQueueWait(recipe);
  if (!wait) return null;
  return <QueueWaitNote wait={wait} />;
}

function QueueWaitNote({ wait }: { wait: QueueWaitView }) {
  const nowMs = useNowMs(wait.queuedAt !== null, wait.queuedAt);
  const ahead = queueAheadText(wait);
  const reason = queueReasonText(wait);
  const elapsed = queueElapsedText(wait, nowMs);
  return (
    <p
      className="flex items-start gap-action text-xs text-fg-muted"
      data-testid="recipe-queue-wait"
    >
      <span className="pr-icon-line text-info-fg">
        <Clock3 size={12} aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="font-medium text-fg">{queueWaitLabel(wait.phase)}</span>
        {[ahead, reason].map((part) =>
          part ? (
            <span key={part}>
              <span aria-hidden> · </span>
              {part}
            </span>
          ) : null
        )}
        {elapsed ? (
          <span className="tnum" data-testid="recipe-queue-wait-elapsed">
            <span aria-hidden> · </span>
            {elapsed}
          </span>
        ) : null}
      </span>
    </p>
  );
}

function StepIcon({ step }: { step: DocumentRecipeStep | undefined }) {
  if (step?.status === "RUNNING") {
    // eslint-disable-next-line no-restricted-syntax -- 工程の状態の印（読み込みの表示ではない）。
    return <Spinner size={14} />;
  }
  if (step?.status === "FAILED") return <AlertCircle size={14} aria-hidden />;
  if (step?.status === "NEEDS_REVIEW") return <Eye size={14} aria-hidden />;
  // 順番待ち（worker の空きを待っている。#2026）。人の確認待ち（Eye）と分ける。
  if (step?.status === "QUEUED") return <Clock3 size={14} aria-hidden />;
  if (step?.status === "SUCCEEDED") return <Check size={14} aria-hidden />;
  return <Circle size={14} aria-hidden />;
}

function RecipeStatusBadge({ recipe, spin = true }: { recipe: DocumentRecipeView; spin?: boolean }) {
  const status = recipeStatus(recipe);
  // 実行中で回さないときは、実行中を示す静止アイコン（Play。status.icon）にする。
  const Icon = status.icon;
  return (
    <span
      data-surface-tint={surfaceTintFor(status.className)}
      className={cn("inline-flex items-center gap-text rounded-full px-action py-text text-xs font-medium", status.className)}
    >
      {/* 回すアイコンは共有の Spinner（全周トラック・180 度対称のアーク・reduced-motion 対応。#395 / #1180） */}
      {/* eslint-disable-next-line no-restricted-syntax -- 実行の状態の badge の印（読み込みの表示ではない）。 */}
      {status.spin && spin ? <Spinner size={14} /> : <Icon size={14} aria-hidden />}
      {status.text}
    </span>
  );
}

const LAYER_LABEL_KEYS: Record<RecipeLayerStatusView["layer"], I18nKey> = {
  metadata: "knowledgeBases.variant.layer.metadata",
  navigation: "knowledgeBases.variant.layer.navigation",
};

const LAYER_STATUS_LABEL_KEYS: Record<DocumentLayerStatusName, I18nKey> = {
  not_requested: "knowledgeBases.variant.layerStatus.not_requested",
  planned_only: "knowledgeBases.variant.layerStatus.planned_only",
  materialized: "knowledgeBases.variant.layerStatus.materialized",
  needs_reingest: "knowledgeBases.variant.layerStatus.needs_reingest",
  error: "knowledgeBases.variant.layerStatus.error",
};

const LAYER_STATUS_TONES: Record<DocumentLayerStatusName, string> = {
  not_requested: "bg-surface-hover text-fg-muted",
  planned_only: "bg-warning-subtle text-warning-fg",
  materialized: "bg-success-subtle text-success-fg",
  needs_reingest: "bg-warning-subtle text-warning-fg",
  error: "bg-danger-subtle text-danger-fg",
};

/** 派生 layer(項目抽出/関係情報/ナビ)の実体化状態チップ。reason は title で開示する。 */
function RecipeLayerStatusChips({ statuses }: { statuses: RecipeLayerStatusView[] }) {
  if (!statuses.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-action" data-testid="recipe-layer-statuses">
      {statuses.map((entry) => (
        <span
          key={entry.layer}
          data-surface-tint={entry.rebuildRequired ? "warning" : surfaceTintFor(LAYER_STATUS_TONES[entry.status])}
          title={layerChipTitle(entry)}
          data-testid={`recipe-layer-${entry.layer}`}
          data-rebuild-required={entry.rebuildRequired ? "true" : undefined}
          className={cn(
            "inline-flex items-center gap-text rounded-full px-action py-text text-xs font-medium",
            entry.rebuildRequired
              ? "bg-warning-subtle text-warning-fg"
              : LAYER_STATUS_TONES[entry.status]
          )}
        >
          {/* 作り直しの印は色だけに頼らず、アイコンと文言でも示す。 */}
          {entry.rebuildRequired ? <RefreshCw size={14} aria-hidden /> : null}
          {t(LAYER_LABEL_KEYS[entry.layer])}
          <span aria-hidden>·</span>
          {t(LAYER_STATUS_LABEL_KEYS[entry.status])}
          {entry.rebuildRequired ? (
            <>
              <span aria-hidden>·</span>
              {t("documents.recipes.layerRebuild")}
            </>
          ) : null}
        </span>
      ))}
    </div>
  );
}

const REBUILD_INPUT_LABEL_KEYS: Record<DocumentLayerRebuildInput, I18nKey> = {
  field_schema_hash: "documents.recipes.layerRebuildInput.field_schema_hash",
  chunk_metadata_contract: "documents.recipes.layerRebuildInput.chunk_metadata_contract",
  navigation_summary_max_nodes: "documents.recipes.layerRebuildInput.navigation_summary_max_nodes",
};

/** 変わった入力の表示名（知らない入力は「作成時の設定」にまとめる）。 */
function rebuildInputLabels(inputs: string[]) {
  const labels = inputs.map((input) =>
    t(
      REBUILD_INPUT_LABEL_KEYS[input as DocumentLayerRebuildInput] ??
        "documents.recipes.layerRebuildInput.unknown"
    )
  );
  return [...new Set(labels)].join(t("documents.recipes.layerRebuildJoin")) ||
    t("documents.recipes.layerRebuildInput.unknown");
}

function layerChipTitle(entry: RecipeLayerStatusView) {
  if (!entry.rebuildRequired) return entry.reason ?? undefined;
  const rebuild = t("documents.recipes.layerRebuildTitle", {
    inputs: rebuildInputLabels(entry.rebuildInputs),
  });
  return entry.reason ? `${entry.reason}\n${rebuild}` : rebuild;
}

function recipeStatus(recipe: DocumentRecipeView) {
  const stepStatuses = recipe.steps.map((step) => step.status);
  if (stepStatuses.includes("RUNNING")) {
    return {
      text: t("documents.recipes.status.running"),
      // 回すときは Spinner（RecipeStatusBadge）。これは回さないときの静止アイコン。
      icon: Play,
      className: "bg-info-subtle text-info-fg",
      spin: true,
    };
  }
  const queueWait = recipeQueueWait(recipe);
  if (queueWait) {
    // worker の空きを待っている（#2026）。確認待ち（warning）でなく処理中の側（info）の「〈工程〉の順番待ち」。
    return {
      text: queueWaitLabel(queueWait.phase),
      icon: Clock3,
      className: "bg-info-subtle text-info-fg",
      spin: false,
    };
  }
  if (recipe.status === "ERROR") {
    return {
      text: t("documents.recipes.status.error"),
      icon: AlertCircle,
      className: "bg-danger-subtle text-danger-fg",
      spin: false,
    };
  }
  if (["PREPROCESSED", "REVIEW", "CHUNKED"].includes(recipe.status)) {
    return {
      text: t("documents.recipes.status.review"),
      icon: Clock3,
      className: "bg-warning-subtle text-warning-fg",
      spin: false,
    };
  }
  if (recipe.searchable && recipe.candidate_chunk_set_id) {
    return {
      text: t("documents.versions.state.candidate"),
      icon: Clock3,
      className: "bg-warning-subtle text-warning-fg",
      spin: false,
    };
  }
  if (recipe.searchable) {
    return {
      text: t("documents.recipes.status.searchable"),
      icon: SearchCheck,
      className: "bg-success-subtle text-success-fg",
      spin: false,
    };
  }
  return {
    text: t("documents.recipes.status.idle"),
    icon: Circle,
    className: "bg-surface-hover text-fg-muted",
    spin: false,
  };
}

function stepTone(step: DocumentRecipeStep | undefined) {
  if (step?.status === "FAILED") return "border-danger-fg text-danger-fg";
  if (step?.status === "RUNNING") return "border-info-fg text-info-fg";
  if (step?.status === "NEEDS_REVIEW") return "border-warning-fg text-warning-fg";
  if (step?.status === "QUEUED") return "border-info-fg text-info-fg";
  if (step?.status === "SUCCEEDED") return "border-success-fg bg-success-emphasis text-fg-on-emphasis";
  return "border-border text-fg-muted";
}

function completedStepCount(recipe: DocumentRecipeView) {
  // NEEDS_REVIEW は「工程完了・承認待ち」なので完了数に含める。
  return recipe.steps.filter(
    (step) => step.status === "SUCCEEDED" || step.status === "NEEDS_REVIEW"
  ).length;
}

function recipeName(recipe: DocumentRecipeView) {
  return t("documents.recipes.name", { slot: recipe.slot_no });
}

function processButtonLabel(recipe: DocumentRecipeView): string | null {
  if (recipeIsActive(recipe)) return t("documents.recipes.status.running");
  if (recipe.status === "ERROR") return t("documents.recipes.retry");
  if (["PREPROCESSED", "REVIEW", "CHUNKED"].includes(recipe.status)) {
    return t("documents.recipes.resume");
  }
  if (recipe.searchable) return null;
  return t("documents.recipes.run");
}

function recipeConfigData(recipe: DocumentRecipeView): DocumentProcessingConfigData {
  return {
    etag: recipe.etag,
    processing_config: recipe.processing_config,
    effective_processing_config: recipe.effective_processing_config,
  };
}

function RecipeComparison({
  documentId,
  recipes,
}: {
  documentId: string;
  recipes: DocumentRecipeView[];
}) {
  const [open, setOpen] = useState(false);
  const targets = recipes.flatMap((recipe) =>
    recipe.searchable && recipe.active_chunk_set_id
      ? [{ id: recipe.recipe_id, label: recipeName(recipe), chunkSetId: recipe.active_chunk_set_id }]
      : []
  );
  return (
    <div className="space-y-action border-t border-border pt-block">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setOpen((value) => !value)}
        disabled={targets.length < 2} icon={Search}>
        {t("documents.experiment.compare.title")}
      </Button>
      {targets.length < 2 ? (
        <p className="text-xs text-fg-muted">{t("documents.recipes.compareNeedsTwo")}</p>
      ) : null}
      {open ? (
        <div>
          <RetrievalComparison
            idPrefix="recipe-compare"
            documentId={documentId}
            targets={targets}
            leftLabel={t("documents.recipes.compareLeft")}
            rightLabel={t("documents.recipes.compareRight")}
          />
        </div>
      ) : null}
    </div>
  );
}
