import {
  ActionResultRegion,
  MessageText,
  DISPLAY_DATE_TIME,
  displayDateTimeFormat,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  FormActionBar,
  FormGrid,
  FormStatus,
  PageBody,
  ProcessingIndicator,
  SaveErrorBanner,
  SecretField,
  SelectField,
  FormSkeleton,
  Skeleton,
  StatusBadge,
  TextField,
  TimedLoadingState,
  notifyRefreshSuccess,
  toast,
  useEditableForm,
  type SelectFieldOption,
} from "@production-ready/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  CloudDownload,
  Database,
  PlugZap,
  Power,
  PowerOff,
  RefreshCw,
  Save,
  Server,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import {
  useSettingsDraftGuard,
  type DraftGuardMessages,
} from "../guards/useSettingsDraftGuard";
import { FileDropzone } from "../oci/FileDropzone";
import { discardChangesAction, settingsFormStatus } from "../settings-form/formActions";
import {
  SettingsTestResultPanel,
  toSettingsTestResultDetails,
} from "../oci/SettingsTestResultPanel";
import { AidpIntegrationCard } from "./AidpIntegrationCard";
import {
  useAdbInfo,
  useDatabaseSettings,
  useDownloadDatabaseWallet,
  useRevealDatabasePassword,
  useStartAdb,
  useStopAdb,
  useTestDatabaseSettings,
  useUpdateAdbSettings,
  useUpdateDatabaseSettings,
  useUploadDatabaseWallet,
  type DatabaseChangedHandler,
} from "./hooks";
import { t, type DatabaseMessageKey } from "./messages";
import { DATABASE_SETTINGS_QUERY_KEY } from "./types";
import type {
  AdbInfoData,
  DatabaseConnectionSecurity,
  DatabaseConnectionTestResult,
  DatabaseSettingsApi,
  DatabaseSettingsData,
  DatabaseSettingsUpdate,
} from "./types";

interface DatabaseSettingsForm {
  user: string;
  dsn: string;
  connectionSecurity: DatabaseConnectionSecurity;
  password: string;
  clearPassword: boolean;
  walletPassword: string;
  clearWalletPassword: boolean;
}

interface DatabaseSettingsFormErrors {
  user?: string;
  dsn?: string;
  password?: string;
  walletPassword?: string;
  wallet?: string;
}

/**
 * Wallet の取得を始めた所。結果（実行中・失敗）を出す場所を分ける。
 * - auto / wallet-field / wallet-refetch: DB 接続のカードの Wallet の欄
 * - adb-save: ADB 管理の「保存」の操作の行
 */
type WalletDownloadSource = "auto" | "wallet-field" | "wallet-refetch" | "adb-save";
type AdbManagementOperation = "save" | "start" | "stop";

/**
 * ADB の操作の失敗の 1 文目（失敗した操作の文。messaging.md §10.3。#6215）。
 */
const ADB_OPERATION_FAILURE_KEYS: Partial<
  Record<AdbManagementOperation, DatabaseMessageKey>
> = {
  save: "settings.adb.notify.saveFailed",
  start: "settings.adb.notify.startFailed",
  stop: "settings.adb.notify.stopFailed",
};

const EMPTY_FORM: DatabaseSettingsForm = {
  user: "",
  dsn: "",
  connectionSecurity: "wallet_mtls",
  password: "",
  clearPassword: false,
  walletPassword: "",
  clearWalletPassword: false,
};

function databaseConnectionSecurityOptions() {
  return [
    {
      value: "wallet_mtls",
      label: t("settings.database.connectionSecurity.walletMtlS"),
      description: t(
        "settings.database.connectionSecurity.walletMtlS.description",
      ),
    },
    {
      value: "walletless_tls",
      label: t("settings.database.connectionSecurity.walletlessTls"),
      description: t(
        "settings.database.connectionSecurity.walletlessTls.description",
      ),
    },
  ] satisfies SelectFieldOption<DatabaseConnectionSecurity>[];
}

export interface DatabaseSettingsPageProps {
  /** 製品の API 関数（GET / PATCH /api/settings/database ほか）。 */
  api: DatabaseSettingsApi;
  /** API エラーから画面に出すメッセージを取り出す（製品の ApiError など）。undefined なら既定の文言。 */
  errorMessage?: (error: unknown) => string | undefined;
  /** Walletless TLS を選べるようにする（backend の接続処理が対応している製品だけ）。 */
  connectionSecurity?: boolean;
  /** 接続設定・Wallet・ADB の起動を変えたあとに呼ぶ（製品の DB 接続状態の query を更新する）。 */
  onDatabaseChanged?: DatabaseChangedHandler;
  /** 読み込み中の表示（NL2SQL は経過時間付きの表示を渡す）。 */
  loadingFallback?: ReactNode;
  /** 離脱確認ダイアログの文言の上書き。 */
  draftGuardMessages?: Partial<DraftGuardMessages>;
  /** 接続設定の下に置く製品固有のカード（NL2SQL の Select AI、RAG のシステムテーブル）。 */
  children?: ReactNode;
}

/**
 * データベース設定（3製品共通。NL2SQL の画面を基準に移設。#108）。PageHeader は製品の route が描く。
 *
 * - ADB の情報取得・起動・停止、Oracle AI Database の接続設定、Wallet（アップロード / OCI から自動取得）
 * - 保存中・テスト中は入力を止め、未保存のまま離れようとすると確認する
 * - 編集している間は背景の再取得で入力を変えない。ほかの人が先に保存していたら保存を断り、
 *   「最新の内容を読み込む」を出す（#7588）
 */
