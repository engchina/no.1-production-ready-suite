"""再処理の前後の chunk の対応付けと版の差分（#4169。実 Oracle）。"""

from __future__ import annotations

from uuid import uuid4

import pytest
from fastapi import HTTPException
from pr_backend_core.mcp import McpToolError

from app.api.errors import SourceVersionStaleError
from app.api.routes import documents
from app.clients.chunk_carryover_store import ChunkCarryoverStore
from app.clients.oracle import OracleClient
from app.mcp import tools as mcp_tools
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.document import ChunkSetDiff
from tests.test_chunk_set_retention_oracle import (
    _expire,
    _new_document,
    _retired_ago,
    _switch,
    _version,
)

pytestmark = pytest.mark.usefixtures("oracle_db")

OLD = ("合成の本文 A", "合成の本文 B", "合成の本文 C", "旧版の重複", "旧版の重複")
NEW = ("前に増えた本文", "合成の本文 A", "合成の本文 B", "合成の本文 B", "旧版の重複")


async def _reprocessed(
    client: OracleClient, name: str, old: tuple[str, ...] = OLD, new: tuple[str, ...] = NEW
) -> tuple[str, str, str, str]:
    document_id, recipe_id = await _new_document(client, name)
    suffix = uuid4().hex[:12]
    old_set, new_set = f"old_{suffix}", f"new_{suffix}"
    await _version(client, document_id, recipe_id, old_set, f"ex_o_{suffix}", texts=old)
    await _switch(client, recipe_id, old_set, None, f"ex_o_{suffix}")
    await _version(client, document_id, recipe_id, new_set, f"ex_n_{suffix}", texts=new)
    await _switch(client, recipe_id, new_set, old_set, f"ex_n_{suffix}")
    return document_id, recipe_id, old_set, new_set


async def test_unique_text_opens_in_the_current_version_after_cleanup() -> None:
    client = OracleClient()
    document_id, recipe_id, old_set, new_set = await _reprocessed(client, "carry-over")
    old_ids = [chunk.chunk_id for chunk in await client.list_chunk_set_chunks(old_set)]
    store = ChunkCarryoverStore(client)

    # 保持の間は引用した版をそのまま開く（引き継ぎではない）。
    kept = (await documents.get_document_citation_chunk(document_id, old_ids[0])).data
    assert kept is not None
    assert (kept.chunk_id, kept.carried_over_from_chunk_id) == (old_ids[0], None)

    await _retired_ago(client, old_set, 8)
    assert (await _expire(client, recipe_id)).chunk_set_ids == (old_set,)

    # 前に本文が増えて番号がずれても、同じ本文の今の版の chunk で開く。
    carried = (await documents.get_document_citation_chunk(document_id, old_ids[0])).data
    assert carried is not None
    assert carried.carried_over_from_chunk_id == old_ids[0]
    assert carried.text == OLD[0]
    assert carried.metadata["chunk_set_id"] == new_set
    assert carried.metadata["chunk_index"] == 1
    arguments = mcp_tools.ReadSourceInput(document_id=document_id, chunk_id=old_ids[0])
    source = await mcp_tools.read_source(arguments)
    assert isinstance(source, mcp_tools.ReadSourceOutput)
    assert source.chunk_id == carried.chunk_id
    assert source.carried_over_from_chunk_id == old_ids[0]

    # 今の版で 2 件・今の版に無い・旧版の中で重複は、対応付けずに版の失効のまま。
    for chunk_id in old_ids[1:]:
        assert await store.carried_over_chunk(document_id, chunk_id) is None
        with pytest.raises(SourceVersionStaleError):
            await documents.get_document_citation_chunk(document_id, chunk_id)

    # 見られない文書は、一致する本文があっても無いものと同じ。
    token = set_audit_request_context(
        AuditRequestContext(allowed_document_ids=frozenset({"other-document"}))
    )
    try:
        assert await store.carried_over_chunk(document_id, old_ids[0]) is None
        with pytest.raises(HTTPException) as http_error:
            await documents.get_document_citation_chunk(document_id, old_ids[0])
        assert http_error.value.status_code == 404
        with pytest.raises(McpToolError) as tool_error:
            await mcp_tools.read_source(arguments)
        assert tool_error.value.code == mcp_tools.SOURCE_NOT_FOUND_CODE
    finally:
        reset_audit_request_context(token)

    # 別の文書の ID と組み合わせても開けない。
    other_document, _ = await _new_document(client, "carry-over-other")
    assert await store.carried_over_chunk(other_document, old_ids[0]) is None


async def test_diff_counts_repeated_text_and_rejects_other_versions() -> None:
    client = OracleClient()
    document_id, recipe_id, old_set, new_set = await _reprocessed(client, "diff")
    store = ChunkCarryoverStore(client)

    async def diff(base: str, target: str, recipe: str = recipe_id) -> ChunkSetDiff | None:
        return await store.chunk_set_diff(
            document_id, recipe, base_chunk_set_id=base, target_chunk_set_id=target
        )

    # 増えた: 「前に増えた本文」と B の 2 件目。消えた: C と「旧版の重複」の 2 件目。
    assert await diff(old_set, new_set) == ChunkSetDiff(
        base_chunk_set_id=old_set, target_chunk_set_id=new_set, added=2, removed=2, unchanged=3
    )
    same = await diff(new_set, new_set)
    assert same is not None and (same.added, same.removed, same.unchanged) == (0, 0, len(NEW))
    assert await diff(old_set, "missing") is None
    assert await diff(old_set, new_set, "other-recipe") is None
    token = set_audit_request_context(
        AuditRequestContext(allowed_document_ids=frozenset({"other-document"}))
    )
    try:
        assert await diff(old_set, new_set) is None
    finally:
        reset_audit_request_context(token)
