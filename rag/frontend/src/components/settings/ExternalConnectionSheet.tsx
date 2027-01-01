import {
  ActionResultRegion,
  MessageText,
  FormActionBar,
  FormGrid,
  FormStatus,
  SaveErrorBanner,
  ProcessingIndicator,
  SecretField,
  SideSheet,
  StatusBadge,
  TextField,
  useEditableForm,
  type FieldWidth,
} from "@production-ready/ui";
import {
  SettingsTestResultPanel,
  toSettingsTestResultDetails,
  type SettingsTestResultTone,
} from "@production-ready/system-settings";
import { Plug, RotateCcw, Save } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  api,
  ApiError,
  type ExternalParserBackendName,
  type ExternalParserConnectionData,
  type ExternalParserConnectionStatus,
  type ExternalParserConnectionStatusData,
} from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { queryKeys, useExternalParserStatus, useUpdateParserAdapterSettings } from "@/lib/queries";
import { toast } from "@/lib/toast";

import { FeaturePromptDisclosure } from "./AnswerPromptEditor";
import {
  connectionFormFromSettings,
  connectionUpdatePayload,
  sameConnectionForm,
  validateConnectionForm,
  type ConnectionFieldErrors,
  type ExternalParserConnectionForm,
} from "./ExternalConnectionSheet.logic";

const EXTERNAL_PROTOCOL_LABEL = "OpenAI /v1/chat/completions";
const EXTERNAL_ENDPOINT_PLACEHOLDER = "https://api.example.com/v1";

/** 外部 GPU 接続の欄の上限（backend の ExternalParserConnectionUpdate の max_length と同じ。#976）。 */
const EXTERNAL_CONNECTION_MAX_LENGTH = { endpoint: 2048, model: 512, apiKey: 4096 } as const;

export function externalConnectionSheetId(backend: ExternalParserBackendName) {
  return `external-parser-connection-sheet-${backend}`;
}

/**
 * 外部 GPU 解析エンジンの接続の設定（Endpoint・Model・API key・接続の確認・読み取りプロンプト）を右のサイドパネルで開く（#4740）。
 * 形は根拠を表示するパネル（`EvidenceSourceSheet`）と同じ `SideSheet`（右・`wide`・開くとパネルへフォーカス）。
 * 保存はパネルの中で行い、接続だけを送る（画面の使用エンジンの未保存の選択は送らない）。未保存のまま閉じるときは確認する。
 * API key の値は欄にも応答にも出さず、設定済みかどうかだけを示す。
 */