export function DatabaseSettingsPage({
  api,
  errorMessage,
  connectionSecurity: connectionSecurityEnabled = false,
  onDatabaseChanged,
  loadingFallback,
  draftGuardMessages,
  children,
}: DatabaseSettingsPageProps) {
  const queryClient = useQueryClient();
  const query = useDatabaseSettings(api);
  const save = useUpdateDatabaseSettings(api, onDatabaseChanged);
  const walletUpload = useUploadDatabaseWallet(api, onDatabaseChanged);
  const walletDownload = useDownloadDatabaseWallet(api, onDatabaseChanged);
  const passwordReveal = useRevealDatabasePassword(api);
  const test = useTestDatabaseSettings(api);
  const canRevealPassword = Boolean(api.revealDatabasePassword);
  const resetTest = test.reset;

  const [errors, setErrors] = useState<DatabaseSettingsFormErrors>({});
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [walletPasswordVisible, setWalletPasswordVisible] = useState(false);
  const [optimisticSettings, setOptimisticSettings] =
    useState<DatabaseSettingsData | null>(null);
  const [walletDownloadSource, setWalletDownloadSource] =
    useState<WalletDownloadSource | null>(null);

  const userRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const walletPasswordRef = useRef<HTMLInputElement>(null);
  const autoWalletAttemptedRef = useRef<Set<string>>(new Set());
  const resetPasswordReveal = passwordReveal.reset;

  // 「表示」で取り出した保存済みのパスワード。欄に入っても変更として数えない（#6313）。
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  const latestSettings = optimisticSettings ?? query.data;
  const withoutRevealed = (value: DatabaseSettingsForm) =>
    JSON.stringify({
      ...value,
      password: value.password === revealedPassword ? "" : value.password,
    });
  const edit = useEditableForm({
    saved: latestSettings ? formFromSettings(latestSettings) : EMPTY_FORM,
    version: latestSettings ? latestSettings.etag : "",
    same: (left, right) => withoutRevealed(left) === withoutRevealed(right),
  });
  const { form, setForm, dirty } = edit;
  const operationBusy =
    save.isPending ||
    test.isPending ||
    walletUpload.isPending ||
    walletDownload.isPending ||
    passwordReveal.isPending;
  useSettingsDraftGuard(dirty, operationBusy, draftGuardMessages);

  useEffect(() => {
    if (query.data) setOptimisticSettings(null);
  }, [query.data]);

  const downloadWallet = walletDownload.mutate;
  const downloadWalletAsync = walletDownload.mutateAsync;
  const resetWalletDownload = walletDownload.reset;

  useEffect(() => {
    const settings = query.data;
    const adbOcid = settings?.adb_ocid.trim() ?? "";
    const usesWalletMtlS = settings?.connection_security !== "walletless_tls";
    if (!settings || settings.wallet_uploaded || !adbOcid) return;
    if (!usesWalletMtlS) return;
    if (autoWalletAttemptedRef.current.has(adbOcid)) return;

    autoWalletAttemptedRef.current.add(adbOcid);
    setWalletDownloadSource("auto");
    resetWalletDownload();
    downloadWallet();
  }, [downloadWallet, query.data, resetWalletDownload]);

  useEffect(() => {
    const result = walletDownload.data;
    if (!result) return;
    setOptimisticSettings(result.settings);
    resetTest();
    if (result.status === "downloaded") {
      toast.success(t("settings.database.wallet.autoDownload.success"));
    }
    setWalletDownloadSource(null);
  }, [resetTest, walletDownload.data]);

  function updateForm(update: Partial<DatabaseSettingsForm>) {
    if ("password" in update || "clearPassword" in update)
      resetPasswordReveal();
    setForm((current) => ({ ...current, ...update }));
    setErrors((current) => clearChangedErrors(current, update));
    resetTest();
  }

  function updatePasswordClear(clear: boolean) {
    if (clear) setPasswordVisible(false);
    updateForm({ clearPassword: clear, password: clear ? "" : form.password });
  }

  function updateWalletPasswordClear(clear: boolean) {
    if (clear) setWalletPasswordVisible(false);
    updateForm({
      clearWalletPassword: clear,
      walletPassword: clear ? "" : form.walletPassword,
    });
  }

  async function togglePasswordVisible(settings: DatabaseSettingsData) {
    if (passwordVisible) {
      setPasswordVisible(false);
      return;
    }
    if (canRevealPassword && settings.has_password && !form.password) {
      try {
        const data = await passwordReveal.mutateAsync();
        updateForm({ password: data.password });
        setRevealedPassword(data.password);
        setPasswordVisible(true);
      } catch {
        setPasswordVisible(false);
      }
      return;
    }
    setPasswordVisible(true);
  }

  function submit(settings: DatabaseSettingsData) {
    if (operationBusy) return;
    if (!validateForm(settings, true)) return;
    save.mutate({ version: edit.version, payload: payloadFromForm(form, settings) }, {
      onSuccess: (data) => {
        edit.markSaved(formFromSettings(data), data.etag, form);
        setPasswordVisible(false);
        setWalletPasswordVisible(false);
        setRevealedPassword(null);
        resetPasswordReveal();
        setOptimisticSettings(data);
        setErrors({});
        toast.success(t("settings.database.actions.saved"));
      },
    });
  }

  /** 接続の欄を最後に保存した値へ戻す（#6312）。 */
  function discard() {
    if (operationBusy) return;
    edit.discard();
    setErrors({});
    setPasswordVisible(false);
    setWalletPasswordVisible(false);
    setRevealedPassword(null);
    resetPasswordReveal();
    save.reset();
    resetTest();
  }

  function runTest(settings: DatabaseSettingsData) {
    if (operationBusy) return;
    if (!validateForm(settings, false)) return;
    test.reset();
    test.mutate(payloadFromForm(form, settings));
  }

  function validateForm(
    settings: DatabaseSettingsData,
    requirePassword: boolean,
  ) {
    const nextErrors: DatabaseSettingsFormErrors = {};
    if (!form.user.trim())
      nextErrors.user = t("settings.database.validation.userRequired");
    if (!form.dsn.trim())
      nextErrors.dsn = t(dsnRequiredMessageKey(form.connectionSecurity, settings.available_services));
    if (
      requirePassword &&
      !settings.has_password &&
      !form.password.trim() &&
      !form.clearPassword
    ) {
      nextErrors.password = t("settings.database.validation.passwordRequired");
    }
    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      focusFirstInvalid(nextErrors, {
        user: userRef,
        password: passwordRef,
        walletPassword: walletPasswordRef,
      });
      return false;
    }
    return true;
  }

  function uploadWallet(file: File) {
    if (operationBusy) return;
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setErrors((current) => ({
        ...current,
        wallet: t("settings.database.validation.invalidWalletZip"),
      }));
      return;
    }

    setErrors((current) => ({ ...current, wallet: undefined }));
    setWalletDownloadSource(null);
    resetWalletDownload();
    resetTest();
    walletUpload.mutate(file, {
      onSuccess: (data) => {
        setOptimisticSettings(data);
        setPasswordVisible(false);
        setWalletPasswordVisible(false);
        toast.success(
          t("settings.database.actions.walletUploaded", {
            fileName: file.name,
          }),
        );
      },
    });
  }

  async function ensureWalletFromOci() {
    setWalletDownloadSource("adb-save");
    resetWalletDownload();
    resetTest();
    return await downloadWalletAsync();
  }

  const saveError =
    errorMessage?.(save.error) ?? t("settings.database.saveError");
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getDatabaseSettings();
    queryClient.setQueryData(DATABASE_SETTINGS_QUERY_KEY, latest);
    setOptimisticSettings(null);
    setErrors({});
    setRevealedPassword(null);
    setPasswordVisible(false);
    setWalletPasswordVisible(false);
    save.reset();
    return { saved: formFromSettings(latest), version: latest.etag };
  });
  const walletUploadError =
    errorMessage?.(walletUpload.error) ??
    t("settings.database.walletUploadError");
  const walletDownloadError =
    errorMessage?.(walletDownload.error) ??
    t("settings.database.wallet.autoDownload.error");
  const passwordRevealError =
    errorMessage?.(passwordReveal.error) ??
    t("settings.database.secrets.revealError");
  const testResult = test.data;
  const adbWalletDownloadActive = walletDownloadSource === "adb-save";
  const walletFieldDownloadActive =
    walletDownloadSource === "auto" ||
    walletDownloadSource === "wallet-field" ||
    walletDownloadSource === "wallet-refetch";
  const walletRefetchPending =
    walletDownload.isPending && walletDownloadSource === "wallet-refetch";
  // 「OCI から Wallet を再取得」は Wallet（mTLS）の接続で、ADB OCID があるときだけ出す（#6257）。
  const canRefetchWallet =
    form.connectionSecurity === "wallet_mtls" &&
    Boolean(latestSettings?.adb_ocid.trim());

  if (query.isPending) {
    return (
      <PageBody>
        {loadingFallback ?? (
          // 読み込み中は経過時間付きの表示と、カードの形の Skeleton で覆う（docs/agents/ui.md「読み込み中・一覧・ページング」。
          // NL2SQL が渡していた表示を既定にした）。
          <TimedLoadingState
            label={t("settings.database.loading")}
            operationKey="settings-database-load"
            placement="page"
            testId="settings-database-loading"
          >
            <Skeleton className="h-20 w-full rounded-lg" />
            <FormSkeleton fields={7} />
          </TimedLoadingState>
        )}
      </PageBody>
    );
  }

  if (query.isError) {
    return (
      <PageBody>
        <ErrorState
          message={
            errorMessage?.(query.error) ?? t("settings.database.loadError")
          }
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  }

  const settings = latestSettings;
  if (!settings) return null;

  return (
    <PageBody>
      {/* ページ全体を <fieldset disabled> で包まない。押したボタン（保存・接続テスト・Wallet・パスワードの表示）まで
          ネイティブの disabled になり、フォーカスが body へ外れるため（#355）。他の操作は部品ごとに disabled にし、
          押したボタンは loading（aria-disabled）でフォーカスを保つ（#835）。 */}
      <div aria-busy={operationBusy} className="min-w-0 space-y-section">
        <AdbManagementCard
          api={api}
          errorMessage={errorMessage}
          onDatabaseChanged={onDatabaseChanged}
          settings={settings}
          ensureWalletFromOci={ensureWalletFromOci}
          walletEnsureError={
            walletDownload.isError && adbWalletDownloadActive
              ? walletDownloadError
              : null
          }
          walletEnsurePending={
            walletDownload.isPending && adbWalletDownloadActive
          }
          externalBusy={operationBusy && !(walletDownload.isPending && adbWalletDownloadActive)}
        />

        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(settings);
          }}
        >
          <Card>
            <CardHeader>
              {/* 見出しの行の右端に、カードの対象（Wallet）を OCI から取り直して置き換える操作を置く
                  （buttons.md §7。#6257）。実行中・失敗は Wallet の欄に、成功は toast で出す。 */}
              <div className="flex flex-wrap items-start justify-between gap-block">
                <div className="min-w-0 space-y-text">
                  <CardTitle className="flex items-center gap-action">
                    <Database size={16} className="text-accent-fg" aria-hidden />
                    {t("settings.database.cardTitle")}
                  </CardTitle>
                </div>
                {canRefetchWallet ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={walletRefetchPending}
                    disabled={operationBusy && !walletRefetchPending}
                    onClick={() => {
                      setWalletDownloadSource("wallet-refetch");
                      resetWalletDownload();
                      downloadWallet(true);
                    }}
                    icon={RefreshCw}
                  >
                    {t("settings.database.wallet.refetch")}
                  </Button>
                ) : null}
              </div>
            </CardHeader>

            <CardContent>
              {/* 接続情報は FormGrid（最大 60rem・置き場所 42rem 以上で 2 列）。意味のペア（ユーザー / パスワード、
                  接続方式 / Wallet ZIP、Wallet パスワード / サービス）を入力順のまま同じ行に置き、案内は全幅にする。
                  欄の幅は値の種類の段（#1891）。保存済みの値の削除は SecretField が入力欄の直下に出す。 */}
              <FormGrid>
                <TextField
                  id="oracle-user"
                  label={t("settings.database.field.dbUser")}
                  required
                  value={form.user}
                  ref={userRef}
                  disabled={operationBusy}
                  onValueChange={(value) => updateForm({ user: value })}
                  placeholder={t("settings.database.placeholder.dbUser")}
                  error={errors.user}
                  width="md"
                />
                <SecretField
                  id="oracle-password"
                  ref={passwordRef}
                  label={t("settings.database.field.dbPassword")}
                  required={!settings.has_password}
                  value={form.password}
                  disabled={operationBusy}
                  onValueChange={(value) => updateForm({ password: value })}
                  visible={passwordVisible}
                  onVisibleChange={() => void togglePasswordVisible(settings)}
                  revealPending={passwordReveal.isPending}
                  revealPendingLabel={t(
                    "settings.database.secrets.revealingPassword",
                  )}
                  revealError={
                    passwordReveal.isError ? passwordRevealError : null
                  }
                  hasSavedSecret={settings.has_password}
                  savedLabel={t("settings.database.secrets.saved")}
                  notSetLabel={t("settings.database.secrets.notSet")}
                  showLabel={t("settings.database.secrets.show")}
                  hideLabel={t("settings.database.secrets.hide")}
                  error={errors.password}
                  width="md"
                  clearOption={{
                    label: t("settings.database.secrets.clearPassword"),
                    checked: form.clearPassword,
                    onCheckedChange: updatePasswordClear,
                  }}
                />

                {connectionSecurityEnabled ? (
                  <SelectField<DatabaseConnectionSecurity>
                    id="oracle-connection-security"
                    label={t("settings.database.field.connectionSecurity")}
                    value={form.connectionSecurity}
                    options={databaseConnectionSecurityOptions()}
                    disabled={operationBusy}
                    onValueChange={(value) =>
                      updateForm({
                        connectionSecurity: value,
                        ...(value === "walletless_tls"
                          ? {
                              walletPassword: "",
                              clearWalletPassword: false,
                            }
                          : {}),
                      })
                    }
                    helper={t(
                      `settings.database.connectionSecurity.${form.connectionSecurity}.helper`,
                    )}
                    width="md"
                  />
                ) : null}

                {form.connectionSecurity === "wallet_mtls" ? (
                  <>
                    <div className="min-w-0">
                      <WalletUploadField
                        // アップロード中はアップロードの欄が loading でフォーカスを保つ（#835）。
                        disabled={operationBusy && !walletUpload.isPending}
                        settings={settings}
                        uploadPending={walletUpload.isPending}
                        autoDownloadPending={
                          walletDownload.isPending && walletFieldDownloadActive
                        }
                        autoDownloadError={
                          walletDownload.isError && walletFieldDownloadActive
                            ? walletDownloadError
                            : null
                        }
                        canAutoDownload={Boolean(settings.adb_ocid.trim())}
                        uploadError={
                          walletUpload.isError ? walletUploadError : null
                        }
                        validationError={errors.wallet}
                        onUpload={uploadWallet}
                        onRetryDownload={() => {
                          setWalletDownloadSource("wallet-field");
                          resetWalletDownload();
                          // 「OCI から Wallet を再取得」の失敗からの取り直しも置き換えるよう force にする。
                          // 自動の取得の失敗（使える Wallet が無い）では force でも同じ（#6257）。
                          downloadWallet(true);
                        }}
                      />
                    </div>

                    <SecretField
                      id="oracle-wallet-password"
                      ref={walletPasswordRef}
                      label={t("settings.database.field.walletPassword")}
                      value={form.walletPassword}
                      disabled={operationBusy}
                      onValueChange={(value) =>
                        updateForm({ walletPassword: value })
                      }
                      visible={walletPasswordVisible}
                      onVisibleChange={setWalletPasswordVisible}
                      hasSavedSecret={settings.has_wallet_password}
                      savedLabel={t("settings.database.secrets.saved")}
                      notSetLabel={t("settings.database.secrets.notSet")}
                      showLabel={t("settings.database.secrets.showWalletPassword")}
                      hideLabel={t("settings.database.secrets.hideWalletPassword")}
                      // 保存済みは偽のマスク（`*`）を出さず、バッジと helper で示す（#6253）。
                      placeholder={
                        settings.has_wallet_password
                          ? undefined
                          : t("settings.database.placeholder.secret")
                      }
                      helper={t("settings.database.helper.walletPassword")}
                      error={errors.walletPassword}
                      width="md"
                      clearOption={{
                        label: t(
                          "settings.database.secrets.clearWalletPassword",
                        ),
                        checked: form.clearWalletPassword,
                        onCheckedChange: updateWalletPasswordClear,
                      }}
                    />

                    <WalletServiceField
                      disabled={operationBusy}
                      value={form.dsn}
                      onChange={(value) => updateForm({ dsn: value })}
                      services={settings.available_services}
                      connectionSecurity={form.connectionSecurity}
                      error={errors.dsn}
                    />

                  </>
                ) : (
                  <>
                    <WalletServiceField
                      disabled={operationBusy}
                      value={form.dsn}
                      onChange={(value) => updateForm({ dsn: value })}
                      services={settings.available_services}
                      connectionSecurity={form.connectionSecurity}
                      error={errors.dsn}
                    />
                    <FormStatus
                      tone="info"
                      size="xs" className="lg:col-span-full"
                      message={t(
                        "settings.database.walletlessTls.walletSkipped",
                      )}
                    />
                  </>
                )}
              </FormGrid>

              <SaveErrorBanner
                message={reloadLatest ? saveError : null}
                attemptKey={save.submittedAt}
                onReloadLatest={reloadLatest}
                testId="database-save-error"
              />
              <FormActionBar
                ariaLabel={t("settings.database.actions.label")}
                primaryActions={[
                  {
                    id: "save",
                    type: "submit",
                    label: t("settings.database.actions.save"),
                    // この画面には保存が 2 つあるので、読み上げ名に区画の見出しを付けて区別する（buttons.md §7。#6300）。
                    ariaLabel: `${t("settings.database.cardTitle")}: ${t("settings.database.actions.save")}`,
                    icon: Save,
                    loading: save.isPending,
                    // 押したボタンはネイティブの disabled にせず loading（aria-disabled）でフォーカスを保つ（#355 / #835）。
                    // 変更が無いときは押せない（#6313）。
                    disabled: !save.isPending && (operationBusy || !dirty),
                  },
                ]}
                // 変更を破棄は保存のすぐ右、接続テストはその後ろ（#6314）。
                secondaryActions={[
                  discardChangesAction({
                    dirty,
                    busy: operationBusy,
                    onDiscard: discard,
                    ariaContext: t("settings.database.cardTitle"),
                  }),
                  {
                    id: "test",
                    label: t("settings.database.actions.testDb"),
                    icon: PlugZap,
                    loading: test.isPending,
                    disabled: operationBusy && !test.isPending,
                    onClick: () => runTest(settings),
                  },
                ]}
                status={settingsFormStatus({
                  dirty,
                  error: save.isError && !reloadLatest ? saveError : null,
                })}
              />

              {test.isPending ? (
                // DB への接続確認は wallet の読み込みと接続を伴い数秒かかる。
                // スピナーは接続テストのボタンが担う（messaging.md §3.7）。
                <ProcessingIndicator
                  active
                  label={t("settings.database.test.running")}
                  operationKey="database-test"
                  placement="action"
                  activityIcon="none"
                  testId="settings-database-test-processing"
                />
              ) : null}

              <ActionResultRegion loading={test.isPending} operationKey="database-test">
                {testResult || test.error ? (
                  <DatabaseTestResultPanel
                    result={testResult}
                    error={test.error}
                    errorMessage={errorMessage}
                  />
                ) : null}
              </ActionResultRegion>
            </CardContent>
          </Card>
        </form>

        {/* Oracle AI Data Platform の連携の情報（読み取り専用。OCID が設定されているときだけ出す。#5931）。 */}
        {settings.aidp_configured ? (
          <AidpIntegrationCard api={api} errorMessage={errorMessage} />
        ) : null}

        {children ? (
          // 製品が足すカードには押したボタンが無いので、処理中は fieldset でまとめて無効にする。
          <fieldset disabled={operationBusy} className="min-w-0 space-y-section">
            {children}
          </fieldset>
        ) : null}
      </div>
    </PageBody>
  );
}

