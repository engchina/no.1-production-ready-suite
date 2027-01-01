"use client";

import {
  MessageText,
  DataTable,
  FormActionBar,
  FormStatus,
  SaveErrorBanner,
  PageBody,
  Section,
  SelectField,
  TableSkeleton,
  TimedLoadingState,
  INFORMATION_TABLE_VISIBLE_ROWS,
  useEditableForm,
} from "@production-ready/ui";
import { useQueryClient } from "@tanstack/react-query";
import { History, RotateCcw, Save } from "lucide-react";

import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import {
  api,
  ApiError,
  type ChunkingStrategyName,
  type FileTypeDefaultEntry,
  type FileTypeDefaultRow,
  type FileTypeName,
  type ParserAdapterBackend,
  type PreprocessProfileName,
} from "@/lib/api";
import { useLeaveGuard } from "@/lib/leave-guard";
import { t, type I18nKey } from "@/lib/i18n";
import { queryKeys, useFileTypeDefaultsSettings, useUpdateFileTypeDefaultsSettings } from "@/lib/queries";
import { parserBackendLabel } from "@production-ready/system-settings/rag-screens/lib/source-profile-labels";
import { toast } from "@/lib/toast";

import {
  draftFromBuiltin,
  draftFromSettings,
  draftsEqual,
  entryWithPreprocess,
  parserOptionsFor,
  updatePayload,
  withCurrentValue,
  type FileTypeDraft,
} from "./FileTypeDefaultsSettingsClient.logic";

function preprocessLabel(profile: PreprocessProfileName) {
  return t(`settings.preprocess.profile.${profile}` as I18nKey);
}

function chunkingLabel(strategy: ChunkingStrategyName) {
  return t(`settings.chunking.strategy.${strategy}` as I18nKey);
}

