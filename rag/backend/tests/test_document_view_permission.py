"""「文書の閲覧」だけのロールは、文書を読めるが変えられない（D-7272）。"""

import re
from typing import Any

import pytest
from pr_system_settings.audit_log.records import AuditLogEntry
from pr_system_settings.audit_log.writer import AuditLog

from app.api.routes import documents
from app.main import app
from app.mcp.tools import SEARCH_PERMISSIONS
from app.rag.request_context import current_audit_request_context
from app.schemas.document import DocumentDetail
from app.security.permissions import (
    ALL_PERMISSION_CODES,
    DOCUMENT_VIEW_ROUTES,
    DOCUMENTS_VIEW,
    MENU_FILE_LIST,
    MENU_KNOWLEDGE_BASES,
    MENU_SEARCH,
    MENU_UPLOAD,
    PERMISSION_CATALOG,
    ROUTE_PERMISSIONS,
    expand_permissions,
    grants_all_knowledge_bases,
)
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

client = AsgiTestClient(app)
_OPENAPI_GROUP = pytest.mark.xdist_group("rag-openapi")

# 文書の API の分類。route を足したら、どちらかに書く（書かないとテストが落ちる）。
# 迷ったら DENIED。VIEWABLE に足すのは、閲覧の画面が使う読み取りだけ。
VIEWABLE = [
    "GET /documents",
    "GET /documents/{document_id}",
    "GET /documents/{document_id}/content",
    "GET /documents/{document_id}/preview-pages",
    "GET /documents/{document_id}/preview-pages/{page_number}",
    "GET /documents/{document_id}/recipes",
    "GET /documents/{document_id}/recipes/{recipe_id}/content",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-pages",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-pages/{page_number}",
    "GET /documents/{document_id}/recipes/{recipe_id}/reader",
    "GET /documents/{document_id}/summary",
    "POST /documents/{document_id}/recipes/{recipe_id}/text-window",
    "POST /documents/{document_id}/text-window",
]
DENIED = [
    "GET /document-categories",
    "POST /document-categories",
    "POST /document-categories/outside",
    "PATCH /document-categories/{category_id}",
    "DELETE /document-categories/{category_id}",
    "POST /document-categories/{category_id}/move",
    "POST /documents/batch-upload",
    "POST /documents/classifications/bulk",
    "GET /documents/delete-impact",
    "GET /documents/ids",
    "GET /documents/ingestion-jobs",
    "POST /documents/ingestion-jobs/bulk",
    "POST /documents/ingestion-jobs/drain",
    "GET /documents/ingestion-jobs/{job_id}",
    "POST /documents/ingestion-jobs/{job_id}/cancel",
    "POST /documents/ingestion-jobs/{job_id}/retry",
    "POST /documents/language-pack/reprocessing-jobs",
    "POST /documents/language-pack/reprocessing-targets",
    "POST /documents/upload",
    "GET /documents/upload-policy",
    "DELETE /documents/{document_id}",
    "GET /documents/{document_id}/chunk-sets",
    "GET /documents/{document_id}/chunks/{chunk_id}",
    "PUT /documents/{document_id}/classification",
    "POST /documents/{document_id}/ingestion-jobs",
    "GET /documents/{document_id}/ingestion-jobs",
    "GET /documents/{document_id}/ingestion-segments",
    "POST /documents/{document_id}/ingestion-segments/retry",
    "GET /documents/{document_id}/knowledge-bases",
    "PUT /documents/{document_id}/knowledge-bases",
    "GET /documents/{document_id}/reader",
    "POST /documents/{document_id}/recipes",
    "PUT /documents/{document_id}/recipes/{recipe_id}",
    "DELETE /documents/{document_id}/recipes/{recipe_id}",
    "POST /documents/{document_id}/recipes/{recipe_id}/approve",
    "POST /documents/{document_id}/recipes/{recipe_id}/chunk-preview",
    "GET /documents/{document_id}/recipes/{recipe_id}/chunk-set-diff",
    "GET /documents/{document_id}/recipes/{recipe_id}/chunk-window",
    "GET /documents/{document_id}/recipes/{recipe_id}/chunks",
    "GET /documents/{document_id}/recipes/{recipe_id}/crop",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-export",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-revisions",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-revisions/{revision_no}/diff",
    "POST /documents/{document_id}/recipes/{recipe_id}/extraction-revisions/{revision_no}/restore",
    "GET /documents/{document_id}/recipes/{recipe_id}/extraction-view",
    "POST /documents/{document_id}/recipes/{recipe_id}/ingestion-jobs",
    "GET /documents/{document_id}/recipes/{recipe_id}/preview-source",
    "PATCH /documents/{document_id}/recipes/{recipe_id}/review-edits",
    "GET /documents/{document_id}/recipes/{recipe_id}/source-map",
    "GET /documents/{document_id}/recipes/{recipe_id}/versions",
    "DELETE /documents/{document_id}/recipes/{recipe_id}/versions/{chunk_set_id}",
    "POST /documents/{document_id}/recipes/{recipe_id}/versions/{chunk_set_id}/activate",
    "GET /documents/{document_id}/sections",
    "PUT /documents/{document_id}/sections",
    "DELETE /documents/{document_id}/sections",
    "GET /documents/{document_id}/sections/revisions",
    "GET /documents/{document_id}/sections/revisions/{revision_no}/diff",
    "POST /documents/{document_id}/sections/revisions/{revision_no}/restore",
    "GET /documents/{document_id}/source-map",
    "POST /documents/{document_id}/summary",
    "PUT /documents/{document_id}/superseded-by",
    "GET /figures",
    "GET /figures/{token}",
    "POST /knowledge-bases/{knowledge_base_id}/documents",
    "DELETE /knowledge-bases/{knowledge_base_id}/documents/{document_id}",
    "POST /knowledge-bases/{knowledge_base_id}/wiki/documents/{document_id}/build",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/documents/{document_id}/locate",
    "GET /knowledge-bases/{knowledge_base_id}/wiki/graph/documents/{document_id}/tree",
    "GET /knowledge-bases/{scope_id}/wiki/explore/documents",
    "GET /knowledge-bases/{scope_id}/wiki/explore/documents/{document_id}/locate",
    "GET /knowledge-bases/{scope_id}/wiki/explore/documents/{document_id}/tree",
    "GET /source-previews/{token}/content",
    "GET /source-previews/{token}/pages/{page_number}",
    "GET /wiki-search/profiles/{scope_id}/documents",
    "GET /wiki-search/profiles/{scope_id}/documents/{document_id}/locate",
    "GET /wiki-search/profiles/{scope_id}/documents/{document_id}/tree",
]


