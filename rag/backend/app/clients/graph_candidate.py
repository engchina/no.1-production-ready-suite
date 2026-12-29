"""専用接続で KB の原文から未公開の候補を作る。DDL は暗黙にコミットする。"""

import json
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.clients.graph_candidate_cleanup import (
    CandidateUnconfirmed,
    property_graph,
    reserve_candidate,
)
from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_source_evidence import (
    GraphSourceRow,
    GraphSourceScope,
    graph_text,
    verify_graph_fragment,
)
from app.schemas.document import DocumentChunkView


@dataclass(frozen=True)
class Candidate:
    name: str
    scope: GraphSourceScope
    fragments: int
    entities: int
    relationships: int
    # 差分の反映で、抽出に失敗した断片がある原文の行。
    failed: frozenset[int] = frozenset()


class CandidateError(RuntimeError):
    def __init__(self, code: str, name: str) -> None:
        super().__init__(code)
        self.name = name


def _read(value: Any) -> Any:
    return value.read() if hasattr(value, "read") else value


def _counts(status: dict[str, Any], name: str, *, partial: bool = False) -> tuple[int, int, int]:
    """`partial` なら、断片の抽出の失敗だけを許す（差分の反映。#7325）。"""
    failures = (
        "failed_llm_extraction_count",
        "failed_llm_summary_count",
        "failed_dml_work_count",
        "failed_chunk_embedding_count",
        "failed_graph_embedding_count",
    )
    graph = status.get("graph")
    allowed = {"failed_llm_extraction_count"} if partial else set()
    if (
        status.get("kg_status") not in (("READY", "READY_PARTIAL") if partial else ("READY",))
        or not isinstance(graph, dict)
        or any(status.get(key) != 0 for key in failures if key not in allowed)
        or any(
            value != 0
            for key, value in status.items()
            if key.startswith("failed_") and key not in allowed
        )
    ):
        raise CandidateError("incomplete", name)
    counts = [graph.get(key) for key in ("chunk_count", "entity_count", "relationship_count")]
    if any(type(n) is not int or n < 0 for n in counts) or not counts[0]:
        raise CandidateError("counts", name)
    return graph["chunk_count"], graph["entity_count"], graph["relationship_count"]


def _covers(text: str, fragments: Sequence[str]) -> bool:
    """断片を順に並べると本文の全部になるか。句の欠落や重複も拒否する。

    Oracle は区切りの位置の改行を断片に含めない。空白だけの差は許す（#7018）。
    """
    offset = 0
    for fragment in fragments:
        start = text.find(fragment, offset)
        if start < 0 or text[offset:start].strip():
            return False
        offset = start + len(fragment)
    return not text[offset:].strip()


