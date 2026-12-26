"""根拠を ID で読む画面 API は、検索と同じ閲覧範囲を変えずに使う。"""

import pytest
from fastapi import HTTPException

from app.api.errors import SOURCE_STALE_CODE
from app.api.routes import documents
from app.schemas.search import RetrievedChunk
from app.security.permissions import ROUTE_PERMISSIONS


@pytest.mark.asyncio
async def test_source_preserves_original_ids_and_position(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, str]] = []
    source = RetrievedChunk(
        document_id="document-a",
        chunk_id="document-a:set-a:7",
        text="合成の原文",
        score=0,
        metadata={"page_number": 3, "bbox": [10, 20, 30, 40], "recipe_id": "recipe-a"},
    )

    class Oracle:
        async def retrievable_chunk(self, document_id: str, chunk_id: str) -> RetrievedChunk:
            calls.append((document_id, chunk_id))
            return source

        readable_version_chunk = retrievable_chunk

    monkeypatch.setattr(documents, "OracleClient", Oracle)
    response = await documents.get_document_citation_chunk("document-a", "document-a:set-a:7")
    assert calls == [("document-a", "document-a:set-a:7")]
    assert response.data is not None
    assert response.data.model_dump() == {**source.model_dump(), "carried_over_from_chunk_id": None}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("readable", "status", "code"),
    [(True, 409, SOURCE_STALE_CODE), (False, 404, None)],
    ids=["readable-document-is-stale", "hidden-document-is-not-found"],
)
async def test_source_does_not_substitute_a_hidden_or_obsolete_chunk(
    monkeypatch: pytest.MonkeyPatch, readable: bool, status: int, code: str | None
) -> None:
    class Oracle:
        async def retrievable_chunk(self, document_id: str, chunk_id: str) -> None:
            return None

        readable_version_chunk = retrievable_chunk

        async def accessible_document_exists(self, document_id: str) -> bool:
            return readable

        async def _fetch_one(self, statement: str, binds: object) -> None:
            # 清掃で消した版の hash の記録が無い（#4169）。見られない文書では読まない。
            assert readable

    monkeypatch.setattr(documents, "OracleClient", Oracle)
    with pytest.raises(HTTPException) as error:
        await documents.get_document_citation_chunk("document-a", "old-set:7")
    assert error.value.status_code == status
    assert getattr(error.value, "code", None) == code


def test_source_requires_same_document_view_permission() -> None:
    # 閲覧の画面は引用の chunk を使わないので、「文書の閲覧」だけでは使えない（D-7272）。
    assert ROUTE_PERMISSIONS[
        ("GET", "/documents/{document_id}/chunks/{chunk_id}")
    ] == ROUTE_PERMISSIONS[("GET", "/documents/{document_id}")] - {
        "rag.documents.view",
        "menu.personal_documents",
    }
