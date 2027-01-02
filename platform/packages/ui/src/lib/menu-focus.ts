import type { RefObject } from "react";

/**
 * メニューを閉じたあとトリガーへフォーカスを戻す。
 *
 * 閉じた直後に利用者が別の要素へフォーカスを移していた場合は奪い返さない。
 * (メニュー項目は unmount 済みのため、復帰時点の activeElement は body か移動先になる。
 *  移動先を上書きすると、キーボード操作で次の行へ移った直後に前の行へ戻される。)
 *
 * 「まだメニューの中」と見なすのは、トリガーと `scopeRefs`（メニューの面）だけにする。
 * 操作の行全体（`ObjectActionBar` の container など）を渡すと、同じ行の別の操作へ移した
 * フォーカスまで奪い返してしまう（#1143）。
 * メニューが消えたときにモーダルのパネルがフォーカスを受け止めた場合（`useKeepFocusInPanel`）は、利用者の移動ではない
 * ので戻す（#7066）。
 */
export function restoreMenuTriggerFocus(
  triggerRef: RefObject<HTMLElement | null>,
  ...scopeRefs: readonly RefObject<HTMLElement | null>[]
) {
  restoreFocus(triggerRef, scopeRefs, false);
}

/**
 * 行のメニューの操作の後に、その行のメニューのボタンへフォーカスを戻し、見える位置まで送る。並べ替えで動いた行が
 * 画面の外に残らないようにする（#7838）。見えていれば動かさない。フォーカスを奪わない条件は
 * `restoreMenuTriggerFocus` と同じ。
 */
export function restoreMovedRowFocus(
  triggerRef: RefObject<HTMLElement | null>,
  ...scopeRefs: readonly RefObject<HTMLElement | null>[]
) {
  restoreFocus(triggerRef, scopeRefs, true);
}

function restoreFocus(
  triggerRef: RefObject<HTMLElement | null>,
  scopeRefs: readonly RefObject<HTMLElement | null>[],
  reveal: boolean
) {
  window.requestAnimationFrame(() => {
    const active = document.activeElement;
    const focusMovedAway =
      active !== null &&
      active !== document.body &&
      active !== triggerRef.current &&
      active !== triggerRef.current?.closest?.('[aria-modal="true"]') &&
      !scopeRefs.some((ref) => ref.current?.contains(active));
    if (focusMovedAway) return;
    triggerRef.current?.focus({ preventScroll: true });
    if (reveal) triggerRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });
}
