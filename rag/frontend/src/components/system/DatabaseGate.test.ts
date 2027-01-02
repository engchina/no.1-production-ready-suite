import { describe, expect, it } from "vitest";

import { isDatabaseGateExempt } from "@/components/system/DatabaseGate";
import { APP_ROUTES } from "@/lib/routes";

describe("isDatabaseGateExempt", () => {
  it("ゲートを通さないのはシステム設定の 5 画面だけ（NL2SQL と同じ）", () => {
    expect(isDatabaseGateExempt("/settings")).toBe(true);
    for (const route of [
      APP_ROUTES.settingsOci,
      APP_ROUTES.settingsUploadStorage,
      APP_ROUTES.settingsModel,
      APP_ROUTES.settingsDatabase,
      APP_ROUTES.settingsAppearance,
    ]) {
      expect(isDatabaseGateExempt(route)).toBe(true);
    }
    // RAG 固有の設定は DB に設定を持つため、他の業務画面と同じくゲートを通す。
    for (const route of [
      APP_ROUTES.settingsPipeline,
      APP_ROUTES.settingsRetrieval,
      APP_ROUTES.settingsServices,
      APP_ROUTES.settingsPrompts,
      APP_ROUTES.securityUsers,
      APP_ROUTES.securityRoles,
      APP_ROUTES.securityPermissions,
      APP_ROUTES.search,
      "/settingsx",
    ]) {
      expect(isDatabaseGateExempt(route)).toBe(false);
    }
  });
});
