import {
  MessageText,
  FormActionBar,
  FormStatus,
  SaveErrorBanner,
  Skeleton,
  Switch,
  TimedLoadingState,
  useEditableForm,
} from "@production-ready/ui";
import { ArrowDown, ChevronRight, RotateCcw, Save } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import {
  globalSettingsHref,
  recipeConfigGroups,
  type RecipeConfigGroup,
  type RecipeConfigItem,
} from "@/components/documents/DocumentProcessingConfigPanel.logic";
import { recipeConfigValueLabel } from "@/components/documents/DocumentProcessingConfigPanel.values";
import { canOpenNavRoute } from "@/components/layout/nav-config";
import { useAuth } from "@/components/security/AuthProvider";
import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import {
  api,
  ApiError,
  type PipelineAutoAdvanceField,
  type PipelineSettingsData,
} from "@/lib/api";
import { t, type I18nKey } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { queryKeys, usePipelineSettings, useUpdatePipelineSettings } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { SETTINGS_ANCHORS } from "@/lib/settings-anchors";
import { toast } from "@/lib/toast";

import { isAutoAdvanceItem, splitGateItems, type AutoAdvanceForm } from "./PipelineRecipeDefaults.logic";

const GROUPS = recipeConfigGroups();

function formFromSettings(data: PipelineSettingsData): AutoAdvanceForm {
  return {
    auto_parse_after_preprocess_enabled: data.auto_parse_after_preprocess_enabled,
    auto_chunk_after_extract_enabled: data.auto_chunk_after_extract_enabled,
    auto_index_after_chunk_enabled: data.auto_index_after_chunk_enabled,
  };
}

/**
 * 設定の概要の「取込の流れと全体の既定」（#528）。
 *
 * レシピ 11 項目を、選択中レシピの設定と同じ定義・同じ処理順（RECIPE_CONFIG_ITEMS。#523）で出す。
 * 工程（ファイル準備 → 抽出 → Chunk 作成 → Embedding / 索引）を上から下へ並べ、工程の間の
 * 自動進行のゲートはここで切り替えて保存する。ほかの項目は全体の既定の値と、変える画面へのリンクを出す。
 */
export function PipelineRecipeDefaultsSection() {
  const query = usePipelineSettings();
  const title = t("settings.pipeline.flow.title");
  return (
    <section
      id={SETTINGS_ANCHORS.pipelineFlow}
      aria-labelledby={`${SETTINGS_ANCHORS.pipelineFlow}-title`}
      className="scroll-mt-24 space-y-block"
    >
      <div className="space-y-text">
        <h2 id={`${SETTINGS_ANCHORS.pipelineFlow}-title`} className="text-sm font-semibold text-fg">
          {title}
        </h2>
        <p className="text-xs leading-relaxed text-fg-muted">
          {t("settings.pipeline.flow.description")}
        </p>
      </div>
      {query.isPending ? (
        <TimedLoadingState
          label={t("settings.pipeline.flow.loading")}
          operationKey="settings-pipeline-flow-load"
          testId="settings-pipeline-flow-loading"
        >
          <div className="space-y-block">
            {GROUPS.map((group) => (
              <Skeleton key={group.phase} className="h-24 w-full" />
            ))}
          </div>
        </TimedLoadingState>
      ) : !query.data ? (
        <ApiErrorState
          error={query.error}
          fallback={t("settings.pipeline.flow.loadError")}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <RecipeDefaultsFlow data={query.data} />
      )}
    </section>
  );
}

