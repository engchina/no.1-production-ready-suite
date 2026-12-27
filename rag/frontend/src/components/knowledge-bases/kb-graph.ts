import { request } from "@/lib/api";
import { t } from "@/lib/i18n";

export type ColorRole = "primary" | "detail" | "group" | "technical";
export type EntityType = { id: string; name: string };
type Mapping = { source: string; target: string };
export type GraphConfig = {
  schema_version: 1;
  mode: "automatic" | "typed";
  entity_types: EntityType[];
  entity_mappings: Mapping[];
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
  state: "QUEUED" | "RUNNING" | "CANCELLING" | "PUBLISHED" | "FAILED" | "CANCELLED" | "STALE" | "DELETED";
  attempt: number;
  /** 全文書を抽出し直すか、変わったファイルだけを反映するか。 */
  kind: "full" | "diff";
  /** 差分のファイルの数。全体の構築と、今の閲覧範囲で確認できないときは null。 */
  diff: { added: number; removed: number; changed: number } | null;
  /** 今の閲覧範囲で確認できないときと、未記録のときは null。 */
  usage: {
    document_count: number | null;
    input_characters: number | null;
    extraction_model: string | null;
    embedding_model: string | null;
  } | null;
  actor_display_name: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error_code: string | null;
};

export function buildState({ state, kind }: Build) {
  return t(state === "RUNNING" && kind === "diff" ? "knowledgeBases.graph.state.REFLECTING" : `knowledgeBases.graph.state.${state}`);
}

export function graphPath(id: string) {
  return `/api/knowledge-bases/${encodeURIComponent(id)}/graph`;
}

export function saveGraphSettings(id: string, { revision, display_revision, config, display }: GraphSettings) {
  return request<GraphSettings>(`${graphPath(id)}/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expected_revision: revision, expected_display_revision: display_revision, display,
      config: { ...config, entity_types: config.entity_types.map((row) => ({ ...row, name: row.name.trim() })) },
    }),
  });
}

export function validationError(config: GraphConfig) {
  const names = config.entity_types.map((row) => row.name.trim());
  if (names.includes("")) return t("knowledgeBases.graph.nameRequired");
  if (new Set(names).size !== names.length) return t("knowledgeBases.graph.duplicate");
  return config.mode === "typed" && !config.entity_types.length ? t("knowledgeBases.graph.requireEntity") : null;
}

export function canRemove(config: GraphConfig, id: string) {
  return !config.entity_mappings.some((m) => m.source === id || m.target === id);
}

export function requestKey() {
  // 非 HTTPS の画面でも一意な識別子を割り当てる。名前を編集しても参照は保つ。
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newEntity(): EntityType {
  return { id: requestKey(), name: "" };
}

export function graphPost<T>(id: string, path: string, body: object = {}, signal?: AbortSignal) {
  return request<T>(`${graphPath(id)}/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
}
