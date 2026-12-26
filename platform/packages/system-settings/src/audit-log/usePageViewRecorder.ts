import { useEffect, useRef } from "react";

/**
 * 画面を開いたことを監査ログへ送る（#7231）。同じ画面の中の移動（詳細・タブ）では送らず、開く権限
 * （`menu.*`）が変わったときだけ送る。記録の失敗で画面の利用を止めないため、エラーは出さない。
 */
export function usePageViewRecorder(permission: string | undefined, record: (permission: string) => Promise<unknown>) {
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!permission?.startsWith("menu.") || last.current === permission) return;
    last.current = permission;
    record(permission).catch(() => undefined);
  }, [permission, record]);
}
