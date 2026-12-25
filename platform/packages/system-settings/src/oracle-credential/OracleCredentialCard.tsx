import {
  Banner,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  ExecutionConfirmationField,
  FormStatus,
  notifyRefreshSuccess,
  ProcessingIndicator,
  Skeleton,
  StatusBadge,
  TimedLoadingState,
  useActionPending,
} from "@production-ready/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { KeyRound, RefreshCw, RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useValuesChanged } from "../users-roles/shared";
import {
  ORACLE_CREDENTIAL_MESSAGES,
  ORACLE_CREDENTIAL_MISSING_FIELDS,
  type OracleCredentialMessages,
} from "./messages";
import type { OracleCredentialCreateRequest, OracleCredentialData } from "./types";

/** backend の確認語（`pr_system_settings.oracle_credential` の `CREDENTIAL_CONFIRMATION`）。 */
const CONFIRMATION = "ADMIN_EXECUTE";

export interface OracleCredentialCardProps {
  /** 要素の id と testid の接頭辞（`select-ai-credential` / `graph-credential`）。 */
  id: string;
  /** 製品での呼び名。見出しと文言に出す。 */
  label: string;
  /** 状態の取得（製品の query）。 */
  status: UseQueryResult<OracleCredentialData>;
  /** 作成・再作成（製品の mutation）。 */
  change: { isPending: boolean; isError: boolean; isSuccess: boolean; error: unknown; reset: () => void };
  onExecute: (payload: OracleCredentialCreateRequest) => void;
  /** API エラーから画面に出すメッセージを取り出す。undefined なら既定の文言。 */
  errorMessage: (error: unknown) => string | undefined;
  messages?: Partial<OracleCredentialMessages>;
  /** 要約の横に置く製品だけの欄。値を変えたら `onEdit` を呼ぶ（確認語と前の結果を消す）。 */
  renderField?: (onEdit: () => void) => ReactNode;
  /** 使えるかを確かめる操作と結果（製品だけの欄。OCI 認証材料の状態の下に置く）。 */
  check?: ReactNode;
}

