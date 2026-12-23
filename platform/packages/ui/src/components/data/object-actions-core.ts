import type { LucideIcon } from "lucide-react";

export type EntityActionTone = "default" | "danger";

export interface EntityAction {
  id: string;
  label: string;
  ariaLabel?: string;
  icon?: LucideIcon;
  tone?: EntityActionTone;
  onSelect: () => void | Promise<void>;
  disabled?: boolean;
  /**
   * 押せない理由（利用者が直せる条件だけ。#7076）。渡すと押せなくなり、メニューでは項目の下に理由を出す。
   * `disabled` と違って項目へフォーカスが届くので、キーボードと読み上げでも理由が分かる。
   * `ObjectActionBar` のボタンには理由を出す場所が無いので、そこでは押せなくなるだけ（`menuOnly` と合わせて使う）。
   */
  disabledReason?: string;
  loading?: boolean;
  visible?: boolean;
  /** `ObjectActionBar` でボタンに出さず、「その他の操作」のメニューにだけ入れる（頻度の低い操作が並ぶとき。#5478）。 */
  menuOnly?: boolean;
  testId?: string;
}

export function visibleEntityActions(actions: readonly EntityAction[]) {
  return actions.filter((action) => action.visible !== false);
}

export function splitObjectActions(actions: readonly EntityAction[], maxInline = 2) {
  const visible = visibleEntityActions(actions);
  const inline = visible.filter((action) => action.tone !== "danger" && !action.menuOnly).slice(0, maxInline);
  const inlineIds = new Set(inline.map((action) => action.id));
  const overflow = visible.filter((action) => !inlineIds.has(action.id));
  return { inline, overflow };
}
