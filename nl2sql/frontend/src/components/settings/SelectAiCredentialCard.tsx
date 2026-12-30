import { OracleCredentialCard } from "@production-ready/system-settings";

import { ApiError } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useCreateSelectAiCredential, useSelectAiCredential } from "@/lib/queries";

/** Select AI Credential の運用カード。画面は RAG の Graph Credential と共通（#7005）。 */
export function SelectAiCredentialCard() {
  const status = useSelectAiCredential();
  const changeCredential = useCreateSelectAiCredential();

  return (
    <OracleCredentialCard
      id="select-ai-credential"
      label={t("settings.database.selectAiCredential.title")}
      status={status}
      change={changeCredential}
      onExecute={changeCredential.mutate}
      errorMessage={(error) => (error instanceof ApiError ? error.message : undefined)}
      messages={{
        creating: t("settings.database.selectAiCredential.progress.creating"),
        recreating: t("settings.database.selectAiCredential.progress.recreating"),
      }}
    />
  );
}
