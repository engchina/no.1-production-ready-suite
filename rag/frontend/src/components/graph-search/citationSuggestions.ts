import type { CitationResult } from "./GraphCitationResults";
import type { CitationOrigin } from "./useGraphCitations";

type Original = {
  kb_id: string; source_id: string; file_name: string | null; section_path: string | null;
  heading: string; text: string;
};

export type CitationSuggestions = {
  source: Original;
  items: { target: Original; quote: string; start: number; end: number }[];
  ambiguous: number; unresolved: number;
};

// 原文の番号はこの応答内でのみ付与する。同じ参照先への別の記載はそれぞれの位置を残す。
export function suggestionGraph(data: CitationSuggestions, origin: CitationOrigin, names: Map<string, string>): CitationResult | undefined {
  const { source, items, ambiguous, unresolved } = data;
  if (source.kb_id !== origin.kb_id || source.source_id !== origin.id || !names.has(source.kb_id)) return;
  const sources = [{ ...source, index: 0 }];
  const indices = new Map<string, number>();
  const edges = [];
  const text = Array.from(source.text);
  for (const { target, quote, start, end } of items) {
    if (!names.has(target.kb_id) || target.kb_id === source.kb_id || target.source_id === origin.id ||
      !quote || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length ||
      text.slice(start, end).join("") !== quote) return;
    const index = indices.get(target.source_id) ?? sources.length;
    if (index === sources.length) {
      indices.set(target.source_id, index);
      sources.push({ ...target, index });
    } else if (sources[index].kb_id !== target.kb_id || sources[index].text !== target.text) return;
    edges.push({ source: 0, target: index, label: quote, start, end });
  }
  return { strategy: "suggestions", sources, edges, unresolved: [], truncated: false, counts: { ambiguous, unresolved } };
}
