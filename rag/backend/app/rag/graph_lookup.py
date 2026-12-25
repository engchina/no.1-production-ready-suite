"""チャット・Graph 検索の画面・MCP で共通の、Graph から候補を選ぶ処理（D-7164）。

選んだ番号は権限の代わりにならない。呼び出し側が、今の権限と版で読み直してから使う。
"""

import logging
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from math import inf

from app.clients.graph_authorized import (
    AuthorizedGraph,
    ReadableGraph,
    load_authorized_graph,
    readable_graph,
)
from app.clients.graph_query import (
    Direction,
    GraphHead,
    GraphSource,
    graph_head,
    has_undirected,
    locate,
    query_graph,
    walk,
    with_same_names,
)
from app.clients.oracle import OracleConnectionProtocol, oracle_error_log_fields
from app.rag.candidate_cap import CANDIDATE_FETCH_FACTOR
from app.rag.graph_search import _duplicate_mentions, _id, item_key

logger = logging.getLogger(__name__)

# 質問の検索は、KB ごとに質問の embedding と Graph の検索を DB の中で行う。
QUESTION_TIMEOUT_SECONDS = 60.0
REBUILD_REQUIRED = "この Graph では関係をたどれません。Graph を再構築してください。"

# KB ごとの順位を合わせる定数（順位の差をなだらかにする。通常の検索との合流は別）。
_RRF_K = 60


@dataclass
class Found:
    """全 KB の Graph から見つけた候補。並びは近い順。"""

    sources: dict[GraphSource, GraphHead] = field(default_factory=dict)
    # KB ごとのノードの ID（KB と版を含むダイジェスト）。関係の端としてだけ見つかったものには、
    # その関係の番号を付ける。
    candidates: dict[str, list[tuple[str, int | None]]] = field(default_factory=dict)
    # (KB, 版, 関係の番号) → 関係の説明（抽出のときにモデルが書いた短い文）。
    relations: dict[tuple[str, str, int], str] = field(default_factory=dict)
    # KB ごとに読み直すノードの番号。
    only: dict[str, set[int]] = field(default_factory=dict)
    searched: int = 0
    # 一部の KB だけ検索に失敗した。
    error: Exception | None = None

    def nodes(self, graph: AuthorizedGraph) -> list[str]:
        """読み直した `graph` にあるノードの ID を、近い順に返す。

        関係の端としてだけ見つかったものは、その関係を読めるときだけ返す。そうしないと、
        読めない関係があることが分かってしまう。順位も、読めるものだけで付ける。
        """
        readable = {_id(node, "n", node.item_id) for node in graph.nodes}
        relations = {(edge.knowledge_base_id, edge.item_id) for edge in graph.edges}
        ranks: dict[str, int] = {}
        for kb, found in self.candidates.items():
            keys = dict.fromkeys(
                key
                for key, relation in found
                if key in readable and (relation is None or (kb, relation) in relations)
            )
            ranks.update((key, rank) for rank, key in enumerate(keys))
        return sorted(ranks, key=lambda key: (ranks[key], key))


def same_build[T](
    conn: OracleConnectionProtocol,
    keys: list[str],
    read: Callable[[], T],
    *,
    lost: Callable[[T], bool] | None = None,
) -> T:
    """番号を選んでから中身を読むまでに版が替わったら、1 回だけ読み直す。

    番号は版ごとに振るので、別の版の中身を読むと、空や別のノードの図になる。
    ノードの ID は版を含むので、読み直すと見つからないことがある（`lost`）。0 件の成功にしない。
    """

    def builds() -> dict[str, str]:
        return {kb: head.build_id for kb in keys if (head := graph_head(conn, kb))}

    before = builds()
    for again in range(2):
        value = read()
        after = builds()
        if after == before:
            if again and lost and lost(value):
                break
            return value
        before = after
    raise KeyError


