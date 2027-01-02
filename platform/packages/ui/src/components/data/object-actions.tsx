import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { MoreHorizontal } from "lucide-react";

import { restoreMenuTriggerFocus, restoreMovedRowFocus } from "../../lib/menu-focus";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { DisclosureChevron } from "../ui/disclosure-chevron";
import { contextualMenuLabel, FloatingActionMenu, type FloatingMenuBoundary } from "../ui/floating-menu";
import { splitObjectActions, visibleEntityActions, type EntityAction } from "./object-actions-core";
import { MessageText } from "../ui/message-text";

export {
  splitObjectActions,
  visibleEntityActions,
  type EntityAction,
  type EntityActionTone,
} from "./object-actions-core";

function useActionMenu() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const closeOnOutsideClick = (event: globalThis.MouseEvent) => {
      const target = event.target as Node;
      if (containerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const firstEnabled = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)'
    );
    firstEnabled?.focus({ preventScroll: true });
  }, [open]);

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) restoreMenuTriggerFocus(triggerRef, menuRef);
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }

    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []
    );
    if (items.length === 0) return;

    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = (currentIndex + 1) % items.length;
    if (event.key === "ArrowUp") nextIndex = (currentIndex - 1 + items.length) % items.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = items.length - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    items[nextIndex]?.focus({ preventScroll: true });
  };

  return { open, setOpen, close, containerRef, triggerRef, menuRef, handleMenuKeyDown };
}

