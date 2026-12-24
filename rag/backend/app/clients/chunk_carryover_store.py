"""再処理の前後で本文が同じ chunk を hash の完全一致で対応付ける Oracle の読み書き（#4169）。

清掃は旧版の chunk の行を消すので、消す前に chunk の ID と本文の SHA-256 だけを
``rag_retired_chunk_hashes`` に写す（本文は持たない）。旧版の引用は、文書の今の版で hash が
一致する chunk が 1 件だけのときに、その chunk で開く。

対応の根拠は完全一致だけで、文字の近さや位置では推測しない。旧版の中か今の版の中に同じ本文が
2 か所以上あると、引用した箇所を決められないので対応付けない。
"""

from __future__ import annotations

import hashlib

from app.clients.oracle import (
    _NATIVE_SCOPE_JOINS,
    _NOT_DOCUMENT_SUMMARY_CHUNK_SQL,
    _SEARCH_HIT_COLUMNS,
    OracleClient,
    OracleConnectionProtocol,
    _execute,
    _int_value,
    _oracle_access_predicate_sql,
    _oracle_retrieval_where,
    _render_sql,
    _retrieved_chunk_from_row,
    _with_tenant_bind,
)
from app.schemas.document import ChunkSetDiff
from app.schemas.search import INCLUDE_SUPERSEDED_FILTER_KEY, RetrievedChunk

# 分割が chunk に記録した、保存した本文（chunk_text）の SHA-256。
_TEXT_HASH_SQL = "JSON_VALUE(c.metadata_json, '$.text_sha256' RETURNING VARCHAR2(64))"


def record_retired_chunk_hashes(
    connection: OracleConnectionProtocol, *, recipe_id: str, chunk_set_id: str
) -> None:
    """消す版の chunk の ID と本文の hash を写す（消す transaction の中で、消す前に呼ぶ）。

    同じ版の中で本文が同じ chunk と hash の無い chunk は、対応付けに使えないので写さない。
    """
    _execute(
        connection,
        f"""
        INSERT INTO rag_retired_chunk_hashes (chunk_id, document_id, recipe_id, content_sha256)
        SELECT chunk_id, document_id, :recipe_id, content_sha256
        FROM (
            SELECT chunk_id, document_id, content_sha256,
                COUNT(*) OVER (PARTITION BY content_sha256) AS same_text_count
            FROM (
                SELECT c.chunk_id, c.document_id, {_TEXT_HASH_SQL} AS content_sha256
                FROM rag_chunks c
                WHERE c.chunk_set_id = :chunk_set_id
            )
            WHERE content_sha256 IS NOT NULL
        )
        WHERE same_text_count = 1
        """,
        {"recipe_id": recipe_id, "chunk_set_id": chunk_set_id},
    )


