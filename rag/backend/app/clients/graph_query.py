"""公開中の Graph を Oracle の公式の機能で探す（D-7164）。返すのは候補の ID だけ。

質問は `QUERY_KNOWLEDGE_GRAPH`、隣の展開と 2 点間の経路は構築のときに作ったプロパティ・グラフへの
`GRAPH_TABLE` で探す。今も読めるかは、呼び出し側が ID を読み直して確かめる。
"""

import json
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any, Literal

import oracledb

from app.clients.graph_candidate_cleanup import property_graph
from app.clients.graph_config_store import _settings
from app.clients.oracle import OracleConnectionProtocol, _fetch_all, _fetch_one, _int_value
from app.rag.graph_search import item_key

# チャット・画面・MCP で同じ件数にする。件数を渡さないと、関数は関係を返さない（実機で確認）。
_TOPK = {"topk_entities": 10, "topk_relationships": 20}
# 1 回の `GRAPH_TABLE` で読む経路の数。読めない関係はこの後で外れる。
_MAX_WALKS = 2000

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
    """関数が返した順の ID。`entities` は見つかった関係の両端を含む。"""

    sources: list[GraphSource]
    entities: list[int]
    # 関係の番号 → 抽出のときにモデルが書いた短い説明。型を決めない構築では関係の型が無い。
    relations: dict[int, str]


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
        _int_value(row["id"]): GraphSource(
            str(row["document_id"]),
            str(row["chunk_set_id"]),
            str(row["chunk_id"]),
            str(row["text_sha256"]),
        )
        for row in _fetch_all(
            connection,
            f"SELECT id,document_id,chunk_set_id,chunk_id,text_sha256 FROM {head.name}_S{where}",
            {} if ids is None else {"ids": json.dumps(ids)},
        )
    }


