import { Button, Disclosure } from "@production-ready/ui";
import type { RetrievedChunk } from "../lib/api";
import { t } from "../lib/i18n";

type Edge = { source: string; label: string; target?: string };
type Path = { edges: Edge[]; unresolved: Edge[]; stopped: boolean };

export function ReferencePaths({ citations, open }: { citations: RetrievedChunk[]; open?: (index: number) => void }) {
  const byId = new Map(citations.map((chunk, index) => [chunk.chunk_id, index]));
  function origin(id: string) {
    const index = byId.get(id);
    if (index == null) return null;
    const row = citations[index];
    const name = String(row.metadata.xml_tree_citation_label || [row.file_name, row.metadata.section_path].filter(Boolean).join(" / ") || row.chunk_id);
    return open ? (
      <Button variant="ghost" size="sm" wrap tone="accent" className="min-w-0 text-left underline [overflow-wrap:anywhere]" onClick={() => open(index)}>
        {name}
      </Button>
    ) : <span className="[overflow-wrap:anywhere]">{name}</span>;
  }
  return citations.map((root) => {
    const path = root.metadata.reference_graph as Path | undefined;
    if (!path || !Array.isArray(path.edges) || !Array.isArray(path.unresolved)) return null;
    const steps = [...path.edges, ...path.unresolved].filter((e) => byId.has(e.source) && (!e.target || byId.has(e.target)));
    if (!steps.length && !path.stopped) return null;
    function children(source: string, depth: number): React.ReactNode {
      const links = steps.filter((edge) => edge.source === source);
      if (!links.length || depth > 2) return null;
      return (
        <ol className="space-y-action border-l border-border pl-frame">
          {links.map((edge) => (
            <li key={JSON.stringify([edge.source, edge.label, edge.target])}>
              <div className="flex min-w-0 flex-col items-start gap-x-action sm:flex-row sm:flex-wrap sm:items-baseline">
                <span className="text-xs text-fg-muted [overflow-wrap:anywhere]">{edge.label}</span>
                {edge.target ? origin(edge.target) : <span className="text-fg-muted">{t("answer.referenceUnconfirmed")}</span>}
              </div>
              {edge.target ? children(edge.target, depth + 1) : null}
            </li>
          ))}
        </ol>
      );
    }
    return (
      <Disclosure key={root.chunk_id} variant="plain" summary={t("answer.referencePath")} data-testid="reference-path">
        <div className="min-w-0 space-y-action text-sm">
          {origin(root.chunk_id)}
          {children(root.chunk_id, 1)}
          {path.stopped ? <p className="text-xs text-fg-muted">{t("answer.referenceIncomplete")}</p> : null}
        </div>
      </Disclosure>
    );
  });
}
