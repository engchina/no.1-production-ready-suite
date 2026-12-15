import { AppearanceSettingsPage, type TrustedCaApi } from "@production-ready/system-settings";

import { useAuth } from "@/components/security/AuthProvider";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useUiStore } from "@/lib/ui-store";

// 信頼する CA 証明書の API（#6469）。区画は system_admin のときだけ出す（API も system_admin だけ）。
const trustedCaApi: TrustedCaApi = {
  list: (options) => api.listTrustedCa(options),
  upload: (file) => api.uploadTrustedCa(file),
  remove: (fingerprint) => api.deleteTrustedCa(fingerprint),
};

/**
 * 外観と証明書の設定（配色テーマ・HTTPS の証明書。#1316）。画面の実体は platform の共有パッケージ（#95）。
 * 名前と配色テーマの文言は Agent の i18n から渡し、副題などそれ以外は platform の既定（3 製品で同じ）を使う。
 */
export function AppearanceSettings() {
  const theme = useUiStore((state) => state.theme);
  const setTheme = useUiStore((state) => state.setTheme);
  const isSystemAdmin = useAuth().user?.is_system_admin === true;
  return (
    <AppearanceSettingsPage
      theme={theme}
      onThemeChange={setTheme}
      trustedCaApi={isSystemAdmin ? trustedCaApi : undefined}
      messages={{
        title: t("nav.settingsAppearance"),
        themeLabel: t("appearance.theme.label"),
        themeHint: t("appearance.theme.hint"),
        themeLight: t("appearance.theme.light"),
        themeDark: t("appearance.theme.dark"),
      }}
    />
  );
}
