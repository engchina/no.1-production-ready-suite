"""清掃で消えた版の引用を、今の版の本文が同じ chunk で開く（#4169）。

SQL の条件は実 Oracle の ``test_chunk_carryover_oracle.py`` で確かめる。
"""

from __future__ import annotations

from collections.abc import Mapping
from hashlib import sha256
from typing import Any, cast

import pytest
from fastapi import HTTPException
from pr_backend_core.mcp import McpToolError

from app.api.routes import documents
from app.clients.chunk_carryover_store import ChunkCarryoverStore
from app.clients.oracle import OracleClient
from app.mcp import tools as mcp_tools
from app.rag.chunking import chunk_extraction_with_strategy
from app.rag.chunking_strategy import CHUNKING_STRATEGY_ORDER, ChunkingStrategyName
from app.schemas.document import ChunkSetDiff
from app.schemas.extraction import DocumentElement, StructuredExtraction
from app.schemas.search import RetrievedChunk
from app.security.permissions import ROUTE_PERMISSIONS

DOCUMENT = "doc-1"
OLD_CHUNK = "doc-1:old:0"
TEXT = "合成の原文です。"
HASH = sha256(TEXT.encode()).hexdigest()


def _row(chunk_id: str, recipe_id: str, text: str = TEXT) -> dict[str, object]:
    return {
        "document_id": DOCUMENT,
        "chunk_id": chunk_id,
        "chunk_text": text,
        "recipe_id": recipe_id,
        "chunk_set_id": "new",
        "metadata_json": '{"bbox": [1, 2, 3, 4], "page_start": 3}',
        "score": 0,
    }


class _Oracle:
    def __init__(self, rows: list[dict[str, object]], *, recorded: bool = True) -> None:
        self.rows = rows
        self.recorded = recorded
        self.binds: Mapping[str, object] = {}

    async def _fetch_one(
        self, statement: str, binds: Mapping[str, object]
    ) -> dict[str, object] | None:
        assert "rag_retired_chunk_hashes" in statement
        assert binds == {"chunk_id": OLD_CHUNK, "document_id": DOCUMENT}
        return {"recipe_id": "recipe-a", "content_sha256": HASH} if self.recorded else None

    async def _fetch_all(
        self, statement: str, binds: Mapping[str, object]
    ) -> list[dict[str, object]]:
        self.binds = binds
        return self.rows


async def _carried(oracle: _Oracle) -> RetrievedChunk | None:
    store = ChunkCarryoverStore(cast(OracleClient, oracle))
    return await store.carried_over_chunk(DOCUMENT, OLD_CHUNK)


@pytest.mark.parametrize(
    ("rows", "expected"),
    [
        ([], None),
        ([_row("new:1", "recipe-a")], "new:1"),
        ([_row("new:1", "recipe-a"), _row("new:2", "recipe-a")], None),
        ([_row("new:1", "recipe-a"), _row("other:1", "recipe-b")], "new:1"),
        ([_row("other:1", "recipe-b")], "other:1"),
        ([_row("other:1", "recipe-b"), _row("other:2", "recipe-c")], None),
        ([_row("new:1", "recipe-a", "別の本文")], None),
    ],
    ids=[
        "no-match",
        "one-match",
        "ambiguous",
        "same-recipe-first",
        "another-recipe",
        "ambiguous-other-recipes",
        "text-differs-from-recorded-hash",
    ],
)
async def test_only_a_single_exact_match_is_opened(
    rows: list[dict[str, object]], expected: str | None
) -> None:
    oracle = _Oracle(rows)
    chunk = await _carried(oracle)
    assert (chunk.chunk_id if chunk else None) == expected
    assert oracle.binds["content_sha256"] == HASH
    assert oracle.binds["read_document_id"] == DOCUMENT


async def test_unrecorded_chunk_is_not_searched() -> None:
    oracle = _Oracle([_row("new:1", "recipe-a")], recorded=False)
    assert await _carried(oracle) is None
    assert oracle.binds == {}