export function ExternalConnectionSheet({
  backend,
  backendLabel,
  connection,
  open,
  onClose,
}: {
  backend: ExternalParserBackendName;
  backendLabel: string;
  connection: ExternalParserConnectionData | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const save = useUpdateParserAdapterSettings();
  const statusQuery = useExternalParserStatus(backend);
  // 接続確認の所要時間は、押してから結果が返るまでを画面で測る。
  const [elapsedMs, setElapsedMs] = useState<number | undefined>(undefined);
  async function runConnectionTest() {
    const startedAt = Date.now();
    await statusQuery.refetch();
    setElapsedMs(Date.now() - startedAt);
  }
  const queryClient = useQueryClient();
  // 版はこの接続だけのもの（解析エンジンの選択・解析後の処理の保存とは競合しない。#7588）。
  const edit = useEditableForm({
    saved: connectionFormFromSettings(backend, connection),
    version: connection?.etag ?? "",
    same: sameConnectionForm,
  });
  const { form, setForm, dirty: connectionDirty } = edit;
  const [errors, setErrors] = useState<ConnectionFieldErrors>({});
  const [promptDirty, setPromptDirty] = useState(false);
  // 閉じるたびに増やし、読み取りプロンプトの編集中の内容を捨てる。パネルは閉じる動きの間も描くので、本体ごとは作り直さない。
  const [session, setSession] = useState(0);
  // 最初に開くまで中身を描かない（プロンプトの取得などをしない）。
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);

  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getParserAdapterSettings();
    const current = latest.connections.find((candidate) => candidate.backend === backend);
    queryClient.setQueryData(queryKeys.parserAdapterSettings, latest);
    save.reset();
    setErrors({});
    return { saved: connectionFormFromSettings(backend, current), version: current?.etag ?? "" };
  });
  const confirmDiscard = useLeaveGuard(connectionDirty || promptDirty, save.isPending, {
    discardDescription: t("settings.parserAdapters.connection.discardDescription"),
    discardConfirm: t("settings.parserAdapters.connection.discardConfirm"),
  });

  function update(change: Partial<ExternalParserConnectionForm>) {
    save.reset();
    setErrors((current) => {
      const next = { ...current };
      for (const field of Object.keys(change)) delete next[`${backend}.${field}`];
      return next;
    });
    setForm((current) => ({ ...current, ...change }));
  }

  function discardConnection() {
    save.reset();
    setErrors({});
    edit.discard();
  }

  async function requestClose() {
    if (!(await confirmDiscard())) return;
    discardConnection();
    setSession((current) => current + 1);
    onClose();
  }

  function submit() {
    if (save.isPending) return;
    const nextErrors = validateConnectionForm(backend, form);
    setErrors(nextErrors);
    const firstError = Object.keys(nextErrors)[0];
    if (firstError) {
      requestAnimationFrame(() => focusConnectionError(firstError));
      return;
    }
    save.mutate(
      { version: edit.version, body: { connections: [connectionUpdatePayload(backend, form)] } },
      {
        onSuccess: (data) => {
          const saved = data.connections.find((candidate) => candidate.backend === backend);
          edit.markSaved(connectionFormFromSettings(backend, saved), saved?.etag ?? "", form);
          // 保存の成功は Toast、失敗は操作の行の FormStatus（messaging.md §10.2）。
          toast.success(t("settings.parserAdapters.actions.saved"));
        },
      }
    );
  }

  const saving = save.isPending;
  const saveError =
    save.error instanceof ApiError ? save.error.message : t("settings.parserAdapters.saveError");

  return (
    <SideSheet
      id={externalConnectionSheetId(backend)}
      open={open}
      onClose={() => void requestClose()}
      title={t("settings.parserAdapters.connection.settingsLabel", { backend: backendLabel })}
      closeLabel={t("common.dismiss")}
      side="right"
      size="wide"
      initialFocus="dialog"
      bodyClassName="gap-block"
      data-testid={`external-parser-connection-${backend}`}
    >
      {opened ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-action">
            <div className="min-w-0 flex-1 basis-60 space-y-text">
              <p className="break-all text-xs text-fg-muted">{EXTERNAL_PROTOCOL_LABEL}</p>
              <p className="text-xs leading-relaxed text-fg-muted">
                {t("settings.parserAdapters.connection.description")}
              </p>
            </div>
            <ConnectionConfiguredBadge configured={Boolean(connection?.configured)} />
          </div>

          <FormGrid columns={1}>
            <ConnectionTextField
              id={`external-parser-${backend}-endpoint`}
              label={t("settings.parserAdapters.connection.endpoint")}
              width="full"
              type="url"
              maxLength={EXTERNAL_CONNECTION_MAX_LENGTH.endpoint}
              value={form.endpoint}
              placeholder={EXTERNAL_ENDPOINT_PLACEHOLDER}
              error={errors[`${backend}.endpoint`]}
              disabled={saving}
              onChange={(endpoint) => update({ endpoint })}
            />
            <ConnectionTextField
              id={`external-parser-${backend}-model`}
              label={t("settings.parserAdapters.connection.model")}
              width="md"
              maxLength={EXTERNAL_CONNECTION_MAX_LENGTH.model}
              value={form.model}
              placeholder="model-id"
              // Endpoint を入力したときだけ Model が要る（validateConnectionForm と同じ条件。#531）
              required={Boolean(form.endpoint.trim())}
              error={errors[`${backend}.model`]}
              disabled={saving}
              onChange={(model) => update({ model })}
            />
            {/* secret は共有の SecretField（保存済みのバッジ・空欄で保存したときの説明・削除の指定。#6255）。 */}
            <SecretField
              id={`external-parser-${backend}-api-key`}
              label={t("settings.parserAdapters.connection.apiKey")}
              width="lg"
              maxLength={EXTERNAL_CONNECTION_MAX_LENGTH.apiKey}
              value={form.api_key}
              onValueChange={(api_key) => update({ api_key, clear_api_key: false })}
              hasSavedSecret={Boolean(connection?.api_key_configured)}
              savedLabel={t("settings.parserAdapters.connection.apiKeySaved")}
              notSetLabel={t("settings.parserAdapters.connection.apiKeyNotSet")}
              showLabel={t("settings.parserAdapters.connection.apiKeyShow")}
              hideLabel={t("settings.parserAdapters.connection.apiKeyHide")}
              disabled={saving}
              clearOption={{
                label: t("settings.parserAdapters.connection.clearApiKey"),
                checked: form.clear_api_key,
                onCheckedChange: (checked) => update({ clear_api_key: checked, api_key: "" }),
              }}
            />
          </FormGrid>

          <SaveErrorBanner
            message={reloadLatest ? saveError : null}
            attemptKey={save.submittedAt}
            onReloadLatest={reloadLatest}
            testId={`external-parser-${backend}-save-error`}
          />
          <FormActionBar
            ariaLabel={t("settings.parserAdapters.connection.actionsLabel", { backend: backendLabel })}
            primaryActions={[
              {
                id: "save",
                label: t("settings.parserAdapters.actions.save"),
                icon: Save,
                loading: saving,
                disabled: !connectionDirty,
                onClick: submit,
              },
            ]}
            // 変更を破棄は保存のすぐ右、接続テストはその後ろ（#6314）。
            secondaryActions={[
              {
                id: "reset",
                label: t("settings.parserAdapters.actions.reset"),
                icon: RotateCcw,
                disabled: !connectionDirty || saving,
                onClick: discardConnection,
              },
              {
                id: "test-connection",
                label: t("settings.parserAdapters.connection.test"),
                icon: Plug,
                loading: statusQuery.isFetching,
                disabled: saving || connectionDirty || !connection?.configured,
                onClick: () => void runConnectionTest(),
              },
            ]}
            status={
              save.isError && !reloadLatest ? (
                <FormStatus tone="danger" message={saveError} />
              ) : connectionDirty ? (
                <FormStatus tone="warning" message={t("settings.parserAdapters.actions.unsaved")} />
              ) : null
            }
          />

          <ConnectionTestFeedback
            backend={backend}
            backendLabel={backendLabel}
            statusQuery={statusQuery}
            elapsedMs={elapsedMs}
            dirty={connectionDirty}
          />

          <FeaturePromptDisclosure key={session} promptKey="external_ocr" onDirtyChange={setPromptDirty} />
        </>
      ) : null}
    </SideSheet>
  );
}