def find(
    conn: OracleConnectionProtocol, keys: Sequence[str], question: str, *, limit: int
) -> Found:
    """質問で KB ごとの Graph を探し、順位で合わせる。Graph の無い KB は飛ばす。"""
    result = Found()
    sources: dict[GraphSource, float] = defaultdict(float)
    # ponytail: KB を順に探す（1 つ 0.2〜1 秒）。KB が多くて遅ければ、接続を分けて並行にする。
    for kb in sorted(set(keys)):
        try:
            head = graph_head(conn, kb)
            if head is None:
                continue
            # 読めない原文と文書ごとの上限で減る分を見込んで、多めに取る。
            hits = query_graph(conn, head, question, limit=limit * CANDIDATE_FETCH_FACTOR)
            found: list[tuple[int, int | None]] = [(number, None) for number in hits.entities]
            found += [(number, relation) for relation, ends in hits.ends.items() for number in ends]
            result.only[kb] = with_same_names(conn, head, {number for number, _ in found})
        except Exception as exc:
            # 呼び出し側は種類と回数だけを残す。どの KB のどの失敗かは、ここでしか残せない。
            logger.warning(
                "graph_query_failed",
                extra={"knowledge_base_id": kb, **oracle_error_log_fields(exc)},
            )
            result.error = exc
            continue
        result.searched += 1
        # Graph ごとの点数は比べられないので、順位で合わせる。
        for rank, hit in enumerate(hits.sources, 1):
            sources[hit] += 1 / (_RRF_K + rank)
            result.sources.setdefault(hit, head)
        result.candidates[kb] = [
            (item_key(kb, head.build_id, "n", number), relation) for number, relation in found
        ]
        for number, text in hits.relations.items():
            result.relations[kb, head.build_id, number] = text
    result.sources = {
        hit: result.sources[hit]
        for hit in sorted(sources, key=lambda hit: (-sources[hit], hit.chunk_id))
    }
    return result


def _same_names(graph: ReadableGraph, numbers: Iterable[int]) -> set[int]:
    """まとめるかの判定が全体の表示と同じになるように、同じ名前と型のノードを足す。"""
    if not graph.normalize:
        return set(numbers)
    names = {graph.nodes[number] for number in numbers}
    return {number for number, node in graph.nodes.items() if node in names}


def _merged(
    conn: OracleConnectionProtocol, graphs: Mapping[str, ReadableGraph]
) -> dict[tuple[str, int], int]:
    """(KB, 番号) → 図で 1 つにまとめる代表の番号。まとめないノードは入れない。

    同じ名前でも別のエンティティのことがあるので、図と同じ規則で原文を確かめて決める。
    """
    only = {}
    for kb, graph in graphs.items():
        names = Counter(graph.nodes.values())
        numbers = {number for number, node in graph.nodes.items() if names[node] > 1}
        if graph.normalize and numbers:
            only[kb] = numbers
    if not only:
        return {}
    # ponytail: 同じ名前のノードが根拠の行の上限を超えて多いと、読めた分だけをまとめて数える。
    found = load_authorized_graph(conn, knowledge_base_ids=list(only), only=only)
    nodes = {_id(node, "n", node.item_id): node for node in found.nodes}
    return {
        (nodes[member].knowledge_base_id, nodes[member].item_id): nodes[owner].item_id
        for member, owner in _duplicate_mentions(nodes, found.edges, inf).items()
    }


def _ends(kb: str, graph: ReadableGraph, merged: Mapping[tuple[str, int], int]) -> list[set[int]]:
    """関係ごとの両端。まとめるノードは代表に寄せる。自己ループは 1 つになる。"""
    return [{merged.get((kb, number), number) for number in edge} for edge in graph.edges]


def overview(
    conn: OracleConnectionProtocol, keys: Sequence[str], limit: int
) -> tuple[dict[str, set[int]], list[str], int]:
    """つながりの多い順に選んだノードの番号・その ID（並びの順）と、まだ選んでいない数。"""
    graphs = {kb: found for kb in sorted(set(keys)) if (found := readable_graph(conn, kb))}
    merged = _merged(conn, graphs)
    ranked = []
    for kb, graph in graphs.items():
        weights = Counter(end for ends in _ends(kb, graph, merged) for end in ends)
        ranked += [(-weights[n], kb, n) for n in graph.nodes if (kb, n) not in merged]
    ranked.sort()
    chosen: dict[str, set[int]] = defaultdict(set)
    for _, kb, number in ranked[:limit]:
        chosen[kb].add(number)
    return (
        {kb: _same_names(graphs[kb], numbers) for kb, numbers in chosen.items()},
        [item_key(kb, graphs[kb].build_id, "n", number) for _, kb, number in ranked[:limit]],
        max(0, len(ranked) - limit),
    )