class ChunkCarryoverStore:
    """対応付けの読み取り（OracleClient の接続を使う）。"""

    def __init__(self, oracle: OracleClient | None = None) -> None:
        self._oracle = oracle or OracleClient()

    async def carried_over_chunk(self, document_id: str, chunk_id: str) -> RetrievedChunk | None:
        """清掃で消えた ``chunk_id`` と本文が同じ、今の版の chunk。1 件に決まらなければ None。

        ``retrievable_chunk`` と同じ見え方の条件で探す。見えない一致は一致なしと同じ None になる。
        同じレシピの版を先に見て、一致が無いときだけ文書のほかのレシピの版を見る。
        """
        retired = await self._oracle._fetch_one(
            """
            SELECT recipe_id, content_sha256 FROM rag_retired_chunk_hashes
            WHERE chunk_id = :chunk_id AND document_id = :document_id
            """,
            {"chunk_id": chunk_id, "document_id": document_id},
        )
        if retired is None:
            return None
        content_sha256 = str(retired["content_sha256"])
        where_sql, binds = _oracle_retrieval_where(
            {INCLUDE_SUPERSEDED_FILTER_KEY: "true"}, effective_period=False
        )
        rows = await self._oracle._fetch_all(
            _render_sql(
                """
            SELECT
                {columns},
                0 AS score
            {scope_joins}
            WHERE {where_sql}
              AND c.document_id = :read_document_id
              AND {text_hash} = :content_sha256
            ORDER BY CASE WHEN cs.recipe_id = :retired_recipe_id THEN 0 ELSE 1 END, c.chunk_id
            FETCH FIRST 2 ROWS ONLY
            """,
                columns=_SEARCH_HIT_COLUMNS,
                scope_joins=_NATIVE_SCOPE_JOINS,
                where_sql=where_sql,
                text_hash=_TEXT_HASH_SQL,
            ),
            {
                **binds,
                "read_document_id": document_id,
                "content_sha256": content_sha256,
                "retired_recipe_id": str(retired["recipe_id"]),
            },
        )
        same_recipe = [row for row in rows if row.get("recipe_id") == retired["recipe_id"]]
        candidates = same_recipe or rows
        if len(candidates) != 1:
            return None
        chunk = _retrieved_chunk_from_row(candidates[0])
        # 記録した hash ではなく、返す本文そのもので一致を確かめる。
        if hashlib.sha256(chunk.text.encode("utf-8")).hexdigest() != content_sha256:
            return None
        return chunk

    async def chunk_set_diff(
        self,
        document_id: str,
        recipe_id: str,
        *,
        base_chunk_set_id: str,
        target_chunk_set_id: str,
    ) -> ChunkSetDiff | None:
        """同じレシピの 2 つの版の、chunk の本文の差の件数。どちらかの版が無ければ None。

        同じ本文が複数あれば数の差も数える。hash の無い chunk は同じと数えず、``comparable`` を
        False にする。文書全体の要約の chunk は切替の後に入れるので、どちらの版でも数えない。
        """
        binds: dict[str, object] = {
            "base_chunk_set_id": base_chunk_set_id,
            "target_chunk_set_id": target_chunk_set_id,
        }
        found = await self._oracle._fetch_all(
            _render_sql(
                """
            SELECT cs.chunk_set_id
            FROM rag_chunk_sets cs
            JOIN rag_documents d ON d.document_id = cs.document_id
            WHERE cs.document_id = :document_id
              AND cs.recipe_id = :recipe_id
              AND cs.chunk_set_id IN (:base_chunk_set_id, :target_chunk_set_id)
              AND {access_predicate}
            """,
                access_predicate=_oracle_access_predicate_sql(alias="d"),
            ),
            _with_tenant_bind({**binds, "document_id": document_id, "recipe_id": recipe_id}),
        )
        if {str(row["chunk_set_id"]) for row in found} != {base_chunk_set_id, target_chunk_set_id}:
            return None
        row = await self._oracle._fetch_one(
            f"""
            SELECT
                NVL(SUM(GREATEST(target_count - base_count, 0)), 0) AS added,
                NVL(SUM(GREATEST(base_count - target_count, 0)), 0) AS removed,
                NVL(SUM(LEAST(base_count, target_count)), 0) AS unchanged,
                NVL(SUM(hash_missing), 0) AS hash_missing
            FROM (
                SELECT
                    MAX(hash_missing) AS hash_missing,
                    COUNT(CASE WHEN chunk_set_id = :base_chunk_set_id THEN 1 END) AS base_count,
                    COUNT(CASE WHEN chunk_set_id = :target_chunk_set_id THEN 1 END) AS target_count
                FROM (
                    SELECT c.chunk_set_id, NVL({_TEXT_HASH_SQL}, c.chunk_id) AS text_key,
                        CASE WHEN {_TEXT_HASH_SQL} IS NULL THEN 1 ELSE 0 END AS hash_missing
                    FROM rag_chunks c
                    WHERE c.chunk_set_id IN (:base_chunk_set_id, :target_chunk_set_id)
                      AND {_NOT_DOCUMENT_SUMMARY_CHUNK_SQL}
                )
                GROUP BY text_key
            )
            """,
            binds,
        )
        counts = row or {}
        return ChunkSetDiff(
            base_chunk_set_id=base_chunk_set_id,
            target_chunk_set_id=target_chunk_set_id,
            added=_int_value(counts.get("added", 0)),
            removed=_int_value(counts.get("removed", 0)),
            unchanged=_int_value(counts.get("unchanged", 0)),
            comparable=not _int_value(counts.get("hash_missing", 0)),
        )


def retired_chunk_hash_schema_sql() -> str:
    """版に FK を張らない（版の行が消えた後に使う）。文書・レシピの削除では一緒に消える。"""
    return """
CREATE TABLE rag_retired_chunk_hashes (
    chunk_id       VARCHAR2(128) PRIMARY KEY,
    document_id    VARCHAR2(64) NOT NULL,
    recipe_id      VARCHAR2(64) NOT NULL,
    content_sha256 CHAR(64) NOT NULL,
    recorded_at    TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT rag_retired_chunk_hashes_doc_fk
        FOREIGN KEY (document_id) REFERENCES rag_documents (document_id) ON DELETE CASCADE,
    CONSTRAINT rag_retired_chunk_hashes_rcp_fk
        FOREIGN KEY (recipe_id) REFERENCES rag_document_recipes (recipe_id) ON DELETE CASCADE
);

CREATE INDEX rag_retired_chunk_hashes_doc_idx
    ON rag_retired_chunk_hashes (document_id);

CREATE INDEX rag_retired_chunk_hashes_rcp_idx
    ON rag_retired_chunk_hashes (recipe_id);
""".strip()