/** 文書の種類ごとのファイル準備・解析エンジン・分割方式の既定（全体の設定の層。#4732）。 */
export function FileTypeDefaultsSettingsClient() {
  const query = useFileTypeDefaultsSettings();
  const save = useUpdateFileTypeDefaultsSettings();
  const queryClient = useQueryClient();
  const settings = query.data;
  const edit = useEditableForm<FileTypeDraft | null>({
    saved: settings ? draftFromSettings(settings) : null,
    version: settings?.etag ?? "",
  });
  const { form: draft, setForm: setDraft, dirty } = edit;
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getFileTypeDefaultsSettings();
    queryClient.setQueryData(queryKeys.fileTypeDefaultsSettings, latest);
    save.reset();
    return { saved: draftFromSettings(latest), version: latest.etag };
  });
  useLeaveGuard(dirty, save.isPending);

  if (query.isPending) {
    return (
      <PageBody>
        <TimedLoadingState
          label={t("settings.fileTypeDefaults.loading")}
          operationKey="settings-file-type-defaults-load"
          placement="page"
          testId="settings-file-type-defaults-loading"
        >
          <TableSkeleton columns={4} />
        </TimedLoadingState>
      </PageBody>
    );
  }

  // 裏の取り直しの失敗では、編集中の欄を片付けない。
  if (query.isError && !settings) {
    return (
      <PageBody>
        <ApiErrorState
          error={query.error}
          fallback={t("settings.fileTypeDefaults.loadError")}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  }

  if (!settings || !draft) return null;

  const saveError =
    save.error instanceof ApiError ? save.error.message : t("settings.fileTypeDefaults.saveError");
  const chunkingOptions = settings.chunking_options;
  const globals = settings.global_defaults;

  function updateRow(fileType: FileTypeName, next: FileTypeDefaultEntry) {
    save.reset();
    setDraft((current) => (current ? { ...current, [fileType]: next } : current));
  }

  function submit() {
    if (!draft || save.isPending) return;
    save.mutate({ version: edit.version, body: updatePayload(draft, settings?.rows ?? []) }, {
      onSuccess: (data) => {
        edit.markSaved(draftFromSettings(data), data.etag, draft);
        toast.success(t("settings.fileTypeDefaults.actions.saved"));
      },
    });
  }

  return (
    <PageBody>
      <Section>
        <p className="text-sm text-fg-muted">
          <MessageText text={t("settings.fileTypeDefaults.summary", {
            preprocess: preprocessLabel(globals.preprocess_profile),
            parser: parserBackendLabel(globals.parser_adapter_backend),
            chunking: chunkingLabel(globals.chunking_strategy),
          })} />
        </p>
        {/* Section は grid なので、min-w-0 が無いと表が 375px で親を押し広げる（表の中で横スクロールする）。 */}
        <div className="min-w-0 space-y-block">
          <DataTable<FileTypeDefaultRow>
            ariaLabel={t("settings.fileTypeDefaults.tableLabel")}
            rows={settings.rows}
            getRowKey={(row) => row.file_type}
            stickyHeader
            visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
            rowProps={(row) => ({ "data-testid": `file-type-row-${row.file_type}` })}
            columns={[
              {
                key: "file_type",
                header: t("settings.fileTypeDefaults.column.fileType"),
                rowHeader: true,
                className: "align-top min-w-32",
                render: (row) => (
                  <div className="space-y-text">
                    <div className="text-sm font-medium text-fg">
                      {t(`settings.fileTypeDefaults.type.${row.file_type}` as I18nKey)}
                    </div>
                    <div className="flex flex-wrap gap-x-action font-mono text-xs text-fg-muted">
                      {row.extensions.map((extension) => (
                        <span key={extension}>{extension}</span>
                      ))}
                    </div>
                  </div>
                ),
              },
              {
                key: "preprocess",
                header: t("settings.fileTypeDefaults.column.preprocess"),
                className: "align-top min-w-44",
                render: (row) => {
                  const entry = draft[row.file_type];
                  const options = withCurrentValue(row.preprocess_options, entry.preprocess_profile);
                  return (
                    <div className="space-y-text">
                      <SelectField<string>
                        id={`file-type-${row.file_type}-preprocess`}
                        label={`${t(`settings.fileTypeDefaults.type.${row.file_type}` as I18nKey)} ${t("settings.fileTypeDefaults.column.preprocess")}`}
                        labelHidden
                        size="sm"
                        value={entry.preprocess_profile ?? ""}
                        emptyOptionLabel={t("settings.fileTypeDefaults.inherit")}
                        options={options.map((value) => ({ value, label: preprocessLabel(value) }))}
                        disabled={save.isPending}
                        data-testid={`file-type-${row.file_type}-preprocess`}
                        onValueChange={(value) =>
                          updateRow(
                            row.file_type,
                            entryWithPreprocess(row, entry, (value || null) as PreprocessProfileName | null)
                          )
                        }
                      />
                    </div>
                  );
                },
              },
              {
                key: "parser",
                header: t("settings.fileTypeDefaults.column.parser"),
                className: "align-top min-w-44",
                render: (row) => {
                  const entry = draft[row.file_type];
                  const options = withCurrentValue<ParserAdapterBackend>(
                    parserOptionsFor(row, entry.preprocess_profile),
                    entry.parser_adapter_backend
                  );
                  return (
                    <div className="space-y-text">
                      <SelectField<string>
                        id={`file-type-${row.file_type}-parser`}
                        label={`${t(`settings.fileTypeDefaults.type.${row.file_type}` as I18nKey)} ${t("settings.fileTypeDefaults.column.parser")}`}
                        labelHidden
                        size="sm"
                        value={entry.parser_adapter_backend ?? ""}
                        emptyOptionLabel={t("settings.fileTypeDefaults.inherit")}
                        options={options.map((value) => ({ value, label: parserBackendLabel(value) }))}
                        disabled={save.isPending}
                        data-testid={`file-type-${row.file_type}-parser`}
                        onValueChange={(value) =>
                          updateRow(row.file_type, {
                            ...entry,
                            parser_adapter_backend: (value || null) as ParserAdapterBackend | null,
                          })
                        }
                      />
                    </div>
                  );
                },
              },
              {
                key: "chunking",
                header: t("settings.fileTypeDefaults.column.chunking"),
                className: "align-top min-w-44",
                render: (row) => {
                  const entry = draft[row.file_type];
                  return (
                    <SelectField<string>
                      id={`file-type-${row.file_type}-chunking`}
                      label={`${t(`settings.fileTypeDefaults.type.${row.file_type}` as I18nKey)} ${t("settings.fileTypeDefaults.column.chunking")}`}
                      labelHidden
                      size="sm"
                      value={entry.chunking_strategy ?? ""}
                      emptyOptionLabel={t("settings.fileTypeDefaults.inherit")}
                      options={chunkingOptions.map((value) => ({ value, label: chunkingLabel(value) }))}
                      disabled={save.isPending}
                      data-testid={`file-type-${row.file_type}-chunking`}
                      onValueChange={(value) =>
                        updateRow(row.file_type, {
                          ...entry,
                          chunking_strategy: (value || null) as ChunkingStrategyName | null,
                        })
                      }
                    />
                  );
                },
              },
            ]}
          />
          <p className="text-xs text-fg-muted">{t("settings.fileTypeDefaults.reprocessNote")}</p>
          <SaveErrorBanner
            message={reloadLatest ? saveError : null}
            attemptKey={save.submittedAt}
            onReloadLatest={reloadLatest}
            testId="file-type-defaults-save-error"
          />
          <FormActionBar
            ariaLabel={t("settings.fileTypeDefaults.actions.label")}
            primaryActions={[
              {
                id: "save",
                label: t("settings.fileTypeDefaults.actions.save"),
                icon: Save,
                loading: save.isPending,
                disabled: !dirty,
                onClick: submit,
              },
            ]}
            secondaryActions={[
              {
                id: "reset",
                label: t("settings.fileTypeDefaults.actions.reset"),
                icon: RotateCcw,
                disabled: !dirty || save.isPending,
                onClick: () => {
                  save.reset();
                  edit.discard();
                },
              },
            ]}
            restoreDefaultsAction={{
              id: "restore-defaults",
              label: t("settings.fileTypeDefaults.actions.restoreDefaults"),
              icon: History,
              disabled: save.isPending || draftsEqual(draft, draftFromBuiltin(settings)),
              onClick: () => {
                save.reset();
                setDraft(draftFromBuiltin(settings));
              },
            }}
            status={
              save.isError && !reloadLatest ? (
                <FormStatus tone="danger" message={saveError} />
              ) : dirty ? (
                <FormStatus tone="warning" message={t("settings.fileTypeDefaults.actions.unsaved")} />
              ) : null
            }
          />
        </div>
      </Section>
    </PageBody>
  );
}

export default FileTypeDefaultsSettingsClient;