def _operations() -> set[str]:
    return {
        f"{method.upper()} {path.removeprefix('/api')}"
        for path, methods in app.openapi()["paths"].items()
        if path.startswith("/api")
        for method in methods
    }


def _is_document_route(operation: str) -> bool:
    path = operation.split(" ", 1)[1]
    return bool(re.search(r"/(documents?|document-categories|figures|source-previews)(/|$)", path))


@_OPENAPI_GROUP
def test_every_document_route_is_classified() -> None:
    """文書の API を足したら、閲覧だけで使えるか、使えないかを必ず決める。"""
    routes = {operation for operation in _operations() if _is_document_route(operation)}
    assert set(VIEWABLE) & set(DENIED) == set()
    assert routes == set(VIEWABLE) | set(DENIED)


def test_view_permission_reaches_only_the_view_table() -> None:
    """全製品機能の API のうち、閲覧だけで届くのは表のものと、一覧の絞り込みの候補だけ。"""
    reachable = {
        f"{method} {path}"
        for (method, path), codes in ROUTE_PERMISSIONS.items()
        if DOCUMENTS_VIEW in codes
    }
    assert reachable == {*VIEWABLE, "GET /knowledge-bases", "GET /knowledge-bases/count"}
    assert reachable == {f"{method} {path}" for method, path in DOCUMENT_VIEW_ROUTES}
    # 読み取りに見える入口だけ（POST は、本文の範囲を読む text-window だけ）。
    assert all(
        method == "GET" or path.endswith("/text-window") for method, path in DOCUMENT_VIEW_ROUTES
    )


def test_search_role_reads_every_api_of_the_document_viewer() -> None:
    """RAG 検索の「原文を開く」は、閲覧と同じ表示を使う（#7518）。1 つでも欠けると画面が止まる。"""
    routes = [route for route in DOCUMENT_VIEW_ROUTES if "{document_id}" in route[1]]
    assert routes
    assert [route for route in routes if MENU_SEARCH not in ROUTE_PERMISSIONS[route]] == []


def _url(operation: str) -> tuple[str, str]:
    method, path = operation.split(" ", 1)
    path = path.replace("{page_number}", "1").replace("{revision_no}", "1")
    return method, "/api" + re.sub(r"\{\w+\}", "x", path)


# 署名つきの URL は、ログインの権限ではなく署名で確かめる。
_SIGNED = ("/figures/{token}", "/source-previews/")


@pytest.mark.parametrize(
    "operation", [item for item in DENIED if not any(path in item for path in _SIGNED)]
)
def test_view_only_role_is_denied(monkeypatch: pytest.MonkeyPatch, operation: str) -> None:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("viewer", [DOCUMENTS_VIEW], knowledge_base_ids=["kb-a"])
    method, url = _url(operation)
    response = client.request(method, url, headers=login(client, "viewer"))
    assert response.status_code == 403, response.text


