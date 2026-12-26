import { useEffect, useRef } from "react";

const NONE: readonly string[] = [];

/**
 * 画面を開いたことを監査ログへ送る（#7231）。同じ画面の中の移動（詳細・タブ）では送らず、開く権限
 * （`menu.*`）が変わったときだけ送る。記録の失敗で画面の利用を止めないため、エラーは出さない。
 * `menu.*` 以外で画面を開く権限（読み取りだけの権限など）は `screenPermissions` で渡す（再描画で変わらない配列。#7272）。
 */
export function usePageViewRecorder(
  permission: string | undefined,
  record: (permission: string) => Promise<unknown>,
  screenPermissions: readonly string[] = NONE,
) {
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!permission || last.current === permission) return;
    if (!permission.startsWith("menu.") && !screenPermissions.includes(permission)) return;
    last.current = permission;
    record(permission).catch(() => undefined);
  }, [permission, record, screenPermissions]);
}
