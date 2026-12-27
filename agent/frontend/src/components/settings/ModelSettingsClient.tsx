import { PageHeader } from "@production-ready/ui";
import { ModelSettingsPage } from "@production-ready/system-settings";

import { useAuth } from "@/components/security/AuthProvider";
import { ApiError, api } from "@/lib/api";
import { draftGuardMessages } from "@/lib/leave-guard";
import { t } from "@/lib/i18n";
import { answerStyleSettingsApi } from "@/lib/security-api";

/** モデル設定。画面の実体は platform の共有パッケージ（#103）。 */
export function ModelSettingsClient() {
  const isSystemAdmin = useAuth().user?.is_system_admin === true;
  return (
    <div>
      <PageHeader wide title={t("nav.settingsModel")} />
      <ModelSettingsPage
        api={api}
        answerStyleApi={isSystemAdmin ? answerStyleSettingsApi : undefined}
        draftGuardMessages={draftGuardMessages()}
        errorMessage={(error) => (error instanceof ApiError ? error.message : undefined)}
        placeholders={{ displayName: t("settings.model.displayNamePlaceholder") }}
      />
    </div>
  );
}
