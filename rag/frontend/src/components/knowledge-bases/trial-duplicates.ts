type Entity = { id: number; title: string; type_name: string | null; allowed: boolean; refs: number[] };
type Source = { id: number; document_id: string; text: string };

// 同じ名前だけでは同一性を判断しない。今回の試行で原文を照合できる別項目のみを並べる。
export function trialDuplicates(entities: Entity[], sources: Map<number, Source>, titles: Map<string, string>) {
  const groups = new Map<string, (Entity & { sources: Source[] })[]>();
  const ids = new Set<number>();
  for (const item of entities) {
    const name = item.title.normalize("NFKC").trim().toLowerCase();
    if (!name || !item.allowed || ids.has(item.id)) continue;
    const evidence = [...new Set(item.refs)].flatMap((id) => {
      const ref = sources.get(id);
      return ref && titles.has(ref.document_id) && ref.text.trim() ? [ref] : [];
    });
    if (!evidence.length) continue;
    ids.add(item.id);
    const key = JSON.stringify([name, item.type_name]);
    const group = groups.get(key) ?? [];
    group.push({ ...item, sources: evidence });
    groups.set(key, group);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}
