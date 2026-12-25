import { t } from "@/lib/i18n";

type Directionality = { directed?: boolean };

export function isDirected(edge: Directionality) {
  return edge.directed !== false;
}

export function connector(edge: Directionality) {
  return isDirected(edge) ? " → " : " — ";
}

export function directionLabel(edge: Directionality) {
  return t(isDirected(edge) ? "graph.edge.directed" : "graph.edge.undirected");
}
