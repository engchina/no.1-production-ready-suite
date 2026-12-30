"""KB の自然順とページ境界を実 Oracle で確かめる。"""

import asyncio
from uuid import uuid4

import pytest
from pr_backend_core.api import ListSort

from app.clients.oracle import OracleClient
from app.schemas.knowledge_base import KnowledgeBaseStatus


@pytest.mark.usefixtures("oracle_db")
async def test_knowledge_base_list_uses_natural_name_order_before_paging() -> None:
    client = OracleClient()
    await client.ensure_default_search_answer_profile()
    default = next(item for item in await client.list_knowledge_bases() if item.name == "DEFAULT")
    suffix = uuid4().hex[:12]
    names = ["0", "2", "10", "20", "21", "１００", "a2b2", "a2b10", "a10b2", "あ", "漢字"]
    # 名前と逆の順で作成し、更新日時より名前が優先されることを確かめる。
    created = {
        name: await client.create_knowledge_base(name=f"{name}_{suffix}")
        for name in reversed(names)
    }
    # 更新日時は秒までしか保存されない。同じ秒だと更新日時の並びが同順になるので、秒を変える。
    await asyncio.sleep(1.1)
    await client.update_knowledge_base(created["21"].id, description="並べ替えのテスト")
    ids = [item.id for item in created.values()] + [default.id]
    expected = [default.id] + [created[name].id for name in names]
    actual: list[str] = []
    for offset in range(0, len(expected), 3):
        page = await client.list_knowledge_bases(knowledge_base_ids=ids, limit=3, offset=offset)
        assert all(item.searchable_chunk_count is None for item in page)
        assert all(item.document_count == 0 for item in page if item.id != default.id)
        actual.extend(item.id for item in page)
    assert actual == expected
    assert len(set(actual)) == len(expected)
    assert (
        await client.list_knowledge_bases(knowledge_base_ids=ids, limit=3, offset=len(expected))
        == []
    )
    # 見出しの並べ替え（#7461）。同じ件数の KB は既定の名前の順のまま。
    for key in ("status", "document_count", "indexed_document_count"):
        same = await client.list_knowledge_bases(
            knowledge_base_ids=ids[:-1], limit=3, offset=3, sort=ListSort(key, True)
        )
        assert [item.id for item in same] == expected[1:][3:6], key
    reverse = await client.list_knowledge_bases(
        knowledge_base_ids=ids[:-1], limit=3, sort=ListSort("name", True)
    )
    assert [item.id for item in reverse] == expected[:-4:-1]
    latest = await client.list_knowledge_bases(
        knowledge_base_ids=ids, limit=1, sort=ListSort("updated_at", True)
    )
    assert latest[0].id == created["21"].id
    archived = await client.create_knowledge_base(name=f"19_{suffix}")
    await client.archive_knowledge_base(archived.id)
    filtered = await client.list_knowledge_bases(
        status=KnowledgeBaseStatus.ACTIVE, query=suffix, limit=3, offset=2
    )
    assert [item.id for item in filtered] == [created[name].id for name in names[2:5]]