interface AdbOperationLogEntry {
  status: AdbInfoData["status"];
  message: string;
  timestamp: string;
}

/**
 * Autonomous Database をサポートするリージョン（Terraform の stack の `region` の validation と同じ。#660）。
 * OCI 認証設定・Select AI とは独立した配備先の一覧。
 */
const ADB_REGION_OPTIONS = [
  { value: "ap-tokyo-1", label: "ap-tokyo-1" },
  { value: "ap-osaka-1", label: "ap-osaka-1" },
  { value: "us-chicago-1", label: "us-chicago-1" },
] satisfies SelectFieldOption<string>[];

const ADB_DEFAULT_REGION = "ap-osaka-1";

const ADB_LIFECYCLE_LABEL_KEYS: Record<string, DatabaseMessageKey> = {
  AVAILABLE: "settings.adb.lifecycle.AVAILABLE",
  STARTING: "settings.adb.lifecycle.STARTING",
  STOPPING: "settings.adb.lifecycle.STOPPING",
  STOPPED: "settings.adb.lifecycle.STOPPED",
  UNAVAILABLE: "settings.adb.lifecycle.UNAVAILABLE",
  PROVISIONING: "settings.adb.lifecycle.PROVISIONING",
  TERMINATING: "settings.adb.lifecycle.TERMINATING",
  TERMINATED: "settings.adb.lifecycle.TERMINATED",
  FAILED: "settings.adb.lifecycle.FAILED",
  UPDATING: "settings.adb.lifecycle.UPDATING",
  RESTORING: "settings.adb.lifecycle.RESTORING",
  BACKUP_IN_PROGRESS: "settings.adb.lifecycle.BACKUP_IN_PROGRESS",
  MAINTENANCE_IN_PROGRESS: "settings.adb.lifecycle.MAINTENANCE_IN_PROGRESS",
  ROLE_CHANGE_IN_PROGRESS: "settings.adb.lifecycle.ROLE_CHANGE_IN_PROGRESS",
  UPGRADING: "settings.adb.lifecycle.UPGRADING",
  INACCESSIBLE: "settings.adb.lifecycle.INACCESSIBLE",
  STANDBY: "settings.adb.lifecycle.STANDBY",
};

