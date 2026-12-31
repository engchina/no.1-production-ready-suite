import {
  SYSTEM_TABLES_MESSAGES,
  SystemTablesCard as SharedSystemTablesCard,
  type SystemTablesMessages,
} from "@production-ready/system-settings";
import { useConfirm } from "@production-ready/ui";

import { DATABASE_GATE_ROUTES, databaseGateMessages } from "@/components/system/DatabaseUnavailableNotice";
import { DbObjectName } from "@production-ready/system-settings/sql-screens/components/DbObjectName";
import { useAuth } from "@/features/security/AuthProvider";
import { MENU_PERMISSIONS } from "@production-ready/system-settings/sql-screens/lib/permissions";
import { api, ApiError } from "@/lib/api";
import { t } from "@/lib/i18n";
import { queryKeys } from "@/lib/queries";

/** 全再作成の確認語（backend の `RECREATE_CONFIRMATION` と同じ）。 */
const RECREATE_CONFIRMATION = "ADMIN_EXECUTE";

/** 作成・更新の後に捨てる NL2SQL の cache（保存領域・スキーマ・NL2SQL の業務データ）。 */
const INVALIDATE_ON_SUCCESS = [
  queryKeys.persistenceStatus,
  queryKeys.schemaOwners,
  ["schema"],
  ["nl2sql"],
] as const;

/** 共通のカードの文言を、NL2SQL の辞書にある値で上書きする（製品名が入る文言など）。 */
function systemTablesMessages(): Partial<SystemTablesMessages> {
  return Object.fromEntries(
    Object.keys(SYSTEM_TABLES_MESSAGES).flatMap((key) => {
      const value = t(key);
      return value === key ? [] : [[key, value]];
    })
  );
}

/** NL2SQL のシステムテーブルの状態と明示の DDL 操作（3 製品共通のカード。#325）。 */
export function SystemTablesCard() {
  const { hasPermission } = useAuth();
  const confirm = useConfirm();
  return (
    <SharedSystemTablesCard
      api={api}
      canManage={hasPermission(MENU_PERMISSIONS.settingsSystemTables)}
      recreateConfirmation={RECREATE_CONFIRMATION}
      databaseRoutes={DATABASE_GATE_ROUTES}
      databaseMessages={databaseGateMessages()}
      messages={systemTablesMessages()}
      invalidateQueryKeys={INVALIDATE_ON_SUCCESS}
      describeOperationError={(cause) => (cause instanceof ApiError ? cause.message : null)}
      // 確認語は 3 製品のほかの操作と同じ語なので、消す内容を確認ダイアログでも承認させる（D-7448）。
      confirmRecreate={() =>
        confirm({
          title: t("settings.database.systemTables.confirm.title"),
          description: t("settings.database.systemTables.confirm.description"),
          confirmLabel: SYSTEM_TABLES_MESSAGES["settings.database.systemTables.action.recreate"],
          tone: "danger",
          dismissOnOverlay: false,
        })
      }
      renderObjectName={(object) => <DbObjectName object={object} size="xs" />}
      // データを消す未適用の migration（D-619）は、消える内容を示して承認させてから作成・更新する。
      confirmDestructiveMigrations={(request) => confirm({ ...request, tone: "danger", dismissOnOverlay: false })}
    />
  );
}
