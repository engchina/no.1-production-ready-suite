"""別々の Q&A・用語を同時に足しても、すべて残ることを実 Oracle で確かめる（#7592）。"""

import asyncio
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.search_answer_profile_knowledge import (
    add_approved_faq,
    edit_runtime_knowledge,
    load_approved_faq,
    load_runtime_knowledge_payload,
)


@pytest.mark.usefixtures("oracle_db")
async def test_concurrent_additions_are_all_kept() -> None:
    client = OracleClient()
    await client.ensure_default_search_answer_profile()
    default = next(item for item in await client.list_knowledge_bases() if item.name == "DEFAULT")
    profile = await client.create_search_answer_profile(
        name=f"並行の保存_{uuid4().hex[:12]}",
        config=SearchAnswerProfileConfig(knowledge_base_ids=[default.id]),
    )
    names = [f"合成{index}" for index in range(6)]

    # まだ 1 件も無いところから始める（最初の行の INSERT も同時に起きる）。
    await asyncio.gather(
        *(add_approved_faq(client, profile.id, question=name, answer="回答") for name in names),
        *(edit_runtime_knowledge(client, profile.id, selected=None, name=name) for name in names),
    )

    _, records = await load_approved_faq(client, profile.id)
    terms = (await load_runtime_knowledge_payload(client, profile.id))["terms"]
    assert sorted(record.question for record in records) == names
    assert isinstance(terms, list)
    assert sorted(term["term"] for term in terms) == names