/** Autonomous Database の情報取得・起動・停止を行う運用パネル。 */
function AdbManagementCard({
  api,
  errorMessage,
  onDatabaseChanged,
  settings,
  ensureWalletFromOci,
  walletEnsureError,
  walletEnsurePending,
  externalBusy,
}: {
  api: DatabaseSettingsApi;
  errorMessage?: (error: unknown) => string | undefined;
  onDatabaseChanged?: DatabaseChangedHandler;
  settings: DatabaseSettingsData;
  ensureWalletFromOci: () => Promise<unknown>;
  walletEnsureError: string | null;
  walletEnsurePending: boolean;
  /** DB 接続のカードの処理中（保存・接続テスト・Wallet・パスワードの表示）。このカードの操作を無効にする。 */
  externalBusy: boolean;
}) {
  const queryClient = useQueryClient();
  const infoQuery = useAdbInfo(api);
  const saveSettings = useUpdateAdbSettings(api);
  const start = useStartAdb(api, onDatabaseChanged);
  const stop = useStopAdb(api);

  // ADB OCID は platform/.env を正本とする読み取り専用値。
  const ocid = settings.adb_ocid;
  const edit = useEditableForm({
    saved: settings.region || ADB_DEFAULT_REGION,
    version: settings.adb_etag,
  });
  const { form: region, setForm: setRegion } = edit;
  const [log, setLog] = useState<AdbOperationLogEntry[]>([]);
  const [refreshAttemptedWallet, setRefreshAttemptedWallet] = useState(false);
  // 「ADB の最新情報を取得」を押した取り直しの間だけ、そのボタンを回す（背景のポーリングでは回さない）。
  const [manualInfoRefresh, setManualInfoRefresh] = useState(false);
  const [activeOperation, setActiveOperation] =
    useState<AdbManagementOperation | null>(null);
  // 最後に失敗した操作とその失敗。3 つの mutation の error を固定の順に並べて出すと、起動が失敗した後の
  // 停止・保存で起動の失敗が残る・出るので、押した操作ごとに持ち、次の操作を始めるときに消す
  // （messaging.md §10.4。#6215）。
  const [operationFailure, setOperationFailure] = useState<{
    operation: AdbManagementOperation;
    error: unknown;
  } | null>(null);

  useEffect(() => {
    setRefreshAttemptedWallet(false);
  }, [settings.region]);

  // 変更を破棄・未保存の表示は、利用者が選び直したときだけ（既定のリージョンは戻す先が無い。#6312）。
  const regionDirty = edit.dirty;
  const regionSupported = ADB_REGION_OPTIONS.some(
    (option) => option.value === region,
  );
  const info = infoQuery.data;
  const lifecycle = info?.lifecycle_state ?? null;
  const canStart = lifecycle === "STOPPED" || lifecycle === "UNAVAILABLE";
  const canStop = lifecycle === "AVAILABLE";
  const showInfoPanel = Boolean(
    info && (info.lifecycle_state || info.status !== "success"),
  );
  const saveWalletPending = refreshAttemptedWallet && walletEnsurePending;
  // 「保存」は ADB の設定の保存と、続く Wallet の取得（使える Wallet が無いときだけ）の間回る。
  const saveButtonLoading =
    activeOperation === "save" && (saveSettings.isPending || saveWalletPending);
  // 「ADB の最新情報を取得」は ADB の情報を読み直すだけ（保存も Wallet の取得もしない。#6257）。
  const refreshButtonLoading = manualInfoRefresh;
  // 遷移中は useAdbInfo が背景ポーリングするため、その isFetching で操作ボタンを
  // 無効化しない(4 秒ごとのちらつき/無効化を避ける)。明示的な操作の最中だけ busy。
  const busy =
    activeOperation !== null ||
    manualInfoRefresh ||
    saveSettings.isPending ||
    start.isPending ||
    stop.isPending ||
    walletEnsurePending ||
    externalBusy;
  // 起動・停止は OCI に受け付けられた後も数分かかる。終わるまでは、誰が始めた操作でも ADB の設定を変えさせない
  // （別のリージョンを保存すると、遷移中の ADB の状態を見失う。#7425）。読み取りだけの「ADB の最新情報を取得」は止めない。
  const settingsLocked =
    busy || lifecycle === "STARTING" || lifecycle === "STOPPING";
  const startPressed =
    activeOperation === "start" && (saveSettings.isPending || start.isPending);
  const stopPressed =
    activeOperation === "stop" && (saveSettings.isPending || stop.isPending);

  function appendLog(result: AdbInfoData) {
    setLog((current) =>
      [
        {
          status: result.status,
          message: result.message,
          timestamp: formatDateTime(new Date().toISOString()),
        },
        ...current,
      ].slice(0, 3),
    );
  }

  /** 操作を始める。前の操作の失敗（別のボタンの失敗・Wallet の取得の失敗を含む）は消す。 */
  function beginOperation(operation: AdbManagementOperation) {
    setActiveOperation(operation);
    setOperationFailure(null);
    setRefreshAttemptedWallet(false);
  }

  /** リージョンを保存する。失敗は投げ、押した操作（保存・起動・停止）の失敗として出す。 */
  async function persist(): Promise<AdbInfoData | null> {
    if (!ocid.trim()) return null;
    const saved = await saveSettings.mutateAsync({
      version: edit.version,
      payload: { adb_ocid: ocid.trim(), region: region.trim() },
    });
    edit.markSaved(region, saved.settings_etag ?? edit.version, region);
    return saved;
  }

  /**
   * 起動・停止の前に、選んだリージョンを保存する。変えていなければ保存しない（起動・停止だけの操作を、
   * ほかの人がリージョンを変えたことで断らない）。OCID が無ければ false。
   */
  async function persistRegion(): Promise<boolean> {
    if (!ocid.trim()) return false;
    if (regionDirty || !settings.region) await persist();
    return true;
  }

  /** ADB の情報を OCI から読み直す（保存も Wallet の取得もしない。#6257）。失敗は情報の欄の infoError に出る。 */
  async function handleRefresh() {
    setManualInfoRefresh(true);
    try {
      // 読み取りだけの操作なので操作履歴には残さず、ほかの「最新情報を取得」と同じく完了を Toast で
      // 知らせる（messaging.md §4.2。#6454）。操作履歴は状態を変える操作（保存・起動・停止）だけ。
      await notifyRefreshSuccess(t("settings.database.refreshed"), infoQuery.refetch());
    } finally {
      setManualInfoRefresh(false);
    }
  }

  /** リージョンを保存して ADB の情報を取り直し、使える Wallet が無ければ OCI から取得する。 */
  async function handleSave() {
    beginOperation("save");
    try {
      const result = await persist();
      if (!result) return;
      appendLog(result);
      setRefreshAttemptedWallet(true);
      try {
        await ensureWalletFromOci();
      } catch {
        /* Wallet 取得エラーは ADB 操作フィードバックの FormStatus が担う */
      }
    } catch (error) {
      setOperationFailure({ operation: "save", error });
    } finally {
      setActiveOperation(null);
    }
  }

  async function handleStart() {
    beginOperation("start");
    try {
      if (!(await persistRegion())) return;
      const result = await start.mutateAsync();
      appendLog(result);
    } catch (error) {
      // 失敗は操作の行の FormStatus に、起動の文で出す。
      setOperationFailure({ operation: "start", error });
    } finally {
      setActiveOperation(null);
    }
  }

  async function handleStop() {
    beginOperation("stop");
    try {
      if (!(await persistRegion())) return;
      const result = await stop.mutateAsync();
      appendLog(result);
    } catch (error) {
      // 失敗は操作の行の FormStatus に、停止の文で出す。
      setOperationFailure({ operation: "stop", error });
    } finally {
      setActiveOperation(null);
    }
  }

  // loading のボタンは disabled にしない（aria-disabled でフォーカスを保つ。buttons.md §8。#355 / #835 / #7425）。
  const startButtonLoading = startPressed || lifecycle === "STARTING";
  const stopButtonLoading = stopPressed || lifecycle === "STOPPING";

  // 押した操作の説明を優先する（「保存」の応答で、別の所で始まった STARTING / STOPPING が分かったときなど）。
  // 「ADB の最新情報を取得」は読み直すだけなので、ボタンのスピナーだけにする。
  const adbProcessingLabel =
    saveButtonLoading
      ? t("settings.adb.processing.save")
      : startButtonLoading
        ? t("settings.adb.processing.start")
        : stopButtonLoading
          ? t("settings.adb.processing.stop")
          : null;

  const apiMessage = (error: unknown) =>
    error ? errorMessage?.(error) : undefined;
  // 操作の行に出す失敗は 1 つ: 最後に失敗した操作（1 文目は失敗した操作の文、続けて backend の文か確かめる点）。
  // 無ければ、保存に続く Wallet の取得の失敗。
  const operationFailureKey = operationFailure
    ? ADB_OPERATION_FAILURE_KEYS[operationFailure.operation]
    : undefined;
  const reloadLatest = edit.reloadOnConflict(operationFailure?.error, async () => {
    const latest = await api.getDatabaseSettings();
    queryClient.setQueryData(DATABASE_SETTINGS_QUERY_KEY, latest);
    setOperationFailure(null);
    return { saved: latest.region || ADB_DEFAULT_REGION, version: latest.adb_etag };
  });
  const actionError = operationFailure
    ? operationFailureKey
      ? `${t(operationFailureKey)}${apiMessage(operationFailure.error) ?? t("settings.adb.notify.actionHint")}`
      : (apiMessage(operationFailure.error) ??
        t("settings.adb.notify.actionFailed"))
    : refreshAttemptedWallet && walletEnsureError
      ? walletEnsureError
      : null;
  const infoError =
    apiMessage(infoQuery.error) ??
    (infoQuery.isError ? t("settings.adb.notify.infoFailed") : null);

  return (
    <Card id="adb-management" className="scroll-mt-4">
      <CardHeader>
        {/* 見出しの行の右端に、カード全体を読み直す「ADB の最新情報を取得」を置く（buttons.md §7）。 */}
        <div className="flex flex-wrap items-start justify-between gap-block">
          <div className="min-w-0 space-y-text">
            <CardTitle className="flex flex-wrap items-center gap-action">
              <Server size={16} className="text-accent-fg" aria-hidden />
              {t("settings.adb.title")}
              {/* ADB の稼働状態は見出しの StatusBadge で出す。常設の success の面にしない（messaging.md §10。#705）。 */}
              {showInfoPanel && info?.lifecycle_state ? (
                <StatusBadge
                  variant={ADB_LIFECYCLE_VARIANT[adbLifecycleTone(info.lifecycle_state)]}
                  label={`${t("settings.adb.operational.lifecycle")}: ${adbLifecycleLabel(info.lifecycle_state)}`}
                />
              ) : null}
            </CardTitle>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={refreshButtonLoading}
            disabled={busy && !refreshButtonLoading}
            onClick={() => void handleRefresh()}
            icon={RefreshCw}
          >
            {t("settings.adb.action.refresh")}
          </Button>
        </div>
      </CardHeader>

      <CardContent>

        {/* リージョンは短い値（sm）、OCID は長い値なので全幅（FormGrid の最大 60rem まで。#1891）。 */}
        <FormGrid>
          <SelectField
            id="adb-region"
            label={t("settings.adb.field.region")}
            value={region}
            options={ADB_REGION_OPTIONS}
            onValueChange={setRegion}
            disabled={settingsLocked}
            width="sm"
            // 候補に無い保存値はそのまま出し、選び直すよう欄のエラーで案内する（#660。モデルの設定のリージョンと同じ）。
            // 状態で変わる文は欄の説明（helper）に出さない（docs/agents/ui.md「欄の説明」。#6308）。
            error={
              regionSupported
                ? undefined
                : t("settings.adb.error.regionUnsupported", { region })
            }
          />
          <TextField
            id="adb-ocid"
            label={t("settings.adb.field.ocid")}
            value={ocid}
            readOnly
            width="full"
            className="col-span-full"
            placeholder={t("settings.adb.placeholder.ocidEmpty")}
            // 用途だけを書く。設定の場所（.env の変数）は、未設定のときの警告と配備の文書に置く（#6301）。
            helper={t("settings.adb.helper.ocid")}
          />
        </FormGrid>

        <SaveErrorBanner
          message={reloadLatest ? actionError : null}
          attemptKey={saveSettings.submittedAt}
          onReloadLatest={reloadLatest}
          testId="adb-save-error"
        />
        <FormActionBar
          ariaLabel={t("settings.adb.actions.label")}
          primaryActions={[
            {
              id: "save",
              label: t("settings.database.actions.save"),
              // この画面には保存が 2 つあるので、読み上げ名に区画の見出しを付けて区別する（buttons.md §7。#6300）。
              ariaLabel: `${t("settings.adb.title")}: ${t("settings.database.actions.save")}`,
              icon: Save,
              loading: saveButtonLoading,
              // 保存は Wallet の取得し直しも兼ねるので、変更が無くても押せる（#6313 の例外）。
              disabled: (settingsLocked && !saveButtonLoading) || !ocid.trim(),
              onClick: () => void handleSave(),
            },
          ]}
          // 変更を破棄は保存のすぐ右、起動・停止はその後ろ（#6314）。
          secondaryActions={[
            discardChangesAction({
              dirty: regionDirty,
              busy: settingsLocked,
              onDiscard: () => {
                edit.discard();
                setOperationFailure(null);
              },
              ariaContext: t("settings.adb.title"),
            }),
            {
              id: "start",
              label: t("settings.adb.action.start"),
              icon: Power,
              loading: startButtonLoading,
              disabled: !startButtonLoading && (busy || !ocid.trim() || !canStart),
              onClick: () => void handleStart(),
            },
            {
              id: "stop",
              label: t("settings.adb.action.stop"),
              icon: PowerOff,
              loading: stopButtonLoading,
              disabled: !stopButtonLoading && (busy || !ocid.trim() || !canStop),
              onClick: () => void handleStop(),
            },
          ]}
          status={
            actionError && !reloadLatest ? (
              <FormStatus
                tone="danger"
                size="xs"
                message={actionError}
              />
            ) : (
              settingsFormStatus({ dirty: regionDirty })
            )
          }
        />

        {adbProcessingLabel ? (
          // ADB の起動・停止は OCI 側の遷移（STARTING / STOPPING）が終わるまで数分かかる。
          // スピナーは操作したボタンが担う（messaging.md §3.7）。
          <ProcessingIndicator
            active
            label={adbProcessingLabel}
            operationKey={adbProcessingLabel}
            placement="action"
            activityIcon="none"
            testId="settings-adb-processing"
          />
        ) : null}

        {infoQuery.isPending ? (
          // ADB の状態（見出しの StatusBadge）と起動・停止の可否は OCI から取得する。取得の間は
          // 経過時間付きで示す（起動・停止が押せない理由を空白にしない。docs/agents/ui.md「読み込み中・一覧・ページング」）。
          // 届いた状態は見出しの StatusBadge に出て、この場所には何も出ない。Skeleton で場所を取らず 1 行だけにする（#7341）。
          <TimedLoadingState
            label={t("settings.adb.loading")}
            operationKey="settings-adb-info"
            testId="settings-adb-loading"
          />
        ) : null}

        {infoError ? (
          <FormStatus tone="danger" size="xs" message={infoError} />
        ) : null}

        {showInfoPanel && info ? <AdbInfoPanel info={info} /> : null}

        {log.length > 0 ? <AdbOperationLog entries={log} /> : null}
      </CardContent>
    </Card>
  );
}

