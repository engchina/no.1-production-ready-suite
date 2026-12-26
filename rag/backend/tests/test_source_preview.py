"""根拠 1 件の原文のプレビューの署名つきの URL（#2389）。

- MCP の ``rag_read_source``（``include_preview``）は、Agent の画面の操作（``purpose`` のある
  サービストークン）でだけ、検索と同じ見え方の条件で見える根拠にプレビューの情報を作る。
- ``GET /api/source-previews/{token}/pages/{page}`` と ``…/content`` は、読むたびに利用者の今の
  権限・対象範囲と版を確かめ直す（改ざん 403・期限切れ 410・見えない 404・古い版 409）。
"""

from __future__ import annotations

import logging
import time
from types import SimpleNamespace
from typing import Any

import pytest
from pr_system_settings.auth.service_token import issue_service_token
from pytest import MonkeyPatch

from app.api.routes import documents as documents_route
from app.config import get_settings
from app.logging_config import _FigureTokenAccessFilter
from app.main import app
from app.mcp import tools as mcp_tools
from app.rag.figure_url import issue_figure_token
from app.rag.request_context import current_audit_request_context
from app.rag.signed_url import SignedTokenError, SignedUrlUnavailableError
from app.rag.source_preview import (
    SOURCE_PREVIEW_TTL_SECONDS,
    issue_source_preview_token,
    preview_kind,
    source_preview_signing_key,
    verify_source_preview_token,
)
from app.schemas.document import DocumentPreprocessArtifact
from app.schemas.search import RetrievedChunk
from app.security.domain import RoleRecord
from app.security.permissions import PUBLIC_API_PATHS, permission_for_route
from tests.security_support import ProductionAuth, enable_production_auth
from tests.support import AsgiTestClient
from tests.test_mcp_api import SECRET, _call, _figure_pdf, _png_size

client = AsgiTestClient(app)
PREVIEW_CLAIMS = {"purpose": "source_preview", "run_id": "run-1", "agent_id": "agent-1"}
_PDF_PATH = "docs/d1/source.pdf"
_PREPARED_PATH = "docs/d2/r-1/prepared.pdf"
_TEXT_PATH = "docs/d3/source.json"


def _headers(user_uuid: str, claims: dict[str, Any] | None = None) -> dict[str, str]:
    token = issue_service_token(
        SECRET,
        subject=user_uuid,
        audience="rag",
        issuer="agent",
        claims=PREVIEW_CLAIMS if claims is None else claims,
    )
    return {"Authorization": f"Bearer {token}"}


def _chunk(document_id: str, chunk_id: str, file_name: str, **metadata: Any) -> RetrievedChunk:
    return RetrievedChunk(
        document_id=document_id,
        chunk_id=chunk_id,
        text="合成の本文。",
        score=0.5,
        file_name=file_name,
        metadata={"chunk_set_id": "cs-1", **metadata},
    )


def _documents() -> dict[str, Any]:
    return {
        "d1": SimpleNamespace(
            personal=False,
            file_name="文書 A.pdf",
            content_type="application/pdf",
            object_storage_path=_PDF_PATH,
            preprocess_artifact=None,
        ),
        "d2": SimpleNamespace(
            personal=False,
            file_name="文書 B.docx",
            content_type=None,
            object_storage_path="docs/d2/source.docx",
            preprocess_artifact=None,
        ),
        "d3": SimpleNamespace(
            personal=False,
            file_name="文書 C.json",
            content_type="application/json",
            object_storage_path=_TEXT_PATH,
            preprocess_artifact=None,
        ),
    }


