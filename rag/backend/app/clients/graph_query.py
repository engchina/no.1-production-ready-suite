"""公開中の Graph を Oracle の `QUERY_KNOWLEDGE_GRAPH` で探し、元の chunk を順に返す。"""

import json
import re
from dataclasses import dataclass
from typing import Any

import oracledb

from app.clients.oracle import OracleConnectionProtocol, _fetch_all, _fetch_one, _int_value


@dataclass(frozen=True)
class GraphSource:
    """構築のときに写した原文の行。今も読めるかは呼び出し側が chunk を読み直して確かめる。"""

    document_id: str
    chunk_set_id: str
    chunk_id: str
    text_sha256: str


def query_graph(
    connection: OracleConnectionProtocol, knowledge_base_id: str, question: str, *, limit: int
) -> list[GraphSource]:
    """KB の Graph が無ければ空。`generate_answer` は、読めない原文も使うので使わない（#7164）。"""
    head = _fetch_one(
        connection,
        """SELECT b.graph_name FROM rag_kb_graph_heads h JOIN rag_kb_graph_builds b
            ON b.knowledge_base_id=h.knowledge_base_id AND b.build_id=h.build_id
        WHERE h.knowledge_base_id=:kb AND b.state='PUBLISHED'""",
        {"kb": knowledge_base_id},
    )
    if head is None:
        return []
    name = str(head["graph_name"])
    if not re.fullmatch(r"RAG_G_[0-9A-F]{20}", name):
        raise ValueError("Graph の名前を確認できません。")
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
                "name": name,
                "question": question,
                "params": json.dumps({"topk_chunks": limit}),
            },
        )
        value = out.getvalue()
    found = json.loads(value.read() if hasattr(value, "read") else value)
    # 1 つの原文は 400 字ごとの断片に分かれて返る。最初に出た断片の順位を原文の順位にする。
    ids = list(dict.fromkeys(int(c["source"]["source_key"]["ID"]) for c in found["chunks"]))
    rows = _fetch_all(
        connection,
        f"""SELECT id,document_id,chunk_set_id,chunk_id,text_sha256 FROM {name}_S
        WHERE id IN (SELECT x.id FROM JSON_TABLE(:ids,'$[*]' COLUMNS (id NUMBER PATH '$')) x)""",
        {"ids": json.dumps(ids)},
    )
    sources = {
        _int_value(row["id"]): GraphSource(
            str(row["document_id"]),
            str(row["chunk_set_id"]),
            str(row["chunk_id"]),
            str(row["text_sha256"]),
        )
        for row in rows
    }
    return [sources[key] for key in ids if key in sources]