class _RetiredOracle(_Oracle):
    """引用した版は消えていて、文書は見える。"""

    def __init__(self) -> None:
        super().__init__([_row("new:1", "recipe-a")])

    async def readable_version_chunk(self, document_id: str, chunk_id: str) -> None:
        return None

    async def accessible_document_exists(self, document_id: str) -> bool:
        return document_id == DOCUMENT

    async def chunk_set_extraction_recipe_ids(self, chunk_set_ids: list[str]) -> dict[str, str]:
        return {}


async def test_citation_api_marks_the_carried_over_chunk(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(documents, "OracleClient", _RetiredOracle)
    data = (await documents.get_document_citation_chunk(DOCUMENT, OLD_CHUNK)).data
    assert data is not None
    assert (data.chunk_id, data.carried_over_from_chunk_id) == ("new:1", OLD_CHUNK)
    # 位置は今の版のもの。
    assert data.metadata["page_start"] == 3


async def test_mcp_marks_the_carried_over_source_and_never_carries_images(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(mcp_tools, "OracleClient", _RetiredOracle)

    async def read(**extra: Any) -> dict[str, Any]:
        arguments = mcp_tools.ReadSourceInput(document_id=DOCUMENT, chunk_id=OLD_CHUNK, **extra)
        return cast(mcp_tools.ReadSourceOutput, await mcp_tools.read_source(arguments)).model_dump()

    body = await read()
    assert (body["chunk_id"], body["carried_over_from_chunk_id"]) == ("new:1", OLD_CHUNK)
    assert body["text"] == TEXT
    assert body["image_ref"] is None
    for option in ({"include_image": True}, {"include_image_url": True}):
        with pytest.raises(McpToolError) as error:
            await read(**option)
        assert error.value.code == mcp_tools.SOURCE_STALE_CODE


async def test_diff_of_an_unreadable_version_is_not_found(monkeypatch: pytest.MonkeyPatch) -> None:
    result: ChunkSetDiff | None = None

    async def diff(self: ChunkCarryoverStore, *args: object, **kwargs: object) -> object:
        return result

    monkeypatch.setattr(ChunkCarryoverStore, "chunk_set_diff", diff)
    with pytest.raises(HTTPException) as error:
        await documents.diff_document_recipe_chunk_sets(DOCUMENT, "recipe-a", "old", "new")
    assert error.value.status_code == 404
    result = ChunkSetDiff(
        base_chunk_set_id="old", target_chunk_set_id="new", added=1, removed=2, unchanged=3
    )
    response = await documents.diff_document_recipe_chunk_sets(DOCUMENT, "recipe-a", "old", "new")
    assert response.data == result


def test_diff_requires_the_same_permission_as_the_version_list() -> None:
    assert (
        ROUTE_PERMISSIONS[("GET", "/documents/{document_id}/recipes/{recipe_id}/chunk-set-diff")]
        == ROUTE_PERMISSIONS[("GET", "/documents/{document_id}/chunk-sets")]
    )


@pytest.mark.parametrize("strategy", CHUNKING_STRATEGY_ORDER)
def test_every_strategy_records_the_hash_of_the_stored_text(strategy: ChunkingStrategyName) -> None:
    """対応付けは分割が記録した hash を使うので、保存する本文の hash と一致する。"""
    paragraphs = [f"合成の段落 {index} です。" * 12 for index in range(12)]
    table = "<table><tr><th>項目</th><th>値</th></tr><tr><td>合成 A</td><td>1</td></tr></table>"
    extraction = StructuredExtraction(
        raw_text="\n\n".join(paragraphs),
        elements=[
            DocumentElement(kind="title", text="合成の見出し", page_number=1),
            *(DocumentElement(kind="text", text=text, page_number=1) for text in paragraphs),
            DocumentElement(kind="table", text=table, page_number=2),
        ],
    )
    chunks = chunk_extraction_with_strategy(
        extraction, strategy=strategy, chunk_size=300, overlap=40
    )
    assert chunks
    for chunk in chunks:
        assert chunk.metadata["text_sha256"] == sha256(chunk.text.encode()).hexdigest()