class _PreviewOracle:
    """ナレッジベース kb-1 を使える利用者にだけ根拠の chunk が見える fake。"""

    visible: dict[tuple[str, str], RetrievedChunk] = {}
    stale: set[tuple[str, str]] = set()
    documents: dict[str, Any] = {}
    derivations: dict[tuple[str, str], dict[str, object]] = {}

    async def retrievable_chunk(self, document_id: str, chunk_id: str) -> RetrievedChunk | None:
        allowed = current_audit_request_context().allowed_knowledge_base_ids
        if allowed is not None and "kb-1" not in allowed:
            return None
        return self.visible.get((document_id, chunk_id))

    readable_version_chunk = retrievable_chunk

    async def accessible_document_exists(self, document_id: str) -> bool:
        """見られる文書か（chunk が今も見えるか、古い版の chunk だけが残っている文書）。"""
        allowed = current_audit_request_context().allowed_knowledge_base_ids
        if allowed is not None and "kb-1" not in allowed:
            return False
        return any(key[0] == document_id for key in (*self.visible, *self.stale))

    async def chunk_set_extraction_recipe_ids(self, chunk_set_ids: list[str]) -> dict[str, str]:
        return {}

    async def chunk_set_source_derivation(
        self, *, document_id: str, chunk_set_id: str
    ) -> dict[str, object] | None:
        return self.derivations.get((document_id, chunk_set_id)) or {
            "derivation_id": "dv-1",
            "preprocess_profile": "office_to_pdf",
            "converted": True,
            "converter_name": "stub",
            "source_content_type": "application/octet-stream",
            "source_sha256": "0" * 64,
            "derived_object_path": _PREPARED_PATH,
            "derived_content_type": "application/pdf",
            "derived_sha256": "1" * 64,
            "page_map": {"1": 1},
        }

    async def get_document(self, document_id: str) -> Any:
        return self.documents.get(document_id)

    async def get_document_recipe(self, document_id: str, recipe_id: str) -> Any:
        if (document_id, recipe_id) != ("d2", "r-1"):
            return None
        return {
            "preprocess_artifact": {
                "derivation_id": "dv-1",
                "profile": "office_to_pdf",
                "converted": True,
                "object_storage_path": _PREPARED_PATH,
                "content_type": "application/pdf",
                "file_name": "prepared.pdf",
            }
        }


class _Storage:
    files: dict[str, bytes] = {}
    reads: list[str] = []

    async def get(self, path: str) -> bytes:
        self.reads.append(path)
        if path not in self.files:
            raise FileNotFoundError(path)
        return self.files[path]


@pytest.fixture
def auth(monkeypatch: MonkeyPatch) -> ProductionAuth:
    production = enable_production_auth(monkeypatch)
    monkeypatch.setattr(get_settings(), "app_service_token_secret", SECRET)
    return production


@pytest.fixture
def previews(monkeypatch: MonkeyPatch) -> type[_PreviewOracle]:
    _PreviewOracle.visible = {
        ("d1", "c1"): _chunk(
            "d1",
            "c1",
            "文書 A.pdf",
            page_start=2,
            page_width=600,
            page_height=800,
            bbox="[60, 80, 300, 200]",
            bbox_unit="absolute",
            parent_text="親の本文",
            section_title="第 1 節",
        ),
        ("d2", "c2"): _chunk("d2", "c2", "文書 B.docx", recipe_id="r-1", page_start=1),
        ("d3", "c3"): _chunk("d3", "c3", "文書 C.json"),
    }
    _PreviewOracle.stale = set()
    _PreviewOracle.documents = _documents()
    _PreviewOracle.derivations = {}
    _Storage.files = {
        _PDF_PATH: _figure_pdf(),
        _PREPARED_PATH: _figure_pdf(),
        _TEXT_PATH: '{"合成": "本文"}'.encode(),
    }
    _Storage.reads = []
    from app.api.routes import source_previews as source_previews_route

    monkeypatch.setattr(mcp_tools, "OracleClient", _PreviewOracle)
    monkeypatch.setattr(source_previews_route, "OracleClient", _PreviewOracle)
    monkeypatch.setattr(documents_route, "ObjectStorageClient", _Storage)
    return _PreviewOracle


def _preview(user_uuid: str, document_id: str = "d1", chunk_id: str = "c1") -> dict[str, Any]:
    result = _call(
        "rag_read_source",
        {"document_id": document_id, "chunk_id": chunk_id, "include_preview": True, "max_chars": 1},
        _headers(user_uuid),
    )
    assert result["isError"] is False, result
    preview: dict[str, Any] = result["structuredContent"]["preview"]
    return preview


def _page_path(preview: dict[str, Any], page: int = 1) -> str:
    return str(preview["page_path_template"]).replace("{page}", str(page))


# ---------------------------------------------------------------------------
# トークン
# ---------------------------------------------------------------------------


