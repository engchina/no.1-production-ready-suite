"""公開中の Graph を Oracle の公式の機能で探す（D-7164）。返すのは候補の ID だけ。

質問は `QUERY_KNOWLEDGE_GRAPH`、隣の展開と 2 点間の経路は構築のときに作ったプロパティ・グラフへの
`GRAPH_TABLE` で探す。件数で切る前に今読めるものだけに絞り（#7221）、呼び出し側が ID を読み直して
もう一度確かめる。
"""

import json
import re
from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

import oracledb

from app.clients.graph_authorized import readable_items
from app.clients.graph_candidate_cleanup import property_graph
from app.clients.oracle import (
    _NATIVE_SCOPE_JOINS,
    OracleConnectionProtocol,
    _fetch_all,
    _fetch_one,
    _int_value,
    _oracle_retrieval_where,
)
from app.clients.oracle_read_stats import read_rows_per_round_trip
from app.rag.graph_search import item_key

# チャット・画面・MCP で同じ件数にする。件数を渡さないと、関数は関係を返さない（実機で確認）。
TOPK = {"topk_entities": 10, "topk_relationships": 20}
# 読めないものを除いた分を補うときと、ファイルで絞るときに受け取る数。Graph の全部が入り、
# 多くしても速さは変わらない（実機で確認）。
WIDE = 100_000
# 隣で返すエンティティの数と、経路の段数ごとに読む経路の数。今読めるものだけを数える。
_MAX_REACHED = 2000

Direction = Literal["both", "out", "in"]


class GraphRebuildRequired(RuntimeError):
    """プロパティ・グラフを作る前に構築した Graph。再構築すると使える（#7167）。"""


@dataclass(frozen=True)
class GraphSource:
    """構築のときに写した原文の行。今も読めるかは呼び出し側が chunk を読み直して確かめる。"""

    document_id: str
    chunk_set_id: str
    chunk_id: str
    text_sha256: str


@dataclass(frozen=True)
class GraphHead:
    """KB の公開中の Graph。"""

    knowledge_base_id: str
    build_id: str
    name: str


@dataclass(frozen=True)
class GraphHits:
    """関数が返した順の ID。"""

    sources: list[GraphSource]
    entities: list[int]
    # 関係の番号 → 抽出のときにモデルが書いた短い説明。型を決めない構築では関係の型が無い。
    relations: dict[int, str]
    # 関係の番号 → 両端のエンティティ。関係を読めるかは、呼び出し側が確かめる。
    ends: dict[int, tuple[int, int]] = field(default_factory=dict)


@dataclass(frozen=True)
class Usable:
    """公開中の Graph のうち、今読める原文・エンティティ・関係。"""

    sources: frozenset[GraphSource]
    entities: frozenset[int]
    relations: frozenset[int]

    def keep(self, hits: GraphHits) -> GraphHits:
        """読めないものを、近い順のまま除く。"""
        ends = {
            key: pair
            for key, pair in hits.ends.items()
            if key in self.relations and self.entities.issuperset(pair)
        }
        return GraphHits(
            [hit for hit in hits.sources if hit in self.sources],
            [number for number in hits.entities if number in self.entities],
            {key: text for key, text in hits.relations.items() if key in ends},
            ends,
        )


