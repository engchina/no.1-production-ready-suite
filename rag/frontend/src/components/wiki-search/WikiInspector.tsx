import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, BookOpen, Focus, GitFork, Info, Minus, Plus } from "lucide-react";
import { Banner, Button, ExcerptContent, ListScrollRegion, OffsetPagination, Skeleton, TabPanel, Tabs, useMediaQuery } from "@production-ready/ui";
import { GraphInspectorHeader } from "@production-ready/ui/graph-explorer";
import { t } from "@/lib/i18n";
import { type WikiGraphRelation, type WikiGraphRelationItem } from "@/lib/api";
import { WikiRelationLabel, wikiRelationText } from "@/components/knowledge-bases/wiki-graph-labels";
import { ApiErrorState } from "@/components/StateViews";
import { paginationLabels } from "@/lib/pagination-labels";
import { WIKI_GRAPH_SETTINGS, WIKI_PAGE_SIZE_OPTIONS } from "./wiki-graph-settings";
import { relationTarget, relationsKey, treeNode } from "./wiki-graph-loaders";
import type { WikiGraphEdge, WikiGraphNode } from "./wiki-graph-model";
import { wikiNodeTitle } from "./WikiGraphView";
import {
  sourceLocation,
  sourcePick,
  wikiApi,
  type WikiDirection,
  type WikiPick,
  type WikiScope,
} from "./wiki-api";

function edgeName(edge: WikiGraphEdge) {
  return edge.kind === "contains" ? t("wiki.search.children") : edge.kind === "more" ? t("wiki.graph.kind.more") : wikiRelationText(edge.kind);
}

/** 選んだ関係の詳細（種類・範囲・始点と終点）。 */
export function RelationInspector({ scope, edge, edges, nodes, onPick }: { scope: WikiScope; edges: ReadonlyMap<string, WikiGraphEdge>; edge: WikiGraphEdge; nodes: ReadonlyMap<string, WikiGraphNode>; onPick: (node: WikiGraphNode) => void }) {
  const ends = [[t("wiki.graph.from"), edge.source], [t("wiki.graph.to"), edge.target]] as const;
  const relation = edge.kind !== "contains" && edge.kind !== "more";
  const group = relation ? [...edges.values()].filter((item) => item.source === edge.source && item.target === edge.target && item.kind !== "contains" && item.kind !== "more") : [edge];
  const source = nodes.get(edge.source);
  const original = useQuery({
    queryKey: ["wiki-explorer", scope, "original", edge.source],
    queryFn: ({ signal }) => wikiApi.original(scope, edge.source, signal),
    enabled: relation && source?.kind === "unit",
    retry: false,
  });
  return (
    <>
    <GraphInspectorHeader kind={t("wiki.graph.relation")} title={group.map(edgeName).join("・")} />
    <div className="pr-graph-inspector-body grid content-start gap-3" data-testid="wiki-edge-detail">
      <dl className="grid min-w-0 gap-2 text-sm">
        {edge.scope && <div className="grid gap-1"><dt className="text-fg-muted">{t("wiki.graph.scope")}</dt><dd>{t(`wiki.graph.scope.${edge.scope}`)}</dd></div>}
        {group.map((item) => item.count !== undefined && <div key={item.id} className="grid gap-1"><dt className="text-fg-muted">{edgeName(item)}</dt><dd>{t("wiki.graph.linkCount", { count: item.count })}</dd></div>)}
        {ends.map(([label, id]) => {
          const node = nodes.get(id);
          return node ? (
            <div key={label} className="grid min-w-0 gap-1">
              <dt className="text-fg-muted">{label}</dt>
              {/* 長い名前（見出しとファイル名）は切らずに、詳細の幅で折り返す（#6054）。 */}
              <dd className="min-w-0"><Button variant="secondary" size="sm" wrap onClick={() => onPick(node)}>{wikiNodeTitle(node)}</Button></dd>
            </div>
          ) : null;
        })}
      </dl>
      {relation && source?.kind === "unit" && (
        <div className="grid min-w-0 gap-2">
          <h4 className="text-sm font-semibold">{t("wiki.graph.relationSource")}</h4>
          {original.isPending ? <Skeleton className="h-8" /> : original.isError ? (
            <ApiErrorState error={original.error} fallback={t("wiki.graph.sourceError")} onRetry={() => void original.refetch()} />
          ) : original.data.chunks.length ? (
            <ListScrollRegion label={t("wiki.graph.relationSource")}>
              <ul className="grid gap-2 text-sm">
                {original.data.chunks.map((chunk) => <li key={chunk.chunk_id} className="min-w-0">
                  <p className="text-xs text-fg-muted">{sourceLocation(chunk, original.data.label)}</p>
                  <ExcerptContent text={chunk.text} />
                </li>)}
              </ul>
            </ListScrollRegion>
          ) : <p className="text-sm text-fg-muted">{t("wiki.graph.noRelationSource")}</p>}
        </div>
      )}
    </div>
    </>
  );
}