def _issue(**overrides: Any) -> tuple[str, int]:
    values: dict[str, Any] = {
        "subject": "u1",
        "document_id": "d1",
        "chunk_id": "c1",
        "chunk_set_id": "cs-1",
        "recipe_id": None,
        "variant": "original",
        **overrides,
    }
    return issue_source_preview_token(SECRET, **values)


def test_token_round_trip_tampering_expiry_and_purpose_separation() -> None:
    now = time.time()
    token, expires_at = _issue(now=now)
    claims = verify_source_preview_token(SECRET, token, now=now)
    assert (claims.subject, claims.document_id, claims.chunk_id, claims.chunk_set_id) == (
        "u1",
        "d1",
        "c1",
        "cs-1",
    )
    assert (claims.variant, claims.recipe_id) == ("original", None)
    assert expires_at - claims.issued_at == SOURCE_PREVIEW_TTL_SECONDS
    # 改ざん（中身の差し替え）・別の鍵は無効。
    version, body, signature = token.split(".")
    with pytest.raises(SignedTokenError):
        verify_source_preview_token(SECRET, f"{version}.{body}x.{signature}", now=now)
    with pytest.raises(SignedTokenError):
        verify_source_preview_token(SECRET.replace("a", "b"), token, now=now)
    # 期限切れは expired。
    with pytest.raises(SignedTokenError) as expired:
        verify_source_preview_token(SECRET, token, now=now + SOURCE_PREVIEW_TTL_SECONDS + 1)
    assert expired.value.expired is True
    # 図のトークン・サービストークンはプレビューのトークンとして使えない（用途の印が違う）。
    figure, _ = issue_figure_token(
        SECRET, subject="u1", document_id="d1", chunk_id="c1", chunk_set_id="cs-1"
    )
    with pytest.raises(SignedTokenError):
        verify_source_preview_token(SECRET, figure)
    service = issue_service_token(SECRET, subject="u1", audience="rag", issuer="agent")
    with pytest.raises(SignedTokenError):
        verify_source_preview_token(SECRET, service)
    # 鍵は用途を区別して導き、短い鍵では作らない・読ませない（fail closed）。
    assert source_preview_signing_key(SECRET) != SECRET.encode()
    for secret in ("", "short"):
        with pytest.raises(SignedUrlUnavailableError):
            issue_source_preview_token(
                secret,
                subject="u1",
                document_id="d1",
                chunk_id="c1",
                chunk_set_id=None,
                recipe_id=None,
                variant="original",
            )
        with pytest.raises(SignedUrlUnavailableError):
            verify_source_preview_token(secret, token)


@pytest.mark.parametrize(
    ("file_name", "prepared", "expected"),
    [
        ("a.pdf", False, ("pdf", "original")),
        ("a.PNG", False, ("image", "original")),
        ("a.json", False, ("text", "original")),
        ("a.docx", True, ("pdf", "prepared")),
        ("a.docx", False, ("unsupported", "original")),
        ("a.zip", True, ("unsupported", "original")),
    ],
    ids=["pdf", "image", "text", "office-prepared", "office-only", "unknown"],
)
def test_preview_kind_matches_the_rag_source_sheet(
    file_name: str, prepared: bool, expected: tuple[str, str]
) -> None:
    artifact = (
        DocumentPreprocessArtifact(
            derivation_id="dv",
            profile="office_to_pdf",
            object_storage_path="docs/p.pdf",
            content_type="application/pdf",
            file_name="p.pdf",
        )
        if prepared
        else None
    )
    assert preview_kind(file_name, artifact) == expected


# ---------------------------------------------------------------------------
# MCP（rag_read_source の include_preview）
# ---------------------------------------------------------------------------


