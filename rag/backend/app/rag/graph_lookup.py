"""チャット・Graph 検索の画面・MCP で共通の、Graph から候補を選ぶ処理（D-7164）。

選んだ番号は権限の代わりにならない。呼び出し側が、今の権限と版で読み直してから使う。
"""

import logging
import unicodedata
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

from app.clients.graph_authorized import readable_nodes
from app.clients.graph_query import (
    Direction,
    GraphHead,
    GraphSource,
    adjacent,
    graph_head,
    has_undirected,
    locate,
    query_graph,
    walk,
    with_same_names,
)
from app.clients.oracle import OracleConnectionProtocol, oracle_error_log_fields
from app.rag.candidate_cap import CANDIDATE_FETCH_FACTOR
from app.rag.graph_search import item_key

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
    # ノードの ID（KB と版を含むダイジェスト）。見つかった関係の両端を含む。
    nodes: list[str] = field(default_factory=list)
    # (KB, 版, 関係の番号) → 関係の説明（抽出のときにモデルが書いた短い文）。
    relations: dict[tuple[str, str, int], str] = field(default_factory=dict)
    # KB ごとに読み直すノードの番号。
    only: dict[str, set[int]] = field(default_factory=dict)
    searched: int = 0
    # 一部の KB だけ検索に失敗した。
    error: Exception | None = None


def find(
    conn: OracleConnectionProtocol, keys: Sequence[str], question: str, *, limit: int
) -> Found:
    """質問で KB ごとの Graph を探し、順位で合わせる。Graph の無い KB は飛ばす。"""
    result = Found()
    sources: dict[GraphSource, float] = defaultdict(float)
    nodes: dict[str, int] = {}
    # ponytail: KB を順に探す（1 つ 0.2〜1 秒）。KB が多くて遅ければ、接続を分けて並行にする。
    for kb in sorted(set(keys)):
        try:
            head = graph_head(conn, kb)
            if head is None:
                continue
            # 読めない原文と文書ごとの上限で減る分を見込んで、多めに取る。
            hits = query_graph(conn, head, question, limit=limit * CANDIDATE_FETCH_FACTOR)
            result.only[kb] = with_same_names(conn, head, hits.entities)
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
        for rank, number in enumerate(hits.entities, 1):
            nodes[item_key(kb, head.build_id, "n", number)] = rank
        for number, text in hits.relations.items():
            result.relations[kb, head.build_id, number] = text
    result.sources = {
        hit: result.sources[hit]
        for hit in sorted(sources, key=lambda hit: (-sources[hit], hit.chunk_id))
    }
    result.nodes = sorted(nodes, key=lambda key: (nodes[key], key))
    return result


def overview(
    conn: OracleConnectionProtocol, keys: Sequence[str], limit: int
) -> tuple[dict[str, set[int]], list[str], int]:
    """つながりの多い順に選んだノードの番号・その ID（並びの順）と、まだ選んでいない数。"""
    heads = {kb: head for kb in sorted(set(keys)) if (head := graph_head(conn, kb)) is not None}
    readable = {kb: readable_nodes(conn, kb) for kb in heads}
    ranked = sorted(
        (-node.relations, kb, number)
        for kb, nodes in readable.items()
        for number, node in nodes.items()
    )
    chosen: dict[str, set[int]] = defaultdict(set)
    order = []
    for _, kb, number in ranked[:limit]:
        chosen[kb].add(number)
        order.append(item_key(kb, heads[kb].build_id, "n", number))
    # 同じ名前のノードは 1 つにまとめて出すので、読む数に含めて残りから除く。
    only = {
        kb: with_same_names(conn, heads[kb], numbers) & readable[kb].keys()
        for kb, numbers in chosen.items()
    }
    return only, order, len(ranked) - sum(map(len, only.values()))


def _plain(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


@dataclass
class Named:
    """名前で見つけたノード。`order` は、当たりに続けて直接つながるノードを並べる。"""

    only: dict[str, set[int]] = field(default_factory=dict)
    order: list[str] = field(default_factory=list)
    # 名前が当たったノードの ID（まだ選んでいないものを含む）。
    matched: set[str] = field(default_factory=set)
    waiting: int = 0


def named(conn: OracleConnectionProtocol, kb: str, name: str, limit: int) -> Named:
    """名前に語を全部含むノードを、一致の近い順・つながりの多い順に選ぶ。モデルは呼ばない。"""
    head = graph_head(conn, kb)
    words = _plain(name).split()
    if head is None or not words:
        return Named()
    # ponytail: 読めるノードの名前を全部読んで比べる。数万件で遅ければ索引で探す。
    nodes = readable_nodes(conn, kb)
    titles = {number: _plain(node.title) for number, node in nodes.items()}
    whole = " ".join(words)
    hits = sorted(
        (number for number, title in titles.items() if all(word in title for word in words)),
        key=lambda number: (
            titles[number] != whole,
            not titles[number].startswith(whole),
            -nodes[number].relations,
            number,
        ),
    )
    if not hits:
        return Named()
    chosen = with_same_names(conn, head, hits[:limit]) & nodes.keys()
    # 図に出ているノードとの関係も出せるように、直接つながるノードを一緒に読む。
    around = with_same_names(conn, head, adjacent(conn, head, chosen)) & nodes.keys()
    numbers = [*hits[:limit], *sorted((chosen | around) - set(hits[:limit]))]

    def key(number: int) -> str:
        return item_key(kb, head.build_id, "n", number)

    return Named(
        {kb: chosen | around},
        [key(number) for number in numbers],
        {key(number) for number in hits},
        len(set(hits) - chosen - around),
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
