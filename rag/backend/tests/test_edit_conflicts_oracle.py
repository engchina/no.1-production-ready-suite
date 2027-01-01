"""文書とナレッジベースの編集の競合を、実 Oracle AI Database の lock で確かめる（D-7584・#7588）。

integration: component
"""

import asyncio
from collections.abc import Awaitable, Callable
from uuid import uuid4

import pytest
from pr_backend_core.api.edit_version import EditConflictError

from app.clients.oracle import (
    OracleClient,
    document_knowledge_bases_etag,
    document_recipe_etag,
)
from app.rag.extraction_field_adapter import FieldDefinition, field_schema_etag
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.search_answer_profile_knowledge import (
    edit_runtime_knowledge,
    runtime_term_etag,
    runtime_terms,
)
from app.schemas.document import DocumentClassification, DocumentProcessingConfig

pytestmark = pytest.mark.usefixtures("oracle_db")

Save = Callable[[int, str], Awaitable[object]]
Read = Callable[[], Awaitable[str]]


async def _targets(oracle: OracleClient) -> dict[str, tuple[Read, Save]]:
    """対象ごとの（今の版を読む, n 番目の内容を版つきで保存する）。"""
    token = uuid4().hex[:8]
    document = await oracle.create_document(
        file_name=f"synthetic-{token}.pdf",
        object_storage_path=f"local://synthetic-{token}.pdf",
        content_type="application/pdf",
    )
    bases = [
        (await oracle.create_knowledge_base(name=f"synthetic-{token}-{number}")).id
        for number in range(3)
    ]
    await oracle.replace_document_knowledge_bases(document.id, [bases[0]])
    recipe_id = str((await oracle.list_document_recipes(document.id))[0]["recipe_id"])

    async def classification_version() -> str:
        detail = await oracle.get_document(document.id)
        assert detail is not None
        return detail.classification_etag

    async def membership_version() -> str:
        return document_knowledge_bases_etag(
            await oracle.list_document_knowledge_bases(document.id)
        )

    async def recipe_version() -> str:
        recipe = await oracle.get_document_recipe(document.id, recipe_id)
        assert recipe is not None
        return document_recipe_etag(recipe["processing_config"])

    async def fields_version() -> str:
        return field_schema_etag(await oracle.get_knowledge_base_extraction_fields(bases[0]))

    return {
        "文書の分類": (
            classification_version,
            lambda number, etag: oracle.save_document_classification(
                document.id,
                DocumentClassification(large_category=f"分類 {number}"),
                expected_etag=etag,
            ),
        ),
        "所属ナレッジベース": (
            membership_version,
            lambda number, etag: oracle.replace_document_knowledge_bases(
                document.id, [bases[number]], expected_etag=etag
            ),
        ),
        "文書レシピ": (
            recipe_version,
            lambda number, etag: oracle.update_document_recipe_config(
                document.id,
                recipe_id,
                DocumentProcessingConfig(chunk_size=500 + number),
                expected_etag=etag,
            ),
        ),
        "ナレッジベースの抽出項目": (
            fields_version,
            lambda number, etag: oracle.update_knowledge_base_extraction_fields(
                bases[0], [FieldDefinition(name=f"項目 {number}")], expected_etag=etag
            ),
        ),
    }


async def test_only_one_of_two_simultaneous_edits_is_saved() -> None:
    """同じ版を開いた 2 人が同時に保存しても、1 人だけが保存でき、もう 1 人は断られる。"""
    for name, (read, save) in (await _targets(OracleClient())).items():
        opened = await read()
        results = await asyncio.gather(save(1, opened), save(2, opened), return_exceptions=True)
        refused = [result for result in results if isinstance(result, BaseException)]
        assert [type(result) for result in refused] == [EditConflictError], (name, results)

        saved = await read()
        assert saved != opened, name
        # 断られた人は、読み直した版で保存できる。古い版はその後も使えない。
        number = 1 if isinstance(results[0], BaseException) else 2
        await save(number, saved)
        latest = await read()
        assert latest not in {opened, saved}, name
        with pytest.raises(EditConflictError):
            await save(0, opened)
        assert await read() == latest, name


async def test_membership_changes_from_both_screens_do_not_deadlock() -> None:
    """文書の画面の置換と、ナレッジベースの画面の追加・外すが同時に来ても、待ち合わない。"""
    oracle = OracleClient()
    token = uuid4().hex[:8]
    documents = [
        (
            await oracle.create_document(
                file_name=f"synthetic-{token}-{number}.pdf",
                object_storage_path=f"local://synthetic-{token}-{number}.pdf",
                content_type="application/pdf",
            )
        ).id
        for number in range(2)
    ]
    first, second = [
        (await oracle.create_knowledge_base(name=f"synthetic-{token}-{number}")).id
        for number in range(2)
    ]
    for document_id in documents:
        await oracle.replace_document_knowledge_bases(document_id, [first, second])

    for _ in range(15):
        await asyncio.gather(
            oracle.replace_document_knowledge_bases(documents[0], [first, second]),
            oracle.remove_document_from_knowledge_base(second, documents[0]),
            oracle.assign_documents_to_knowledge_base(second, documents),
            oracle.assign_documents_to_knowledge_base(second, documents[::-1]),
        )


async def test_simultaneous_prompt_and_term_edits_save_only_one() -> None:
    """プロンプトと用語は、版の照合を保存の lock の中で行う（行がまだ無いときも直列になる）。"""
    oracle = OracleClient()
    token = uuid4().hex[:8]
    key = "answer_style.role"

    async def save_prompt(number: int, opened: object) -> None:
        def edit(saved: dict[str, dict[str, object]]) -> dict[str, str | None]:
            if saved.get(key, {}).get("content") != opened:
                raise EditConflictError
            return {key: f"## Step 1: {token} {number}"}

        await oracle.edit_answer_prompts(edit)

    before = (await oracle.list_answer_prompts()).get(key, {}).get("content")
    try:
        results = await asyncio.gather(
            save_prompt(1, before), save_prompt(2, before), return_exceptions=True
        )
        assert sorted(type(result).__name__ for result in results) == [
            "EditConflictError",
            "NoneType",
        ]
    finally:
        await oracle.edit_answer_prompts(
            lambda _saved: {key: None if before is None else str(before)}
        )

    base = await oracle.create_knowledge_base(name=f"synthetic-{token}")
    profile = await oracle.create_search_answer_profile(
        name=f"synthetic-{token}",
        config=SearchAnswerProfileConfig(knowledge_base_ids=[base.id]),
    )
    payload = await edit_runtime_knowledge(
        oracle, profile.id, selected=None, name="用語 A", content="説明 0"
    )
    opened_term = runtime_term_etag(runtime_terms(payload)[0])
    edits = await asyncio.gather(
        *(
            edit_runtime_knowledge(
                oracle,
                profile.id,
                selected="用語 A",
                name="用語 A",
                content=f"説明 {number}",
                expected_etag=opened_term,
            )
            for number in (1, 2)
        ),
        return_exceptions=True,
    )
    assert sum(isinstance(result, EditConflictError) for result in edits) == 1, edits
