import { lazy, Suspense, useId, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { useValuesChanged } from "@production-ready/system-settings/sql-screens/lib/render-sync";
import {
  MessageSquareText,
  Route,
  Search,
  ServerCog,
} from "lucide-react";

import {
  MessageText,
  GraphInspector, Tabs, TabPanel, useMediaQuery, useGraphFullscreen,
  apiErrorMessage,
  Button,
  Banner,
  EmptyState,
  StatusBadge,
  ClearActionButton,
  Disclosure, DisclosureChevron,
  ProcessingIndicator,
  INFORMATION_LIST_ROW_CLASS,
  INFORMATION_TABLE_FOCUS_CLASS,
  FieldActionRow,
  TextareaField,
  ListScrollRegion,
  ListToolbar,
  Skeleton,
  TimedLoadingState,
  CONTROL_HEIGHT_CLASS,
} from "@production-ready/ui";
import { ErrorState } from "@/components/StateViews";

import { t } from "@/lib/i18n";
import { DbManagementLoadingSkeleton, DbObjectManagementPanelShell, DbObjectPanelHeader } from "../components/DbObjectManagementShared";
import { SchemaSyncNotice } from "../components/SchemaRefreshFeedback";
import { useMutationSchemaSync } from "../useMutationSchemaSync";
import { deriveOntologyErDetails } from "@production-ready/system-settings/sql-screens/ontology/erDetails";
import { OntologyErDetailsPanel } from "@production-ready/system-settings/sql-screens/ontology/OntologyErDetailsPanel";
import { ontologyNodeDisplay } from "@production-ready/system-settings/sql-screens/ontology/nodeDisplay";
import { searchOntologyContext } from "./api";
import {
  answerOntologyQuestion,
  browseRelationshipRows,
  groundedRelationshipRows,
  type PlaygroundResult,
} from "./queryPlayground";
import { DbObjectName } from "@production-ready/system-settings/sql-screens/components/DbObjectName";
import { normalizeGroundingText } from "./groundingMatcher";
import {
  type OntologyContextSearchResult,
  type OntologyEdge,
  type OntologyGraph,
  type OntologyNode,
  type OntologyRelationshipRow,
} from "@production-ready/system-settings/sql-screens/ontology/types";
import { isOntologyDetailNodeKind, type OntologyGraphViewMode } from "@production-ready/system-settings/sql-screens/ontology/graphView";
import {
  OntologySelectionDetailsPanel,
  OntologySelectionHeader,
  ontologyValidationLabel,
  ontologyValidationVariant,
} from "@production-ready/system-settings/sql-screens/ontology/OntologySelectionDetails";
import { listCountLabels, listScrollLabel } from "@production-ready/system-settings/sql-screens/lib/pagination-labels";

const LazyOntologyGraphCanvas = lazy(() => import("@production-ready/system-settings/sql-screens/ontology/OntologyGraphCanvas"));

/**
 * 未解決の対象の案内の「DB 構造を再取得」の起点（SchemaRefreshCoordinator の start(origin)）。進行と失敗は
 * この案内の中だけに出す（#2034）。
 */
export const ONTOLOGY_SCHEMA_REFRESH_PLAYGROUND = "ontology-playground";

export interface OntologyQueryPlaygroundProps {
  graph: OntologyGraph | null;
  /** サーバ検索(実際の SQL 生成と同じ ontology-context 検索)に使う profile。 */
  profileName?: string;
  profileId?: string;
  warningsJa?: string[];
  loadState?: "not_loaded" | "loading" | "error" | "ready";
  loadErrorMessage?: string;
  onRetryLoad?: () => void;
  /**
   * 起点の「オントロジーを取得」ボタンが loading（スピナー）を出しているか。出している間は、同じ取得の
   * 読込表示はスピナーを出さない（同じ処理のスピナーは 1 つ。messaging §3.7、#416）。
   */
  workspaceFetching?: boolean;
}

const STAGE_LABEL_KEYS = {
  entity_definition: "ontologyPlayground.stage.entityDefinition",
  list_all: "ontologyPlayground.stage.listAll",
  relationship: "ontologyPlayground.stage.relationship",
  property: "ontologyPlayground.stage.property",
  aggregate: "ontologyPlayground.stage.aggregate",
  no_match: "ontologyPlayground.stage.noMatch",
} as const;
const ONTOLOGY_NODE_PICKER_MAX_ITEMS = 12;

function stageLabel(result: PlaygroundResult): string {
  return t(STAGE_LABEL_KEYS[result.stage]);
}

type ServerSearchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "success"; result: OntologyContextSearchResult };

