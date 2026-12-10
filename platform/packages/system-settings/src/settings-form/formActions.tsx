import { FormStatus, type FormActionDescriptor } from "@production-ready/ui";
import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";

import { SETTINGS_FORM_MESSAGES } from "./messages";

/**
 * 設定のカードのフォームの「変更を破棄」（#6312・#6313）。`FormActionBar` の `secondaryActions` の先頭に置く
 * （保存のすぐ右。接続テスト・起動などのほかの操作はその後ろ。README §4「フォームの操作の並び」）。
 * 変更が無いとき・処理中は押せない。押すと、最後に保存した値（区画の基準）へ入力を戻す。
 */
export function discardChangesAction({
  dirty,
  busy = false,
  onDiscard,
  ariaContext,
  testId,
}: {
  dirty: boolean;
  /** 区画のいずれかの操作の処理中。 */
  busy?: boolean;
  onDiscard: () => void;
  /** 1 画面に区画が複数あるときの区画の見出し。読み上げ名を「〈区画〉: 変更を破棄」にする（buttons.md §7）。 */
  ariaContext?: string;
  testId?: string;
}): FormActionDescriptor {
  const label = SETTINGS_FORM_MESSAGES.discard;
  return {
    id: "discard",
    label,
    ariaLabel: ariaContext ? `${ariaContext}: ${label}` : undefined,
    icon: RotateCcw,
    disabled: !dirty || busy,
    onClick: onDiscard,
    testId,
  };
}

/**
 * 確定の行の状態（`FormActionBar` の `status`）。保存の失敗を先に、無ければ未保存の変更があることを出す
 * （設定のカードのフォームで同じ形。#6312・#6313）。
 */
export function settingsFormStatus({
  dirty,
  error,
}: {
  dirty: boolean;
  /** 保存の失敗の文（無ければ null / undefined / 空文字）。 */
  error?: string | null;
}): ReactNode {
  if (error) return <FormStatus tone="danger" message={error} />;
  if (dirty) return <FormStatus tone="warning" message={SETTINGS_FORM_MESSAGES.unsaved} />;
  return null;
}
