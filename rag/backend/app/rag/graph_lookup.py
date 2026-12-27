"""チャット・Graph 検索の画面・MCP で共通の、Graph から候補を選ぶ処理（D-7164）。

選んだ番号は権限の代わりにならない。呼び出し側が、今の権限と版で読み直してから使う。
"""

import logging
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, field

from app.clients.graph_authorized import (
    AuthorizedGraph,
    readable_graph,
)
from app.clients.graph_query import (
    TOPK,
    WIDE,
    Direction,
    GraphHead,
    GraphHits,
    GraphSource,
    graph_head,
    locate,
    query_graph,
    saved_summaries,
    usable,
    walk,
)
from app.clients.oracle import OracleConnectionProtocol, oracle_error_log_fields
from app.rag.candidate_cap import CANDIDATE_FETCH_FACTOR
from app.rag.graph_search import _id, item_key
from app.schemas.file_scope import FileCount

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
    # 関数を呼んだ回数。質問の埋め込みも同じ回数だけ呼ばれる。
    calls: int = 0
    # ファイルで絞る前に見つかった原文（ファイルの候補に使う）。
    everywhere: list[GraphSource] = field(default_factory=list)
    # 選んだファイルに根拠があるノード。絞ったときだけ入り、相手のノードより先に並べる。
    own: set[str] = field(default_factory=set)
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
        return sorted(ranks, key=lambda key: (key not in self.own, ranks[key], key))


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


def _wanted(
    documents: AbstractSet[str], classified: AbstractSet[str] | None
) -> AbstractSet[str] | None:
    """選んだファイルと分類の両方に合うファイル。どちらも選んでいなければ None。"""
    if classified is None:
        return documents or None
    return classified & documents if documents else classified


def _within(
    conn: OracleConnectionProtocol,
    kb: str,
    hits: GraphHits,
    documents: AbstractSet[str],
    depth: int,
) -> tuple[GraphHits, set[int]]:
    """関数の結果を、近い順のまま `documents` に絞る。件数は絞らないときと同じにする。

    `documents` に根拠があるノードの番号も返す。

    関係は、片方の端がこのファイルにあれば残す（相手は別のファイルの隣として出す。#7187）。
    """
    graph = readable_graph(conn, kb)
    own = {n for n, node in graph.nodes.items() if node.documents & documents} if graph else set()
    ends = [(key, pair) for key, pair in hits.ends.items() if own & set(pair)]
    ends = ends[: TOPK["topk_relationships"]]
    narrowed = GraphHits(
        [hit for hit in hits.sources if hit.document_id in documents][:depth],
        [number for number in hits.entities if number in own][: TOPK["topk_entities"]],
        {key: hits.relations[key] for key, _ in ends},
        dict(ends),
    )
    return narrowed, own


def _refill(hits: GraphHits, kept: GraphHits, rest: GraphHits) -> GraphHits:
    """除いて減った分だけ、続きの読めるものを近い順に後ろへ足す。残ったものの順は変えない。"""
    ends = dict(list({**kept.ends, **rest.ends}.items())[: len(hits.ends)])
    relations = {**rest.relations, **kept.relations}
    return GraphHits(
        list(dict.fromkeys([*kept.sources, *rest.sources]))[: len(hits.sources)],
        list(dict.fromkeys([*kept.entities, *rest.entities]))[: len(hits.entities)],
        {key: relations[key] for key in ends},
        ends,
    )


