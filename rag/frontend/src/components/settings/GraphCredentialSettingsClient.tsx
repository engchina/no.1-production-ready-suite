import {
  OracleCredentialCard, SettingsTestResultPanel, toSettingsTestResultDetails, type OracleCredentialCreateRequest,
} from "@production-ready/system-settings";
import { ActionResultRegion, Button, PageBody, ProcessingIndicator } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";

import { ApiError, api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { graphPolicyKey } from "./GraphBuildSettingsClient";

const QUERY_KEY = ["settings", "graph-credential"] as const;

/** Graph Credential（`RAG_OCI_CRED`）。カードは NL2SQL の Select AI Credential と共通（#7005）。 */
export function GraphCredentialSettingsClient() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: QUERY_KEY,
    queryFn: ({ signal }) => api.getGraphCredential({ signal }),
    retry: false,
  });
  const change = useMutation({
    mutationFn: (payload: OracleCredentialCreateRequest) => api.createGraphCredential(payload),
    // 作り直す前の結果を残さない（失敗しても、前の認証情報はもう無い）。
    onMutate: () => check.reset(),
    onSuccess: (data) => {
      queryClient.setQueryData(QUERY_KEY, data);
      // Graph の構築の設定は、資格証明の有無で「実行できる」を決める。
      void queryClient.invalidateQueries({ queryKey: graphPolicyKey });
    },
    onError: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  const check = useMutation({
    mutationFn: api.checkGraphCredential,
    onSuccess: ({ status: result }) => {
      if (result === "MISSING") void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const result = check.data?.status;
  const failure = check.error instanceof ApiError ? check.error : undefined;
  const help = result && result !== "OK" && result !== "MISSING" && t(`settings.graphCredential.check.${result}.help`);

  return (
    <PageBody wide>
      <OracleCredentialCard
        id="graph-credential"
        label={t("nav.settingsGraphCredential")}
        status={status}
        change={change}
        onExecute={(payload) => change.mutate(payload)}
        errorMessage={(error) => (error instanceof ApiError ? error.message : undefined)}
        messages={{
          ociReady: t("settings.graphCredential.ociReady"),
          ociMissing: t("settings.graphCredential.ociMissing"),
          recreateHelper: t("settings.graphCredential.recreateHelper"),
        }}
        check={
          <div className="space-y-3 empty:hidden">
            {status.data?.exists ? (
              <Button type="button" variant="secondary" size="sm" icon={ShieldCheck} loading={check.isPending}
                disabled={change.isPending} onClick={() => check.mutate()}>
                {t("settings.graphCredential.check")}
              </Button>
            ) : null}
            {check.isPending ? (
              <ProcessingIndicator active label={t("settings.graphCredential.checking")}
                operationKey="graph-credential-check" placement="action" activityIcon="none" />
            ) : null}
            <ActionResultRegion loading={check.isPending} operationKey="graph-credential-check">
              {check.isError ? (
                <SettingsTestResultPanel tone="danger" testId="graph-credential-check-result"
                  message={failure?.message ?? t("settings.graphCredential.checkError")}
                  details={toSettingsTestResultDetails({
                    status_code: failure?.status, error_code: failure?.errorCode, request_id: failure?.requestId,
                  })} />
              ) : result ? (
                <SettingsTestResultPanel tone={result === "OK" ? "success" : "danger"} testId="graph-credential-check-result"
                  message={t(`settings.graphCredential.check.${result}`)} elapsedMs={check.data?.elapsed_ms}
                  troubleshooting={help ? [help] : []} />
              ) : null}
            </ActionResultRegion>
          </div>
        }
      />
    </PageBody>
  );
}
