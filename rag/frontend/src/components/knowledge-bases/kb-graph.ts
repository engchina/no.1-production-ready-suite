import { request } from "@/lib/api";
import { t } from "@/lib/i18n";

export type ColorRole = "primary" | "detail" | "group" | "technical";
export type EntityType = { id: string; name: string; description: string | null; examples: string[] };
export type RelationType = EntityType & { directed: boolean; source_types: string[]; target_types: string[] };
type Mapping = { source: string; target: string };
export type GraphConfig = {
  schema_version: 1;
  mode: "automatic" | "guided" | "strict";
  publication: "automatic" | "manual";
  entity_types: EntityType[];
  relation_types: RelationType[];
  entity_mappings: Mapping[];
  relation_mappings: Mapping[];
  normalize_entities: boolean;
  map_relations: boolean;
  language: string | null;
  extraction_model_ref: string | null;
  embedding_model_ref: string | null;
};
export type GraphSettings = {
  revision: number;
  display_revision: number;
  config: GraphConfig;
  display: { roles: [string, ColorRole][] };
};

export type Build = {
  build_id: string;
  config_revision: number;
  state: "QUEUED" | "RUNNING" | "CANCELLING" | "REVIEW" | "PUBLISHED" | "FAILED" | "CANCELLED" | "STALE";
  attempt: number;
  relation_mapping_status?: "NOT_REQUESTED" | "NO_CANDIDATES" | "PROPOSED" | "NO_MATCH" | "FAILED" | "REDACTED";
  relation_mapping_calls?: 0 | 1 | null;
  usage?: {
    document_count: number | null;
    input_characters: number | null;
    accepted_unknown_cost: boolean | null;
    extraction_model: string | null;
    embedding_model: string | null;
  } | null;
  relation_mapping_proposed?: number | null;
  actor_display_name: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error_code: string | null;
  actual_amount: number | null;
  currency: string | null;
};

export function graphPath(id: string) {
  return `/api/knowledge-bases/${encodeURIComponent(id)}/graph`;
}

export function saveGraphSettings(id: string, { revision, display_revision, config, display }: GraphSettings) {
  const clean = <T extends EntityType>(row: T) => ({
    ...row, name: row.name.trim(), description: row.description?.trim() || null,
    examples: row.examples.map((s) => s.trim()).filter(Boolean),
  });
  return request<GraphSettings>(`${graphPath(id)}/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expected_revision: revision, expected_display_revision: display_revision, display,
      config: { ...config, entity_types: config.entity_types.map(clean), relation_types: config.relation_types.map(clean) },
    }),
  });
}

export function validationError(config: GraphConfig) {
  for (const rows of [config.entity_types, config.relation_types]) {
    const names = rows.map((row) => row.name.trim());
    if (names.includes("")) return t("knowledgeBases.graph.nameRequired");
    if (new Set(names).size !== names.length) return t("knowledgeBases.graph.duplicate");
  }
  return config.mode !== "automatic" && !config.entity_types.length ? t("knowledgeBases.graph.requireEntity") : null;
}

export function canRemove(config: GraphConfig, id: string) {
  return ![...config.entity_mappings, ...config.relation_mappings].some((m) => m.source === id || m.target === id)
    && !config.relation_types.some((r) => r.source_types.includes(id) || r.target_types.includes(id));
}

export function requestKey() {
  // 非 HTTPS の画面でも一意な識別子を割り当てる。名前を編集しても参照は保つ。
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newEntity(): EntityType {
  return { id: requestKey(), name: "", description: null, examples: [] };
}

export function graphPost<T>(id: string, path: string, body: object = {}, signal?: AbortSignal) {
  return request<T>(`${graphPath(id)}/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
}
