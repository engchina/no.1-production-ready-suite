import { AccountPage, ApiKeysAdminPage, mcpEndpoints } from "@production-ready/system-settings";

import { useAuth } from "@/components/security/AuthProvider";
import { APP_BASE_PATH } from "@/lib/base-path";
import { APP_ROUTES } from "@/lib/routes";
import { answerStyleApi, apiKeysAdminApi, myApiKeysApi } from "@/lib/security-api";

/**
 * アカウントの画面（API キー / パスワード変更 / 回答の書き方のタブ。#1873・#7304）。画面の実体は platform の共有パッケージ。
 * ログインしている全員が使える（メニュー権限を問わない）。
 * 「回答の書き方」のタブは、使う設定（`RAG_ANSWER_STYLE_ENABLED`）のときだけ出す（#7343）。
 */
export function AccountRoute() {
  const answerStyleEnabled = useAuth().user?.answer_style_enabled === true;
  return (
    <AccountPage
      loginRoute={APP_ROUTES.login}
      answerStyleApi={answerStyleEnabled ? answerStyleApi : undefined}
      apiKeys={{ api: myApiKeysApi, endpoints: mcpEndpoints("rag", APP_BASE_PATH, window.location.origin) }}
    />
  );
}

/** 全員の API キー（「ユーザーとロール」の管理の画面。#1805）。 */
export function SecurityApiKeysPage() {
  return <ApiKeysAdminPage api={apiKeysAdminApi} />;
}