def usable(
    connection: OracleConnectionProtocol,
    head: GraphHead,
    filters: Mapping[str, str],
    entity_filters: Mapping[str, str],
) -> Usable:
    """関数はファイルや権限の条件を受け取らないので、件数で切る前に除くために求める（#7221）。

    `filters` は、原文を読み直すときと同じ検索条件。関係は、根拠の原文を全部この条件で読めるもの
    だけ。エンティティは、図を読み直すときと同じ条件（`entity_filters`）で確かめる。
    """
    where, binds = _oracle_retrieval_where(dict(filters))
    usable_sources = f"""usable AS (
        SELECT s.id,s.document_id,s.chunk_set_id,s.chunk_id,s.text_sha256 FROM {head.name}_S s
        WHERE (s.document_id,s.chunk_set_id,s.chunk_id) IN (
            SELECT c.document_id,c.chunk_set_id,c.chunk_id {_NATIVE_SCOPE_JOINS} WHERE {where}))"""
    build = {"kb": head.knowledge_base_id, "job": head.build_id}
    sources = _fetch_all(connection, f"WITH {usable_sources} SELECT * FROM usable", binds)
    relations = _fetch_all(
        connection,
        f"""WITH {usable_sources} SELECT g.edge_id AS id FROM rag_kb_graph_edges g
        CROSS APPLY JSON_TABLE(g.edge_json,'$.evidence[*]'
            COLUMNS (row_id NUMBER PATH '$.row_id')) e
        LEFT JOIN usable u ON u.id=e.row_id
        WHERE g.knowledge_base_id=:kb AND g.build_id=:job
        GROUP BY g.edge_id HAVING COUNT(*)=COUNT(u.id)""",
        {**binds, **build},
    )
    entities = readable_items(
        connection, head.knowledge_base_id, head.build_id, entity_filters, "node"
    )
    return Usable(
        frozenset(_source(row) for row in sources),
        frozenset(entities),
        frozenset(_int_value(row["id"]) for row in relations),
    )


def saved_summaries(
    connection: OracleConnectionProtocol, head: GraphHead, relations: Iterable[int]
) -> dict[int, str]:
    """公開のときに根拠と一緒に写した、関係の説明。

    Oracle の側の説明は、差分の反映の途中に、足したばかりの原文の内容も含む。その原文を根拠に
    数えていない間は権限を確かめられないので、関数が返した説明の代わりに使う（#7325）。写す前に
    構築した Graph は、公開の後に変わらないので、結果に入れない。
    """
    ids = sorted(relations)
    if not ids:
        return {}
    return {
        _int_value(row["edge_id"]): str(row["summary"] or "")
        for row in _fetch_all(
            connection,
            """SELECT edge_id,JSON_VALUE(edge_json,'$.summary' RETURNING CLOB) AS summary
            FROM rag_kb_graph_edges WHERE knowledge_base_id=:kb AND build_id=:job
            AND JSON_EXISTS(edge_json,'$.summary')
            AND edge_id IN (SELECT x.id FROM JSON_TABLE(:ids,'$[*]'
                COLUMNS (id NUMBER PATH '$')) x)""",
            {"kb": head.knowledge_base_id, "job": head.build_id, "ids": json.dumps(ids)},
        )
    }


def graph_head(connection: OracleConnectionProtocol, knowledge_base_id: str) -> GraphHead | None:
    head = _fetch_one(
        connection,
        """SELECT b.graph_name,b.build_id FROM rag_kb_graph_heads h JOIN rag_kb_graph_builds b
            ON b.knowledge_base_id=h.knowledge_base_id AND b.build_id=h.build_id
        WHERE h.knowledge_base_id=:kb AND b.state='PUBLISHED'""",
        {"kb": knowledge_base_id},
    )
    if head is None:
        return None
    name = str(head["graph_name"])
    if not re.fullmatch(r"RAG_G_[0-9A-F]{20}", name):
        raise ValueError("Graph の名前を確認できません。")
    return GraphHead(knowledge_base_id, str(head["build_id"]), name)


def _source(row: Mapping[str, object]) -> GraphSource:
    return GraphSource(
        str(row["document_id"]),
        str(row["chunk_set_id"]),
        str(row["chunk_id"]),
        str(row["text_sha256"]),
    )


def _sources(
    connection: OracleConnectionProtocol, head: GraphHead, ids: Sequence[int] | None = None
) -> dict[int, GraphSource]:
    where = (
        ""
        if ids is None
        else " WHERE id IN (SELECT x.id FROM JSON_TABLE(:ids,'$[*]' "
        "COLUMNS (id NUMBER PATH '$')) x)"
    )
    return {
        _int_value(row["id"]): _source(row)
        for row in _fetch_all(
            connection,
            f"SELECT id,document_id,chunk_set_id,chunk_id,text_sha256 FROM {head.name}_S{where}",
            {} if ids is None else {"ids": json.dumps(ids)},
        )
    }


