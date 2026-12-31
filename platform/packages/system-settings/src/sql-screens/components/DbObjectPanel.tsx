import {
  Children,
  type ReactNode,
} from "react";
import {
  Check,
  type LucideIcon,
} from "lucide-react";
import {
  MessageText,
  Tabs,
  FixedSplitPane,
  cn,
} from "@production-ready/ui";
import {
  FIXED_SPLIT_STORAGE_PREFIX,
} from "../lib/storage-prefixes";


export interface DbObjectTab<T extends string> {
  id: T;
  label: string;
  icon: LucideIcon;
}


export function DbObjectManagementPanelShell({
  id,
  labelledBy,
  ariaLabel,
  idPrefix,
  className = "",
  splitId,
  minLeftPaneWidthPx,
  minRightPaneWidthPx,
  role = "tabpanel",
  framed = true,
  processing,
  topContent,
  children,
}: {
  id: string;
  /** タブ連携時のみ指定。list+actions 等タブ非連携では省略し role="region" を使う。 */
  labelledBy?: string;
  ariaLabel?: string;
  idPrefix: string;
  className?: string;
  splitId?: string;
  minLeftPaneWidthPx?: number;
  minRightPaneWidthPx?: number;
  /** タブ配下は "tabpanel"(既定)、タブ非連携の独立領域は "region"。 */
  role?: "tabpanel" | "region";
  /**
   * 枠（カード）を付けるか。一覧 + 詳細（`DbObjectListDetail` / `ListDetailLayout`）は一覧と詳細の列がそれぞれ枠を持つので、
   * 外側の枠を付けない（カードの入れ子を 1 段減らす。#2281）。
   */
  framed?: boolean;
  /** 既存内容を保持する明示的な再取得など、作業領域に属する処理状態。 */
  processing?: ReactNode;
  /** 左右分割の外側に置く、画面全幅の補助コンテンツ。 */
  topContent?: ReactNode;
  children: ReactNode;
}) {
  const panelChildren = Children.toArray(children);
  const splitPaneId = splitId && panelChildren.length === 2 ? splitId : null;

  return (
    <section
      id={id}
      role={role}
      aria-labelledby={labelledBy}
      aria-label={ariaLabel}
      aria-busy={processing ? true : undefined}
      // min-w-0 と minmax(0,1fr): 親の grid（fieldset）の中で、長い値の子が列を押し広げない（#4801）。
      className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-block", framed && "rounded-md border border-border bg-surface p-card shadow-[var(--shadow-card)]", className)}
      data-testid="management-panel-shell"
      data-management-id={idPrefix}
    >
      {processing}
      {topContent}
      {splitPaneId ? (
        <FixedSplitPane
          storagePrefix={FIXED_SPLIT_STORAGE_PREFIX}
          splitId={splitPaneId}
          minLeftPaneWidthPx={minLeftPaneWidthPx}
          minRightPaneWidthPx={minRightPaneWidthPx}
          left={panelChildren[0]}
          right={panelChildren[1]}
        />
      ) : (
        children
      )}
    </section>
  );
}


export function DbObjectPanelHeader({
  title,
  description,
  icon: Icon,
  headingId,
  action,
}: {
  title: string;
  description?: string;
  icon: LucideIcon;
  headingId?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-block sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-text">
        <h2 id={headingId} className="flex items-center gap-action text-base font-semibold text-fg">
          <Icon size={20} aria-hidden="true" />
          {title}
        </h2>
        {description && <p className="text-sm text-fg-muted"><MessageText text={description} /></p>}
      </div>
      {action && <div className="flex flex-col gap-action sm:flex-row sm:flex-wrap sm:justify-end">{action}</div>}
    </div>
  );
}


export function DbObjectStepIndicator({
  steps,
  activeIndex,
  ariaLabel,
  dataTestId,
}: {
  steps: string[];
  activeIndex: number;
  ariaLabel: string;
  dataTestId?: string;
}) {
  // 水平ステッパー(Material/Ant 標準): 丸番号(完了は ✓) + 連結線 + 丸の下に中央ラベル。
  // 状態は色 + アイコン/番号で伝達(color-not-only)。等幅分配 + ラベル折返しで 375px でも横溢れなし。
  return (
    <ol className="flex items-start" aria-label={ariaLabel} data-testid={dataTestId}>
      {steps.map((label, index) => {
        const complete = index < activeIndex;
        const current = index === activeIndex;
        const isFirst = index === 0;
        const isLast = index === steps.length - 1;
        return (
          <li
            key={label}
            className="flex flex-1 flex-col items-center gap-action"
            aria-current={current ? "step" : undefined}
          >
            <div className="flex w-full items-center">
              <span
                aria-hidden="true"
                className={`h-0.5 flex-1 rounded-full ${
                  isFirst ? "opacity-0" : index <= activeIndex ? "bg-accent-emphasis" : "bg-border"
                }`}
              />
              <span
                data-surface-tint={!complete && current ? "accent" : undefined}
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors ${
                  complete
                    ? "border-accent-emphasis bg-accent-emphasis text-fg-on-accent"
                    : current
                      ? "border-accent-emphasis bg-accent-subtle text-accent-fg"
                      : "border-border bg-surface text-fg-muted"
                }`}
              >
                {complete ? <Check size={16} aria-hidden="true" /> : <span className="tnum">{index + 1}</span>}
              </span>
              <span
                aria-hidden="true"
                className={`h-0.5 flex-1 rounded-full ${
                  isLast ? "opacity-0" : index < activeIndex ? "bg-accent-emphasis" : "bg-border"
                }`}
              />
            </div>
            <span
              className={`px-text text-center text-xs font-medium leading-snug ${
                complete || current ? "text-fg" : "text-fg-muted"
              }`}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}


export function DbObjectManagementTabs<T extends string>({
  idPrefix,
  tabs,
  activeView,
  ariaLabel,
  onViewChange,
  disabled = false,
  hidden = false,
}: {
  idPrefix: string;
  tabs: Array<DbObjectTab<T>>;
  activeView: T;
  ariaLabel: string;
  onViewChange: (view: T) => void;
  disabled?: boolean;
  /** 全幅の詳細を開いている間は隠す（描いたまま。パネルの aria-labelledby の参照先を残す。#4645）。 */
  hidden?: boolean;
}) {
  // 共有 Tabs に NL2SQL の view 型を渡す adapter。処理中は全タブを無効にする。
  const tabsNode = (
    <Tabs
      idPrefix={idPrefix}
      ariaLabel={ariaLabel}
      value={activeView}
      onChange={(id) => onViewChange(id as T)}
      items={tabs.map((tab) => ({ id: tab.id, label: tab.label, icon: tab.icon, disabled }))}
    />
  );
  // 隠すときだけ包む（ほかの画面の並びを変えない）。
  return hidden ? <div hidden>{tabsNode}</div> : tabsNode;
}