def test_mcp_returns_preview_only_for_agent_screen_requests(
    auth: ProductionAuth, previews: type[_PreviewOracle]
) -> None:
    del previews
    user = auth.user_with_permissions("searcher", ["menu.search"], knowledge_base_ids=["kb-1"])

    preview = _preview(user.user_uuid)
    assert preview["kind"] == "pdf"
    assert preview["file_name"] == "文書 A.pdf"
    assert [page["page_number"] for page in preview["pages"]] == [1, 2]
    assert preview["pages"][0]["width"] == pytest.approx(600)
    assert preview["page_path_template"].startswith(f"{mcp_tools.SOURCE_PREVIEW_PATH_PREFIX}/")
    assert preview["page_path_template"].endswith("/pages/{page}")
    assert preview["page_url_template"] == f"http://testserver{preview['page_path_template']}"
    assert preview["content_path"].endswith("/content")
    assert preview["expires_in_seconds"] == SOURCE_PREVIEW_TTL_SECONDS
    # 強調に要る位置だけ（本文・親の本文・章節の名前などの業務の内容は返さない）。
    metadata = preview["highlight_metadata"]
    assert metadata["bbox"] == "[60, 80, 300, 200]"
    assert (metadata["page_start"], metadata["page_width"], metadata["page_height"]) == (
        2,
        600,
        800,
    )
    assert "parent_text" not in metadata
    token = preview["page_path_template"].split("/")[3]
    claims = verify_source_preview_token(SECRET, token)
    assert (claims.subject, claims.document_id, claims.chunk_id, claims.variant) == (
        user.user_uuid,
        "d1",
        "c1",
        "original",
    )

    # Run の中でモデルが呼んだとき（purpose の無いサービストークン）は作らない。
    model_call = _call(
        "rag_read_source",
        {"document_id": "d1", "chunk_id": "c1", "include_preview": True},
        _headers(user.user_uuid, claims={"run_id": "run-1", "agent_id": "agent-1"}),
    )["structuredContent"]
    assert (model_call["error_code"], model_call["status"]) == (
        mcp_tools.PREVIEW_NOT_ALLOWED_CODE,
        403,
    )
    # 見えない根拠（ナレッジベースの範囲の外の利用者）には作らない。
    outsider = auth.user_with_permissions("outsider", ["menu.search"], knowledge_base_ids=["kb-2"])
    hidden = _call(
        "rag_read_source",
        {"document_id": "d1", "chunk_id": "c1", "include_preview": True},
        _headers(outsider.user_uuid),
    )["structuredContent"]
    assert hidden["error_code"] == mcp_tools.SOURCE_NOT_FOUND_CODE
    # 求めなければプレビューは無い。
    plain = _call(
        "rag_read_source", {"document_id": "d1", "chunk_id": "c1"}, _headers(user.user_uuid)
    )["structuredContent"]
    assert plain["preview"] is None


def test_mcp_preview_kinds_office_text_and_missing_file(
    auth: ProductionAuth, previews: type[_PreviewOracle]
) -> None:
    user = auth.user_with_permissions("searcher", ["menu.search"], knowledge_base_ids=["kb-1"])
    # Office の原本は、処理レシピの処理後の PDF のページ。
    office = _preview(user.user_uuid, "d2", "c2")
    assert (office["kind"], len(office["pages"])) == ("pdf", 2)
    claims = verify_source_preview_token(SECRET, office["content_path"].split("/")[3])
    assert (claims.recipe_id, claims.variant) == ("r-1", "prepared")
    assert _PREPARED_PATH in _Storage.reads
    # ダウンロードは、変換した PDF ではなく原本（#7271）。
    _Storage.files["docs/d2/source.docx"] = b"synthetic-original-office"
    download = client.get(f"{office['content_path']}?disposition=attachment")
    assert download.content == b"synthetic-original-office"
    assert ".docx" in download.headers["content-disposition"]
    # 本文（JSON など）はページの一覧を持たず、原文の URL で読む。ファイルはまだ読まない。
    _Storage.reads = []
    text = _preview(user.user_uuid, "d3", "c3")
    assert (text["kind"], text["pages"], text["page_path_template"]) == ("text", [], None)
    assert _Storage.reads == []
    # ファイルが保存先に無い PDF は理由つきのエラー。
    previews.documents["d1"].object_storage_path = "docs/d1/missing.pdf"
    missing = _call(
        "rag_read_source",
        {"document_id": "d1", "chunk_id": "c1", "include_preview": True},
        _headers(user.user_uuid),
    )["structuredContent"]
    assert (missing["error_code"], missing["status"]) == (mcp_tools.PREVIEW_FILE_MISSING_CODE, 404)


# ---------------------------------------------------------------------------
# 読み取り（GET /api/source-previews/{token}/…）
# ---------------------------------------------------------------------------


