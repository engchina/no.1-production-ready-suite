"""開始位置の帰属と、跨るChunkの重複除去を実Oracle SQLで確認する。"""

from typing import Any
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient
from app.rag.chunking import Chunk, ChunkMetadata
from tests.test_answer_scope_oracle import _indexed_document


@pytest.mark.usefixtures("oracle_db")
async def test_chunk_window_uses_start_page_and_first_element() -> None:
    oracle = OracleClient()
    document_id = await _indexed_document(
        oracle,
        file_name=f"synthetic-{uuid4().hex}.txt",
        chunks=[
            Chunk(
                index=0,
                text="最初の要素から次の要素まで",
                start_offset=0,
                end_offset=20,
                metadata={
                    "element_ids": "first,second",
                    "page_start": 1,
                    "page_end": 2,
                },
            ),
            Chunk(
                index=1,
                text="次の要素",
                start_offset=20,
                end_offset=25,
                metadata={"element_ids": "second", "page_start": 2, "page_end": 2},
            ),
        ],
    )
    recipe = (await oracle.list_document_recipes(document_id))[0]
    chunk_set = str(recipe["active_chunk_set_id"])
    revision = "synthetic-extraction"
    await oracle.upsert_document_extraction_artifact(
        document_id=document_id,
        extraction_recipe_id=revision,
        source_sha256=None,
        status="materialized",
        extraction={
            "elements": [
                {"element_id": "first", "page_number": 1},
                {"element_id": "second", "page_number": 2},
            ]
        },
    )
    await oracle.upsert_chunk_set(
        chunk_set_id=chunk_set, document_id=document_id, extraction_recipe_id=revision
    )
    scopes: list[dict[str, Any]] = [{"page": 2}, {"scope_element_ids": ["second"]}]
    for kwargs in scopes:
        chunks, total = await oracle.list_chunk_set_chunk_window(
            chunk_set, extraction_recipe_id=revision, **kwargs
        )
        assert total == 1
        assert chunks[0].chunk_index == 1
    chunks, total = await oracle.list_chunk_set_chunk_window(
        chunk_set, extraction_recipe_id=revision, scope_element_ids=[]
    )
    assert total == 0 and chunks == []


@pytest.mark.usefixtures("oracle_db")
async def test_chunk_window_scopes_one_element_by_recorded_rows() -> None:
    """1 つの要素の表は、分割が記録した行の番号で表示範囲に所属させる（#4100）。"""
    oracle = OracleClient()
    metadata_rows: list[ChunkMetadata] = [
        {"element_ids": "table", "table_data_row_start": 1},
        {"element_ids": "table", "table_data_row_start": 58},
        {"element_ids": "table"},
    ]
    starts = [0, 0, 5]
    document_id = await _indexed_document(
        oracle,
        file_name=f"synthetic-{uuid4().hex}.csv",
        chunks=[
            Chunk(
                index=index,
                text=f"合成の行{index}",
                start_offset=starts[index],
                end_offset=starts[index] + 5,
                metadata=metadata,
            )
            for index, metadata in enumerate(metadata_rows)
        ],
    )
    recipe = (await oracle.list_document_recipes(document_id))[0]
    chunk_set = str(recipe["active_chunk_set_id"])
    revision = f"synthetic-{uuid4().hex}"
    await oracle.upsert_document_extraction_artifact(
        document_id=document_id,
        extraction_recipe_id=revision,
        source_sha256=None,
        status="materialized",
        extraction={"elements": [{"element_id": "table"}]},
    )
    await oracle.upsert_chunk_set(
        chunk_set_id=chunk_set, document_id=document_id, extraction_recipe_id=revision
    )

    async def indexes(
        row_start: int, row_end: int, *, at_start: bool, offsets: list[list[int]] | None = None
    ) -> list[int]:
        chunks, _ = await oracle.list_chunk_set_chunk_window(
            chunk_set,
            extraction_recipe_id=revision,
            scope_element_ids=["table"],
            scope_rows={
                "row_start": row_start,
                "row_end": row_end,
                "at_start": at_start,
                "offset_ranges": offsets or [],
            },
        )
        return [chunk.chunk_index for chunk in chunks]

    # 行の番号の無い Chunk は要素の開始の範囲にだけ所属する。
    assert await indexes(0, 57, at_start=True) == [0, 2]
    assert await indexes(58, 200, at_start=False) == [1]
    assert await indexes(0, -1, at_start=True) == [2]
    assert await indexes(0, -1, at_start=False) == []
    # 行の単位が無い要素は、分割が記録した本文の位置で所属させる。Chunk 2 は位置 5 から。
    assert await indexes(0, -1, at_start=False, offsets=[[3, 9]]) == [2]
    assert await indexes(0, -1, at_start=True, offsets=[[100, 200]]) == []


