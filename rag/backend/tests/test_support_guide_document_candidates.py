"""業務ガイドの資料に選べる文書の API（#7644・D-7644）。範囲の SQL は実 Oracle で別に確かめる。"""

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from pr_system_settings.auth.errors import ROUTE_FORBIDDEN_CODE

from app.api.routes import support_guides as route
from app.main import app
from app.schemas.document import DocumentClassification, DocumentSummary, FileStatus
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.security.permissions import (
    ALL_PERMISSION_CODES,
    DOCUMENT_VIEW_ROUTES,
    MENU_SEARCH_ANSWER_PROFILES,
    ROUTE_PERMISSIONS,
    expand_permissions,
)
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

client = AsgiTestClient(app)
PATH = "/api/search-answer-profiles/bv-1/document-candidates"
NOW = datetime(2026, 10, 7, tzinfo=UTC)


class FakeOracle:
    """渡された範囲と検索語を記録し、文書の一覧と同じ項目を持つ文書を返す。"""

    def __init__(self) -> None:
        self.knowledge_base_ids = ["kb-1", "kb-2"]
        self.calls: list[dict[str, Any]] = []
        self.documents = [
            DocumentSummary(
                id=f"doc-{number}",
                file_name=f"合成の資料 {number}.pdf",
                category_name="合成の分類",
                uploaded_at=NOW,
                status=FileStatus.INDEXED,
                content_type="application/pdf",
                file_size_bytes=10,
                content_sha256="secret-hash",
                knowledge_bases=[KnowledgeBaseRef(id="kb-1", name="所属の名前")],
                classification=DocumentClassification(large_category="分類の詳細"),
                owner_user_uuid="secret-owner",
            )
            for number in (1, 2, 3)
        ]

    async def get_search_answer_profile(self, profile_id: str) -> Any:
        # 範囲の外のプロファイルは、無いプロファイルと同じく None（`get_search_answer_profile`）。
        if profile_id != "bv-1":
            return None
        return SimpleNamespace(
            knowledge_bases=[SimpleNamespace(id=item) for item in self.knowledge_base_ids]
        )

    async def list_documents(self, **values: Any) -> list[DocumentSummary]:
        self.calls.append(values)
        return self.documents[values["offset"] :][: values["limit"]]

    async def count_documents(self, **values: Any) -> int:
        self.calls.append(values)
        return len(self.documents)


@pytest.fixture
def oracle(monkeypatch: pytest.MonkeyPatch) -> FakeOracle:
    fake = FakeOracle()
    monkeypatch.setattr(route, "OracleClient", lambda: fake)
    return fake


def test_only_the_items_of_the_picker_are_returned(oracle: FakeOracle) -> None:
    response = client.get(PATH, params={"q": "資料", "limit": 2})

    assert response.status_code == 200, response.text
    page = response.json()["data"]
    assert page["items"][0] == {
        "id": "doc-1",
        "file_name": "合成の資料 1.pdf",
        "category_name": "合成の分類",
        "uploaded_at": "2026-10-07T00:00:00Z",
        "status": "INDEXED",
    }
    assert (page["total"], page["limit"], page["offset"], page["has_next"]) == (3, 2, 0, True)
    for hidden in ("secret-", "所属の名前", "分類の詳細", "application/pdf"):
        assert hidden not in response.text

    # 範囲はプロファイルのナレッジベース。画面が渡したナレッジベースは使わない。
    scope = {"query": "資料", "knowledge_base_id": "kb-1,kb-2"}
    assert oracle.calls == [{**scope, "limit": 2, "offset": 0}, scope]
    oracle.calls.clear()
    rest = client.get(PATH, params={"limit": 2, "offset": 2, "knowledge_base_id": "kb-9"})
    assert [item["id"] for item in rest.json()["data"]["items"]] == ["doc-3"]
    assert rest.json()["data"]["has_next"] is False
    assert {call["knowledge_base_id"] for call in oracle.calls} == {"kb-1,kb-2"}


def test_profile_without_knowledge_bases_has_no_candidates(oracle: FakeOracle) -> None:
    """ナレッジベースの指定が空の一覧は全文書になるので、DB を読まずに 0 件を返す。"""
    oracle.knowledge_base_ids = []
    page = client.get(PATH).json()["data"]
    assert (page["items"], page["total"], page["has_next"]) == ([], 0, False)
    assert oracle.calls == []


def test_invisible_profile_answers_like_the_other_profile_apis(oracle: FakeOracle) -> None:
    base = "/api/search-answer-profiles/bv-other"
    candidates, guides = (
        client.get(f"{base}/{name}") for name in ("document-candidates", "support-guides")
    )
    assert candidates.status_code == guides.status_code == 404
    assert candidates.json()["error_messages"] == guides.json()["error_messages"]
    assert oracle.calls == []


def test_only_the_profile_screen_permission_can_read(
    oracle: FakeOracle, monkeypatch: pytest.MonkeyPatch
) -> None:
    auth = enable_production_auth(monkeypatch)
    others = {
        code
        for code in ALL_PERMISSION_CODES
        if MENU_SEARCH_ANSWER_PROFILES not in expand_permissions({code})
    }
    auth.user_with_permissions("others", others)
    auth.user_with_permissions("editor", [MENU_SEARCH_ANSWER_PROFILES])

    denied = client.get(PATH, headers=login(client, "others"))
    assert denied.status_code == 403
    assert denied.json()["error_code"] == ROUTE_FORBIDDEN_CODE
    editor = login(client, "editor")
    assert client.get(PATH, headers=editor).status_code == 200
    # 文書の一覧と原文は、今までどおり読めない。
    for path in ("/api/documents", "/api/documents/doc-1/content"):
        assert client.get(path, headers=editor).status_code == 403


def test_document_apis_stay_closed_to_the_profile_screen_permission() -> None:
    documents = {
        route: permissions
        for route, permissions in ROUTE_PERMISSIONS.items()
        if route[1].startswith(("/documents", "/figures"))
    }
    assert set(documents) >= {item for item in DOCUMENT_VIEW_ROUTES if "/documents" in item[1]}
    assert [r for r, codes in documents.items() if MENU_SEARCH_ANSWER_PROFILES in codes] == []