def test_routes_are_public_paths_authenticated_by_token() -> None:
    for path in (
        "/source-previews/{token}/pages/{page_number}",
        "/source-previews/{token}/content",
    ):
        assert path in PUBLIC_API_PATHS
        assert permission_for_route("GET", path) is None
        # 同じ path の別の method は黙って公開されない。
        assert permission_for_route("POST", path) is not None


def test_page_and_content_return_private_responses(
    auth: ProductionAuth, previews: type[_PreviewOracle]
) -> None:
    del previews
    user = auth.user_with_permissions("searcher", ["menu.search"], knowledge_base_ids=["kb-1"])
    preview = _preview(user.user_uuid)

    page = client.get(f"{_page_path(preview, 2)}?dpi=72")
    assert page.status_code == 200
    assert page.headers["content-type"] == "image/png"
    assert page.headers["cache-control"] == "private, no-store"
    assert page.headers["referrer-policy"] == "no-referrer"
    assert _png_size(page.content) == (600, 800)
    assert client.get(_page_path(preview, 9)).status_code == 422

    content = client.get(preview["content_path"])
    assert content.status_code == 200
    assert content.headers["content-type"] == "application/pdf"
    assert content.headers["cache-control"] == "private, no-store"
    assert content.headers["access-control-allow-origin"] == "*"
    download = client.get(f"{preview['content_path']}?disposition=attachment")
    assert download.headers["content-disposition"].startswith("attachment;")

    text = client.get(_preview(user.user_uuid, "d3", "c3")["content_path"])
    assert text.status_code == 200
    assert text.headers["content-type"].startswith("application/json")
    assert text.content.decode() == '{"合成": "本文"}'


def test_signed_preview_reads_the_file_of_the_evidence_version(
    auth: ProductionAuth, previews: type[_PreviewOracle]
) -> None:
    """再処理でレシピのファイルが変わっても、根拠の版が解析したファイルを開く（#4166）。"""
    old_path = "docs/d2/r-1/old-prepared.pdf"
    _Storage.files[old_path] = _figure_pdf()
    previews.derivations[("d2", "cs-1")] = {
        "derivation_id": "dv-old",
        "preprocess_profile": "office_to_pdf",
        "converted": True,
        "converter_name": "stub",
        "derived_object_path": old_path,
        "derived_content_type": "application/pdf",
    }
    user = auth.user_with_permissions("searcher", ["menu.search"], knowledge_base_ids=["kb-1"])
    preview = _preview(user.user_uuid, "d2", "c2")
    _Storage.reads = []

    assert client.get(preview["content_path"]).status_code == 200
    assert client.get(f"{_page_path(preview, 1)}?dpi=72").status_code == 200

    assert set(_Storage.reads) == {old_path}


