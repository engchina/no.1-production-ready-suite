import { PageHeader } from "@production-ready/ui";
import { ModelSettingsPage } from "@production-ready/system-settings";

import { ApiError, api } from "@/lib/api";
import { draftGuardMessages } from "@/lib/leave-guard";
import { t } from "@/lib/i18n";
import { APP_ROUTES } from "@/lib/routes";

/** モデル設定。画面の実体は platform の共有パッケージ（#103）。 */
export function ModelSettingsClient() {
  return (
    <div>
      <PageHeader wide title={t("nav.settingsModel")} />
      <ModelSettingsPage
        api={api}
        draftGuardMessages={draftGuardMessages()}
        errorMessage={(error) => (error instanceof ApiError ? error.message : undefined)}
        placeholders={{ displayName: t("settings.model.displayNamePlaceholder") }}
        usageHref={(item) =>
          item.kind === "agent" ? `${APP_ROUTES.agents}?id=${encodeURIComponent(item.id)}` : undefined
        }
      />
    </div>
  );
}