def _plain(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


@dataclass
class Named:
    """名前で見つけたノード。`order` は、当たりに続けて直接つながるノードを並べる。"""

    only: dict[str, set[int]] = field(default_factory=dict)
    order: list[str] = field(default_factory=list)
    # 選んだ当たりの ID と、まだ選んでいない当たりの数。
    matched: set[str] = field(default_factory=set)
    waiting: int = 0


def named(conn: OracleConnectionProtocol, kb: str, name: str, limit: int, most: int) -> Named:
    """名前に語を全部含むノードを、一致の近い順・つながりの多い順に選ぶ。モデルは呼ばない。

    直接つながるノードも、当たりと合わせて `most` 件まで選ぶ。
    """
    words = _plain(name).split()
    graph = readable_graph(conn, kb) if words else None
    if graph is None:
        return Named()
    # ponytail: 読めるノードの名前を全部読んで比べる。数万件で遅ければ索引で探す。
    titles = {number: _plain(node.title) for number, node in graph.nodes.items()}
    whole = " ".join(words)
    hits = {number for number, title in titles.items() if all(word in title for word in words)}
    merged = _merged(conn, {kb: replace(graph, nodes={n: graph.nodes[n] for n in hits})})
    edges = _ends(kb, graph, merged)
    weights = Counter(end for ends in edges for end in ends)
    ranked = sorted(
        (number for number in hits if (kb, number) not in merged),
        key=lambda number: (
            titles[number] != whole,
            not titles[number].startswith(whole),
            -weights[number],
            number,
        ),
    )
    chosen = ranked[:limit]
    # 図に出ているノードとの関係も出せるように、直接つながるノードを一緒に読む。
    picked = set(chosen)
    around = sorted(
        {end for ends in edges if ends & picked for end in ends} - picked,
        key=lambda number: (-weights[number], number),
    )[: max(0, most - len(chosen))]

    def key(number: int) -> str:
        return item_key(kb, graph.build_id, "n", number)

    return Named(
        {kb: _same_names(graph, [*chosen, *around])},
        [key(number) for number in (*chosen, *around)],
        {key(number) for number in chosen},
        len(ranked) - len(chosen),
    )


def reach(
    conn: OracleConnectionProtocol,
    keys: Sequence[str],
    start: str,
    *,
    direction: Direction,
    hops: int,
    end: str | None = None,
) -> tuple[dict[str, set[int]], bool]:
    """起点の隣、または 2 点間の経路に入るノードの番号と、読み切れなかったか。

    別の KB の 2 点はつながらない。
    """
    heads = {kb: head for kb in keys if (head := graph_head(conn, kb)) is not None}
    starts = locate(conn, heads.values(), [start])
    if not starts:
        return {}, False
    kb, numbers = next(iter(starts.items()))
    head = heads[kb]
    numbers = with_same_names(conn, head, numbers)
    ends = None
    if end is not None:
        ends = locate(conn, [head], [end]).get(kb)
        if not ends:
            return {}, False
        ends = with_same_names(conn, head, ends)
    if not hops:
        return {kb: numbers}, False
    # 無向の関係は格納した向きと逆にもたどる。種類ごとの向きは、読み直した後の探索が確かめる。
    if direction != "both" and has_undirected(conn, head):
        direction = "both"
    reached, truncated = walk(conn, head, numbers, direction=direction, hops=hops, ends=ends)
    return {kb: with_same_names(conn, head, reached | (ends or set()))}, truncated


def selected(
    conn: OracleConnectionProtocol, keys: Sequence[str], items: Iterable[str]
) -> dict[str, set[int]]:
    """履歴が持つノードの ID から、読み直すノードの番号を求める。"""
    heads = {kb: head for kb in keys if (head := graph_head(conn, kb)) is not None}
    found = locate(conn, heads.values(), items)
    return {kb: with_same_names(conn, heads[kb], numbers) for kb, numbers in found.items()}