@pytest.mark.usefixtures("oracle_db")
async def test_unlocated_partition_keeps_unknown_ids_and_version_boundaries() -> None:
    from app.rag.request_context import (
        AuditRequestContext,
        reset_audit_request_context,
        set_audit_request_context,
    )

    oracle = OracleClient()
    metadata_rows: list[ChunkMetadata] = [
        {"element_ids": "first,second"},
        {"element_ids": "second"},
        {},
        {"element_ids": "unknown"},
    ]
    document_id = await _indexed_document(
        oracle,
        file_name=f"synthetic-{uuid4().hex}.txt",
        chunks=[
            Chunk(
                index=index,
                text=f"合成本文{index}",
                start_offset=0,
                end_offset=5,
                metadata=metadata,
            )
            for index, metadata in enumerate(metadata_rows)
        ],
    )
    recipe = (await oracle.list_document_recipes(document_id))[0]
    chunk_set = str(recipe["active_chunk_set_id"])
    revision = f"synthetic-{uuid4().hex}"
    await oracle.upsert_document_extraction_artifact(
        document_id=document_id,
        extraction_recipe_id=revision,
        source_sha256=None,
        status="materialized",
        extraction={"elements": [{"element_id": "first"}, {"element_id": "second"}]},
    )
    # 親抽出版が不明な旧 set では、ID の一致だけで位置を推測しない。
    assert await oracle.count_chunk_set_inspection_locations(
        chunk_set, extraction_recipe_id=revision
    ) == (4, 4, 0)
    await oracle.upsert_chunk_set(
        chunk_set_id=chunk_set, document_id=document_id, extraction_recipe_id=revision
    )
    assert await oracle.count_chunk_set_inspection_locations(
        chunk_set, extraction_recipe_id=revision
    ) == (4, 2, 0)
    located, total = await oracle.list_chunk_set_chunk_window(
        chunk_set, extraction_recipe_id=revision, scope_element_ids=["second"]
    )
    assert total == 1 and located[0].chunk_index == 1
    chunks, total = await oracle.list_chunk_set_chunk_window(
        chunk_set, extraction_recipe_id=revision, unlocated_only=True, offset=1, limit=1
    )
    assert total == 2 and [chunk.chunk_index for chunk in chunks] == [3]
    detail, _ = await oracle.list_chunk_set_chunk_window(
        chunk_set, extraction_recipe_id=revision, unlocated_only=True, chunk_id=chunks[0].chunk_id
    )
    assert detail[0].text == "合成本文3"
    assert await oracle.count_chunk_set_inspection_locations(
        chunk_set, extraction_recipe_id="different-revision"
    ) == (4, 4, 0)
    assert await oracle.count_chunk_set_inspection_locations(
        chunk_set, extraction_recipe_id=revision, location_unavailable=True
    ) == (4, 4, 0)
    token = set_audit_request_context(AuditRequestContext(allowed_document_ids=frozenset()))
    try:
        assert await oracle.count_chunk_set_inspection_locations(
            chunk_set, extraction_recipe_id=revision
        ) == (0, 0, 0)
        assert await oracle.list_chunk_set_chunk_window(
            chunk_set,
            extraction_recipe_id=revision,
            unlocated_only=True,
            chunk_id=chunks[0].chunk_id,
        ) == ([], 0)
    finally:
        reset_audit_request_context(token)