def find(
    conn: OracleConnectionProtocol,
    keys: Sequence[str],
    question: str,
    *,
    limit: int,
    filters: Mapping[str, str],
    entity_filters: Mapping[str, str],
    documents: AbstractSet[str] = frozenset(),
    classified: AbstractSet[str] | None = None,
) -> Found:
    """質問で KB ごとの Graph を探し、順位で合わせる。Graph の無い KB は飛ばす。

    `filters` は原文を読み直すときの検索条件、`entity_filters` は図を読み直すときの条件。関数は
    どちらも受け取らないので、読めないものがあったとき（#7221）と `documents` か `classified`
    があるときは、Graph の全部を近い順に受け取って絞る。`classified` は分類の条件に合うファイル
    （#7271）で、選べるファイルの候補もこの中だけにする。
    """
    result = Found()
    wanted = _wanted(documents, classified)
    sources: dict[GraphSource, float] = defaultdict(float)
    # ponytail: KB を順に探す（1 つ 0.2〜1 秒）。KB が多くて遅ければ、接続を分けて並行にする。
    for kb in sorted(set(keys)):
        try:
            head = graph_head(conn, kb)
            if head is None:
                continue
            # 文書ごとの上限で減る分を見込んで、多めに取る。
            depth = limit * CANDIDATE_FETCH_FACTOR
            hits = query_graph(conn, head, question, limit=depth)
            result.calls += 1
            # 別の KB に残っていても、この KB から外したファイルは、この Graph では使わない。
            ok = usable(conn, head, {**filters, "knowledge_base_id": kb}, entity_filters)
            kept = ok.keep(hits)
            rest = None
            # 件数を変えると後ろの並びも変わる（実機で確認）。除くものが無ければ、受け取り直さない。
            if wanted is not None or kept != hits:
                rest = ok.keep(
                    query_graph(conn, head, question, limit=WIDE, topk=dict.fromkeys(TOPK, WIDE))
                )
                result.calls += 1
                hits = _refill(hits, kept, rest)
            # 候補は、選ばないときと同じ結果で求める。
            result.everywhere += (
                hits.sources
                if classified is None or rest is None
                else [hit for hit in rest.sources if hit.document_id in classified][:depth]
            )
            if wanted is not None and rest is not None:
                hits, own = _within(conn, kb, rest, wanted, depth)
                result.own |= {item_key(kb, head.build_id, "n", number) for number in own}
            found: list[tuple[int, int | None]] = [(number, None) for number in hits.entities]
            found += [(number, relation) for relation, ends in hits.ends.items() for number in ends]
            result.only[kb] = {number for number, _ in found}
            summaries = {**hits.relations, **saved_summaries(conn, head, hits.relations)}
        except Exception as exc:
            # 呼び出し側は種類と回数だけを残す。どの KB のどの失敗かは、ここでしか残せない。
            logger.warning(
                "graph_query_failed",
                extra={"knowledge_base_id": kb, **oracle_error_log_fields(exc)},
            )
            result.error = exc
            continue
        # Graph ごとの点数は比べられないので、順位で合わせる。
        for rank, hit in enumerate(hits.sources, 1):
            sources[hit] += 1 / (_RRF_K + rank)
            result.sources.setdefault(hit, head)
        result.candidates[kb] = [
            (item_key(kb, head.build_id, "n", number), relation) for number, relation in found
        ]
        for number, text in summaries.items():
            result.relations[kb, head.build_id, number] = text
    result.sources = {
        hit: result.sources[hit]
        for hit in sorted(sources, key=lambda hit: (-sources[hit], hit.chunk_id))
    }
    return result


@dataclass
class Overview:
    """全体の表示で選んだノード。"""

    only: dict[str, set[int]]
    # 選んだノードの ID（並びの順）と、まだ選んでいない数。
    order: list[str]
    waiting: int
    files: list[FileCount]


def overview(
    conn: OracleConnectionProtocol,
    keys: Sequence[str],
    limit: int,
    documents: AbstractSet[str] = frozenset(),
    classified: AbstractSet[str] | None = None,
) -> Overview:
    """つながりの多い順に選ぶ。

    `documents`（選んだファイル）か `classified`（分類に合うファイル）があれば、そのファイルに
    根拠があるノードを先に、続けて直接つながるノードを並べる。
    """
    wanted = _wanted(documents, classified)
    graphs = {kb: found for kb in sorted(set(keys)) if (found := readable_graph(conn, kb))}
    ranked = []
    counts: Counter[str] = Counter()
    names: dict[str, str | None] = {}
    for kb, graph in graphs.items():
        weights = Counter(end for ends in graph.edges for end in set(ends))
        own = {n for n, node in graph.nodes.items() if wanted is None or node.documents & wanted}
        around = {end for ends in graph.edges if own & set(ends) for end in ends} - own
        ranked += [(n in around, -weights[n], kb, n) for n in own | around]
        counts.update(
            key
            for node in graph.nodes.values()
            for key in node.documents
            if classified is None or key in classified
        )
        # 正本だけが入る KB の「名前なし」で、別の KB の名前を消さない。
        names |= {key: name or names.get(key) for key, name in graph.files.items()}
    ranked.sort()
    chosen: dict[str, set[int]] = defaultdict(set)
    for *_, kb, number in ranked[:limit]:
        chosen[kb].add(number)
    return Overview(
        dict(chosen),
        [item_key(kb, graphs[kb].build_id, "n", number) for *_, kb, number in ranked[:limit]],
        max(0, len(ranked) - limit),
        [FileCount(id=key, name=names[key], count=count) for key, count in counts.items()],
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
    edges = [set(ends) for ends in graph.edges]
    weights = Counter(end for ends in edges for end in ends)
    ranked = sorted(
        hits,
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
        {kb: {*chosen, *around}},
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
    filters: Mapping[str, str],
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
    ends = None
    if end is not None:
        ends = locate(conn, [head], [end]).get(kb)
        if not ends:
            return {}, False
    if not hops:
        return {kb: numbers}, False
    reached, truncated = walk(
        conn, head, numbers, direction=direction, hops=hops, ends=ends, filters=filters
    )
    return {kb: reached | (ends or set())}, truncated


def selected(
    conn: OracleConnectionProtocol, keys: Sequence[str], items: Iterable[str]
) -> dict[str, set[int]]:
    """履歴が持つノードの ID から、読み直すノードの番号を求める。"""
    heads = {kb: head for kb in keys if (head := graph_head(conn, kb)) is not None}
    return locate(conn, heads.values(), items)