/** 複数の選択（範囲選択・Shift のクリック）。 */
export function SelectionSummary({ nodes, onPick }: { nodes: WikiGraphNode[]; onPick: (node: WikiGraphNode) => void }) {
  return (
    <>
    <GraphInspectorHeader title={t("wiki.graph.multiSelected", { count: nodes.length })} />
    <div className="pr-graph-inspector-body">
      <ListScrollRegion label={t("wiki.graph.multiSelected", { count: nodes.length })}>
        <ul className="divide-y divide-border">
          {nodes.map((node) => (
            <li key={node.id}>
              <Button variant="ghost" size="sm" wrap className="w-full" onClick={() => onPick(node)}>
                {t(`wiki.graph.kind.${node.kind}`)} · {node.label}
              </Button>
            </li>
          ))}
        </ul>
      </ListScrollRegion>
    </div>
    </>
  );
}

interface Props {
  scope: WikiScope;
  node: WikiGraphNode;
  remaining: number;
  expanded: boolean;
  focus?: () => void;
  select: (node: WikiGraphNode) => void;
  /** 隣接を図に展開する。無ければ操作を出さない（Wiki 検索で、図に無い原文。#5981）。 */
  expand?: () => void;
  collapse: () => void;
  picks?: WikiPick[];
  toggle?: (pick: WikiPick) => void;
  /** 一度に選べる原文の上限（backend の `selection_limit`）。 */
  selectionLimit: number;
  /** 図（関係図・一覧）を開いている間に、図に含まれない検索結果の原文を表示しているか。 */
  outsideGraph?: boolean;
}

function useOriginal(scope: WikiScope, node: WikiGraphNode) {
  return useQuery({
    queryKey: ["wiki-explorer", scope, "original", node.id],
    queryFn: ({ signal }) => wikiApi.original(scope, node.id, signal),
    enabled: node.kind === "unit",
    retry: false,
  });
}

/**
 * 選んだノードの詳細。単位は原文・関係・案内、文書と章節は構成、「さらに展開」は残りの件数。
 * 見出し（前へ / 次へを含む）は項目を移っても作り直さず、フォーカスを保つ。タブとページは項目ごとに初めに戻す（#7143）。
 */