function ConnectionTestFeedback({
  backend,
  backendLabel,
  statusQuery,
  elapsedMs,
  dirty,
}: {
  backend: ExternalParserBackendName;
  backendLabel: string;
  statusQuery: ReturnType<typeof useExternalParserStatus>;
  elapsedMs: number | undefined;
  dirty: boolean;
}) {
  return (
    <div className="space-y-action">
      {statusQuery.isFetching ? (
        // 外部の GPU parser へ実際に接続するため、起動直後や高負荷時は数秒以上かかる。
        <ProcessingIndicator
          active
          label={t("settings.parserAdapters.connection.testing", { backend: backendLabel })}
          operationKey={`external-parser-status-${backend}`}
          placement="action"
          activityIcon="none"
          testId={`external-parser-status-processing-${backend}`}
        />
      ) : null}
      {dirty ? (
        <p className="text-xs leading-relaxed text-fg-muted">
          <MessageText text={t("settings.parserAdapters.connection.saveBeforeTest")} />
        </p>
      ) : null}
      {/* 結果は操作の行の下に全幅で出し、入力を変えたら消す（messaging.md §10）。 */}
      <ActionResultRegion loading={statusQuery.isFetching} operationKey={`external-parser-status-${backend}`}>
        {!dirty && (statusQuery.data || statusQuery.isError) ? (
          <ConnectionTestResult
            backend={backend}
            data={statusQuery.isError ? undefined : statusQuery.data}
            error={statusQuery.isError ? statusQuery.error : null}
            elapsedMs={elapsedMs}
            checkedAt={statusQuery.isError ? statusQuery.errorUpdatedAt : statusQuery.dataUpdatedAt}
          />
        ) : null}
      </ActionResultRegion>
    </div>
  );
}

