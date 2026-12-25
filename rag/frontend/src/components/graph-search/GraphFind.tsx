import { Button, SearchField } from "@production-ready/ui";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DataLoadFailure } from "@/components/DataLoadStates";
import { t } from "@/lib/i18n";
import { findGraph, type Result } from "./graph";

/**
 * ナレッジベースの図の中の検索。図に出ていないエンティティも名前で探し、当たりを図に足して順に寄せる
 * （Wiki の図の検索と同じ見た目と操作。D-7176）。続きは「次の一致へ」で読む。
 */
export function GraphFind({ kbId, initialName, onFound }: {
  kbId: string;
  /** 図を読み直す前に探していた名前。 */
  initialName: string;
  /** 当たりを足して `focus` に寄せる（読んだとき・当たりへ移るとき）。名前を消したら `result` は無い。 */
  onFound: (name: string, result?: Result, focus?: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const [limit, setLimit] = useState<number>();
  const [cursor, setCursor] = useState(0);
  const found = useQuery({
    queryKey: ["graph-find", kbId, name, limit],
    queryFn: ({ signal }) => findGraph(kbId, name, limit, signal),
    // 続きを読む間は、前の当たりの件数を出しておく。
    placeholderData: (old, query) => query?.queryKey[2] === name ? old : undefined,
    enabled: !!name, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const { data, isPlaceholderData } = found;
  const hits = data?.hits ?? [];
  const added = useRef<Result>(undefined);
  useEffect(() => {
    if (!data || isPlaceholderData || added.current === data) return;
    added.current = data;
    onFound(name, data, data.hits?.[cursor]);
  }, [name, data, isPlaceholderData, cursor, onFound]);
  function move(step: number) {
    const next = cursor + step;
    if (next >= hits.length && data?.next_limit) {
      setCursor(next);
      setLimit(data.next_limit);
      return;
    }
    const index = (next + hits.length) % hits.length;
    setCursor(index);
    onFound(name, data, hits[index]);
  }
  return <>
    <div className="w-full min-w-0 sm:w-auto" data-testid="graph-find">
      <SearchField id="graph-find" label={t("graph.find")} width="lg" value={name} debounceMs={400}
        onSearch={(value) => { setName(value.trim()); setLimit(undefined); setCursor(0); if (!value.trim()) onFound(""); }}
        placeholder={t("graph.find")} clearLabel={t("wiki.search.clearFind")} aria-describedby="graph-find-scope" />
    </div>
    {name && data && <div className="flex flex-wrap items-center gap-1" data-testid="graph-find-nav">
      <span className="whitespace-nowrap px-1 text-xs tabular-nums text-fg-muted max-sm:w-full" aria-live="polite">
        {hits.length ? `${Math.min(cursor + 1, hits.length)} / ${data.total}` : t("wiki.graph.noMatch")}
      </span>
      <Button size="md" variant="secondary" icon={ChevronUp} disabled={!hits.length || found.isFetching} onClick={() => move(-1)}>{t("wiki.graph.previousMatch")}</Button>
      <Button size="md" variant="secondary" icon={ChevronDown} disabled={!hits.length} loading={found.isFetching} onClick={() => move(1)}>{t("wiki.graph.nextMatch")}</Button>
    </div>}
    <p id="graph-find-scope" className="w-full text-xs text-fg-muted">{t("graph.findScope")}</p>
    {found.isError && <DataLoadFailure error={found.error} fallback={t("wiki.graph.searchError")} onRetry={() => void found.refetch()} />}
  </>;
}