export function WikiInspector(props: Props) {
  const { scope, node, remaining, expand } = props;
  const original = useOriginal(scope, node);
  if (node.kind === "more") {
    return (
      <>
        <GraphInspectorHeader title={t("wiki.graph.kind.more")} />
        <p className="pr-graph-inspector-body text-sm">{remaining ? t("wiki.graph.moreDetail", { count: remaining }) : t("wiki.graph.moreNodeUnknown")}</p>
        {expand && <div className="pr-graph-inspector-foot"><Button variant="secondary" size="sm" icon={GitFork} onClick={expand}>{t("wiki.graph.expandMore")}</Button></div>}
      </>
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col [overflow-wrap:anywhere]" data-testid="wiki-node-detail">
      <GraphInspectorHeader title={node.label}
        kind={[t(`wiki.graph.kind.${node.kind}`), node.references && t("wiki.graph.references", { count: node.references })].filter(Boolean).join(" · ")}
        // 題名と同じ文書名は重ねない（文書のノード・題名がファイル名の単位。#6244）。
        meta={[node.document_name === node.label ? "" : node.document_name, ...(original.data?.path ?? node.path ?? [])].filter((v, i, all) => v && (i === 0 || v !== all[i - 1])).join(" › ")} />
      <WikiInspectorBody key={node.id} {...props} />
    </div>
  );
}

function WikiInspectorBody({ scope, node, remaining, expanded, focus, select, expand, collapse, picks, toggle, selectionLimit, outsideGraph = false }: Props) {
  const mobile = useMediaQuery("(max-width: 767px)", false);
  const idPrefix = mobile ? "wiki-sheet-tabs" : "wiki-detail-tabs";
  const unit = node.kind === "unit";
  const [tab, setTab] = useState(unit ? "source" : "children");
  const [more, setMore] = useState(false);
  const [filter, setFilter] = useState<{ relation: WikiGraphRelation; direction: WikiDirection } | null>(null);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(WIKI_GRAPH_SETTINGS.resultPage);
  const original = useOriginal(scope, node);
  // 関係は「関係」のタブを開いたときに読む（選ぶたびに読むと、原文・線の照会と重なって DB の読み取りの
  // 上限に当たる。#5966）。展開は別に読み、同じ鍵の結果を使い回す。
  const relations = useQuery({
    queryKey: relationsKey(scope, node.id),
    queryFn: ({ signal }) => wikiApi.allRelations(scope, node.id, signal),
    staleTime: 60_000,
    enabled: unit && tab === "relations",
    retry: false,
  });
  const children = useQuery({
    queryKey: ["wiki-explorer", scope, "children", node.id, offset, pageSize],
    queryFn: ({ signal }) => wikiApi.tree(scope, node.document_id, node.kind === "section" ? node.id : null, offset, pageSize, signal),
    enabled: node.kind === "document" || node.kind === "section",
    retry: false,
  });
  const chosen = picks?.some((item) => item.id === node.id) ?? false;
  const validAdd = chosen || (picks?.length ?? 0) < selectionLimit;
  const limitId = useId();
  const items = (relations.data?.items ?? []).filter((row) => !filter || (row.relation === filter.relation && row.direction === filter.direction));
  const groups = new Map<string, { relation: WikiGraphRelation; direction: WikiDirection; count: number }>();
  for (const row of relations.data?.items ?? []) {
    const key = row.direction + row.relation;
    const group = groups.get(key) ?? { relation: row.relation, direction: row.direction, count: 0 };
    group.count += 1;
    groups.set(key, group);
  }
  const outside = scope.kind === "kb" ? t("wiki.graph.outsideKnowledgeBase") : t("wiki.graph.outsideScope");
  const changeFilter = (next: typeof filter) => { setFilter(next); setOffset(0); };

  function relationRow(row: WikiGraphRelationItem, index: number) {
    const target = relationTarget(row);
    const name = target ? (row.unit ? target.label : [target.label, row.target_section].filter(Boolean).join(" · "))
      : [row.target_name, row.target_section].filter(Boolean).join(" · ");
    return (
      <li key={[row.direction, row.relation, row.unit?.id ?? row.document?.document_id ?? row.target_name, index].join(":")} className="relative flex min-w-0 items-start gap-2 py-1">
        <span className="inline-flex min-h-[var(--control-height-sm)] shrink-0 items-center gap-1 text-xs text-fg-muted">
          {row.direction === "outgoing" ? <ArrowRight size={14} aria-hidden /> : <ArrowLeft size={14} aria-hidden />}
          <span className="sr-only">{t(row.direction === "outgoing" ? "wiki.search.outgoing" : "wiki.search.incoming")}</span>
          <WikiRelationLabel relation={row.relation} />
        </span>
        <div className="min-w-0 flex-1">
          {target ? (
            <Button variant="ghost" size="sm" wrap className="w-full justify-start" onClick={() => select(target)}>{name}</Button>
          ) : (
            <p className="px-2 py-1 text-sm">{name} · {outside}</p>
          )}
          {/* 文書名は、見ている原文と別の文書のときだけ出す（#7144）。 */}
          {row.unit && row.unit.document_id !== node.document_id && row.unit.document_name !== target?.label && (
            <p title={row.unit.document_name} className="truncate px-2 text-xs text-fg-muted">{row.unit.document_name}</p>
          )}
        </div>
      </li>
    );
  }

  const detailTabs = unit
    ? [
        { id: "source", label: t("wiki.graph.source") },
        { id: "relations", label: t("wiki.graph.relation"), count: relations.data?.total },
        { id: "guide", label: t("wiki.search.guide") },
      ]
    : [{ id: "children", label: t("wiki.search.children") }];
  const loading = (rows: number) => <div className="grid gap-2" aria-hidden>{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>;
  return (
    <>
      <Tabs items={detailTabs} idPrefix={idPrefix} value={tab} onChange={setTab} ariaLabel={t("wiki.search.detail")} className="pr-graph-inspector-tabs" />
      <div className="pr-graph-inspector-body relative space-y-3">
        {outsideGraph && (
          <p role="status" data-testid="wiki-outside-graph-notice" className="flex items-start gap-1.5 text-xs leading-relaxed text-fg-muted">
            <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>{t("wiki.search.outsideGraphNotice")}</span>
          </p>
        )}
        {unit && (
          <TabPanel id="source" value={tab} idPrefix={idPrefix}>
            {original.isPending ? loading(3) : original.isError ? (
              <ApiErrorState error={original.error} fallback={t("wiki.graph.sourceError")} onRetry={() => void original.refetch()} />
            ) : (
              <div className="space-y-3">
                {original.data.chunks.slice(0, more ? undefined : 1).map((chunk) => (
                  <div key={chunk.chunk_id}>
                    <p className="mb-1.5 flex items-start gap-1 text-xs text-fg-muted">
                      <BookOpen size={14} className="mt-0.5 shrink-0" aria-hidden />
                      <span className="min-w-0">{[...new Set([original.data.document_name, sourceLocation(chunk, original.data.label)])].join(" · ")}</span>
                    </p>
                    <div className="wiki-source-prose rounded-md border-l-2 border-accent-fg bg-surface-sunken p-3 text-sm">
                      <ExcerptContent text={chunk.text} className="leading-relaxed" />
                    </div>
                  </div>
                ))}
                {original.data.chunks.length > 1 && (
                  <Button variant="ghost" size="sm" icon={BookOpen} onClick={() => setMore(!more)}>{t(more ? "wiki.graph.close" : "wiki.search.context")}</Button>
                )}
              </div>
            )}
          </TabPanel>
        )}
        {unit && (
          <TabPanel id="relations" value={tab} idPrefix={idPrefix}>
            {relations.isPending ? loading(4) : relations.isError ? (
              <ApiErrorState error={relations.error} fallback={t("wiki.graph.error")} onRetry={() => void relations.refetch()} />
            ) : (
              <div className="space-y-2">
                {groups.size > 0 && (
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("wiki.search.directRelations")}>
                    {[...groups.values()].map((group) => {
                      const active = filter?.relation === group.relation && filter.direction === group.direction;
                      return (
                        <Button key={group.direction + group.relation} size="sm" variant="secondary" icon={group.direction === "outgoing" ? ArrowRight : ArrowLeft}
                          aria-label={`${t(group.direction === "outgoing" ? "wiki.search.outgoing" : "wiki.search.incoming")} · ${wikiRelationText(group.relation)} ${group.count}`}
                          pressed={active} onClick={() => changeFilter(active ? null : group)}>
                          {wikiRelationText(group.relation)} {group.count}
                        </Button>
                      );
                    })}
                  </div>
                )}
                {!items.length && <p className="text-sm text-fg-muted">{t("wiki.graph.noRelations")}</p>}
                {items.length > 0 && (
                  <ListScrollRegion label={t("wiki.search.relationsList")} testId="wiki-relations-list">
                    <ul className="divide-y divide-border">{items.slice(offset, offset + pageSize).map(relationRow)}</ul>
                  </ListScrollRegion>
                )}
                <OffsetPagination offset={offset} limit={pageSize} total={items.length} count={items.slice(offset, offset + pageSize).length}
                  onPageChange={(_, next) => setOffset(next)} onPageSizeChange={(size) => { setPageSize(size); setOffset(0); }}
                  pageSizeOptions={[...WIKI_PAGE_SIZE_OPTIONS]} labels={paginationLabels()} ariaLabel={t("wiki.search.relationsList")} />
              </div>
            )}
          </TabPanel>
        )}
        {!unit && (
          <TabPanel id="children" value={tab} idPrefix={idPrefix}>
            {children.isPending ? loading(4) : children.isError ? (
              <ApiErrorState error={children.error} fallback={t("wiki.graph.error")} onRetry={() => void children.refetch()} />
            ) : (
              <div className="space-y-2">
                {children.data.items.length === 0 && <p className="text-sm text-fg-muted">{t("wiki.graph.noRelations")}</p>}
                {children.data.items.length > 0 && (
                  <ListScrollRegion label={t("wiki.search.childrenList")} testId="wiki-children-list">
                    <ul className="divide-y divide-border">
                      {children.data.items.map((item, index) => {
                        const position = [item.page && `p. ${item.page}`, item.line && t("wiki.search.lines", { range: String(item.line) })].filter(Boolean).join(" · ");
                        const title = item.kind === "section" ? item.label : item.label || position || t("wiki.search.unitNumber", { number: offset + index + 1 });
                        return (
                          <li key={item.id}>
                            <button type="button" className="grid w-full gap-0.5 px-3 py-2 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring" onClick={() => select(treeNode(item))}>
                              <span className="truncate text-sm">{title}</span>
                              {item.excerpt && <span className="line-clamp-2 whitespace-normal text-xs text-fg-muted">{item.excerpt}</span>}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </ListScrollRegion>
                )}
                <OffsetPagination offset={offset} limit={pageSize} total={children.data.total} count={children.data.items.length}
                  onPageChange={(_, next) => setOffset(next)} onPageSizeChange={(size) => { setPageSize(size); setOffset(0); }}
                  pageSizeOptions={[...WIKI_PAGE_SIZE_OPTIONS]} labels={paginationLabels()} ariaLabel={t("wiki.search.childrenList")} />
              </div>
            )}
          </TabPanel>
        )}
        {unit && (
          <TabPanel id="guide" value={tab} idPrefix={idPrefix}>
            {original.data && (
              <div className="wiki-source-prose space-y-3">
                <Banner severity="info">{t("wiki.graph.generatedNotice")}</Banner>
                <p className="text-sm leading-relaxed">{original.data.context}</p>
                {([["wiki.graph.possibleQuestions", original.data.possible_questions], ["wiki.graph.unresolved", original.data.unresolved]] as const).map(([key, list]) =>
                  list.length > 0 && (
                    <section key={key} className="space-y-1">
                      <h4 className="text-sm font-semibold">{t(key)}</h4>
                      <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed">{list.map((s) => <li key={s}>{s}</li>)}</ul>
                    </section>
                  ))}
              </div>
            )}
          </TabPanel>
        )}
      </div>
      <div className="pr-graph-inspector-foot">
        {focus && <Button variant="secondary" size="sm" icon={Focus} onClick={focus}>{t("wiki.search.focus")}</Button>}
        {unit && toggle && original.data && (
          <Button variant="secondary" size="sm" icon={chosen ? Minus : Plus} disabled={!validAdd}
            aria-describedby={validAdd ? undefined : limitId}
            onClick={() => toggle(sourcePick(original.data))}>
            {t(chosen ? "wiki.search.remove" : "wiki.search.add")}
          </Button>
        )}
        {expanded && <Button variant="secondary" size="sm" icon={Minus} onClick={collapse}>{t("wiki.search.collapse")}</Button>}
        {expand && (
          <Button variant="secondary" size="sm" icon={GitFork} onClick={expand}>
            {remaining > 0 && expanded ? t("wiki.graph.expandMore") : t(unit ? "wiki.search.expand" : "wiki.search.expandStructure")}
          </Button>
        )}
        {/* 押せない理由は常に出す（吹き出しに隠さない。messaging.md §3.8）。上限に達しても自動で入れ替えない。 */}
        {unit && toggle && original.data && !validAdd && (
          <p id={limitId} className="w-full text-xs text-fg-muted">{t("wiki.search.selectionLimit", { count: selectionLimit })}</p>
        )}
      </div>
    </>
  );
}