def test_existing_roles_do_not_change() -> None:
    """既存の権限は「文書の閲覧」を含まず、「文書の閲覧」も既存の権限を含まない。"""
    for item in PERMISSION_CATALOG:
        if item.code != DOCUMENTS_VIEW:
            assert DOCUMENTS_VIEW not in expand_permissions([item.code]), item.code
    assert expand_permissions([DOCUMENTS_VIEW]) == {DOCUMENTS_VIEW}
    assert not grants_all_knowledge_bases([DOCUMENTS_VIEW])
    # 文書の登録・管理の権限は、読み取りに「文書の閲覧」を足さなくても使える。
    for route in DOCUMENT_VIEW_ROUTES:
        assert MENU_FILE_LIST in ROUTE_PERMISSIONS[route], route
        assert (MENU_UPLOAD in ROUTE_PERMISSIONS[route]) is (route != ("GET", "/documents"))
    assert MENU_KNOWLEDGE_BASES in ROUTE_PERMISSIONS[("GET", "/documents")]
    # MCP・API キー・サービスから RAG を呼ぶ経路は、この権限を見ない。
    assert DOCUMENTS_VIEW in ALL_PERMISSION_CODES
    assert DOCUMENTS_VIEW not in SEARCH_PERMISSIONS


def _document(document_id: str) -> DocumentDetail:
    return DocumentDetail.model_validate(
        {
            "id": document_id,
            "file_name": "手引き A.txt",
            "status": "INDEXED",
            "content_type": "text/plain",
            "object_storage_path": f"local://{document_id}.txt",
            "uploaded_at": "2026-06-01T00:00:00Z",
        }
    )


class ScopedOracle:
    """実 DB の述語と同じく、今の利用者の範囲の外の文書を「無い」と答える（SQL は結合テスト）。"""

    KNOWLEDGE_BASES = {"doc-in": "kb-a", "doc-out": "kb-b"}

    def _visible(self, document_id: str) -> bool:
        allowed = current_audit_request_context().allowed_knowledge_base_ids
        kb = self.KNOWLEDGE_BASES.get(document_id)
        return kb is not None and (allowed is None or kb in allowed)

    async def get_document(self, document_id: str) -> DocumentDetail | None:
        return _document(document_id) if self._visible(document_id) else None

    async def list_document_recipes(self, document_id: str) -> list[dict[str, Any]]:
        if not self._visible(document_id):
            raise KeyError("ドキュメントが見つかりません。")
        return []

    async def get_document_recipe(self, document_id: str, _recipe_id: str) -> None:
        self._visible(document_id)
        return None


@pytest.fixture
def viewer(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("viewer", [DOCUMENTS_VIEW], knowledge_base_ids=["kb-a"])

    async def content(detail: DocumentDetail, **_: Any) -> tuple[bytes, str, str]:
        return b"synthetic", detail.file_name, "text/plain"

    monkeypatch.setattr(documents, "OracleClient", ScopedOracle)
    monkeypatch.setattr(documents, "load_document_content", content)
    return login(client, "viewer")


def test_documents_outside_the_assignment_look_missing(viewer: dict[str, str]) -> None:
    for operation in VIEWABLE:
        if "{document_id}" not in operation:
            continue
        method, template = operation.split(" ", 1)
        answers = []
        for document_id in ("doc-out", "doc-missing"):
            path = template.replace("{document_id}", document_id).replace("{recipe_id}", "r")
            params = {"expected_revision": "r"} if path.endswith("/reader") else None
            response = client.request(
                method,
                "/api" + path.replace("{page_number}", "1"),
                headers=viewer,
                params=params,
                json={} if method == "POST" else None,
            )
            body = response.text.replace(document_id, "ID")
            answers.append((response.status_code, re.sub(r'"request_id":"[^"]*"', "", body)))
        assert answers[0] == answers[1], operation
        assert answers[0][0] == 404, operation


def test_viewer_reads_and_the_download_is_recorded(
    viewer: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    entries: list[AuditLogEntry] = []
    monkeypatch.setattr(AuditLog, "record", lambda _self, entry: entries.append(entry))
    assert client.get("/api/documents/doc-in", headers=viewer).status_code == 200
    response = client.get("/api/documents/doc-in/content?disposition=attachment", headers=viewer)
    assert (response.status_code, response.content) == (200, b"synthetic")
    assert [(entry.screen, entry.operation, entry.result) for entry in entries] == [
        ("文書インデックス", "文書のファイルを取得", "success")
    ]
    # 閲覧だけの利用者が開くのも、同じ名前の画面として残る。
    entries.clear()
    page = client.post(
        "/api/audit-logs/page-views", headers=viewer, json={"permission": DOCUMENTS_VIEW}
    )
    assert page.status_code < 300, page.text
    assert [(entry.target_name, entry.result) for entry in entries] == [
        ("文書インデックス", "success")
    ]
