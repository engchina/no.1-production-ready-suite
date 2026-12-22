import { useState } from "react";
import { OracleCredentialCard } from "@production-ready/system-settings";
import { SelectField, type SelectFieldOption } from "@production-ready/ui";

import { ApiError, type SelectAiCredentialRegion } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useCreateSelectAiCredential, useSelectAiCredential } from "@/lib/queries";
import { useValuesChanged } from "@/lib/render-sync";

const SELECT_AI_CREDENTIAL_REGION_OPTIONS = [
  { value: "us-chicago-1", label: "us-chicago-1" },
  { value: "ap-osaka-1", label: "ap-osaka-1" },
] satisfies SelectFieldOption<SelectAiCredentialRegion>[];

/** Select AI Credential の運用カード。画面は RAG の Graph Credential と共通で、既定リージョンの欄だけ NL2SQL が足す（#7005）。 */
export function SelectAiCredentialCard() {
  const status = useSelectAiCredential();
  const changeCredential = useCreateSelectAiCredential();
  const [region, setRegion] = useState<SelectAiCredentialRegion>("us-chicago-1");
  // server 値が変わったレンダーで region を直す（effect で setState しない）。
  const savedRegion = status.data?.region;
  const regionChanged = useValuesChanged([savedRegion]);
  if (regionChanged && savedRegion) setRegion(savedRegion);

  return (
    <OracleCredentialCard
      id="select-ai-credential"
      label={t("settings.database.selectAiCredential.title")}
      status={status}
      change={changeCredential}
      onExecute={(payload) => changeCredential.mutate({ region, ...payload })}
      errorMessage={(error) => (error instanceof ApiError ? error.message : undefined)}
      messages={{
        creating: t("settings.database.selectAiCredential.progress.creating"),
        recreating: t("settings.database.selectAiCredential.progress.recreating"),
        success: t("settings.database.selectAiCredential.success"),
      }}
      renderField={(onEdit) => (
        <SelectField<SelectAiCredentialRegion>
          id="select-ai-credential-region"
          label={t("settings.database.selectAiCredential.field.region")}
          value={region}
          options={SELECT_AI_CREDENTIAL_REGION_OPTIONS}
          onValueChange={(value) => {
            setRegion(value);
            onEdit();
          }}
          helper={t("settings.database.selectAiCredential.field.regionHelper")}
          // リージョンは短い選択（sm。#1891）。
          width="sm"
        />
      )}
    />
  );
}