def test_urls_are_bound_to_user_and_recheck_permission_and_version(
    auth: ProductionAuth, previews: type[_PreviewOracle]
) -> None:
    user = auth.user_with_permissions("searcher", ["menu.search"], knowledge_base_ids=["kb-1"])
    preview = _preview(user.user_uuid)
    path = _page_path(preview)
    assert client.get(path).status_code == 200

    # 改ざん・期限切れ。
    assert client.get(path.replace("/pages/", "x/pages/")).status_code == 403
    expired, _ = _issue(subject=user.user_uuid, now=time.time() - SOURCE_PREVIEW_TTL_SECONDS - 5)
    assert client.get(f"/api/source-previews/{expired}/pages/1").status_code == 410
    # 図のトークンでは読めない。
    figure, _ = issue_figure_token(
        SECRET, subject=user.user_uuid, document_id="d1", chunk_id="c1", chunk_set_id="cs-1"
    )
    assert client.get(f"/api/source-previews/{figure}/content").status_code == 403

    # 別の利用者（kb-1 を使えない）として署名した URL では、同じ文書でも見えない。
    outsider = auth.user_with_permissions("outsider", ["menu.search"], knowledge_base_ids=["kb-2"])
    token, _ = _issue(subject=outsider.user_uuid)
    assert client.get(f"/api/source-previews/{token}/pages/1").status_code == 404
    assert client.get(f"/api/source-previews/{token}/content").status_code == 404
    assert client.get(f"/api/source-previews/{token}/content?view=reader").status_code == 404

    # 版が変わった → 409。古い版になった → 409。見えなくなった → 404。
    current = previews.visible[("d1", "c1")]
    previews.visible = {
        ("d1", "c1"): current.model_copy(
            update={"metadata": {**current.metadata, "chunk_set_id": "cs-2"}}
        )
    }
    assert client.get(path).status_code == 409
    assert client.get(f"{preview['content_path']}?view=reader").status_code == 409
    previews.visible = {}
    previews.stale = {("d1", "c1")}
    assert client.get(path).status_code == 409
    # 画面が別の origin からでも版の失効を見分けられる（#4092）。
    stale = client.get(f"{preview['content_path']}?view=reader")
    assert (stale.status_code, stale.json()["error_code"]) == (409, "source_stale")
    assert stale.headers["access-control-allow-origin"] == "*"
    assert stale.headers["cache-control"] == "private, no-store"
    previews.stale = set()
    assert client.get(preview["content_path"]).status_code == 404
    # 再索引で chunk の行が消えても、見られる文書なら版の失効（見えない文書は 404 のまま）。
    previews.visible = {("d1", "c-new"): current}
    removed = client.get(f"{preview['content_path']}?view=reader")
    assert (removed.status_code, removed.json()["error_code"]) == (409, "source_stale")
    assert client.get(path).status_code == 409
    previews.visible = {("d1", "c1"): current}
    assert client.get(path).status_code == 200

    # 権限の剥奪・ナレッジベースの対象範囲を外す・利用者の無効化。
    stored = auth.store.roles[auth.store.users[user.user_uuid].role_ids[0]]
    assert isinstance(stored, RoleRecord)
    stored.permissions = {"menu.upload"}
    assert client.get(path).status_code == 403
    assert client.get(f"{preview['content_path']}?view=reader").status_code == 403
    stored.permissions = {"menu.search"}
    stored.knowledge_base_ids = {"kb-2"}
    assert client.get(path).status_code == 404
    stored.knowledge_base_ids = {"kb-1"}
    assert client.get(path).status_code == 200
    auth.store.users[user.user_uuid].status = "INACTIVE"
    assert client.get(path).status_code == 403


def test_missing_file_and_missing_key(
    auth: ProductionAuth, previews: type[_PreviewOracle], monkeypatch: MonkeyPatch
) -> None:
    del previews
    user = auth.user_with_permissions("searcher", ["menu.search"], knowledge_base_ids=["kb-1"])
    preview = _preview(user.user_uuid)
    _Storage.files = {}
    assert client.get(_page_path(preview)).status_code == 404
    assert client.get(preview["content_path"]).status_code == 404
    monkeypatch.setattr(get_settings(), "app_service_token_secret", "")
    assert client.get(preview["content_path"]).status_code == 503


def test_access_log_masks_preview_token() -> None:
    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:1", "GET", "/api/source-previews/p1.abc.def/pages/2?dpi=144", "1.1", 200),
        None,
    )
    assert _FigureTokenAccessFilter().filter(record) is True
    assert record.getMessage() == (
        '127.0.0.1:1 - "GET /api/source-previews/{token}/pages/2?dpi=144 HTTP/1.1" 200'
    )


def test_signed_reader_is_bounded_and_does_not_fetch_file(
    auth: ProductionAuth, previews: type[_PreviewOracle]
) -> None:
    del previews
    user = auth.user_with_permissions("reader", ["menu.search"], knowledge_base_ids=["kb-1"])
    path = _preview(user.user_uuid, "d3", "c3")["content_path"]
    _Storage.reads.clear()
    response = client.get(f"{path}?view=reader")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["access-control-allow-origin"] == "*"
    assert response.json()["data"]["anchor_status"] == "unresolved"
    assert not _Storage.reads
    assert client.get(f"{path}?view=reader&scope=invalid").status_code == 422