/** 質問文(正規化後)の一致スパンを下線表示する。 */
function QuestionMatchedSpans({
  question,
  result,
}: {
  question: string;
  result: PlaygroundResult;
}) {
  const normalized = useMemo(() => normalizeGroundingText(question), [question]);
  const spans = useMemo(() => {
    const raw = result.candidates
      .filter((candidate) => candidate.span && candidate.score >= 0.65)
      .map((candidate) => candidate.span!)
      .sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: Array<{ start: number; end: number }> = [];
    for (const span of raw) {
      const last = merged[merged.length - 1];
      if (last && span.start < last.end) {
        last.end = Math.max(last.end, span.end);
      } else {
        merged.push({ ...span });
      }
    }
    return merged;
  }, [result]);
  if (!normalized || spans.length === 0) return null;
  const parts: Array<{ text: string; matched: boolean }> = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) parts.push({ text: normalized.slice(cursor, span.start), matched: false });
    parts.push({ text: normalized.slice(span.start, span.end), matched: true });
    cursor = span.end;
  }
  if (cursor < normalized.length) parts.push({ text: normalized.slice(cursor), matched: false });
  return (
    <p className="text-sm leading-6 text-fg-muted" data-testid="ontology-playground-matched-spans">
      {parts.map((part, index) =>
        part.matched ? (
          <mark
            key={index}
            data-surface-tint="accent"
            className="rounded-sm bg-accent-muted px-text font-medium text-fg underline decoration-accent-fg decoration-2 underline-offset-2"
          >
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </p>
  );
}

interface GroundingComparison {
  both: string[];
  clientOnly: string[];
  serverOnly: string[];
}

/**
 * サーバ検索(SQL 生成と同じ ontology-context 検索)の結果パネル。
 * 即時判定との一致/不一致を 3 バケットのチップで示し、不一致時は
 * エイリアス追加などの改善アクションへ誘導する。
 */
function ServerSearchResultPanel({
  result,
  comparison,
  graph,
  onSelectNode,
}: {
  result: OntologyContextSearchResult;
  comparison: GroundingComparison | null;
  graph: OntologyGraph | null;
  onSelectNode: (nodeId: string) => void;
}) {
  const graphNodeIds = useMemo(
    () => new Set((graph?.nodes ?? []).map((node) => node.id)),
    [graph]
  );
  return (
    <section
      className="grid gap-block rounded-md border border-border bg-surface p-frame"
      aria-label={t("ontologyPlayground.serverSearch.title")}
      data-testid="ontology-playground-server-result"
    >
      <div className="flex flex-wrap items-center justify-between gap-action">
        <h3 className="flex items-center gap-action text-sm font-semibold text-fg">
          <ServerCog size={16} className="text-accent-fg" aria-hidden="true" />
          {t("ontologyPlayground.serverSearch.title")}
        </h3>
      </div>
      {comparison ? (
        <div className="grid gap-action" data-testid="ontology-playground-grounding-comparison">
          <div className="flex flex-wrap gap-action">
            <StatusBadge
              variant="success"
              label={t("ontologyPlayground.serverSearch.compareBoth", {
                count: comparison.both.length,
              })}
            />
            <StatusBadge
              variant="warning"
              label={t("ontologyPlayground.serverSearch.compareClientOnly", {
                count: comparison.clientOnly.length,
              })}
            />
            <StatusBadge
              variant="info"
              label={t("ontologyPlayground.serverSearch.compareServerOnly", {
                count: comparison.serverOnly.length,
              })}
            />
          </div>
          {comparison.serverOnly.length > 0 ? (
            <p className="text-xs leading-5 text-fg-muted">
              <MessageText text={t("ontologyPlayground.serverSearch.compareHint")} />
            </p>
          ) : null}
        </div>
      ) : null}
      {result.hits.length === 0 ? (
        <Banner severity="info">{t("ontologyPlayground.serverSearch.empty")}</Banner>
      ) : (
        // 件数はツールバーの ListCount（見出しのバッジにしない）、一覧は行リストの高さで止める（#4636）。
        // 見出しと比較バッジは常時見えるよう、スクロールはヒット一覧だけに限定する。
        <>
        <ListToolbar count={{ total: result.hits.length, labels: listCountLabels() }} testId="ontology-playground-server-hits-toolbar" />
        <ListScrollRegion label={listScrollLabel(t("ontologyPlayground.serverSearch.title"))}>
        <ol
          className="grid gap-action"
          data-testid="ontology-playground-server-hits"
        >
          {result.hits.map((hit, index) => {
            const display = ontologyNodeDisplay(hit.node);
            const scorePercent = Math.round(hit.score * 100);
            const inGraph = graphNodeIds.has(hit.node.id);
            return (
              <li key={hit.node.id}>
                <button
                  type="button"
                  className="grid w-full cursor-pointer gap-text rounded-md border border-border bg-surface px-frame py-action text-left transition-colors hover:border-accent-emphasis motion-reduce:transition-none disabled:cursor-default"
                  onClick={() => inGraph && onSelectNode(hit.node.id)}
                  disabled={!inGraph}
                  data-testid={`ontology-server-hit-${hit.node.id}`}
                >
                  <span className="flex flex-wrap items-center gap-action">
                    <span className="text-xs font-semibold tabular-nums text-fg-muted">
                      {index + 1}.
                    </span>
                    <span className="min-w-0 flex-1 break-words text-sm font-medium text-fg">
                      {hit.node.business_name_ja}
                    </span>
                    <span className="text-xs text-fg-muted">{display.kindLabel}</span>
                  </span>
                  <span className="flex items-center gap-action">
                    <span
                      data-surface-tint="neutral"
                      className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-hover"
                      aria-hidden="true"
                    >
                      <span
                        className="block h-full rounded-full bg-accent-emphasis"
                        style={{ width: `${scorePercent}%` }}
                      />
                    </span>
                    <span className="text-xs tabular-nums text-fg-muted">
                      {t("ontologyPlayground.serverSearch.score")} {scorePercent}%
                    </span>
                  </span>
                  {hit.matched_terms.length > 0 ? (
                    <span className="text-xs leading-5 text-fg-muted">
                      {t("ontologyPlayground.serverSearch.matchedTerms")}:{" "}
                      {hit.matched_terms.join("、")}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ol>
        </ListScrollRegion>
        </>
      )}
    </section>
  );
}

function relationshipDetailLabel(kind: OntologyRelationshipRow["detail_kind"]): string {
  if (kind === "join") return t("ontologyPlayground.inspector.detailJoin");
  if (kind === "physical") return t("ontologyPlayground.inspector.detailPhysical");
  return t("ontologyPlayground.inspector.detailNote");
}

function RelationshipCard({
  row,
  selected,
  onSelect,
}: {
  row: OntologyRelationshipRow;
  selected: boolean;
  onSelect?: (edgeId: string) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-surface-tint={selected ? "accent" : undefined}
      className={`grid w-full cursor-pointer gap-action rounded-md border px-frame py-action text-left transition-colors motion-reduce:transition-none ${
        selected ? "border-accent-emphasis bg-accent-subtle" : "border-border bg-surface hover:border-accent-emphasis"
      }`}
      onClick={() => onSelect?.(row.edge_id)}
      data-testid={`ontology-inspector-relationship-${row.edge_id}`}
    >
      <span className="flex flex-wrap items-center gap-action">
        <span className="min-w-0 flex-1 break-words text-sm font-semibold text-fg">
          {row.relationship_label}
        </span>
        {row.data_verified !== undefined && row.validation_status !== "blocked" && row.validation_status !== "warning" ? (
          <StatusBadge variant={row.data_verified ? "success" : "neutral"} label={t(row.data_verified ? "ontologyPlayground.inspector.dataVerified" : "ontologyPlayground.inspector.dataUnverified")} />
        ) : (
          <StatusBadge variant={ontologyValidationVariant(row.validation_status)} label={ontologyValidationLabel(row.validation_status)} />
        )}
      </span>
      <span className="text-xs leading-5 text-fg-muted">
        {row.source_label} → {row.target_label}
      </span>
      {row.detail_kind === "none" ? null : (
        <span className="grid gap-text">
          <span className="text-xs leading-4 text-fg-muted">{relationshipDetailLabel(row.detail_kind)}</span>
          {row.detail_kind === "join" ? (
            <code
              className="break-all rounded-sm bg-surface px-action py-text font-mono text-xs leading-5 text-fg"
              data-testid="ontology-inspector-relationship-detail"
            >
              {row.detail_text}
            </code>
          ) : row.detail_kind === "physical" ? (
            <DbObjectName
              value={row.detail_text}
              size="xs"
              className="leading-5"
              data-testid="ontology-inspector-relationship-detail"
            />
          ) : (
            <span
              className="break-all text-xs leading-5 text-fg"
              data-testid="ontology-inspector-relationship-detail"
            >
              {row.detail_text}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

function OntologyGroundingPathPanel({
  graph,
  result,
  rows, onSelectNode, onSelectEdge,
}: {
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  graph: OntologyGraph;
  result: PlaygroundResult | null;
  rows: OntologyRelationshipRow[];
}) {
  const nodeById = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes]);
  const highlightedNodes = useMemo(
    () => (result?.highlightNodeIds ?? []).map((nodeId) => nodeById.get(nodeId)).filter(Boolean) as OntologyNode[],
    [nodeById, result]
  );
  return (
    <section className="grid min-w-0 gap-block" data-testid="ontology-grounding-path-panel">
      <div className="flex items-center gap-action">
        <Route size={16} className="text-accent-fg" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-fg">
          {t("ontologyPlayground.inspector.groundingPath")}
        </h3>
      </div>
      {!result ? (
        <p className="text-sm leading-6 text-fg-muted">{t("ontologyPlayground.inspector.groundingEmpty")}</p>
      ) : highlightedNodes.length === 0 && rows.length === 0 ? (
        <Banner severity="info">{t("ontologyPlayground.inspector.groundingNoMatch")}</Banner>
      ) : (
        <div className="grid gap-block">
          <div className="flex flex-wrap gap-action">
            <StatusBadge icon={false} variant="info" label={stageLabel(result)} />
            <StatusBadge
              icon={false}
              variant="neutral"
              label={t("ontologyPlayground.inspector.groundingCount", {
                nodes: highlightedNodes.length,
                edges: rows.length,
              })}
            />
          </div>
          {highlightedNodes.length > 0 ? (
            <div className="flex flex-wrap gap-action">
              {highlightedNodes.map((node) => {
                const display = ontologyNodeDisplay(node);
                return (
                  <button type="button" onClick={() => onSelectNode(node.id)}
                    key={node.id}
                    className="rounded-md border border-border bg-surface px-action py-text text-xs leading-5 text-fg"
                    title={display.ariaLabel}
                  >
                    {display.kindLabel}: {display.primaryLabel}
                  </button>
                );
              })}
            </div>
          ) : null}
          {rows.length > 0 ? (
            <div className="grid gap-action">
              {rows.map((row) => (
                <button type="button" onClick={() => onSelectEdge(row.edge_id)} key={row.edge_id} className="space-y-text rounded-md border border-border bg-surface px-frame py-action text-left">
                  <strong className="block text-sm">{row.relationship_label}</strong>
                  <span className="block text-xs leading-5 text-fg-muted">
                    {row.source_label} → {row.target_label}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function OntologyDetailsPanel({
  graph,
  node,
  edge,
  members,
  onSelectNode,
  onSelectEdge,
}: {
  members?: readonly string[];
  onSelectEdge: (id: string, members?: readonly string[]) => void;
  graph: OntologyGraph;
  node: OntologyNode | null;
  edge: OntologyEdge | null;
  onSelectNode: (nodeId: string) => void;
}) {
  const selectableNodes = useMemo(
    () =>
      graph.nodes
        .filter((item) => !isOntologyDetailNodeKind(item.kind))
        .slice(0, ONTOLOGY_NODE_PICKER_MAX_ITEMS),
    [graph.nodes]
  );
  return (
    <OntologySelectionDetailsPanel
      graph={graph}
      node={node}
      edge={edge}
      members={members}
      onSelectEdge={onSelectEdge}
      emptyContent={
        <div className="grid gap-block">
          <p className="text-sm leading-6 text-fg-muted">{t("ontologyPlayground.inspector.nodeEmpty")}</p>
          <div className="grid gap-action" data-testid="ontology-inspector-node-picker">
            <p className="text-xs font-semibold text-fg-muted">
              {t("ontologyPlayground.inspector.nodePicker")}
            </p>
            {/* 行の track は中身の高さにする（auto-rows-max）。高さの上限がある grid の auto の行は、行に指定した
                最小の高さまで縮み、折り返した名前の 2 行目が行の下端で切れる（#5962）。 */}
            <div
              className={`grid min-w-0 auto-rows-max content-start gap-action pr-text ${INFORMATION_TABLE_FOCUS_CLASS}`}
              role="region"
              aria-label={t("ontologyPlayground.inspector.nodePicker")}
              tabIndex={0}
              data-testid="ontology-inspector-node-picker-scroll-region"
            >
              {selectableNodes.map((item) => {
                const display = ontologyNodeDisplay(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`grid min-w-0 cursor-pointer gap-text rounded-md border border-border bg-surface px-frame py-action text-left transition-colors hover:border-accent-emphasis motion-reduce:transition-none ${INFORMATION_LIST_ROW_CLASS}`}
                    onClick={() => onSelectNode(item.id)}
                    data-testid={`ontology-inspector-node-${item.id}`}
                  >
                    <span className="text-xs font-semibold text-fg-muted">{display.kindLabel}</span>
                    <span className="break-words text-sm font-medium text-fg">
                      {display.primaryLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      }
    />
  );
}

function OntologyRelationshipListPanel({
  rows,
  selectedEdgeId,
  onSelectEdge,
}: {
  rows: OntologyRelationshipRow[];
  selectedEdgeId: string | null;
  onSelectEdge: (edgeId: string) => void;
}) {
  return (
    <section className="grid min-w-0 gap-block" data-testid="ontology-inspector-relationships">
      {rows.length === 0 ? (
        <Banner severity="info">{t("ontologyPlayground.inspector.relationshipsEmpty")}</Banner>
      ) : (
        <div className="grid min-w-0 gap-action" data-testid="ontology-inspector-relationship-list">
          {rows.map((row) => (
            <RelationshipCard
              key={row.edge_id}
              row={row}
              selected={row.edge_id === selectedEdgeId}
              onSelect={onSelectEdge}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * 決定論 NL Query Playground(LLM 不要)。質問がオントロジーの
 * どのエンティティ/関係に接地するかをグラフ上でハイライトする。
 */
export function OntologyQueryPlayground({
  graph,
  profileName,
  profileId = "",
  warningsJa = [],
  loadState = "ready",
  loadErrorMessage = "",
  onRetryLoad,
  workspaceFetching = false,
}: OntologyQueryPlaygroundProps) {
  // 公開オントロジーに解決できない対象の案内。「DB 構造を再取得」の進行は同じ案内の中のボタンの直下に出し、
  // 再取得が終わっても同じ警告が残るときは、再取得を求めずに残りの対処だけを出す（messaging §10.2、#2034）。
  const unresolvedKey = warningsJa.join("\n");
  const schemaSync = useMutationSchemaSync({
    noticeOrigin: ONTOLOGY_SCHEMA_REFRESH_PLAYGROUND,
    required: unresolvedKey
      ? {
          key: unresolvedKey,
          notice: {
            severity: "warning",
            title: t("profiles.ontology.unresolvedTitle"),
            message: "",
            errorCode: "",
          },
        }
      : null,
  });
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<PlaygroundResult | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedMembers, setSelectedMembers] = useState<readonly string[]>();
  const [graphViewMode, setGraphViewMode] = useState<OntologyGraphViewMode>("all");
  const [mobileGraphOpen, setMobileGraphOpen] = useState(false);
  const [serverSearch, setServerSearch] = useState<ServerSearchState>({ status: "idle" });
  // 古いサーバ検索応答が新しい状態を上書きしないための世代カウンタ
  const serverSearchSeqRef = useRef(0);

  const narrow = useMediaQuery("(width < 80rem)", false);
  const tabsId = useId();
  const screen = useGraphFullscreen();
  const [showQuestion, setShowQuestion] = useState(false);
  // 何も選んでいない間は詳細を閉じて図を広く使う。選ぶと開き、選択を外しても開いたままにする（#7143）。
  const [collapsed, setCollapsed] = useState(true);
  const [sheet, setSheet] = useState(false);
  const [tab, setTab] = useState("details");
  const [returnTab, setReturnTab] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [filtered, setFiltered] = useState(false);
  const locateControls = useRef<{ reveal: () => void }>(null);
  const [locate, setLocate] = useState<{ id: string } | null>(null);
  const [edgeVisible, setEdgeVisible] = useState(false);
  const scroll = useRef<Record<string, number>>({});
  const inspectorBody = useRef<HTMLDivElement>(null);
  const switchTab = (next: string) => {
    if (inspectorBody.current) scroll.current[tab] = inspectorBody.current.scrollTop;
    setTab(next);
  };
  useLayoutEffect(() => {
    if (inspectorBody.current) inspectorBody.current.scrollTop = scroll.current[tab] ?? 0;
  }, [tab, sheet, narrow]);
  const toggleId = `${tabsId}-toggle`;
  const closeInspector = () => {
    if (narrow) return setSheet(false);
    setCollapsed(true);
    // 閉じるボタンごと消えるので、フォーカスは開くボタンへ戻す。
    document.getElementById(toggleId)?.focus({ preventScroll: true });
  };
  const resetInspector = () => {
    setAnchor(null);
    setFiltered(false);
    setReturnTab(null);
    setSheet(false);
    setTab("details");
    setSelectedMembers(undefined);
    setLocate(null);
  };
  const hasGraph = Boolean(graph && graph.nodes.length > 0);
  const graphRevisionId = graph?.revision?.id ?? graph?.revision_id ?? "";

  // revision が変わったレンダーで結果と選択を消す（effect で setState しない）。古い検索応答は effect で捨てる。
  const revisionChanged = useValuesChanged([profileId, graphRevisionId]);
  if (revisionChanged) {
    resetInspector();
    setCollapsed(true);
    setResult(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setServerSearch({ status: "idle" });
  }
  useEffect(() => {
    serverSearchSeqRef.current += 1;
    scroll.current = {};
  }, [profileId, graphRevisionId]);

  // グラフ・一覧で選んだノードと線（関係）は、同じ詳細のパネルに出すので片方だけを選ぶ（#1788）。
  // 質問の接地の直後だけは、最初に一致したノードと関係を両方選び、パネルはノードを出す。
  const openDetail = (fromList: boolean) => {
    setReturnTab(fromList && tab !== "details" ? tab : null);
    switchTab("details");
    scroll.current.details = 0;
    if (tab === "details") inspectorBody.current?.scrollTo(0, 0);
    setCollapsed(false);
    if (narrow) setSheet(true);
    if (fromList) requestAnimationFrame(() => inspectorBody.current?.focus({ preventScroll: true }));
  };
  const selectNode = (nodeId: string | null, fromList = false) => {
    if (nodeId) {
      setAnchor(nodeId);
      scroll.current.relationships = 0;
      openDetail(fromList);
    }
    setLocate(null);
    setSelectedMembers(undefined);
    setSelectedNodeId(nodeId);
    setSelectedEdgeId(null);
  };
  const selectEdge = (edgeId: string | null, members?: readonly string[], fromList = false) => {
    if (edgeId) openDetail(fromList);
    setLocate(null);
    setSelectedMembers(members);
    setSelectedEdgeId(edgeId);
    setSelectedNodeId(null);
  };

  const resetGroundingState = ({ clearQuestion = false }: { clearQuestion?: boolean } = {}) => {
    resetInspector();
    scroll.current = {};
    if (clearQuestion) setQuestion("");
    setResult(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setGraphViewMode("all");
    serverSearchSeqRef.current += 1;
    setServerSearch({ status: "idle" });
  };

  const handleQuestionChange = (value: string) => {
    setQuestion(value);
    if (!value.trim()) resetGroundingState();
  };

  const runQuestion = (openPath = true) => {
    const normalizedQuestion = question.trim();
    if (!graph || !normalizedQuestion) {
      resetGroundingState();
      return;
    }
    const nextResult = answerOntologyQuestion(graph, normalizedQuestion);
    setResult(nextResult);
    setAnchor(nextResult.highlightNodeIds[0] ?? null);
    setFiltered(false);
    scroll.current.relationships = 0;
    setReturnTab(null);
    setLocate(null);
    setSelectedMembers(undefined);
    switchTab("path");
    scroll.current.path = 0;
    if (tab === "path") inspectorBody.current?.scrollTo(0, 0);
    setCollapsed(false);
    if (narrow && openPath) setSheet(true);
    setGraphViewMode("grounding");
    setSelectedNodeId(nextResult.highlightNodeIds[0] ?? null);
    setSelectedEdgeId(nextResult.highlightEdgeIds[0] ?? null);
    // 質問が変わったら前のサーバ検索結果は無効
    serverSearchSeqRef.current += 1;
    setServerSearch({ status: "idle" });
  };

  const canServerSearch = Boolean(profileId && graphRevisionId && question.trim());
  const runServerSearch = async () => {
    const normalizedQuestion = question.trim();
    if (!graph || !canServerSearch || !normalizedQuestion) return;
    // 即時判定を未実行ならまず実行して比較の土台を揃える
    if (!result) runQuestion(false);
    const seq = ++serverSearchSeqRef.current;
    setServerSearch({ status: "loading" });
    try {
      const searchResult = await searchOntologyContext(profileId, {
        question: normalizedQuestion,
        ontologyRevisionId: graphRevisionId,
      });
      if (serverSearchSeqRef.current !== seq) return;
      setServerSearch({ status: "success", result: searchResult });
      setGraphViewMode("grounding");
    } catch (err) {
      if (serverSearchSeqRef.current !== seq) return;
      setServerSearch({
        status: "error",
        message:
          apiErrorMessage(err, t("ontologyPlayground.serverSearch.error")),
      });
    }
  };

  const hasResettableGroundingState = Boolean(
    question.length > 0 ||
      result ||
      selectedNodeId ||
      selectedEdgeId ||
      graphViewMode !== "all" ||
      serverSearch.status !== "idle"
  );

  const serverHitNodeIds = useMemo(
    () =>
      serverSearch.status === "success"
        ? serverSearch.result.hits.map((hit) => hit.node.id)
        : [],
    [serverSearch]
  );
  const serverEdgeIds = useMemo(
    () =>
      serverSearch.status === "success"
        ? serverSearch.result.edges.map((edge) => edge.id)
        : [],
    [serverSearch]
  );
  // グラフの強調は即時判定とサーバ検索の合成(比較チップでどちら由来かを示す)
  const highlightNodeIds = useMemo(
    () => [...new Set([...(result?.highlightNodeIds ?? []), ...serverHitNodeIds])],
    [result, serverHitNodeIds]
  );
  const highlightEdgeIds = useMemo(
    () => [...new Set([...(result?.highlightEdgeIds ?? []), ...serverEdgeIds])],
    [result, serverEdgeIds]
  );
  const groundingComparison = useMemo(() => {
    if (!result || serverSearch.status !== "success") return null;
    const clientIds = new Set(result.highlightNodeIds);
    const serverIds = new Set(serverHitNodeIds);
    return {
      both: [...clientIds].filter((id) => serverIds.has(id)),
      clientOnly: [...clientIds].filter((id) => !serverIds.has(id)),
      serverOnly: [...serverIds].filter((id) => !clientIds.has(id)),
    };
  }, [result, serverSearch, serverHitNodeIds]);
  const selectedNode = useMemo(
    () => graph?.nodes.find((node) => node.id === selectedNodeId) ?? null,
    [graph, selectedNodeId]
  );
  const selectedEdge = useMemo(
    () => graph?.edges.find((edge) => edge.id === selectedEdgeId) ?? null,
    [graph, selectedEdgeId]
  );
  const groundedRows = useMemo(
    () => (graph ? groundedRelationshipRows(graph, result) : []),
    [graph, result]
  );
  const browseRows = useMemo(
    () => (graph ? browseRelationshipRows(graph) : []),
    [graph]
  );
  const erDetails = useMemo(
    () => (graph ? deriveOntologyErDetails(graph, selectedNodeId) : null),
    [graph, selectedNodeId]
  );

  const anchorNode = graph?.nodes.find((item) => item.id === anchor);
  const shownRows = useMemo(() => filtered && anchorNode
    ? browseRows.filter((row) => row.source_node_id === anchorNode.id || row.target_node_id === anchorNode.id)
    : browseRows, [filtered, anchorNode, browseRows]);
  const fromRelationship = (id: string) => selectEdge(id, undefined, true);
  const inspector = graph && (
    <GraphInspector label={t("ontologyPlayground.inspector.details")} closeLabel={t("ontologyPlayground.inspector.close")}
      narrow={narrow} open={narrow ? sheet : !collapsed} onClose={closeInspector}
      className="pr-graph-inspector border-l border-border">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col [overflow-wrap:anywhere]" data-testid="ontology-playground-inspector">
        <OntologySelectionHeader node={selectedNode} edge={selectedEdge} />
        <Tabs idPrefix={tabsId} value={tab} onChange={switchTab} className="pr-graph-inspector-tabs"
          ariaLabel={t("ontologyPlayground.inspector.details")}
          items={[
            { id: "details", label: t("ontologyPlayground.inspector.overview") },
            { id: "relationships", label: t("ontologyPlayground.inspector.relationships"), count: shownRows.length },
            { id: "path", label: t("ontologyPlayground.inspector.groundingPath") },
          ]} />
        <div ref={inspectorBody} data-testid="ontology-inspector-scroll" tabIndex={-1} className="pr-graph-inspector-body">
          <TabPanel gap="none" idPrefix={tabsId} id="details" value={tab}>
            <div className="space-y-block">
              {selectedEdge && !selectedNode && !edgeVisible && <p className="text-sm text-fg-muted">{t("ontologyPlayground.inspector.outside")}</p>}
              <div className="flex flex-wrap gap-action empty:hidden">
                {returnTab && <Button type="button" size="sm" variant="secondary" onClick={() => {
                  switchTab(returnTab);
                  document.getElementById(tabsId + "-tab-" + returnTab)?.focus({ preventScroll: true });
                }}>{t(returnTab === "path" ? "ontologyPlayground.inspector.backPath" : "ontologyPlayground.inspector.backList")}</Button>}
                {selectedEdge && !selectedNode && <Button type="button" size="sm" variant="secondary" onClick={() => {
                  locateControls.current?.reveal();
                  setLocate({ id: selectedEdge.id });
                  setGraphViewMode("all");
                  setMobileGraphOpen(true);
                  setSheet(false);
                  if (narrow) requestAnimationFrame(() => document.getElementById("ontology-playground-graph-region")?.scrollIntoView({ block: "center" }));
                }}>{t("ontologyPlayground.inspector.locate")}</Button>}
              </div>
              <OntologyDetailsPanel graph={graph} node={selectedNode} edge={selectedEdge} members={selectedMembers}
                onSelectEdge={selectEdge} onSelectNode={(id) => selectNode(id, true)} />
              {erDetails && <Disclosure key={selectedNodeId} defaultOpen summary={t("ontologyPlayground.inspector.physical")}>
                <OntologyErDetailsPanel details={erDetails} />
              </Disclosure>}
            </div>
          </TabPanel>
          <TabPanel gap="none" idPrefix={tabsId} id="relationships" value={tab}>
            <div className="grid gap-action pb-block text-sm">
              <p role="status">{t("ontologyPlayground.inspector.scope", { total: browseRows.length, count: shownRows.length })}</p>
              {anchorNode && <label className="flex items-center gap-action">
                <input type="checkbox" checked={filtered} onChange={(event) => {
                  setFiltered(event.target.checked);
                  inspectorBody.current?.scrollTo(0, 0);
                }} />
                {t("ontologyPlayground.inspector.related", { name: ontologyNodeDisplay(anchorNode).primaryLabel })}
              </label>}
            </div>
            <OntologyRelationshipListPanel rows={shownRows} selectedEdgeId={selectedEdgeId} onSelectEdge={fromRelationship} />
          </TabPanel>
          <TabPanel gap="none" idPrefix={tabsId} id="path" value={tab}>
            <OntologyGroundingPathPanel graph={graph} result={result} rows={groundedRows}
              onSelectNode={(id) => selectNode(id, true)} onSelectEdge={fromRelationship} />
          </TabPanel>
        </div>
      </div>
    </GraphInspector>
  );

  return (
    <DbObjectManagementPanelShell
      id="ontology-query-playground-panel"
      role="region"
      ariaLabel={t("ontologyPlayground.title")}
      idPrefix="ontology-query-playground"
    >
      <DbObjectPanelHeader
        icon={MessageSquareText}
        title={t("ontologyPlayground.title")}
        description={t("ontologyPlayground.description")}
      />
      {warningsJa.length > 0 ? (
        schemaSync.requiredResolved ? (
          <div data-testid="profile-ontology-unresolved">
            <Banner severity="warning" title={t("profiles.ontology.unresolvedTitle")}>
              <div className="min-w-0 space-y-action">
                <p><MessageText text={t("profiles.ontology.unresolvedAfterRefreshHint")} /></p>
                <ul className="grid gap-text pl-5">
              {warningsJa.map((warning) => (
                <li key={warning} className="list-disc break-words">
                  <MessageText text={warning} />
                </li>
              ))}
            </ul>
              </div>
            </Banner>
          </div>
        ) : (
          <SchemaSyncNotice
            sync={schemaSync}
            testId="profile-ontology-unresolved"
            processingTestId="ontology-playground-schema-refresh-processing"
          >
            <ul className="grid gap-text pl-5">
              {warningsJa.map((warning) => (
                <li key={warning} className="list-disc break-words">
                  <MessageText text={warning} />
                </li>
              ))}
            </ul>
          </SchemaSyncNotice>
        )
      ) : null}
      {loadState === "not_loaded" ? (
        <EmptyState
          title={t("ontologyBuild.workspace.notLoadedTitle")}
          hint={t("ontologyBuild.workspace.notLoadedHint")}
        />
      ) : loadState === "loading" ? (
        <DbManagementLoadingSkeleton
          idPrefix="ontology-view"
          ariaLabel={t("ontologyBuild.workspace.ontologyLoading")}
          variant="detail"
          testId="ontology-view-loading"
          activityIcon={workspaceFetching ? "none" : "spinner"}
        />
      ) : loadState === "error" ? (
        <ErrorState
          message={loadErrorMessage || t("ontologyBuild.workspace.error")}
          onRetry={onRetryLoad}
        />
      ) : !hasGraph ? (
        <EmptyState
          title={t("ontologyPlayground.emptyTitle")}
          hint={t("ontologyPlayground.emptyHint")}
        />
      ) : (
        <div {...screen.attributes} aria-label={t("ontologyPlayground.title")} className="grid min-w-0 gap-block">
          <div className="pr-graph-screen-bar">
            {screen.full && <strong className="truncate">{profileName}</strong>}
            {screen.full && <Button type="button" size="sm" variant="secondary" aria-expanded={showQuestion} onClick={() => setShowQuestion(!showQuestion)}>{t("ontologyPlayground.questionLabel")}</Button>}
            {!narrow && <Button type="button" size="sm" variant="ghost" id={toggleId} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{t("ontologyPlayground.inspector.details")}</Button>}
            {screen.action}
          </div>
          <div className="pr-graph-question" hidden={screen.full && !showQuestion}>
          <form
            className="space-y-action"
            onSubmit={(event) => {
              event.preventDefault();
              runQuestion();
            }}
          >
            {/* 質問は改行できる本文欄とし、実行は下端にそろえたボタンから行う。 */}
            <FieldActionRow
              actions={
                <>
                  <Button
                    type="submit"
                    variant="primary"
                    size="lg"
                    className="whitespace-nowrap"
                    disabled={!question.trim()}
                    data-testid="ontology-playground-run" icon={Search}>
                    <span>{t("ontologyPlayground.run")}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="lg"
                    className="whitespace-nowrap"
                    disabled={!canServerSearch || serverSearch.status === "loading"}
                    loading={serverSearch.status === "loading"}
                    onClick={() => void runServerSearch()}
                    title={t("ontologyPlayground.serverSearch.hint")}
                    data-testid="ontology-playground-server-search" icon={ServerCog}>
                    <span>{t("ontologyPlayground.serverSearch.run")}</span>
                  </Button>
                  <ClearActionButton
                    size="lg"
                    disabled={!hasResettableGroundingState}
                    ariaLabel={t("ontologyPlayground.clearAriaLabel")}
                    onClick={() => resetGroundingState({ clearQuestion: true })}
                    dataTestId="ontology-playground-clear"
                    label={t("ontologyPlayground.clear")}
                  />
                </>
              }
            >
              {/* 質問が空では実行できない（disabled={!question.trim()}）ので必須として示す（#531）。 */}
              <TextareaField
                id="ontology-playground-question"
                label={t("ontologyPlayground.questionLabel")}
                required
                rows={3}
                // 質問は文章なので full（下の操作と端をそろえる。#1891）。
                width="full"
                value={question}
                onValueChange={handleQuestionChange}
                placeholder={t("ontologyPlayground.questionPlaceholder")}
                data-testid="ontology-playground-question"
              />
            </FieldActionRow>
          </form>
          {serverSearch.status === "loading" ? (
            // 質問の embedding とベクトル検索を行うため数秒かかる。スピナーはボタンの loading が担う。
            <ProcessingIndicator
              active
              label={t("ontologyPlayground.serverSearch.progress")}
              operationKey="ontology-server-search"
              placement="action"
              activityIcon="none"
              testId="ontology-playground-server-search-processing"
            />
          ) : null}
          {!result ? (
            <div
              data-surface-tint="neutral"
              className="rounded-md border border-border bg-surface-hover px-frame py-action"
              data-testid="ontology-playground-ready-state"
            >
              <p className="text-sm leading-6 text-fg">
                {t("ontologyPlayground.readyHint")}
              </p>
            </div>
          ) : null}
          {result ? (
            <div
              className="grid gap-text rounded-md border border-border bg-surface p-frame"
              aria-live="polite"
              data-testid="ontology-playground-result"
            >
              <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                {t(STAGE_LABEL_KEYS[result.stage])}
              </p>
              <p className="text-sm leading-6 text-fg">{result.explanationJa}</p>
              <QuestionMatchedSpans question={question} result={result} />
              {result.suggestionsJa.length > 0 ? (
                <p className="text-sm text-fg-muted">
                  {t("ontologyPlayground.suggestions")}: {result.suggestionsJa.join("、")}
                </p>
              ) : null}
            </div>
          ) : null}
          {serverSearch.status === "error" ? (
            <Banner severity="danger">{serverSearch.message}</Banner>
          ) : null}
          {serverSearch.status === "success" ? (
            <ServerSearchResultPanel
              result={serverSearch.result}
              comparison={groundingComparison}
              graph={graph}
              onSelectNode={selectNode}
            />
          ) : null}
          </div>
          {graph ? (
            <div data-collapsed={collapsed || undefined} className="pr-graph-workspace grid min-w-0 gap-block xl:grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)]">
              <section className="grid min-w-0 content-start gap-action" aria-label={t("ontologyPlayground.graphSection")}>
                <div className="flex items-center justify-between gap-action xl:hidden">
                  <Button type="button" size="sm" variant="secondary" onClick={() => setSheet(true)} data-testid="ontology-open-inspector">
                    {t("ontologyPlayground.inspector.open")}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    hidden={screen.full}
                    onClick={() => setMobileGraphOpen((current) => !current)}
                    aria-expanded={mobileGraphOpen}
                    aria-controls="ontology-playground-graph-region"
                  >
                    <DisclosureChevron expanded={mobileGraphOpen} size={16} />
                    <span>
                      {mobileGraphOpen
                        ? t("ontologyPlayground.graphCollapse")
                        : t("ontologyPlayground.graphExpand")}
                    </span>
                  </Button>
                </div>
                <div
                  id="ontology-playground-graph-region"
                  className={screen.full || mobileGraphOpen ? "block" : "hidden xl:block"}
                  data-testid="ontology-playground-graph-region"
                >
                  <Suspense
                    fallback={
                      // グラフの部品の読み込み中は、グラフの操作の行とキャンバス（GraphCanvasFrame の高さ）の形の
                      // Skeleton で寸法を予約する（低い塊で読み込み後に下の内容が押し下がらないように。#4649）。
                      <TimedLoadingState
                        label={t("nl2sql.interpretation.graphLoading")}
                        operationKey="ontology-query-playground-graph"
                        testId="ontology-query-playground-graph-loading"
                      >
                        <Skeleton className={`${CONTROL_HEIGHT_CLASS.lg} w-full`} />
                        <Skeleton className="pr-graph-surface h-[56rem] max-sm:h-[65dvh]" />
                      </TimedLoadingState>
                    }
                  >
                    <LazyOntologyGraphCanvas
                      graph={graph}
                      workspaceKey={`playground:${profileId}`}
                      selectedNodeId={selectedNodeId}
                      selectedEdgeId={selectedEdgeId}
                      selectedMembers={selectedMembers}
                      onSelectNode={selectNode}
                      onSelectEdge={selectEdge}
                      highlightNodeIds={highlightNodeIds}
                      highlightEdgeIds={highlightEdgeIds}
                      viewMode={graphViewMode}
                      onViewModeChange={setGraphViewMode}
                      onSearchNode={(id) => {
                        setCollapsed(false);
                        setSelectedNodeId(id);
                        setSelectedEdgeId(null);
                        setAnchor(id);
                        setLocate(null);
                      }}
                      onRestoreSelection={(node, edge, members) => {
                        setSelectedNodeId(node);
                        if (node) setAnchor(node);
                        setSelectedEdgeId(edge);
                        setSelectedMembers(members);
                        setLocate(null);
                      }}
                      locateControls={locateControls}
                      revealEdge={locate}
                      onEdgeVisibility={setEdgeVisible}
                    />
                  </Suspense>
                </div>
              </section>
              {inspector}
            </div>
          ) : null}
        </div>
      )}
    </DbObjectManagementPanelShell>
  );
}
