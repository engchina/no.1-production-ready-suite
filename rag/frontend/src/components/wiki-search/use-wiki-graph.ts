import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  addToWikiGraph,
  capWikiGraph,
  collapseWikiNode,
  connectWikiGraph,
  edgeKey,
  emptyWikiGraph,
  keepWikiNodes,
  nodesToConnect,
  recordNeighbors,
  removeWikiNodes,
  replaceWikiGraph,
  showNeighbors,
  takeRoots,
  type WikiGraphEdge,
  type WikiGraphNode,
  type WikiGraphState,
  type WikiRoots,
} from "./wiki-graph-model";
import { connectionEdges, documentLinks, documentRoots, loadNeighbors, treeNode, type WikiRootPage } from "./wiki-graph-loaders";
import { wikiApi, type GraphDisplay, type WikiScope } from "./wiki-api";

/** 図のものの間の関係を線にする（単位は同じ文書の依存と別の文書への参照、文書は文書の間の参照）。 */
async function fetchConnections(scope: WikiScope, { units, documents }: ReturnType<typeof nodesToConnect>): Promise<WikiGraphEdge[]> {
  if (!units.length && !documents.length) return [];
  const found = await wikiApi.connections(scope, units, documents);
  return [...connectionEdges(found.connections), ...documentLinks({ links: found.document_links })];
}

/**
 * Wiki の図の状態と操作（最初の表示・さらに表示・展開・折りたたみ・外す・残す・つなぐ・足す・位置合わせ）。
 * 図に出す数は共通の設定（`display`）に従い、どの操作でも図の上限を超えない（#7177）。
 * 読み込みの失敗は `failure` に置き、画面が同じ場所で再試行を出す。
 * 原文・文書を足したら（検索の結果・図内検索の当たり・さらに表示・展開・詳細から足す）、図にあるものとの間の関係を
 * 1 回照会して線を足す（Neo4j Browser の「Connect result nodes」。#5953・#7177）。
 */