function RecipeDefaultsFlow({ data }: { data: PipelineSettingsData }) {
  const save = useUpdatePipelineSettings();
  const queryClient = useQueryClient();
  const edit = useEditableForm({ saved: formFromSettings(data), version: data.etag });
  const { form, setForm, dirty } = edit;
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getPipelineSettings();
    queryClient.setQueryData(queryKeys.pipelineSettings, latest);
    save.reset();
    return { saved: formFromSettings(latest), version: latest.etag };
  });
  const saveError = save.error instanceof ApiError ? save.error.message : t("settings.pipeline.flow.saveError");
  useLeaveGuard(dirty, save.isPending);

  function toggle(field: PipelineAutoAdvanceField, checked: boolean) {
    save.reset();
    setForm((current) => ({ ...current, [field]: checked }));
  }

  function submit() {
    if (save.isPending) return;
    save.mutate({ version: edit.version, body: form }, {
      onSuccess: (next) => {
        edit.markSaved(formFromSettings(next), next.etag, form);
        // 保存の成功は Toast、失敗は操作の行の FormStatus（messaging.md §10.2。#992）。
        toast.success(t("settings.pipeline.flow.saved"));
      },
    });
  }

  function reset() {
    save.reset();
    edit.discard();
  }

  return (
    <div className="space-y-block">
      <ol className="space-y-0" data-testid="pipeline-recipe-defaults">
        {GROUPS.map((group) => {
          const { items, gate } = splitGateItems(group.items);
          return (
            <li key={group.phase} data-config-phase={group.phase}>
              <PhaseCard group={group} items={items} data={data} />
              {gate && isAutoAdvanceItem(gate) ? (
                <GateConnector
                  item={gate}
                  checked={form[gate.field]}
                  disabled={save.isPending}
                  onChange={(checked) => toggle(gate.field, checked)}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      <SaveErrorBanner
        message={reloadLatest ? saveError : null}
        attemptKey={save.submittedAt}
        onReloadLatest={reloadLatest}
        testId="settings-pipeline-flow-save-error"
      />
      <FormActionBar
        ariaLabel={t("settings.pipeline.flow.actionsLabel")}
        primaryActions={[
          {
            id: "save",
            label: t("settings.pipeline.flow.save"),
            icon: Save,
            loading: save.isPending,
            disabled: !dirty,
            onClick: submit,
          },
        ]}
        secondaryActions={[
          {
            id: "reset",
            label: t("settings.pipeline.flow.reset"),
            icon: RotateCcw,
            disabled: !dirty || save.isPending,
            onClick: reset,
          },
        ]}
        status={
          save.isError && !reloadLatest ? (
            <FormStatus tone="danger" message={saveError} />
          ) : dirty ? (
            <FormStatus tone="warning" message={t("settings.pipeline.flow.unsaved")} />
          ) : null
        }
      />
    </div>
  );
}

/** 1 工程の項目（ゲートを除く）。値は全体の既定、権限のある項目はカード全体を設定画面へのリンクにする（#6116）。 */
function PhaseCard({
  group,
  items,
  data,
}: {
  group: RecipeConfigGroup;
  items: RecipeConfigItem[];
  data: PipelineSettingsData;
}) {
  const { hasPermission } = useAuth();
  const headingId = `pipeline-phase-${group.phase.toLowerCase()}`;
  const cardCount = items.length + (group.phase === "INDEX" ? 1 : 0);
  const gridClass =
    cardCount <= 2
      ? "grid grid-cols-1 gap-action sm:grid-cols-2 lg:max-w-3xl"
      : "grid grid-cols-1 gap-action sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";
  const vectorHref = canOpenNavRoute(APP_ROUTES.settingsVectorIndex, hasPermission)
    ? APP_ROUTES.settingsVectorIndex
    : null;
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-action rounded-lg border border-border bg-surface p-frame"
    >
      <h3 id={headingId} className="text-sm font-semibold text-fg">
        {t("documents.processingConfig.phaseHeading", { index: group.index, phase: t(group.label) })}
      </h3>
      {/* タイルの全体がリンクなので、定義リスト（dl > dt + dd）にしない（dt / dd をリンクで包めない。axe の definition-list・
          dlitem。#6294）。名前と値はリンクの中身として続けて読まれる。 */}
      <ul className={gridClass}>
        {group.phase === "INDEX" ? (
          <SettingDefaultCard
            field="vector_index"
            name={t("nav.settingsVectorIndex")}
            value={t(`settings.vectorIndex.profile.${data.vector_index_profile}`)}
            href={vectorHref}
          />
        ) : null}
        {items.map((item) => {
          const name = t(item.label);
          // 権限のある設定画面への導線だけを出す。
          const href =
            item.globalSettings && canOpenNavRoute(item.globalSettings.route, hasPermission)
              ? globalSettingsHref(item)
              : null;
          return (
            <SettingDefaultCard
              key={item.field}
              field={item.field}
              name={name}
              value={recipeConfigValueLabel(item, data.recipe_defaults)}
              href={href}
            />
          );
        })}
      </ul>
    </section>
  );
}

function SettingDefaultCard({
  field,
  name,
  value,
  href,
}: {
  field: string;
  name: string;
  value: string;
  href: string | null;
}) {
  const content = (
    <>
      <div className="min-w-0 flex-1 space-y-text">
        <p data-config-name="" className="text-xs text-fg-muted">{name}</p>
        <p data-config-value="" className="break-words text-sm font-medium text-fg">{value}</p>
      </div>
      {href ? (
        <ChevronRight
          size={16}
          className="shrink-0 text-fg-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent-fg"
          aria-hidden
        />
      ) : null}
    </>
  );
  if (!href) {
    return (
      <li
        data-config-field={field}
        className="flex min-w-0 items-start justify-between gap-action rounded-md border border-border bg-surface px-frame py-action"
      >
        {content}
      </li>
    );
  }
  return (
    <li data-config-field={field} className="min-w-0">
      <Link
        to={href}
        title={t("settings.pipeline.openStage", { name })}
        className="group flex h-full min-w-0 items-start justify-between gap-action rounded-md border border-border bg-surface px-frame py-action transition-colors hover:border-accent-emphasis hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      >
        {content}
      </Link>
    </li>
  );
}

/** 工程の間の自動進行のゲート。流れの矢印の上に、次の工程へ自動で進むかのスイッチを置く。 */
function GateConnector({
  item,
  checked,
  disabled,
  onChange,
}: {
  item: RecipeConfigItem & { field: PipelineAutoAdvanceField };
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  // hash の移動先（レシピの「グローバル設定を開く」。#528）は、このゲートの行。
  const anchor = item.globalSettings?.anchor ?? `pipeline-gate-${item.field}`;
  const labelId = `${anchor}-label`;
  const hintId = `${anchor}-hint`;
  return (
    <div
      id={anchor}
      className="flex scroll-mt-24 items-stretch gap-block py-action pl-block"
      data-config-field={item.field}
    >
      {/* 工程と工程をつなぐ線と矢印（装飾。読み上げは見出しとスイッチで伝える）。 */}
      <div className="flex w-5 shrink-0 flex-col items-center" aria-hidden>
        <span className="w-px flex-1 bg-border-control" />
        <ArrowDown size={16} className="shrink-0 text-fg-muted" />
        <span className="w-px flex-1 bg-border-control" />
      </div>
      <div className="flex min-w-0 max-w-3xl flex-1 items-start justify-between gap-block rounded-md border border-dashed border-border-control bg-surface px-frame py-action">
        <div className="space-y-text min-w-0">
          <p id={labelId} className="text-sm font-medium text-fg">
            {t(item.label)}
          </p>
          <p id={hintId} className="text-xs leading-relaxed text-fg-muted">
            <MessageText text={t(`settings.pipeline.flow.gate.${item.field}` as I18nKey)} />
          </p>
        </div>
        <Switch
          checked={checked}
          disabled={disabled}
          aria-labelledby={labelId}
          aria-describedby={hintId}
          onCheckedChange={onChange}
        />
      </div>
    </div>
  );
}
