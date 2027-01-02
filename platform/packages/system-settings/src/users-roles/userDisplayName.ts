// ユーザーを画面に出す名前（#1696）。
// サイドナビのアカウント欄の 1 行目だけはログイン ID を出し、それ以外の画面はユーザーの表示名を出す。
// 表示名が空ならログイン ID、どちらも無い（削除済み・取得できない）利用者は UUID を出さずに
// 「（削除済みのユーザー）」と出す。3 製品で同じ関数を使う。
import { t } from "./messages";

export interface UserNameReference {
  display_name?: string | null;
  login_user_id?: string | null;
}

/** 削除済み・取得できない利用者の文言の既定。 */
export function deletedUserLabel(): string {
  return t("security.users.deletedUser");
}

/** ユーザーを画面に出す名前（表示名 → ログイン ID → 「（削除済みのユーザー）」）。 */
export function userDisplayName(
  user: UserNameReference | null | undefined,
  deletedLabel: string = deletedUserLabel(),
): string {
  return user?.display_name?.trim() || user?.login_user_id?.trim() || deletedLabel;
}

/**
 * ログイン ID だけを記録した項目（承認の判断者・版の公開者）を画面に出す名前（#1696）。
 *
 * 画面の利用者は表示名で出し、ログイン ID・UUID は出さない（サイドナビのアカウント欄の 1 行目だけがログイン ID）。
 * `name` は backend が記録の日時で引いた表示名で、削除済みの利用者は「名前（削除済み）」（D-7684）。
 * 未記録は null（呼び出し側が「記録されていません」などを出す）、自動の処理（`system`・`system:…`）は
 * 「システム（自動）」、名前の残っていない削除済みの利用者は「（削除済みのユーザー）」。
 */
export function actorDisplayName(loginUserId: string | null | undefined, name: string | undefined): string | null {
  const login = loginUserId?.trim();
  if (!login) return null;
  if (name?.trim()) return name.trim();
  if (login === "system" || login.startsWith("system:")) return t("security.users.systemActor");
  return deletedUserLabel();
}

/** ユーザーの所属（「部門 / グループ」）。CSV で登録したユーザーだけが持つ（#7233）。 */
export function userAffiliation(user: { department?: string; group_name?: string }): string {
  return [user.department, user.group_name].filter(Boolean).join(" / ");
}