function MenuItems({
  actions,
  onClose,
  onActionClick,
}: {
  actions: readonly EntityAction[];
  onClose: (restoreFocus?: boolean) => void;
  onActionClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const reasonIdPrefix = useId();
  return (
    <>
      {actions.map((action, index) => {
        const Icon = action.icon;
        const danger = action.tone === "danger";
        const reasonId = action.disabledReason ? `${reasonIdPrefix}-${action.id}-reason` : undefined;
        return (
          <div
            key={action.id}
            role="none"
            className={cn(
              // 区切り線は通常の操作との境界だけ。先頭の項目の上には引かない（#7444）。
              danger &&
                index > 0 &&
                actions[index - 1]?.tone !== "danger" &&
                "border-t border-border pt-text"
            )}
          >
            <Button
              type="button"
              role="menuitem"
              tone={danger ? "danger" : "default"}
              size="sm"
              variant="ghost"
              icon={Icon}
              loading={action.loading}
              disabled={action.disabled}
              // 理由のある項目はフォーカスを受ける無効（aria-disabled）にし、↑↓ で理由まで届くようにする（#7076）。
              aria-disabled={reasonId ? true : undefined}
              aria-describedby={reasonId}
              aria-label={action.ariaLabel}
              data-testid={action.testId}
              data-entity-action-id={action.id}
              data-entity-action-tone={action.tone ?? "default"}
              className="w-full justify-start text-left"
              onClick={(event) => {
                event.stopPropagation();
                if (action.disabledReason) return;
                onActionClick?.(event);
                onClose(false);
                void action.onSelect();
              }}
            >
              <span>{action.label}</span>
            </Button>
            {reasonId ? (
              <div id={reasonId} className="max-w-60 px-frame pb-action text-xs leading-relaxed break-words text-fg-muted">
                <MessageText text={action.disabledReason} />
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

export function RowActionMenu({
  actions,
  ariaLabel,
  disabled = false,
  loading = false,
  testId,
  restoreFocusOnSelect = false,
}: {
  actions: readonly EntityAction[];
  ariaLabel: string;
  disabled?: boolean;
  loading?: boolean;
  testId?: string;
  /** 項目を選んだ後もボタンへフォーカスを戻し、動いた行を見える位置へ送る。行を並べ替えるなど、行が残る操作で使う。 */
  restoreFocusOnSelect?: boolean;
}) {
  const visible = useMemo(() => visibleEntityActions(actions), [actions]);
  const menuId = useId();
  const { open, setOpen, close, containerRef, triggerRef, menuRef, handleMenuKeyDown } = useActionMenu();

  if (visible.length === 0) return null;

  return (
    <div
      ref={containerRef}
      className="relative inline-flex"
      role="group"
      aria-label={ariaLabel}
      data-testid={testId}
      onClick={(event) => event.stopPropagation()}
    >
      <Button
        ref={triggerRef}
        type="button"
        size="sm"
        variant="ghost"
        iconOnly
        loading={loading}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={menuId}
        aria-haspopup="menu"
        // 行メニューの起動のボタンの目印（#5354）。e2e が通知の置き場所と重ならないことを確かめる。
        data-row-action-menu=""
        data-testid={testId ? `${testId}-trigger` : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }} icon={MoreHorizontal}>
        </Button>
      {open ? (
        <FloatingActionMenu
          id={menuId}
          open={open}
          triggerRef={triggerRef}
          menuRef={menuRef}
          className="min-w-44"
          onKeyDown={handleMenuKeyDown}
        >
          <MenuItems
            actions={visible}
            onClose={() => {
              close();
              if (restoreFocusOnSelect) restoreMovedRowFocus(triggerRef, menuRef);
            }}
          />
        </FloatingActionMenu>
      ) : null}
    </div>
  );
}

export function ObjectActionBar({
  actions,
  ariaLabel,
  moreLabel = "その他の操作",
  testId,
}: {
  actions: readonly EntityAction[];
  ariaLabel: string;
  /** overflow メニューを開くボタンの文言（製品の i18n で上書きできる）。 */
  moreLabel?: string;
  testId?: string;
}) {
  const { inline, overflow } = useMemo(() => splitObjectActions(actions), [actions]);

  if (inline.length === 0 && overflow.length === 0) return null;

  return (
    <div
      className="relative flex flex-col gap-action sm:flex-row sm:flex-wrap xl:justify-end"
      role="group"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {inline.map((action) => {
        const Icon = action.icon;
        return (
          <Button
            key={action.id}
            type="button"
            variant="secondary"
            size="sm"
            icon={Icon}
              loading={action.loading}
            disabled={action.disabled || Boolean(action.disabledReason)}
            aria-label={action.ariaLabel}
            data-testid={action.testId}
            data-entity-action-id={action.id}
            data-entity-action-tone={action.tone ?? "default"}
            onClick={() => void action.onSelect()}
          >
            <span>{action.label}</span>
          </Button>
        );
      })}
      {overflow.length > 0 ? (
        // 読み上げ名に対象（ariaLabel）を足し、ページの「その他の操作」と区別する（#582）。
        <ActionMenuButton label={moreLabel} ariaLabel={contextualMenuLabel(moreLabel, ariaLabel)} actions={overflow}
          className="min-w-52" testId={testId ? `${testId}-more` : undefined} restoreFocusOnSelect={false} />
      ) : null}
    </div>
  );
}

/** 文言つきのボタンで開く操作のメニュー（例「出力」→ 形式。#7146）。 */
export function ActionMenuButton({
  label,
  ariaLabel,
  boundary,
  icon,
  actions,
  disabled = false,
  loading = false,
  className,
  labelClassName,
  tooltip,
  size = "sm",
  testId,
  restoreFocusOnSelect = true,
}: {
  label: string;
  /** ボタンとメニューの読み上げ名（既定は `label`。見えている文言を先頭に含める）。 */
  ariaLabel?: string;
  /** メニューの上下の空きを測る範囲。低いスクロール枠（チャットの会話の欄）の中では `viewport` にして切れないようにする。 */
  boundary?: FloatingMenuBoundary;
  icon?: EntityAction["icon"];
  actions: readonly EntityAction[];
  disabled?: boolean;
  loading?: boolean;
  /** メニューの追加 class。 */
  className?: string;
  /** ボタンの文言の追加 class（狭い置き場所で文言を読み上げだけにするとき。例 `sr-only @xs:not-sr-only`）。 */
  labelClassName?: string;
  /** 文言を読み上げだけにする置き場所で、名前をホバーとフォーカスで出す（`Button` の `tooltip`）。 */
  tooltip?: string;
  /** ボタンの高さ。一覧のツールバーでは、並ぶ欄と同じ `md` にする。 */
  size?: "sm" | "md";
  testId?: string;
  /** 項目を選んだ後もボタンへフォーカスを戻す。項目がダイアログを開く・対象を消すときは、移動先を呼び出し側が決める。 */
  restoreFocusOnSelect?: boolean;
}) {
  const menuId = useId();
  const { open, setOpen, close, containerRef, triggerRef, menuRef, handleMenuKeyDown } = useActionMenu();
  return (
    <div ref={containerRef} className="contents">
      <Button
        ref={triggerRef}
        type="button"
        variant="secondary"
        size={size}
        icon={icon}
        loading={loading}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={menuId}
        aria-haspopup="menu"
        aria-label={ariaLabel}
        tooltip={tooltip}
        data-testid={testId}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={labelClassName}>{label}</span>
        <DisclosureChevron expanded={open} size={16} />
      </Button>
      {open ? (
        <FloatingActionMenu
          id={menuId}
          open={open}
          triggerRef={triggerRef}
          menuRef={menuRef}
          ariaLabel={ariaLabel ?? label}
          boundary={boundary}
          className={className}
          onKeyDown={handleMenuKeyDown}
        >
          <MenuItems actions={visibleEntityActions(actions)} onClose={() => close(restoreFocusOnSelect)} />
        </FloatingActionMenu>
      ) : null}
    </div>
  );
}
