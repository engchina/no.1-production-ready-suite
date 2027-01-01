import {
  MessageText,
  Button,
  FormActionBar,
  FormSkeleton,
  FormStatus,
  SelectField,
  type SelectFieldOption,
  TextField,
  TextareaField,
  TimedLoadingState,
  SaveErrorBanner,
  useEditableForm,
} from "@production-ready/ui";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { History, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { ApiError, api, type ExtractionFieldDefinition, type ExtractionFieldValueType } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import {
  queryKeys,
  useExtractionFieldsSettings,
  useResetExtractionFieldsSettings,
  useUpdateExtractionFieldsSettings,
} from "@/lib/queries";

import {
  EXTRACTION_FIELD_DESCRIPTION_MAX,
  EXTRACTION_FIELD_NAME_MAX,
  EXTRACTION_FIELD_VALUE_TYPES,
  MAX_EXTRACTION_FIELDS,
  type ExtractionFieldRow,
  definitionsFromRows,
  newExtractionFieldRow,
  rowsFromDefinitions,
  sameDefinitions,
  validateExtractionFieldRows,
} from "./ExtractionFieldsEditor.logic";

const VALUE_TYPE_OPTIONS: SelectFieldOption<ExtractionFieldValueType>[] =
  EXTRACTION_FIELD_VALUE_TYPES.map((value) => ({
    value,
    label: t(`settings.extractionFields.valueType.${value}`),
  }));

/**
 * 項目抽出で取り出す項目の定義（`/api/settings/extraction-fields`）を編集する（#528）。
 * 全体の既定の定義（KB に定義が無い文書に使う。#548）。文書解析の「解析後の処理」の項目抽出の中に置く。
 * 一度も保存していない環境は標準の項目を使う（#556）。「標準の項目に戻す」は標準の項目を編集欄に入れるだけで、
 * 「保存」で保存した定義を消す（#5543）。
 */
export function ExtractionFieldsEditor() {
  const query = useExtractionFieldsSettings();
  const save = useUpdateExtractionFieldsSettings();
  const reset = useResetExtractionFieldsSettings();
  const queryClient = useQueryClient();

  if (query.isPending) {
    // ほかの読み込み中と同じく、先頭に文言と経過時間の行、その下に内容の形の Skeleton（#2510）。
    return (
      <TimedLoadingState
        label={t("settings.extractionFields.loading")}
        operationKey="extraction-fields-load"
        testId="extraction-fields-loading"
      >
        <FormSkeleton fields={2} />
      </TimedLoadingState>
    );
  }
  // 裏の取り直しの失敗では、編集中の欄を片付けない。
  if (!query.data) {
    return (
      <ApiErrorState
        error={query.error}
        fallback={t("settings.extractionFields.loadError")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const usesStandard = query.data.uses_standard;
  return (
    <ExtractionFieldsForm
      saved={query.data.fields}
      version={query.data.etag}
      save={save}
      loadLatest={async () => {
        const latest = await api.getExtractionFieldsSettings();
        queryClient.setQueryData(queryKeys.extractionFieldsSettings, latest);
        return latest;
      }}
      description={t("settings.extractionFields.description")}
      notice={
        usesStandard ? (
          <FormStatus
            tone="info"
            size="xs"
            message={t("settings.extractionFields.usingStandard")}
          />
        ) : null
      }
      restoreDefaults={{
        label: t("settings.extractionFields.resetStandard"),
        fields: query.data.standard_fields,
        // 標準の項目を使っている間は戻すものが無い（編集中の変更は「変更を破棄」で戻す）。
        available: !usesStandard,
        pendingMessage: t("settings.extractionFields.resetStandard.pending"),
        save: reset,
      }}
    />
  );
}

interface SavedExtractionFields {
  etag: string;
  fields: ExtractionFieldDefinition[];
}

/** 保存の mutation。保存した定義（`fields`）と版を返す。全体の既定と KB の定義（#548）で共通。 */
export type ExtractionFieldsSaveMutation = UseMutationResult<
  SavedExtractionFields,
  Error,
  { version: string; fields: ExtractionFieldDefinition[] }
>;

/**
 * 既定に戻す（全体の既定の「標準の項目に戻す」・KB の「全体の既定に戻す」。#5543）。押すと `fields` を
 * 編集欄に入れるだけで、そのまま「保存」すると `save`（保存した定義を消す）を送る。写しを保存しないので、
 * 戻す先が後で変わっても追従する。戻した後に項目を編集したら、ふつうの保存（自分の定義）になる。
 */
export interface ExtractionFieldsRestoreDefaults {
  label: string;
  fields: ExtractionFieldDefinition[];
  /** 戻すものがあるか（全体の既定は標準の項目を使っている間は無い）。 */
  available: boolean;
  /** 戻した後、保存するまでの案内。 */
  pendingMessage: string;
  /** 渡すのは、編集を始めたときの版（#7588）。 */
  save: UseMutationResult<SavedExtractionFields, Error, string>;
  onSaved?: () => void;
}

interface ExtractionFieldsFormState {
  rows: ExtractionFieldRow[];
  /** 既定に戻した後、編集せずにいるか（保存で、保存した定義の削除を送る）。 */
  restorePending: boolean;
}

const formOf = (fields: ExtractionFieldDefinition[]): ExtractionFieldsFormState => ({
  rows: rowsFromDefinitions(fields),
  restorePending: false,
});

const sameForm = (left: ExtractionFieldsFormState, right: ExtractionFieldsFormState) =>
  left.restorePending === right.restorePending && sameDefinitions(left.rows, right.rows);

/** 項目の定義の編集欄。保存先は `save` が決める（全体の既定か KB の定義）。 */
export function ExtractionFieldsForm({
  saved,
  version,
  save,
  loadLatest,
  description,
  notice,
  restoreDefaults,
  onDirtyChange,
  testId = "extraction-fields-editor",
}: {
  saved: ExtractionFieldDefinition[];
  /** `saved` の編集の版。 */
  version: string;
  save: ExtractionFieldsSaveMutation;
  /** 競合したときに、最新の定義を読む（#7588）。 */
  loadLatest: () => Promise<SavedExtractionFields>;
  description: string;
  /** 説明の下に出す定義の状態（全体の既定の「標準の項目を使っています」など）。 */
  notice?: ReactNode;
  restoreDefaults?: ExtractionFieldsRestoreDefaults;
  /** 未保存の変更の有無。呼び出し側が、変更の途中の編集欄を片付けないために使う（安定した関数を渡す）。 */
  onDirtyChange?: (dirty: boolean) => void;
  testId?: string;
}) {
  const savedForm = useMemo(() => formOf(saved), [saved]);
  // 編集中の内容と版は、背景の再取得で上書きしない（UX 契約 workspace-state。#7588）。
  const draft = useEditableForm({ saved: savedForm, version, same: sameForm });
  const { rows, restorePending } = draft.form;
  const { dirty } = draft;
  const [attempted, setAttempted] = useState(false);
  const restoreSave = restoreDefaults?.save;
  const saving = save.isPending || Boolean(restoreSave?.isPending);
  const saveError = save.error ?? restoreSave?.error ?? null;
  const reloadLatest = draft.reloadOnConflict(saveError, async () => {
    const latest = await loadLatest();
    clearStatus();
    setAttempted(false);
    return { saved: formOf(latest.fields), version: latest.etag };
  });
  const saveErrorMessage =
    saveError instanceof ApiError ? saveError.message : t("settings.extractionFields.saveError");
  useLeaveGuard(dirty);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  const errors = validateExtractionFieldRows(rows);
  const visibleErrors = attempted ? errors : {};
  const atLimit = rows.length >= MAX_EXTRACTION_FIELDS;

  function clearStatus() {
    save.reset();
    restoreSave?.reset();
  }

  /** 行を変える。既定に戻した後に変えたら、ふつうの保存（自分の定義）になる。 */
  function setRows(update: (rows: ExtractionFieldRow[]) => ExtractionFieldRow[]) {
    clearStatus();
    draft.setForm((current) => ({ rows: update(current.rows), restorePending: false }));
  }

  function edit(key: string, update: Partial<ExtractionFieldDefinition>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...update } : row)));
  }

  function add() {
    const row = newExtractionFieldRow();
    setRows((current) => [...current, row]);
    // 追加した行の項目名へフォーカスを移す（描画の後）。
    requestAnimationFrame(() => document.getElementById(`${row.key}-name`)?.focus());
  }

  function remove(key: string) {
    setRows((current) => current.filter((row) => row.key !== key));
  }

  function discard() {
    clearStatus();
    setAttempted(false);
    draft.discard();
  }

  function restore() {
    if (!restoreDefaults) return;
    clearStatus();
    setAttempted(false);
    draft.setForm({ rows: rowsFromDefinitions(restoreDefaults.fields), restorePending: true });
  }

  function applySaved(data: SavedExtractionFields) {
    setAttempted(false);
    draft.markSaved(formOf(data.fields), data.etag, draft.form);
  }

  function submit() {
    if (restorePending && restoreSave) {
      restoreSave.mutate(draft.version, {
        onSuccess: (data) => {
          applySaved(data);
          restoreDefaults?.onSaved?.();
        },
      });
      return;
    }
    setAttempted(true);
    const firstError = rows.find((row) => errors[row.key]);
    if (firstError) {
      document.getElementById(`${firstError.key}-name`)?.focus();
      return;
    }
    save.mutate({ version: draft.version, fields: definitionsFromRows(rows) }, { onSuccess: applySaved });
  }

  return (
    <div className="space-y-block" data-testid={testId}>
      <p className="text-xs leading-relaxed text-fg-muted"><MessageText text={description} /></p>
      {notice}
      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-border p-frame text-sm text-fg-muted">
          <MessageText text={t("settings.extractionFields.none")} />
        </p>
      ) : (
        // 表形式の定義の行は全幅。名前は md・型は sm を保ち、説明に残りの幅を使う。
        // 1 行に 1 項目の欄を並べる表の形の編集の行なので、説明の欄（残りの幅）は欄の幅の段の検査
        // （findFieldsOffWidthScale）の対象から外す（表の中の欄と同じ扱い）。
          <ol className="space-y-action" data-field-width-exempt="">
            {rows.map((row, index) => {
              const error = visibleErrors[row.key];
              const rowLabel = t("settings.extractionFields.rowLabel", { index: index + 1 });
              return (
                <li
                  key={row.key}
                  aria-label={rowLabel}
                  className="grid min-w-0 grid-cols-1 gap-block rounded-md border border-border bg-surface p-frame xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_12rem_auto] xl:items-start"
                >
                  <TextField
                    id={`${row.key}-name`}
                    width="md"
                    label={t("settings.extractionFields.name")}
                    required
                    value={row.name}
                    maxLength={EXTRACTION_FIELD_NAME_MAX}
                    autoComplete="off"
                    disabled={saving}
                    error={error ? t(`settings.extractionFields.error.${error}`) : undefined}
                    onValueChange={(name) => edit(row.key, { name })}
                  />
                  <TextareaField
                    id={`${row.key}-description`}
                    rows={3}
                    width="full"
                    label={t("settings.extractionFields.fieldDescription")}
                    value={row.description}
                    maxLength={EXTRACTION_FIELD_DESCRIPTION_MAX}
                    autoComplete="off"
                    disabled={saving}
                    onValueChange={(description) => edit(row.key, { description })}
                  />
                  <SelectField
                    id={`${row.key}-value-type`}
                    width="sm"
                    label={t("settings.extractionFields.valueType")}
                    value={row.value_type}
                    options={VALUE_TYPE_OPTIONS}
                    disabled={saving}
                    onValueChange={(value_type) => edit(row.key, { value_type })}
                  />
                  {/* 入力欄のラベルの高さの分だけ下げ、入力欄と同じ行にそろえる（xl 以上）。 */}
                  <div className="flex justify-end xl:pt-section">
                    <Button
                      type="button"
                      variant="ghost"
                      tone="danger"
                      iconOnly
                      icon={Trash2}
                      aria-label={t("settings.extractionFields.remove", { index: index + 1 })}
                      disabled={saving}
                      onClick={() => remove(row.key)}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
      )}
      <div className="flex flex-wrap items-center gap-action">
        <Button
          type="button"
          variant="secondary"
          icon={Plus}
          disabled={atLimit || saving}
          onClick={add}
        >
          {t("settings.extractionFields.add")}
        </Button>
        {atLimit ? (
          <span className="text-xs text-fg-muted">
            {t("settings.extractionFields.limit", { max: MAX_EXTRACTION_FIELDS })}
          </span>
        ) : null}
      </div>
      <SaveErrorBanner
        message={reloadLatest ? saveErrorMessage : null}
        attemptKey={Math.max(save.submittedAt, restoreSave?.submittedAt ?? 0)}
        onReloadLatest={reloadLatest}
        testId={`${testId}-save-error`}
      />
      <FormActionBar
        ariaLabel={t("settings.extractionFields.actionsLabel")}
        primaryActions={[
          {
            id: "save",
            label: t("settings.extractionFields.save"),
            icon: Save,
            loading: saving,
            disabled: !dirty,
            onClick: submit,
          },
        ]}
        secondaryActions={[
          {
            id: "discard",
            label: t("settings.extractionFields.discard"),
            icon: RotateCcw,
            disabled: !dirty || saving,
            onClick: discard,
          },
        ]}
        restoreDefaultsAction={
          restoreDefaults
            ? {
                id: "restore-defaults",
                label: restoreDefaults.label,
                icon: History,
                disabled: saving || restorePending || !restoreDefaults.available,
                onClick: restore,
              }
            : undefined
        }
        status={
          saveError && !reloadLatest ? (
            <FormStatus tone="danger" message={saveErrorMessage} />
          ) : restorePending && restoreDefaults ? (
            <FormStatus tone="warning" message={restoreDefaults.pendingMessage} />
          ) : (save.isSuccess || restoreSave?.isSuccess) && !dirty ? (
            <FormStatus tone="success" message={t("settings.extractionFields.saved")} />
          ) : null
        }
      />
    </div>
  );
}