/** Oracle の中の OCI 資格証明を、管理者の明示の操作だけで作成・再作成する運用カード（NL2SQL・RAG 共通。#7005）。 */
export function OracleCredentialCard({
  id,
  label,
  status,
  change,
  onExecute,
  errorMessage,
  messages,
  renderField,
  check,
}: OracleCredentialCardProps) {
  const copy = { ...ORACLE_CREDENTIAL_MESSAGES, ...messages };
  const m = (key: keyof OracleCredentialMessages, fields = "") =>
    copy[key].replace("{label}", label).replace("{phrase}", CONFIRMATION).replace("{fields}", fields);
  const [confirmation, setConfirmation] = useState("");
  const data = status.data;
  const busy = status.isFetching || status.isError || change.isPending;
  const confirmed = confirmation.trim() === CONFIRMATION;

  // 取得状態・server 値が変わったレンダーで確認語を消す（effect で setState しない）。
  const confirmationStale = useValuesChanged([
    status.isFetching,
    data?.schema_name,
    data?.exists,
    data?.oci_auth_ready,
  ]);
  if (confirmationStale) setConfirmation("");

  // 「再取得」を押した取り直しの間だけ回す。作成の後の invalidate・画面へ戻ったときの取り直しでは回さず、
  // 無効にするだけ（押したボタンだけがスピナーを出す。#819）。
  const manualRefresh = useActionPending();
  const refresh = () => {
    setConfirmation("");
    return manualRefresh.track(() => notifyRefreshSuccess(m("refreshed"), status.refetch()));
  };
  const refreshButton = (text: string) => (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      loading={manualRefresh.pending}
      disabled={status.isFetching && !manualRefresh.pending}
      onClick={() => void refresh()}
      icon={RefreshCw}
    >
      {text}
    </Button>
  );

  const execute = () => {
    if (busy || !data || !confirmed || !data.oci_auth_ready) return;
    setConfirmation("");
    onExecute({ confirmation: CONFIRMATION, recreate: data.exists });
  };

  const statusError = errorMessage(status.error) ?? m("loadError");
  const missingLabels = (data?.missing_fields ?? []).map((field) =>
    m(ORACLE_CREDENTIAL_MISSING_FIELDS[field] ?? "missingUnknown"),
  );
  const summary = data ? (
    <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
      <CredentialSummary label={m("name")} value={data.credential_name} />
      <CredentialSummary label={m("schema")} value={data.schema_name || "-"} />
    </dl>
  ) : null;

  return (
    <Card
      id={id}
      className="min-w-0 max-w-full scroll-mt-24 rounded-md"
      aria-busy={status.isFetching || change.isPending}
      data-testid={`${id}-card`}
    >
      <CardHeader className="p-6 pb-0">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <KeyRound size={20} aria-hidden />
              <CardTitle className="text-base">{label}</CardTitle>
            </div>
          </div>
          {data ? (
            <StatusBadge
              variant={data.exists ? "success" : "neutral"}
              label={m(data.exists ? "created" : "notCreated")}
            />
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-5 p-6">
        {status.isPending ? (
          // 読み込み中は経過時間と、要約・欄・確認語の行の形の Skeleton を出す（UX 契約 messaging.md §3.6）。
          <TimedLoadingState
            label={m("loading")}
            operationKey={`${id}-status`}
            placement="panel"
            testId={`${id}-loading`}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-20 w-full rounded-md" />
              <Skeleton className="h-20 w-full rounded-md" />
            </div>
            <Skeleton className="h-24 w-full rounded-md" />
          </TimedLoadingState>
        ) : !data ? (
          <ErrorState message={statusError} onRetry={() => void refresh()} retryLabel={m("retry")} />
        ) : (
          <>
            {status.error ? (
              <Banner severity="danger" action={refreshButton(m("retry"))}>
                {statusError}
              </Banner>
            ) : null}

            {/* 広い画面では要約と製品の欄を同じ行に置き、カード幅を使う。 */}
            {renderField ? (
              <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
                {summary}
                <fieldset disabled={status.isFetching || change.isPending} className="min-w-0">
                  {renderField(() => {
                    setConfirmation("");
                    change.reset();
                  })}
                </fieldset>
              </div>
            ) : (
              summary
            )}

            {data.oci_auth_ready ? (
              <FormStatus tone="success" message={m("ociReady")} />
            ) : (
              <div className="space-y-3">
                <FormStatus
                  tone="warning"
                  message={m("ociMissing", missingLabels.join("、") || m("missingUnknown"))}
                />
                {!status.error ? refreshButton(m("refresh")) : null}
              </div>
            )}

            {check}

            <ExecutionConfirmationField
              value={confirmation}
              onChange={(value) => {
                setConfirmation(value);
                change.reset();
              }}
              confirmed={confirmed}
              placeholder={CONFIRMATION}
              expectedLabel={CONFIRMATION}
              helper={m(data.exists ? "recreateHelper" : "createHelper")}
              disabled={busy || !data.oci_auth_ready}
              actions={
                <Button
                  type="button"
                  size="lg"
                  variant={data.exists ? "danger" : "primary"}
                  className="w-full sm:w-auto"
                  icon={data.exists ? RotateCcw : KeyRound}
                  loading={change.isPending}
                  disabled={busy || !confirmed || !data.oci_auth_ready}
                  onClick={execute}
                >
                  {m(data.exists ? "recreate" : "create")}
                </Button>
              }
            />

            {change.isPending ? (
              <ProcessingIndicator
                active
                label={m(data.exists ? "recreating" : "creating")}
                operationKey={id}
                placement="action"
                activityIcon="none"
                testId={`${id}-processing`}
              />
            ) : null}
            {change.isError ? (
              <FormStatus tone="danger" message={errorMessage(change.error) ?? m("changeError")} />
            ) : null}
            {change.isSuccess ? (
              <div data-testid={`${id}-success`}>
                <FormStatus tone="success" message={m("success")} />
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function CredentialSummary({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-surface p-3">
      <dt className="text-xs font-medium text-fg-muted">{label}</dt>
      <dd className="mt-1 break-all font-mono text-sm font-semibold text-fg">{value}</dd>
    </div>
  );
}