function AdbInfoPanel({ info }: { info: AdbInfoData }) {
  const known = info.status === "success" || info.status === "accepted";
  const messageTone = info.status === "error" ? "danger" : "warning";
  // 自己完結したステータスバーを余分なパネルで囲まない。
  return (
    <div className="space-y-action">
      {!known ? (
        <FormStatus
          tone={messageTone}
          size="xs"
          // 未設定のときは、どこで設定するかまで書く（環境変数名は長い 1 語なので、375px でも折り返せるようにする。#6301）。
          className={
            info.status === "not_configured" ? "pr-break-anywhere" : undefined
          }
          message={
            info.status === "not_configured"
              ? t("settings.adb.notify.notConfigured")
              : info.message
          }
        />
      ) : null}
    </div>
  );
}

function AdbOperationLog({ entries }: { entries: AdbOperationLogEntry[] }) {
  return (
    <div className="space-y-action">
      <span className="block text-sm font-medium text-fg">
        {t("settings.adb.operationResult.title")}
      </span>
      <ul className="space-y-action">
        {entries.map((entry, index) => (
          <li
            key={`${entry.timestamp}-${index}`}
            className="flex flex-wrap items-center gap-x-block gap-y-text rounded-md border border-border bg-surface px-frame py-action text-xs"
          >
            <span className="text-fg-muted">{entry.timestamp}</span>
            {/* 操作の結果の状態は StatusBadge（アイコン + 日本語の状態）で出す。API の enum を画面に出さない（messaging.md §10。#722）。 */}
            <StatusBadge
              variant={ADB_OPERATION_STATUS_VARIANT[entry.status] ?? "warning"}
              label={adbOperationStatusLabel(entry.status)}
            />
            <span className="text-fg"><MessageText text={entry.message} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const ADB_OPERATION_STATUS_VARIANT: Record<
  AdbInfoData["status"],
  "success" | "info" | "warning" | "danger"
> = {
  success: "success",
  accepted: "success",
  already_available: "info",
  already_stopped: "info",
  not_configured: "warning",
  cannot_start: "warning",
  cannot_stop: "warning",
  error: "danger",
};

const ADB_OPERATION_STATUS_LABEL_KEYS: Record<
  AdbInfoData["status"],
  DatabaseMessageKey
> = {
  success: "settings.adb.operationStatus.success",
  accepted: "settings.adb.operationStatus.accepted",
  already_available: "settings.adb.operationStatus.already_available",
  already_stopped: "settings.adb.operationStatus.already_stopped",
  not_configured: "settings.adb.operationStatus.not_configured",
  cannot_start: "settings.adb.operationStatus.cannot_start",
  cannot_stop: "settings.adb.operationStatus.cannot_stop",
  error: "settings.adb.operationStatus.error",
};

/** 想定外の値（API の追加など）は値をそのまま出す。 */
function adbOperationStatusLabel(status: AdbInfoData["status"]): string {
  const key = ADB_OPERATION_STATUS_LABEL_KEYS[status];
  return key ? t(key) : status;
}

function adbLifecycleLabel(state: string | null): string {
  if (!state) return t("settings.adb.statusUnknown");
  const key = ADB_LIFECYCLE_LABEL_KEYS[state];
  return key ? t(key) : state;
}

const ADB_LIFECYCLE_VARIANT = {
  ok: "success",
  danger: "danger",
  warning: "warning",
  muted: "neutral",
} as const;

function adbLifecycleTone(
  state: string | null,
): "ok" | "danger" | "warning" | "muted" {
  if (state === "AVAILABLE") return "ok";
  if (state === "FAILED" || state === "TERMINATED" || state === "INACCESSIBLE")
    return "danger";
  if (state === "STOPPED" || state === "UNAVAILABLE" || state === "STANDBY")
    return "muted";
  if (!state) return "muted";
  return "warning";
}

function WalletServiceField({
  value,
  services,
  connectionSecurity,
  error,
  disabled = false,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  services: string[];
  connectionSecurity: DatabaseConnectionSecurity;
  error?: string;
  onChange: (value: string) => void;
}) {
  const usesWalletMtlS = connectionSecurity === "wallet_mtls";
  const serviceOptions = (
    usesWalletMtlS
      ? services.map((service) => ({
          value: service,
          label: service,
        }))
      : []
  ) satisfies SelectFieldOption<string>[];

  if (serviceOptions.length > 0) {
    return (
      <SelectField
        id={WALLET_SERVICE_FIELD_ID}
        label={t("settings.database.field.serviceDsn")}
        value={value.trim()}
        options={serviceOptions}
        onValueChange={onChange}
        disabled={disabled}
        required
        error={error}
        placeholder={t("settings.database.placeholder.serviceDsn")}
        width="md"
      />
    );
  }

  return (
    <TextField
      id={WALLET_SERVICE_FIELD_ID}
      label={
        usesWalletMtlS
          ? t("settings.database.field.serviceDsn")
          : t("settings.database.field.directDsn")
      }
      required
      value={value}
      disabled={disabled}
      onValueChange={onChange}
      placeholder={
        usesWalletMtlS
          ? t("settings.database.placeholder.serviceDsnManual")
          : t("settings.database.placeholder.directDsn")
      }
      helper={
        usesWalletMtlS
          ? t("settings.database.helper.dsnServiceManual")
          : t("settings.database.helper.directDsn")
      }
      error={error}
      // Wallet のサービス名は短い名前（md）、Walletless TLS の接続文字列（host:port/service）は長いので全幅（#1891）。
      width={usesWalletMtlS ? "md" : "full"}
      className={usesWalletMtlS ? undefined : "col-span-full"}
    />
  );
}

function WalletUploadField({
  disabled,
  settings,
  uploadPending,
  autoDownloadPending,
  autoDownloadError,
  canAutoDownload,
  uploadError,
  validationError,
  onUpload,
  onRetryDownload,
}: {
  disabled?: boolean;
  settings: DatabaseSettingsData;
  uploadPending: boolean;
  autoDownloadPending: boolean;
  autoDownloadError: string | null;
  canAutoDownload: boolean;
  uploadError: string | null;
  validationError?: string;
  onUpload: (file: File) => void;
  onRetryDownload: () => void;
}) {
  return (
    <div className="space-y-action">
      <FileDropzone
        variant="compact"
        label={t("settings.database.wallet.title")}
        ariaLabel={t("settings.database.walletInput.aria")}
        accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream"
        formatLabel=".ZIP"
        selectedText={
          settings.wallet_uploaded
            ? t("settings.database.wallet.replaceCta")
            : ""
        }
        // 状態は色だけで表さず、ラベルの行の右端の StatusBadge（アイコン + 文言）で出す（#722・#6255）。
        labelAside={
          <StatusBadge
            className="py-0"
            variant={settings.wallet_uploaded ? "success" : "neutral"}
            label={
              settings.wallet_uploaded
                ? t("settings.database.wallet.statusConfigured")
                : t("settings.database.wallet.statusNotConfigured")
            }
          />
        }
        errorText={validationError}
        loading={uploadPending}
        loadingText={t("settings.database.actions.uploadingWallet")}
        disabled={disabled || autoDownloadPending}
        dataTestId="oracle-wallet-upload"
        onFiles={([file]) => onUpload(file)}
      />
      {autoDownloadPending ? (
        <FormStatus
          tone="info"
          size="xs"
          message={t("settings.database.wallet.autoDownload.pending")}
        />
      ) : null}
      {!settings.wallet_uploaded && !canAutoDownload ? (
        <FormStatus
          tone="info"
          size="xs"
          message={t("settings.database.wallet.autoDownload.missingOcid")}
        />
      ) : null}
      {autoDownloadError ? (
        <div className="flex flex-col items-start gap-action sm:flex-row sm:items-center">
          <FormStatus
            tone="danger"
            size="xs" className="min-w-0 flex-1"
            message={autoDownloadError}
          />
          <Button
            type="button"
            size="md"
            variant="secondary"
            className="w-full shrink-0 sm:w-auto"
            // 失敗の通知の取り直しは「再試行」（buttons.md §7）。見出しの「OCI から Wallet を再取得」と
            // 同じ名前にしない（#1868・#6257）。
            aria-label={t("settings.database.wallet.autoDownload.retryAria")}
            onClick={onRetryDownload}
            icon={CloudDownload}
          >
            {t("settings.database.wallet.autoDownload.retry")}
          </Button>
        </div>
      ) : null}

      {uploadError ? (
        <FormStatus tone="danger" size="xs" message={uploadError} />
      ) : null}
    </div>
  );
}

function DatabaseTestResultPanel({
  result,
  error,
  errorMessage,
}: {
  result?: DatabaseConnectionTestResult;
  error: Error | null;
  errorMessage?: (error: unknown) => string | undefined;
}) {
  if (!result && !error) return null;

  if (error) {
    const apiMessage = errorMessage?.(error);
    const message =
      apiMessage !== undefined
        ? t("settings.database.test.apiError", { message: apiMessage })
        : t("settings.database.test.apiFailed");
    return (
      <SettingsTestResultPanel
        tone="danger"
        message={message}
        testId="settings-database-test-result"
      />
    );
  }

  if (!result) return null;
  const tone = result.status === "success" ? "success" : "danger";

  return (
    <SettingsTestResultPanel
      tone={tone}
      message={result.message}
      elapsedMs={result.elapsed_ms}
      checkedAt={formatDateTime(result.checked_at)}
      details={toSettingsTestResultDetails(result.details)}
      troubleshooting={result.troubleshooting}
      errorType={result.error_type}
      testId="settings-database-test-result"
    />
  );
}

function formFromSettings(
  settings: DatabaseSettingsData,
): DatabaseSettingsForm {
  return {
    user: settings.user,
    dsn: settings.dsn,
    connectionSecurity: settings.connection_security ?? "wallet_mtls",
    password: "",
    clearPassword: false,
    walletPassword: "",
    clearWalletPassword: false,
  };
}

function payloadFromForm(
  form: DatabaseSettingsForm,
  settings: DatabaseSettingsData,
): DatabaseSettingsUpdate {
  const payload: DatabaseSettingsUpdate = {
    user: form.user,
    dsn: form.dsn,
    connection_security: form.connectionSecurity,
    wallet_dir: settings.wallet_dir,
  };
  if (form.clearPassword) payload.clear_password = true;
  else if (form.password !== "") payload.password = form.password;
  if (form.connectionSecurity === "wallet_mtls") {
    if (form.clearWalletPassword) payload.clear_wallet_password = true;
    else if (form.walletPassword !== "")
      payload.wallet_password = form.walletPassword;
  }
  return payload;
}

function clearChangedErrors(
  errors: DatabaseSettingsFormErrors,
  update: Partial<DatabaseSettingsForm>,
): DatabaseSettingsFormErrors {
  const next = { ...errors };
  if ("user" in update) next.user = undefined;
  if ("dsn" in update) next.dsn = undefined;
  if ("password" in update || "clearPassword" in update)
    next.password = undefined;
  if ("walletPassword" in update || "clearWalletPassword" in update) {
    next.walletPassword = undefined;
  }
  return next;
}

function focusFirstInvalid(
  errors: DatabaseSettingsFormErrors,
  refs: {
    user: RefObject<HTMLInputElement | null>;
    password: RefObject<HTMLInputElement | null>;
    walletPassword: RefObject<HTMLInputElement | null>;
  },
) {
  if (errors.user) refs.user.current?.focus();
  else if (errors.password) refs.password.current?.focus();
  else if (errors.walletPassword) refs.walletPassword.current?.focus();
  // サービス名 / DSN は選択（SelectField）と入力（TextField）が入れ替わるので、共通の id で探す。
  else if (errors.dsn) document.getElementById(WALLET_SERVICE_FIELD_ID)?.focus();
}

/** サービス名 / DSN の欄の id（WalletServiceField の SelectField / TextField で共通）。 */
const WALLET_SERVICE_FIELD_ID = "oracle-wallet-service";

/**
 * サービス名 / DSN の未入力のエラー（#531）。WalletServiceField と同じ条件で、選択肢があれば「選択」、無ければ「入力」にする。
 */
function dsnRequiredMessageKey(
  connectionSecurity: DatabaseConnectionSecurity,
  services: string[],
) {
  if (connectionSecurity !== "wallet_mtls") return "settings.database.validation.directDsnRequired";
  return services.length > 0
    ? "settings.database.validation.serviceDsnSelectRequired"
    : "settings.database.validation.serviceDsnRequired";
}

// システムの設定の時間帯で書く（#3265）。
const dateTimeFormat = displayDateTimeFormat(DISPLAY_DATE_TIME);

/** ISO 文字列を「YYYY/MM/DD HH:mm」へ。未設定・無効値はダッシュ（NL2SQL の formatDateTime）。 */
function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return dateTimeFormat.format(iso);
}