function ConnectionTextField({
  id,
  label,
  value,
  width,
  type = "text",
  maxLength,
  placeholder,
  required = false,
  error,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  /** 値の種類の幅（URL は full、モデル名は md、API キーは lg。#1891）。 */
  width: FieldWidth;
  type?: "text" | "url";
  /** backend（ExternalParserConnectionUpdate）と同じ上限（#976）。 */
  maxLength: number;
  placeholder?: string;
  required?: boolean;
  error?: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <TextField
      id={id}
      className="min-w-0"
      label={label}
      width={width}
      type={type}
      maxLength={maxLength}
      value={value}
      placeholder={placeholder}
      required={required}
      disabled={disabled}
      autoComplete="off"
      error={error}
      onValueChange={onChange}
    />
  );
}

/** 接続設定の有無（リソースの状態）。共有の StatusBadge で出す（messaging.md §10.2）。 */
export function ConnectionConfiguredBadge({ configured }: { configured: boolean }) {
  return (
    <StatusBadge
      variant={configured ? "success" : "warning"}
      label={
        configured
          ? t("settings.parserAdapters.connection.configured")
          : t("settings.parserAdapters.serviceBackend.unconfigured")
      }
    />
  );
}

const CONNECTION_TEST_TONE: Record<ExternalParserConnectionStatus, SettingsTestResultTone> = {
  available: "success",
  unconfigured: "warning",
  unreachable: "danger",
  model_missing: "danger",
  invalid_response: "danger",
};

/**
 * 接続確認の結果パネル（システム設定の接続テストと同じ部品。messaging.md §10）。
 * 1 文目に何が起きたか、次に所要時間。backend・状態・version・警告コードは「詳細」に畳む。
 */
function ConnectionTestResult({
  backend,
  data,
  error,
  elapsedMs,
  checkedAt,
}: {
  backend: ExternalParserBackendName;
  data: ExternalParserConnectionStatusData | undefined;
  error: unknown;
  elapsedMs: number | undefined;
  checkedAt: number;
}) {
  const checkedAtText = checkedAt ? formatDateTime(new Date(checkedAt).toISOString()) : undefined;
  const testId = `external-parser-test-result-${backend}`;
  if (error || !data) {
    const apiError = error instanceof ApiError ? error : null;
    return (
      <SettingsTestResultPanel
        tone="danger"
        message={apiError?.message ?? t("settings.parserAdapters.connection.testFailed")}
        elapsedMs={elapsedMs}
        checkedAt={checkedAtText}
        details={toSettingsTestResultDetails({
          backend,
          status_code: apiError?.status,
          error_code: apiError?.errorCode,
          request_id: apiError?.requestId,
        })}
        testId={testId}
      />
    );
  }
  return (
    <SettingsTestResultPanel
      tone={CONNECTION_TEST_TONE[data.status]}
      message={t(`settings.parserAdapters.connection.status.${data.status}` as I18nKey)}
      elapsedMs={elapsedMs}
      checkedAt={checkedAtText}
      details={toSettingsTestResultDetails({
        backend: data.backend,
        status: data.status,
        version: data.version,
        warning_code: data.warning_code,
      })}
      testId={testId}
    />
  );
}

function focusConnectionError(key: string) {
  const [backend, field] = key.split(".");
  document.getElementById(`external-parser-${backend}-${field}`)?.focus();
}
