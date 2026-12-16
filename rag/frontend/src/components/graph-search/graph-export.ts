import { request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { isDirected } from "./direction";
import type { Result, Scope } from "./graph";

export class ExportChanged extends Error {}

export type Format = "json" | "csv" | "png";

export function csvCell(input: string) {
  // セル先頭の空白・制御文字の後にある式も文字列として扱う。
  const text = /^[\s\uFEFF]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(input) ? "'" + input : input;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function exportData(data: Result, format: "json" | "csv") {
  const nodes = data.nodes.map(({ id, kb_id, kb_name, build_id, type_id, type_name, label, evidence_ids }) =>
    ({ id, kb_id, kb_name, build_id, type_id, type_name, label, evidence_ids }));
  const edges = data.edges.map((edge) => {
    const { id, kb_id, kb_name, build_id, type_id, type_name, source, target, evidence_ids, same_identity, peer_kb_id, peer_build_id } = edge;
    return { id, kb_id, kb_name, build_id, type_id, type_name, source, target, evidence_ids, same_identity, peer_kb_id, peer_build_id,
      directed: isDirected(edge), manual: !!edge.manual };
  });
  const evidence = data.evidence.map(({ id, kb_id, build_id, document_id, chunk_set_id, chunk_id, element_ids, text }) =>
    ({ id, kb_id, build_id, document_id, chunk_set_id, chunk_id, element_ids, text }));
  if (format === "json") return new Blob([JSON.stringify({ nodes, edges, evidence,
    paths: data.paths.map((p) => ({ nodes: p.nodes, edges: p.edges })), partial: data.partial, truncated: data.truncated }, null, 2)],
  { type: "application/json" });
  const rows = [
    ["kind", "id", "kb_id", "kb_name", "build_id", "type_name", "name", "source", "target", "evidence_ids", "document_id", "chunk_set_id", "chunk_id", "text", "same_identity", "peer_kb_id", "peer_build_id", "directed", "manual"],
    ...nodes.map((n) => [t("graph.entity"), n.id, n.kb_id, n.kb_name, n.build_id, n.type_name ?? "", n.label, "", "", n.evidence_ids.join(" "), "", "", "", "", "", "", "", "", ""]),
    ...edges.map((e) => [t("graph.relations"), e.id, e.kb_id, e.kb_name, e.build_id, e.type_name ?? "", "", e.source, e.target, e.evidence_ids.join(" "), "", "", "", "", String(!!e.same_identity), e.peer_kb_id ?? "", e.peer_build_id ?? "", String(e.directed), String(e.manual)]),
    ...evidence.map((e) => [t("graph.evidence"), e.id, e.kb_id, "", e.build_id, "", "", "", "", "", e.document_id, e.chunk_set_id, e.chunk_id, e.text, "", "", "", "", ""]),
  ];
  return new Blob(["\uFEFF", rows.map((row) => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
}

export async function revalidate(scope: Scope, result: Result, ids: string[], format: Format, signal: AbortSignal) {
  const base = scope.profileId ? "/api/graph" : `/api/knowledge-bases/${encodeURIComponent(scope.kbId!)}/graph`;
  const items = Object.fromEntries(ids.map((id) => [id, result.fingerprints?.[id]]));
  if (!ids.length || Object.values(items).some((value) => !value)) throw new ExportChanged();
  const current = await request<Result>(base + "/export", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile_id: scope.profileId, kb_ids: scope.profileId && scope.kbId ? [scope.kbId] : undefined, items, format }),
  });
  const visible = new Set(ids);
  const returned = [...current.nodes, ...current.edges];
  if (returned.length !== visible.size || returned.some((item) => !visible.delete(item.id))) throw new ExportChanged();
  const authorized = new Set(ids);
  // 再照合した結果のうち、出典の絞り込みで表示した原文だけを渡す。
  const visibleSources = new Set(result.evidence.map((ref) => ref.id));
  function restrict<T extends { evidence_ids: string[] }>(item: T) {
    return { ...item, evidence_ids: item.evidence_ids.filter((id) => visibleSources.has(id)) };
  }
  return { ...current, nodes: current.nodes.map(restrict), edges: current.edges.map(restrict),
    evidence: current.evidence.filter((ref) => visibleSources.has(ref.id)), partial: current.partial || result.partial, truncated: result.truncated,
    paths: result.paths.filter((path) => [...path.nodes, ...path.edges].every((id) => authorized.has(id))) };
}
