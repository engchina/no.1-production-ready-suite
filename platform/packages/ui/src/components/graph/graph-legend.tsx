import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

/** 凡例の種類の色の印。 */
export function GraphLegendSwatch({ fill }: { fill: string }) {
  return <span className="h-2.5 w-2.5 shrink-0 rounded-sm border border-current/20" style={{ background: fill }} aria-hidden="true" />;
}

/**
 * 凡例（押すと種類を隠す・出す）。見出し（`label`）つきの行で、画布の外（上）に置く。画布に重ねると、項目が増えたとき・
 * 狭い画面で、ノードと小地図を隠す（#5520・#7691）。
 */
export function GraphLegend({
  label, items, disabledIds, onToggle, children, testId,
}: {
  label: string;
  items: { id: string; label: string; marker?: ReactNode; hint?: string }[];
  disabledIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="pr-graph-legend min-w-0 rounded-md border border-border bg-surface px-action py-action" role="group" aria-label={label} data-testid={testId}>
      <div className="flex flex-wrap items-center gap-x-action gap-y-text text-xs leading-4 text-fg-muted">
        <span aria-hidden="true">{label}</span>
        {items.map((item) => <Button type="button" size="sm" variant="ghost" key={item.id}
          aria-pressed={!disabledIds.has(item.id)} tooltip={item.hint} onClick={() => onToggle(item.id)}
          className={cn("text-xs", disabledIds.has(item.id) && "opacity-40 line-through")}
          data-testid={testId ? `${testId}-${item.id}` : undefined}>
          {item.marker}{item.label}
        </Button>)}
        {children}
      </div>
    </div>
  );
}
