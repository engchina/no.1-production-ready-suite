import type { GraphExplorerLabels } from "@production-ready/ui/graph-explorer";
import { t } from "@/lib/i18n";

export function explorerLabels(canvas: string): GraphExplorerLabels {
  return {
    canvas,
    keyboardHint: t("wiki.graph.keyboardHint"),
    nodeKinds: t("wiki.graph.nodeKinds"),
    edgeKinds: t("wiki.graph.edgeKinds"),
    selectKindHint: (kind) => t("wiki.graph.selectKind", { kind }),
    zoomIn: t("wiki.graph.zoomIn"),
    zoomOut: t("wiki.graph.zoomOut"),
    fit: t("wiki.graph.fitView"),
    focus: t("wiki.graph.focusSelection"),
    previous: t("wiki.graph.previousView"),
    relayout: t("wiki.graph.reset"),
    menu: t("wiki.graph.menu"),
    expand: t("wiki.graph.expandNeighbors"),
    expandByKind: t("wiki.graph.expandByKind"),
    collapse: t("wiki.graph.collapse"),
    details: t("wiki.graph.openDetail"),
    remove: t("wiki.graph.removeNode"),
    removeSelected: (count) => t("wiki.graph.removeSelected", { count }),
    keepSelected: t("wiki.graph.keepSelected"),
    connectSelected: t("wiki.graph.connectSelected"),
    center: t("wiki.graph.centerNode"),
    announce: (text) => t("wiki.graph.announce", { text }),
    expandableState: t("wiki.graph.expandableState"),
    expandedState: t("wiki.graph.expandedState"),
    selectedCount: (count) => t("wiki.graph.selectedCount", { count }),
  };
}

export const layoutLabels = {
  label: t("wiki.graph.layout.label"),
  force: t("wiki.graph.layout.force"),
  hierarchy: t("wiki.graph.layout.hierarchy"),
  radial: t("wiki.graph.layout.radial"),
  circle: t("wiki.graph.layout.circle"),
  path: t("wiki.graph.layout.path"),
  needsCenter: t("wiki.graph.layout.needsCenter"),
  pin: t("wiki.graph.layout.pin"),
  unpin: t("wiki.graph.layout.unpin"),
};