def query_graph(
    connection: OracleConnectionProtocol, head: GraphHead, question: str, *, limit: int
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
                "params": json.dumps({"topk_chunks": limit, **_TOPK}),
            },
        )
        value = out.getvalue()
    found = json.loads(value.read() if hasattr(value, "read") else value)
    # 1 つの原文は 400 字ごとの断片に分かれて返る。最初に出た断片の順位を原文の順位にする。
    ids = list(dict.fromkeys(int(c["source"]["source_key"]["ID"]) for c in found["chunks"]))
    rows = _sources(connection, head, ids)
    entities = [int(e["entity_id"]) for e in found.get("entities") or ()]
    relations = found.get("relationships") or ()
    ends = [int(r[key]) for r in relations for key in ("source_entity_id", "target_entity_id")]
    return GraphHits(
        [rows[key] for key in ids if key in rows],
        list(dict.fromkeys([*entities, *ends])),
        {int(r["relationship_id"]): str(r.get("relationship_summary") or "") for r in relations},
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


def with_same_names(
    connection: OracleConnectionProtocol, head: GraphHead, nodes: Iterable[int]
) -> set[int]:
    """同じ名前と型のノードを足す。図では、同じ原文の重複を 1 つにまとめて出す。"""
    rows = _fetch_all(
        connection,
        """SELECT DISTINCT o.node_id FROM rag_kb_graph_nodes s
        JOIN JSON_TABLE(:ids,'$[*]' COLUMNS (id NUMBER PATH '$')) x ON x.id=s.node_id
        JOIN rag_kb_graph_nodes o
            ON o.knowledge_base_id=s.knowledge_base_id AND o.build_id=s.build_id
            AND JSON_VALUE(o.node_json,'$.title' RETURNING VARCHAR2(4000))
                =JSON_VALUE(s.node_json,'$.title' RETURNING VARCHAR2(4000))
            AND DECODE(JSON_VALUE(o.node_json,'$.type_name'),
                JSON_VALUE(s.node_json,'$.type_name'),1,0)=1
        WHERE s.knowledge_base_id=:kb AND s.build_id=:build""",
        {
            "ids": json.dumps(sorted(nodes)),
            "kb": head.knowledge_base_id,
            "build": head.build_id,
        },
    )
    return {_int_value(row["node_id"]) for row in rows}


def adjacent(
    connection: OracleConnectionProtocol, head: GraphHead, nodes: Iterable[int]
) -> set[int]:
    """関係で直接つながるノード。"""
    chosen = "SELECT id FROM JSON_TABLE(:ids,'$[*]' COLUMNS (id NUMBER PATH '$'))"
    rows = _fetch_all(
        connection,
        f"""SELECT source_id,target_id FROM rag_kb_graph_edges
        WHERE knowledge_base_id=:kb AND build_id=:build
            AND (source_id IN ({chosen}) OR target_id IN ({chosen}))""",
        {
            "ids": json.dumps(sorted(nodes)),
            "kb": head.knowledge_base_id,
            "build": head.build_id,
        },
    )
    return {_int_value(row[key]) for row in rows for key in ("source_id", "target_id")}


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


def has_undirected(connection: OracleConnectionProtocol, head: GraphHead) -> bool:
    """「向きを区別しない」関係の種類があるか。プロパティ・グラフは格納した向きしか持たない。"""
    row = _fetch_one(
        connection,
        """SELECT c.revision,c.config_json,c.config_digest FROM rag_kb_graph_builds b
        JOIN rag_kb_graph_configs c
            ON c.knowledge_base_id=b.knowledge_base_id AND c.revision=b.config_revision
        WHERE b.knowledge_base_id=:kb AND b.build_id=:build""",
        {"kb": head.knowledge_base_id, "build": head.build_id},
    )
    return row is not None and any(not t.directed for t in _settings(row).config.relation_types)


def walk(
    connection: OracleConnectionProtocol,
    head: GraphHead,
    starts: set[int],
    *,
    direction: Direction,
    hops: int,
    ends: set[int] | None = None,
) -> tuple[set[int], bool]:
    """起点から（`ends` があればそこまで）`hops` 段までに通るエンティティと、読み切れなかったか。"""
    if type(hops) is not int or not 1 <= hops <= 4:
        raise ValueError("たどる段数を確認できません。")
    name = property_graph(head.name)
    if not _fetch_one(
        connection,
        "SELECT 1 AS found FROM user_property_graphs WHERE graph_name=:name",
        {"name": name},
    ):
        raise GraphRebuildRequired
    left, right = {"out": ("-", "->"), "in": ("<-", "-"), "both": ("-", "-")}[direction]
    ids = "SELECT id FROM JSON_TABLE(:{},'$[*]' COLUMNS (id NUMBER PATH '$'))"
    binds = {"starts": json.dumps(sorted(starts))}
    if ends is not None:
        binds["ends"] = json.dumps(sorted(ends))
    found = set(starts)
    truncated = False
    # 段ごとに固定の形で読み、途中のエンティティもすべて返す。同じ所へ戻る経路は読まない。
    for length in range(1, hops + 1):
        steps = "".join(
            f"{left}[r{i} IS relation]{right}(v{i} IS entity)" for i in range(1, length + 1)
        )
        columns = ",".join(f"v{i}.entity_id AS n{i}" for i in range(length + 1))
        where = [f"n0 IN ({ids.format('starts')})"]
        if ends is not None:
            where.append(f"n{length} IN ({ids.format('ends')})")
        where += [f"n{i}<>n{j}" for j in range(1, length + 1) for i in range(j)]
        rows = _fetch_all(
            connection,
            f"""SELECT * FROM GRAPH_TABLE ("{name}"
                MATCH (v0 IS entity){steps} COLUMNS ({columns}))
                WHERE {" AND ".join(where)} FETCH FIRST {_MAX_WALKS + 1} ROWS ONLY""",
            binds,
        )
        truncated |= len(rows) > _MAX_WALKS
        for row in rows[:_MAX_WALKS]:
            found.update(_int_value(row[f"n{i}"]) for i in range(length + 1))
    return found, truncated