def _verify(
    cursor: Any,
    name: str,
    scope: GraphSourceScope,
    rows: Mapping[int, GraphSourceRow],
    chunks: Mapping[int, DocumentChunkView],
    *,
    partial: bool = False,
) -> Candidate:
    """原文の行と断片を照合する。行の番号は、差分の反映の後は続きとは限らない。"""
    cursor.execute(
        """SELECT json_serialize(dbms_ai_graphrag.get_knowledge_graph_status(
        kg_name=>:1) returning clob) FROM dual""",
        [name],
    )
    fragments, entities, relationships = _counts(
        json.loads(_read(cursor.fetchone()[0])), name, partial=partial
    )
    cursor.execute(f"""SELECT json_serialize(json(doc_key) returning clob),chunk_text,status,
        source_id,vector_dimension_count(chunk_embedding)
        FROM "AI$GRAPH$CH_{name}" ORDER BY chunk_pk""")
    pieces: dict[int, list[str]] = {row_id: [] for row_id in rows}
    failed: set[int] = set()
    count = 0
    for key, text, state, source_id, dimensions in cursor:
        doc_key = json.loads(_read(key))
        row_id = scope.row_id(doc_key)
        if (
            not row_id
            or row_id not in rows
            or source_id != scope.source_id
            or not ((state == "GRAPH_APPLIED" and dimensions) or (partial and state == "FAILED"))
        ):
            raise CandidateError("fragment", name)
        if state == "FAILED":
            failed.add(row_id)
        row = rows[row_id]
        fragment = _read(text)
        pieces[row_id].append(fragment)
        if (
            verify_graph_fragment(
                scope=scope,
                doc_key=doc_key,
                fragment=fragment,
                source=row,
                current_chunk_set_id=row.chunk_set_id,
                current=chunks[row_id],
            )
            is None
        ):
            raise CandidateError("evidence", name)
        count += 1
    # 表記をそろえる前に構築した行は、差分を反映した後も原文のままの断片を持つ（D-7423）。
    if count != fragments or not all(
        _covers(graph_text(chunks[row_id].text), found) or _covers(chunks[row_id].text, found)
        for row_id, found in pieces.items()
    ):
        raise CandidateError("coverage", name)
    for table, link, column, expected in (
        ("ENT", "CE", "entity", entities),
        ("REL", "CR", "relationship", relationships),
    ):
        endpoints = ""
        if table == "REL":
            endpoints = f"""OR NOT EXISTS (SELECT 1 FROM "AI$GRAPH$ENT_{name}" e
                WHERE e.entity_id = t.source_entity_id)
                OR NOT EXISTS (SELECT 1 FROM "AI$GRAPH$ENT_{name}" e
                WHERE e.entity_id = t.target_entity_id)"""
        # CLEAN でない説明には、もう無い原文の内容が残っていることがある（#7325）。
        cursor.execute(f"""SELECT count(*), count(CASE WHEN t.{column}_embedding IS NULL
            OR t.summary_state<>'CLEAN'
            OR NOT EXISTS (SELECT 1 FROM "AI$GRAPH${link}_{name}" m
                JOIN "AI$GRAPH$CH_{name}" c ON c.chunk_pk=m.chunk_pk
                WHERE m.{column}_id=t.{column}_id) {endpoints} THEN 1 END)
            FROM "AI$GRAPH${table}_{name}" t""")
        if tuple(cursor.fetchone()) != (expected, 0):
            raise CandidateError("support", name)
    return Candidate(name, scope, fragments, entities, relationships, frozenset(failed))


def create_property_graph(cursor: Any, name: str) -> None:
    """つながりをたどる GRAPH_TABLE の定義。データは写さず、Graph の表をそのまま使う。"""
    cursor.execute(f"""CREATE PROPERTY GRAPH "{property_graph(name)}"
        VERTEX TABLES ("AI$GRAPH$ENT_{name}" AS entity KEY (entity_id)
            LABEL entity PROPERTIES (entity_id,entity_title,entity_type))
        EDGE TABLES ("AI$GRAPH$REL_{name}" AS relation KEY (relationship_id)
            SOURCE KEY (source_entity_id) REFERENCES entity (entity_id)
            DESTINATION KEY (target_entity_id) REFERENCES entity (entity_id)
            LABEL relation PROPERTIES (relationship_id,relationship_type))""")


