import { deletedUserLabel } from "@production-ready/system-settings";
import { t } from "@/lib/i18n";

/**
 * ログイン ID だけを記録した項目（承認の判断者・版の公開者）を画面に出す名前（#1696）。
 *
 * 画面の利用者は表示名で出し、ログイン ID・UUID は出さない（サイドナビのアカウント欄の 1 行目だけがログイン ID）。
 * `name` は backend が記録の日時で引いた表示名で、削除済みの利用者は「名前（削除済み）」（D-7684）。
 * 未記録は null（呼び出し側が「記録されていません」などを出す）、自動の処理（`system`・`system:…`）は
 * 「システム」、名前の残っていない削除済みの利用者は「（削除済みのユーザー）」。
 */
export function actorDisplayName(loginUserId: string | null | undefined, name: string | undefined): string | null {
  const login = loginUserId?.trim();
  if (!login) return null;
  if (name?.trim()) return name.trim();
  if (login === "system" || login.startsWith("system:")) return t("user.systemActor");
  return deletedUserLabel();
}