export function useWikiGraph(scope: WikiScope, display: GraphDisplay) {
  const client = useQueryClient();
  const [state, setState] = useState<WikiGraphState>(emptyWikiGraph);
  // 読み込みの中で最新の状態を読む（展開を続けて押しても古い状態に重ねない）。
  const current = useRef(state);
  const update = useCallback((change: (old: WikiGraphState) => WikiGraphState) => {
    current.current = capWikiGraph(change(current.current), display.max_nodes);
    setState(current.current);
  }, [display]);
  const [pending, setPending] = useState(0);
  const [failure, setFailure] = useState<{ error: unknown; retry: () => void } | null>(null);

  const run = useCallback(async function attempt(work: () => Promise<void>): Promise<void> {
    setPending((value) => value + 1);
    setFailure(null);
    try {
      await work();
    } catch (error) {
      setFailure({ error, retry: () => void attempt(work) });
    } finally {
      setPending((value) => value - 1);
    }
  }, []);

  const expand = useCallback((id: string, kinds?: readonly string[]) => {
    const owner = id.startsWith("more:") ? id.slice("more:".length) : id;
    const node = current.current.nodes.get(owner);
    if (!node) return;
    void run(async () => {
      const known = current.current.expansions.get(owner);
      const selectedKinds = id.startsWith("more:") ? known?.kinds : kinds;
      const sameKinds = known && JSON.stringify(known.kinds ?? null) === JSON.stringify(selectedKinds ?? null);
      const loadedMissing = sameKinds ? known!.neighbors.filter((item) => !current.current.nodes.has(item.node.id)).length : 0;
      if (!sameKinds || (loadedMissing < display.expand_nodes && !known!.complete)) {
        const loaded = await loadNeighbors(client, scope, display, node, sameKinds ? known : undefined, selectedKinds);
        update((old) => recordNeighbors(old, owner, loaded.neighbors, loaded.complete, selectedKinds, loaded.total));
      } else if (!loadedMissing) {
        return;
      }
      update((old) => showNeighbors(old, owner, display.expand_nodes));
    });
  }, [client, display, run, scope, update]);

  const collapse = useCallback((id: string) => update((old) => collapseWikiNode(old, id)), [update]);
  const remove = useCallback((ids: readonly string[]) => update((old) => removeWikiNodes(old, ids)), [update]);
  const keep = useCallback((ids: readonly string[]) => update((old) => keepWikiNodes(old, ids)), [update]);
  const add = useCallback((nodes: readonly WikiGraphNode[]) => update((old) => addToWikiGraph(old, nodes, [])), [update]);
  const clear = useCallback(() => update((old) => replaceWikiGraph(old, [], [])), [update]);

  /**
   * 節点（候補・図内検索の当たり）を図に出す。足すものと図にあるものの間の関係を先に 1 回照会し、節点と線を
   * 一緒に出す（配置が線を考慮できる）。照会に失敗しても節点は出し、失敗は再試行に出す。`connected` は、足すものの
   * 間の関係が `edges` にそろっている（照会しない）。
   */
  const place = useCallback(async (nodes: readonly WikiGraphNode[], mode: "replace" | "add", { matched = [], edges: known = [], connected = false, roots }: {
    matched?: readonly string[];
    edges?: readonly WikiGraphEdge[];
    connected?: boolean;
    roots?: WikiRoots;
  } = {}) => {
    const wanted = nodesToConnect(mode === "replace" ? emptyWikiGraph() : current.current, display.max_nodes, connected ? [] : nodes);
    let linked = connected ? nodes.map((node) => node.id) : [...wanted.units, ...wanted.documents];
    let edges = known;
    let failed: { error: unknown } | null = null;
    try {
      edges = [...known, ...await fetchConnections(scope, wanted)];
    } catch (error) {
      failed = { error };
      linked = [];
    }
    update((old) => {
      const next = addToWikiGraph(mode === "replace" ? replaceWikiGraph(old, [], []) : old, nodes, edges, { matched, linked });
      return roots ? { ...next, roots } : next;
    });
    if (failed) throw failed.error;
  }, [display, scope, update]);

  /** 図を候補の先頭から始める（ナレッジベース詳細は参照の多い文書、Wiki 検索は当たった原文とその隣。#7177）。 */
  const start = useCallback((page: WikiRootPage, matched: readonly string[] = []) => run(async () => {
    const taken = takeRoots(emptyWikiGraph(), { seen: new Set(), waiting: page.nodes, total: page.total }, Math.min(display.initial_nodes, display.max_nodes));
    await place(taken.nodes, "replace", { matched, edges: page.edges, connected: page.connected, roots: taken.roots });
  }), [display, place, run]);

  /** 候補の続きを、図の上限に達するまで 1 回分ずつ足す（「さらに表示」）。前からあるノードの位置は変えない。 */
  const showMore = useCallback(() => run(async () => {
    const { nodes, roots: known } = current.current;
    const count = Math.min(display.expand_nodes, display.max_nodes - nodes.size);
    if (count <= 0) return;
    let roots = known;
    // 文書の候補は続きを読む（検索の候補は読み込み済み）。図に既にある文書は数えない。
    while (roots.waiting.filter((node) => !nodes.has(node.id)).length < count) {
      const offset = roots.seen.size + roots.waiting.length;
      if (offset >= roots.total) break;
      const page = documentRoots(await wikiApi.documentGraph(scope, offset, display.expand_nodes));
      roots = { ...roots, waiting: [...roots.waiting, ...page.nodes], total: page.nodes.length ? page.total : offset };
    }
    const taken = takeRoots(current.current, roots, count);
    await place(taken.nodes, "add", { roots: taken.roots });
  }), [display, place, run, scope]);

  /** 選んだノードの間の関係を足す。 */
  const connect = useCallback((ids: readonly string[]) => {
    const nodes = ids.map((id) => current.current.nodes.get(id)).filter((node): node is WikiGraphNode => Boolean(node));
    const units = nodes.filter((node) => node.kind === "unit").map((node) => node.id);
    const documents = nodes.filter((node) => node.kind === "document").map((node) => node.id);
    void run(async () => {
      const edges = await fetchConnections(scope, { units, documents });
      update((old) => connectWikiGraph(old, edges));
    });
  }, [run, scope, update]);

  /**
   * 図内検索で当たった単位を、文書から章節をたどった位置に出す（#5881 で消えた位置合わせ）。上限で外れていた単位も、
   * 空きがあれば先に足す。単位が図に入ったかを返す。
   */
  const reveal = useCallback(async (unit: WikiGraphNode) => {
    const nodes: WikiGraphNode[] = [unit];
    const edges: WikiGraphEdge[] = [];
    if (!current.current.nodes.has(unit.document_id)) {
      nodes.push({ id: unit.document_id, kind: "document", label: unit.document_name, document_id: unit.document_id, document_name: unit.document_name });
    }
    const { path } = await wikiApi.locate(scope, unit.document_id, unit.id);
    let parent = unit.document_id;
    for (const step of path) {
      if (!current.current.nodes.has(step.id) && step.id !== unit.id) {
        const page = await wikiApi.tree(scope, unit.document_id, parent === unit.document_id ? null : parent, step.index, 1);
        const item = page.items[0];
        if (item?.id === step.id) nodes.push(treeNode(item));
      }
      edges.push({ id: edgeKey(parent, "contains", step.id), source: parent, target: step.id, kind: "contains" });
      parent = step.id;
    }
    update((old) => addToWikiGraph(old, nodes, edges, { matched: [unit.id] }));
    return current.current.nodes.has(unit.id);
  }, [scope, update]);

  // 展開・位置合わせ・詳細から原文や文書が図に入ったら、図にあるものとの間の関係を 1 回照会して線を足す。
  useEffect(() => {
    // 最新の状態で判定する（照会済みの印を付けた直後にもう一度呼ばれても、同じ照会を重ねない）。
    const wanted = nodesToConnect(current.current, display.max_nodes);
    const linked = [...wanted.units, ...wanted.documents];
    if (!linked.length) return;
    update((old) => addToWikiGraph(old, [], [], { linked }));
    void run(async () => {
      const edges = await fetchConnections(scope, wanted);
      update((old) => connectWikiGraph(old, edges));
    });
  }, [display, run, scope, state, update]);

  return { state, pending: pending > 0, failure, run, start, showMore, expand, collapse, remove, keep, connect, add, place, clear, reveal };
}