def build_candidate(
    connection: Any,
    *,
    tenant_id_hash: str | None,
    knowledge_base_id: str,
    build_id: str,
    lease_token: str,
    versions: Mapping[tuple[str, str], int],
    chunks: Sequence[DocumentChunkView],
    config: GraphBuildConfig,
    generation: Mapping[str, Any],
    embedding: Mapping[str, Any],
) -> Candidate:
    """KB 全体の原文から、公開前の候補を作る。"""
    # 同じ文書に複数の有効な解析結果がある。文書だけをキーにすると原文を落とす。
    keys: list[tuple[str, str]] = []
    for chunk in chunks:
        version = chunk.metadata.get("chunk_set_id")
        if not isinstance(version, str) or not version.strip():
            raise CandidateError("manifest", "")
        keys.append((chunk.document_id, version))
    if (
        not versions
        or any(type(n) is not int or n <= 0 for n in versions.values())
        or Counter(keys) != versions
        or len({(key, c.chunk_id) for key, c in zip(keys, chunks, strict=True)}) != len(chunks)
    ):
        raise CandidateError("manifest", "")
    params: dict[str, Any] = {
        "chunk_params": dict(
            by="characters", max="400", overlap="0", split="recursively", normalize="none"
        ),
        "llm_generate_params": dict(generation),
        "embedding_params": dict(embedding),
        "language": config.language or "Japanese",
        # 原文の表の変更を取り込む常駐ジョブの間隔（#7325）。
        "dml_repeat_interval": "freq=MINUTELY; interval=1",
    }
    if config.entity_type_list is not None:
        params["entity_type_list"] = config.entity_type_list
    payload = json.dumps(params, ensure_ascii=False)
    with (
        reserve_candidate(
            connection,
            tenant_id_hash=tenant_id_hash,
            knowledge_base_id=knowledge_base_id,
            build_id=build_id,
            lease_token=lease_token,
        ) as reservation,
        connection.cursor() as cursor,
    ):
        name = reservation.name
        source = name + "_S"
        cursor.execute("SELECT user FROM dual")
        # 単一の原文表から新規構築した場合のみを対象にする。
        scope = GraphSourceScope(
            tenant_id_hash, knowledge_base_id, build_id, cursor.fetchone()[0], source, 1
        )
        rows = [
            GraphSourceRow.capture(scope, i, keys[i - 1][1], c) for i, c in enumerate(chunks, 1)
        ]
        # 差分で足す行には、消した行の番号を使い回さない。公開した根拠が番号で原文を引くため、
        # 使い回すと別の文書の権限で読めてしまう（#7325）。
        cursor.execute(f"""CREATE TABLE {source} (
            id NUMBER GENERATED BY DEFAULT AS IDENTITY (START WITH {len(rows) + 1}) PRIMARY KEY,
            content CLOB NOT NULL,
            document_id VARCHAR2(256) NOT NULL, chunk_set_id VARCHAR2(256) NOT NULL,
            chunk_id VARCHAR2(256) NOT NULL, element_ids CLOB NOT NULL,
            text_sha256 CHAR(64) NOT NULL)""")
        reservation.record_source()
        requested = False
        created = False
        try:
            cursor.executemany(
                f"INSERT INTO {source} VALUES (:1,:2,:3,:4,:5,:6,:7)",
                [
                    (
                        r.row_id,
                        graph_text(c.text),
                        r.document_id,
                        r.chunk_set_id,
                        r.chunk_id,
                        json.dumps(r.element_ids),
                        r.text_sha256,
                    )
                    for r, c in zip(rows, chunks, strict=True)
                ],
            )
            connection.commit()
            reservation.check_lease()
            requested = True
            cursor.execute(
                """BEGIN dbms_ai_graphrag.create_knowledge_graph(
                kg_name=>:1,source_name=>:2,source_column=>'CONTENT',params=>json(:3),
                graph_type=>'TEXTUAL',dml_maintenance=>true,
                model_failure_policy=>'CONTINUE'); END;""",
                [name, source, payload],
            )
            created = True
            result = _verify(
                cursor, name, scope, dict(enumerate(rows, 1)), dict(enumerate(chunks, 1))
            )
            create_property_graph(cursor, name)
            reservation.check_lease()
            return result
        except Exception as exc:
            if requested and not created:
                # 応答がなくても DB 側で作成済みの可能性がある。原文表も照合のため残す。
                raise CandidateError("creation_unknown", name) from None
            # 終了状態と原文表の所有権を再確認できる回収処理だけが削除する。
            if isinstance(exc, (CandidateError, CandidateUnconfirmed)):
                raise
            raise CandidateError("oracle", name) from None
