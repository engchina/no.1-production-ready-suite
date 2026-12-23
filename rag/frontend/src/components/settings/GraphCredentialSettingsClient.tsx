import { OracleCredentialCard, type OracleCredentialCreateRequest } from "@production-ready/system-settings";
import { PageBody } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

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
    onSuccess: (data) => {
      queryClient.setQueryData(QUERY_KEY, data);
      // Graph の構築の設定は、資格証明の有無で「実行できる」を決める。
      void queryClient.invalidateQueries({ queryKey: graphPolicyKey });
    },
    onError: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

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
      />
    </PageBody>
  );
}
