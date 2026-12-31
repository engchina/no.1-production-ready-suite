import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, type LucideIcon } from "lucide-react";

import { Button } from "../ui/button";

/** 表示の範囲を動かすボタンの文言（既定は日本語。3 製品で同じ）。 */
export interface GraphPanLabels {
  /** ボタンのまとまりの名前。 */
  group: string;
  left: string;
  up: string;
  down: string;
  right: string;
}

export const DEFAULT_GRAPH_PAN_LABELS: GraphPanLabels = {
  group: "表示の範囲を移動",
  left: "左へ移動",
  up: "上へ移動",
  down: "下へ移動",
  right: "右へ移動",
};

export type GraphPanDirection = "left" | "up" | "down" | "right";

const DIRECTIONS: readonly { id: GraphPanDirection; icon: LucideIcon }[] = [
  { id: "left", icon: ChevronLeft },
  { id: "up", icon: ChevronUp },
  { id: "down", icon: ChevronDown },
  { id: "right", icon: ChevronRight },
];

/**
 * 図の表示の範囲を動かすボタン（ドラッグで図を動かす操作の代わり。WCAG 2.2 の 2.5.7。#6303）。
 * React Flow（`GraphCanvasControls`）と Cytoscape（`GraphExplorer`）の操作の行に同じ形で置く。
 */
export function GraphPanButtons({
  labels,
  onPan,
  testId,
}: {
  labels?: Partial<GraphPanLabels>;
  onPan: (direction: GraphPanDirection) => void;
  testId?: string;
}) {
  const text = { ...DEFAULT_GRAPH_PAN_LABELS, ...labels };
  return (
    <div role="group" aria-label={text.group} className="flex shrink-0 items-center gap-text" data-testid={testId}>
      {DIRECTIONS.map(({ id, icon }) => (
        <Button key={id} type="button" size="sm" variant="ghost" iconOnly icon={icon} aria-label={text[id]} tooltip={text[id]}
          onClick={() => onPan(id)} data-testid={testId ? `${testId}-${id}` : undefined} />
      ))}
    </div>
  );
}
