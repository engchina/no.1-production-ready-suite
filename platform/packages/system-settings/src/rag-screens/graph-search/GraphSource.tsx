import { Disclosure } from "@production-ready/ui";
import type { ReactNode } from "react";
import { t } from "../lib/i18n";
import type { Result } from "./graph";

type Evidence = Result["evidence"][number];
export const docKey = (ref: Evidence) => JSON.stringify([ref.kb_id, ref.build_id, ref.document_id]);

export function sourceHeadings(result: Result, known: ReadonlyMap<string, string> = new Map()) {
  const names = new Map([...known, ...[...result.nodes, ...result.edges].map((row) => [row.kb_id, row.kb_name] as const)]);
  const headings = new Map<string, string>();
  const documents = new Map<string, string>();
  const docNumbers = new Map<string, number>();
  const repeated = new Map<string, number>();
  for (const [i, ref] of result.evidence.entries()) {
    const label = result.source_labels?.[ref.id];
    const kb = names.get(ref.kb_id) || ref.kb_id;
    const file = label?.file_name?.trim();
    const index = label?.chunk_index;
    const chunk = index != null && Number.isSafeInteger(index) && index >= 0
      ? t("graph.sourceNumber", { count: index + 1 }) : t("graph.chunkIndex", { count: i + 1 });
    const title = [file, chunk, kb].filter(Boolean).join(" · ");
    headings.set(ref.id, title);
    repeated.set(title, (repeated.get(title) ?? 0) + 1);
    const key = docKey(ref);
    if (!documents.has(key)) {
      docNumbers.set(key, documents.size + 1);
      documents.set(key, [file, kb, t("graph.documentIndex", { count: documents.size + 1 })].filter(Boolean).join(" · "));
    }
  }
  // 表示名が重なる場合だけ、同じ資料に由来する別の原文も区別できるようにする。
  for (const [i, ref] of result.evidence.entries()) {
    const title = headings.get(ref.id)!;
    if ((repeated.get(title) ?? 0) > 1) {
      headings.set(ref.id, [title, t("graph.documentIndex", { count: docNumbers.get(docKey(ref))! }),
        t("graph.chunkIndex", { count: i + 1 })].join(" · "));
    }
  }
  return { headings, documents };
}

/** 原文の引用の枠。Wiki 検索の原文と同じ見た目（#7146）。 */
export function SourceQuote({ lang, children }: { lang?: string; children: ReactNode }) {
  return <p lang={lang} className="wiki-source-prose whitespace-pre-wrap rounded-md border-l-2 border-accent-fg bg-surface-sunken p-frame text-sm [overflow-wrap:anywhere]">{children}</p>;
}

export function GraphSource({ heading, source, documentOnly = false }: {
  heading?: string; source: Evidence; documentOnly?: boolean;
}) {
  return <Disclosure key={source.id} variant="plain" size="sm"
    summaryProps={{ title: t("graph.sourceIdentifiers") }}
    summary={<span className="block break-all text-xs text-fg-muted">{heading}</span>}>
    <p className="break-all text-xs text-fg-muted">{documentOnly
      ? t("graph.documentIdentifier", { document: source.document_id })
      : t("graph.source", { document: source.document_id, chunk: source.chunk_id })}</p>
  </Disclosure>;
}