@pytest.mark.usefixtures("oracle_db")
@pytest.mark.parametrize("extended", [False, True])
async def test_derived_information_is_separate_from_unlocated(extended: bool) -> None:
    oracle = OracleClient()
    metadata: list[ChunkMetadata] = [
        {"element_ids": "a"},
        {"element_ids": "b"},
        {"element_ids": "c"},
        {"content_kind": "document_summary"},
    ]
    if extended:
        metadata.extend(
            [
                {"element_ids": "missing"},
                {
                    "content_kind": "section_summary",
                    "element_ids": "nav",
                    "nav_source_element_ids": "c,missing,a,c",
                },
                {"content_kind": "field", "field_source_element_id": "b"},
                {"extracted_field": True, "element_ids": "generated"},
            ]
        )
    doc = await _indexed_document(
        oracle,
        file_name=f"synthetic-{uuid4().hex}.txt",
        chunks=[
            Chunk(index=i, text=f"合成{i}", start_offset=0, end_offset=3, metadata=m)
            for i, m in enumerate(metadata)
        ],
    )
    recipe = (await oracle.list_document_recipes(doc))[0]
    chunk_set = str(recipe["active_chunk_set_id"])
    revision = f"synthetic-{uuid4().hex}"
    await oracle.upsert_document_extraction_artifact(
        document_id=doc,
        extraction_recipe_id=revision,
        source_sha256=None,
        status="materialized",
        extraction={
            "elements": [{"element_id": key, "page_number": i} for i, key in enumerate("abc", 1)]
        },
    )
    await oracle.upsert_chunk_set(
        chunk_set_id=chunk_set, document_id=doc, extraction_recipe_id=revision
    )
    counts = await oracle.count_chunk_set_inspection_locations(
        chunk_set, extraction_recipe_id=revision
    )
    assert counts == ((8, 1, 4) if extended else (4, 0, 1))
    original, total = await oracle.list_chunk_set_chunk_window(
        chunk_set, extraction_recipe_id=revision, scope_element_ids=list("abc")
    )
    assert total == len(original) == 3
    missing, _ = await oracle.list_chunk_set_chunk_window(
        chunk_set, extraction_recipe_id=revision, unlocated_only=True
    )
    assert [c.chunk_index for c in missing] == ([4] if extended else [])
    items, offset = await oracle.derived_inspection_window(
        chunk_set, extraction_recipe_id=revision, offset=0, limit=25
    )
    assert offset == 0 and items[0]["content_kind"] == "document_summary"
    assert not items[0]["sources"] and items[0]["source_total"] == 0
    if not extended:
        return
    assert items[1]["source_total"] == 3
    assert [s["element_id"] for s in items[1]["sources"]] == ["a", "c"]
    assert items[2]["sources"] == [{"element_id": "b", "page_number": 2, "ordinal": 2}]
    assert items[3]["sources"] == []
    selected, offset = await oracle.derived_inspection_window(
        chunk_set, extraction_recipe_id=revision, offset=0, limit=2, chunk_id=items[3]["chunk_id"]
    )
    assert offset == 2 and selected == items[2:]
    stale, _ = await oracle.derived_inspection_window(
        chunk_set, extraction_recipe_id="other", offset=0, limit=25
    )
    assert all(not c["sources"] for c in stale)
    from app.rag.request_context import (
        AuditRequestContext,
        reset_audit_request_context,
        set_audit_request_context,
    )

    token = set_audit_request_context(AuditRequestContext(allowed_document_ids=frozenset()))
    try:
        assert await oracle.derived_inspection_window(
            chunk_set,
            extraction_recipe_id=revision,
            offset=0,
            limit=25,
            chunk_id=items[1]["chunk_id"],
        ) == ([], 0)
        assert await oracle._inspection_sources(chunk_set, revision, {"a"}) == {}
    finally:
        reset_audit_request_context(token)