def test_signed_original_node_rechecks_acl_and_version(
    auth: ProductionAuth, previews: type[_PreviewOracle], monkeypatch: MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from tests.test_json_source_window import fixture

    raw, payload = fixture()
    monkeypatch.setattr(
        previews, "chunk_set_extraction_recipe_ids", AsyncMock(return_value={"cs-1": "ex-1"})
    )
    monkeypatch.setattr(
        previews,
        "get_document_extraction_artifact",
        AsyncMock(return_value={"extraction_json": payload}),
        raising=False,
    )
    previews.visible[("d3", "c3")].metadata["element_ids"] = "e1"
    _Storage.files[_TEXT_PATH] = raw
    user = auth.user_with_permissions(
        "source-map-reader", ["menu.search"], knowledge_base_ids=["kb-1"]
    )
    path = _preview(user.user_uuid, "d3", "c3")["content_path"]
    response = client.get(f"{path}?view=source-map&element_id=e1")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    result = response.json()["data"]
    assert result["status"] == "exact" and result["pointer"] == "/a~0~1b/1"
    assert result["revision"] == "ex-1" and result["chunk_revision"] == "cs-1"
    assert client.get(f"{path}?view=source-map&source_index=-1").status_code == 422
    previews.visible[("d3", "c3")].metadata["chunk_set_id"] = "cs-2"
    assert client.get(f"{path}?view=source-map").status_code == 409
    previews.visible.pop(("d3", "c3"))
    assert client.get(f"{path}?view=source-map").status_code == 404


@pytest.mark.parametrize("extension", ["markdown", "MARKDOWN"])
def test_markdown_alias_is_readable(extension: str) -> None:
    assert preview_kind(f"synthetic.{extension}", None) == ("text", "original")


@pytest.mark.parametrize("extension", ["csv", "xlsx", "xls", "docx", "doc"])
def test_structured_artifact_selects_reader_without_changing_download(extension: str) -> None:
    from rag_parser_core.structured_records import STRUCTURED_RECORDS_CONTENT_TYPE

    artifact = DocumentPreprocessArtifact(
        derivation_id="dv",
        profile="structured",
        object_storage_path="docs/prepared.jsonl",
        content_type=f"{STRUCTURED_RECORDS_CONTENT_TYPE}; charset=utf-8",
        file_name="prepared.jsonl",
    )
    assert preview_kind(f"synthetic.{extension}", artifact) == ("text", "original")
    artifact.content_type = "application/octet-stream"
    if extension != "csv":
        assert preview_kind(f"synthetic.{extension}", artifact) == ("unsupported", "original")


def test_signed_structured_reader_loads_versioned_records_and_preserves_original_download(
    auth: ProductionAuth, previews: type[_PreviewOracle], monkeypatch: MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from rag_parser_core.structured_records import STRUCTURED_RECORDS_CONTENT_TYPE

    from app.services import source_reader
    from tests.test_structured_source_reader import fixture

    raw, payload = fixture()
    derivation = dict(payload["parser_artifacts"]["source_derivation"])
    derivation.update(
        {
            "derivation_id": "dv-1",
            "preprocess_profile": "structured",
            "converted": True,
            "derived_object_path": _PREPARED_PATH,
            "derived_content_type": STRUCTURED_RECORDS_CONTENT_TYPE,
            "source_sha256": "0" * 64,
        }
    )
    previews.derivations[("d2", "cs-1")] = derivation
    chunk = previews.visible[("d2", "c2")]
    chunk.metadata["element_ids"] = "r2"
    chunk.text = ""
    monkeypatch.setattr(
        source_reader,
        "resolve_source_context",
        AsyncMock(return_value=(chunk, "cs-1", "ex-1", payload)),
    )
    _Storage.files[_PREPARED_PATH] = raw
    _Storage.files["docs/d2/source.docx"] = b"synthetic-original-office"
    user = auth.user_with_permissions(
        "structured-reader", ["menu.search"], knowledge_base_ids=["kb-1"]
    )
    preview = _preview(user.user_uuid, "d2", "c2")
    assert preview["kind"] == "text"
    path = preview["content_path"]
    response = client.get(f"{path}?view=reader")
    assert response.status_code == 200, response.text
    selected = next(block for block in response.json()["data"]["blocks"] if block["cited"])
    assert selected["id"] == "r2"
    assert selected["record"]["parts"][0]["rows"][0]["label"] == "3"
    original = client.get(f"{path}?disposition=attachment")
    assert original.status_code == 200
    assert original.content == b"synthetic-original-office"
    _Storage.files[_PREPARED_PATH] = raw + b" "
    assert client.get(f"{path}?view=reader").status_code == 409