def query_graph(
    connection: OracleConnectionProtocol,
    head: GraphHead,
    question: str,
    *,
    limit: int,
    topk: Mapping[str, int] = TOPK,
) -> GraphHits:
    """質問に近い原文・エンティティ・関係。`generate_answer` は、読めない原文も使うので使わない。"""
    cursor: Any = connection.cursor()
    with cursor:
        out = cursor.var(oracledb.DB_TYPE_CLOB)
        # 引数が BOOLEAN と JSON なので、SQL ではなく PL/SQL から呼ぶ。
        cursor.execute(
            """BEGIN :result := JSON_SERIALIZE(DBMS_AI_GRAPHRAG.QUERY_KNOWLEDGE_GRAPH(
                kg_name=>:name,query=>:question,search_type=>'HYBRID',params=>JSON(:params),
                generate_answer=>FALSE) RETURNING CLOB); END;""",
            {
                "result": out,
                "name": head.name,
                "question": question,
                "params": json.dumps({"topk_chunks": limit, **topk}),
            },
        )
        value = out.getvalue()
    found = json.loads(value.read() if hasattr(value, "read") else value)
    # 1 つの原文は 400 字ごとの断片に分かれて返る。最初に出た断片の順位を原文の順位にする。
    ids = list(dict.fromkeys(int(c["source"]["source_key"]["ID"]) for c in found["chunks"]))
    rows = _sources(connection, head, ids)
    relations = found.get("relationships") or ()
    return GraphHits(
        [rows[key] for key in ids if key in rows],
        list(dict.fromkeys(int(e["entity_id"]) for e in found.get("entities") or ())),
        {int(r["relationship_id"]): str(r.get("relationship_summary") or "") for r in relations},
        {
            int(r["relationship_id"]): (int(r["source_entity_id"]), int(r["target_entity_id"]))
            for r in relations
        },
    )


def locate(
    connection: OracleConnectionProtocol, heads: Iterable[GraphHead], keys: Iterable[str]
) -> dict[str, set[int]]:
    """画面・履歴が持つノードの ID（KB と版を含むダイジェスト）を、KB ごとの番号に戻す。"""
    wanted = set(keys)
    found: dict[str, set[int]] = {}
    for head in heads:
        kb, build = head.knowledge_base_id, head.build_id
        rows = _fetch_all(
            connection,
            """SELECT node_id FROM rag_kb_graph_nodes
            WHERE knowledge_base_id=:kb AND build_id=:build""",
            {"kb": kb, "build": build},
        )
        numbers = {
            number
            for row in rows
            if item_key(kb, build, "n", number := _int_value(row["node_id"])) in wanted
        }
        if numbers:
            found[kb] = numbers
    return found


def locate_sources(
    connection: OracleConnectionProtocol, heads: Iterable[GraphHead], keys: Iterable[str]
) -> dict[str, tuple[GraphHead, GraphSource]]:
    """原文の ID を、構築のときに写した原文の行に戻す。"""
    wanted = set(keys)
    return {
        key: (head, source)
        for head in heads
        for source in _sources(connection, head).values()
        if (key := source_key(head, source)) in wanted
    }


def source_key(head: GraphHead, source: GraphSource) -> str:
    return item_key(
        head.knowledge_base_id,
        head.build_id,
        "s",
        source.document_id,
        source.chunk_set_id,
        source.chunk_id,
    )


