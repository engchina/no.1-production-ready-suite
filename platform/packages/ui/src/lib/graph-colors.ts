/** 図の種類に共通の役割を割り当てる。具体的な色はテーマの CSS から取得する。 */
export const graphRoleColors = {
  primary: { color: "--color-graph-entity", lineColor: "--color-graph-entity-line" },
  detail: { color: "--color-graph-term", lineColor: "--color-graph-term-line" },
  group: { color: "--color-graph-metric", lineColor: "--color-graph-metric-line" },
  technical: { color: "--color-graph-sql", lineColor: "--color-graph-default-line" },
} as const;
