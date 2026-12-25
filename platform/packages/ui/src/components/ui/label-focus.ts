import type { MouseEvent } from "react";

/**
 * 選択欄のラベル（`<label htmlFor>`）を押したとき、一覧を開かずに欄へフォーカスだけ移す（#7182）。
 *
 * 選択欄の本体は `<button>` なので、ブラウザはラベルの click をボタンの click として伝え、一覧が開いてしまう。
 * 標準の `<select>`・W3C APG の select-only combobox と同じ動きにそろえる。
 * 一覧を開くボタン（`aria-haspopup`）以外（入力欄・チェックボックス・スイッチ・ファイル選択）は標準の動きのままにする。
 */
export function focusPickerFromLabel(event: MouseEvent<HTMLLabelElement>) {
  const label = event.currentTarget;
  // ラベルの中のリンク・ボタンは、その操作をそのまま動かす（標準のラベルも欄へ伝えない）。
  const interactive = (event.target as Element).closest("a, button, input, select, textarea");
  if (interactive && label.contains(interactive)) return;
  const control = label.control;
  if (!(control instanceof HTMLButtonElement) || !control.hasAttribute("aria-haspopup")) return;
  event.preventDefault();
  // 押した瞬間にフォーカスは祖先の `main`（tabindex=-1）へ入り、そのままの focus() では枠が出ない。移った先を必ず見せる。
  control.focus({ focusVisible: true });
}
