/**
 * ログインの期限が切れて、画面を残したまま隠している間に `<html>` へ付ける属性（#7944）。
 * 付けている間は、`structure/session-expired.css` が body の直下をログインの画面だけにする。
 */
export const SESSION_EXPIRED_ATTRIBUTE = "data-session-expired";

/** 期限切れで隠している間か。定期的な取得は、401 を繰り返さないようにこの間は止める。 */
export function isSessionExpired(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute(SESSION_EXPIRED_ATTRIBUTE);
}