@read_rows_per_round_trip(1000)
def walk(
    connection: OracleConnectionProtocol,
    head: GraphHead,
    starts: set[int],
    *,
    direction: Direction,
    hops: int,
    ends: set[int] | None = None,
    filters: Mapping[str, str],
) -> tuple[set[int], bool]:
    """起点から `hops` 段までのエンティティと、読み切れなかったか。

    `ends` があれば、同じ所へ戻らずに `hops` 段以内でそこへ着く経路に載るものだけにする。
    余分なものを返すと、読み直した図で経路を探すときの上限を使ってしまう。

    1 段ずつ `GRAPH_TABLE` で広げ、今読めないエンティティと関係を `WHERE` で除いてから数える
    （#7221）。何段もの経路を 1 文で並べると、除くものが多いときに数で早く止まれず、合成の
    2,000 ノードの Graph でも 3 段で 12 秒を超えた。
    """
    if type(hops) is not int or not 1 <= hops <= 4:
        raise ValueError("たどる段数を確認できません。")
    name = property_graph(head.name)
    if not _fetch_one(
        connection,
        "SELECT 1 AS found FROM user_property_graphs WHERE graph_name=:name",
        {"name": name},
    ):
        raise GraphRebuildRequired
    kb, build = head.knowledge_base_id, head.build_id
    # 型の一覧に無いために公開しなかったものも、Oracle の表には残っている。表の全部から
    # 読めるものを引く（読める方を `IN` で渡すと、開発の ADB では 1 段でも数秒かかった）。
    nodes = readable_items(
        connection,
        kb,
        build,
        filters,
        "node",
        missing_from=f'SELECT entity_id AS id FROM "AI$GRAPH$ENT_{head.name}"',
    )
    edges = readable_items(
        connection,
        kb,
        build,
        filters,
        "edge",
        missing_from=f'SELECT relationship_id AS id FROM "AI$GRAPH$REL_{head.name}"',
    )
    hidden = {"nodes": json.dumps(nodes), "edges": json.dumps(edges)}
    ids = "SELECT id FROM JSON_TABLE(:{},'$[*]' COLUMNS (id NUMBER PATH '$'))"

    def spread(
        origins: set[int], direction: Direction, last: int, back: Mapping[int, int] | None = None
    ) -> tuple[dict[int, int], dict[int, set[int]]]:
        """起点からの距離と、たどった隣。`back` があれば、終点まで段数に収まるものだけ。"""
        left, right = {"out": ("-", "->"), "in": ("<-", "-"), "both": ("-", "-")}[direction]
        frontier = origins.difference(nodes)
        depth = dict.fromkeys(frontier, 0)
        links: dict[int, set[int]] = defaultdict(set)
        for length in range(1, last + 1):
            # 隣は、返す数を超えたらそれより遠くを読まない。
            if not frontier or (ends is None and len(depth) > _MAX_REACHED):
                break
            rows = _fetch_all(
                connection,
                f"""SELECT DISTINCT origin,target FROM GRAPH_TABLE ("{name}"
                MATCH (a IS entity){left}[r IS relation]{right}(b IS entity)
                COLUMNS (a.entity_id AS origin,r.relationship_id AS relation,
                    b.entity_id AS target))
                WHERE origin IN ({ids.format("origins")})
                    AND target NOT IN ({ids.format("nodes")})
                    AND relation NOT IN ({ids.format("edges")})""",
                {"origins": json.dumps(sorted(frontier)), **hidden},
            )
            for row in rows:
                target = _int_value(row["target"])
                if back is None or back.get(target, hops) + length <= hops:
                    links[_int_value(row["origin"])].add(target)
            frontier = set().union(*(links[number] for number in frontier)) - depth.keys()
            depth.update(dict.fromkeys(frontier, length))
        return depth, links

    if ends is None:
        distance, _ = spread(starts, direction, hops)
        near = sorted(distance, key=lambda number: (distance[number], number))
        return starts | set(near[:_MAX_REACHED]), len(near) > _MAX_REACHED

    opposite: dict[Direction, Direction] = {"out": "in", "in": "out", "both": "both"}
    back, _ = spread(ends, opposite[direction], hops - 1)
    _, links = spread(starts, direction, hops, back)
    within = [{number for number, far in back.items() if far <= left} for left in range(hops)]

    def paths(path: tuple[int, ...], left: int) -> Iterator[tuple[int, ...]]:
        """同じ所へ戻らず、ちょうど `left` 段で終点に着く経路。"""
        if not left:
            yield path
            return
        for number in sorted(links.get(path[-1], set()) & within[left - 1]):
            # 終点を途中で通ると着けない。両端に共通の隣が多いと、その枝だけで 2 乗に増える。
            if number not in path and (left == 1 or number not in ends):
                yield from paths((*path, number), left - 1)

    found = set(starts)
    truncated = False
    for length in range(1, hops + 1):
        for count, path in enumerate(
            path for start in sorted(starts) for path in paths((start,), length)
        ):
            if count >= _MAX_REACHED:
                truncated = True
                break
            found.update(path)
    return found, truncated
