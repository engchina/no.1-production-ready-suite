"""登録済みの文書を名前で探し、Excel・CSV の原本を渡す（#7268）。

- ``rag_find_documents`` / ``rag_get_document_file`` と ``GET /api/mcp?file=``。
- 見られない文書は、名前の検索にも原本の取得にも出ない（無い文書と同じ応答）。
- URL は取るたびに、利用者の今の権限・範囲・版を確かめ直す。
"""

from __future__ import annotations

import hashlib
import logging
import time
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest
from pr_backend_core.mcp import McpToolError
from pr_system_settings.auth.api_keys import GATEWAY_MCP_URL_HEADER
from pr_system_settings.auth.service_token import issue_service_token
from pytest import MonkeyPatch

from app.api.routes import documents as documents_route
from app.api.routes import mcp as mcp_route
from app.clients.oracle import DocumentNameRow, NamedDocument, OracleClient
from app.config import get_settings
from app.logging_config import _FigureTokenAccessFilter
from app.main import app
from app.mcp import document_files, profile_scope
from app.rag.document_file_url import issue_document_file_token, verify_document_file_token
from app.rag.figure_url import issue_figure_token
from app.rag.request_context import current_audit_request_context
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.signed_url import SignedTokenError, SignedUrlUnavailableError
from app.schemas.document import DocumentDetail, FileStatus
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.security.permissions import permission_for_route
from tests.security_support import ProductionAuth, enable_production_auth, login
from tests.support import AsgiTestClient
from tests.test_answer_scope_oracle import _chunk, _indexed_document
from tests.test_security_scope import ScopedViewOracle

client = AsgiTestClient(app)
SECRET = "test-service-token-secret-0123456789"
CSV = "部門,売上\n甲,1\n".encode()
AGENT = {"run_id": "run-1", "agent_id": "agent-1"}
APPROVED = {**AGENT, "purpose": "document_file"}


def _document(
    document_id: str, file_name: str, *, kb: str = "kb-1", data: bytes = CSV, **values: Any
) -> DocumentDetail:
    return DocumentDetail(
        id=document_id,
        file_name=file_name,
        status=FileStatus.INDEXED,
        object_storage_path=f"docs/{document_id}",
        file_size_bytes=len(data),
        content_sha256=hashlib.sha256(data).hexdigest(),
        uploaded_at=datetime(2026, 4, 1, tzinfo=UTC),
        knowledge_bases=[KnowledgeBaseRef(id=kb, name=f"ナレッジベース {kb}")],
        **values,
    )


class _Oracle:
    """利用者のナレッジベースの範囲の文書だけを返す fake（SQL の見え方の条件の代わり）。"""

    documents: dict[str, DocumentDetail] = {}
    unreadable: set[str] = set()

    def _superseded(self, item: DocumentDetail) -> bool:
        source = self.documents.get(item.duplicate_of_document_id or "")
        reused = source if item.id in self.unreadable else None
        return any(one and one.superseded_by_document_id for one in (item, reused))

    def _direct(self) -> set[str]:
        allowed = current_audit_request_context().allowed_knowledge_base_ids
        return {
            item.id
            for item in self.documents.values()
            if allowed is None or any(ref.id in allowed for ref in item.knowledge_bases)
        }

    def _visible(self) -> list[DocumentDetail]:
        kept = self._direct()
        # 重複の登録が見えれば、正本も見える（`_oracle_document_knowledge_base_scope_predicates`）。
        kept |= {self.documents[key].duplicate_of_document_id or key for key in kept}
        return [item for item in self.documents.values() if item.id in kept]

    async def list_document_names(self, document_id: str | None = None) -> list[DocumentNameRow]:
        return [
            DocumentNameRow(
                item.id,
                item.file_name,
                (item.id in self.unreadable and item.duplicate_of_document_id) or item.id,
                item.content_sha256,
                self._superseded(item),
                item.id in self._direct(),
            )
            for item in sorted(self._visible(), key=lambda item: item.file_name)
            if document_id in (None, item.id, item.duplicate_of_document_id)
        ]

    async def list_named_documents(self, document_ids: Sequence[str]) -> list[NamedDocument]:
        allowed = current_audit_request_context().allowed_knowledge_base_ids
        return [
            NamedDocument(
                summary=item.model_copy(
                    update={
                        "knowledge_bases": [
                            ref
                            for ref in item.knowledge_bases
                            if allowed is None or ref.id in allowed
                        ]
                    }
                ),
                readable=item.id not in self.unreadable,
            )
            for item in self._visible()
            if item.id in document_ids
        ]

    async def get_document(self, document_id: str) -> DocumentDetail | None:
        return next((item for item in self._visible() if item.id == document_id), None)

    get_document_summary = get_document


class _Storage:
    files: dict[str, bytes] = {}

    async def get(self, path: str) -> bytes:
        if path not in self.files:
            raise FileNotFoundError(path)
        return self.files[path]


@pytest.fixture
def auth(monkeypatch: MonkeyPatch) -> ProductionAuth:
    production = enable_production_auth(monkeypatch)
    monkeypatch.setattr(get_settings(), "app_service_token_secret", SECRET)
    monkeypatch.setattr(document_files, "OracleClient", _Oracle)
    monkeypatch.setattr(mcp_route, "OracleClient", _Oracle)
    monkeypatch.setattr(documents_route, "ObjectStorageClient", _Storage)
    _set_documents(_document("d1", "売上明細.csv"))
    return production


def _set_documents(*documents: DocumentDetail) -> None:
    _Oracle.documents = {item.id: item for item in documents}
    _Oracle.unreadable = set()
    _Storage.files = {str(item.object_storage_path): CSV for item in documents}


def _headers(
    user_uuid: str, claims: dict[str, Any] | None = None, profile_ids: list[str] | None = None
) -> dict[str, str]:
    token = issue_service_token(
        SECRET,
        subject=user_uuid,
        audience="rag",
        issuer="agent",
        claims=claims or AGENT,
        profile_ids=profile_ids,
    )
    return {"Authorization": f"Bearer {token}"}


def _user(auth: ProductionAuth, kb: str = "kb-1", **values: Any) -> str:
    user = auth.user_with_permissions(
        f"user-{uuid4().hex[:8]}", ["menu.chat"], knowledge_base_ids=[kb], **values
    )
    return user.user_uuid


def _call(name: str, arguments: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
    response = client.post(
        "/api/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
        headers=headers,
    )
    assert response.status_code == 200, response.text
    content: dict[str, Any] = response.json()["result"]["structuredContent"]
    return content


def _find(name: str, headers: dict[str, str], **arguments: Any) -> dict[str, Any]:
    return _call("rag_find_documents", {"name": name, **arguments}, headers)


def _file(document_id: str, headers: dict[str, str]) -> dict[str, Any]:
    return _call("rag_get_document_file", {"document_id": document_id}, headers)


def _path(file: dict[str, Any]) -> str:
    return "/api/mcp?" + str(file["download_url"]).split("?", 1)[1]


def test_hidden_documents_are_not_found_by_name_or_by_id(auth: ProductionAuth) -> None:
    _set_documents(_document("d1", "売上.csv"), _document("d2", "売上.csv", kb="kb-2"))
    user = _user(auth)
    found = _find("売上", _headers(user))
    assert [item["document_id"] for item in found["documents"]] == ["d1"]
    assert found["truncated"] is False
    # 見られない文書と、無い文書は、同じ応答（存在も分からない）。
    hidden = _file("d2", _headers(user, APPROVED))
    assert hidden == _file("missing", _headers(user, APPROVED))
    assert (hidden["error_code"], hidden["status"]) == ("source_not_found", 404)
    # 1 件も見られない利用者には、見られない文書があることも件数も示さない。
    outsider = _headers(_user(auth, "kb-9"))
    assert _find("売上", outsider)["documents"] == []
    assert _find("売上", outsider) == _find("存在しない名前", outsider)


def test_tools_need_the_search_or_chat_permission(auth: ProductionAuth) -> None:
    user = auth.user_with_permissions("uploader", ["menu.upload"], knowledge_base_ids=["kb-1"])
    for name, arguments in (
        ("rag_find_documents", {"name": "売上"}),
        ("rag_get_document_file", {"document_id": "d1"}),
    ):
        denied = _call(name, arguments, _headers(user.user_uuid, APPROVED))
        assert denied["error_code"] == "MCP_TOOL_FORBIDDEN"


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("%", {"割合 50%.csv"}),
        ("_", {"A_b.csv"}),
        ("a_B", {"A_b.csv"}),
        ("Ａ＿Ｂ", {"A_b.csv"}),
        ("ガイド", {"ｶﾞｲﾄﾞ.csv", "か\u3099イド ガイド.csv"}),
        ("カ\u3099イト\u3099", {"ｶﾞｲﾄﾞ.csv", "か\u3099イド ガイド.csv"}),
        ("50% 割合", {"割合 50%.csv"}),
        ("50%\u3000割合", {"割合 50%.csv"}),
        (".*", set()),
        ("\\", set()),
        ("' OR 1=1 --", set()),
    ],
)
def test_names_are_compared_literally_after_width_and_case(
    auth: ProductionAuth, name: str, expected: set[str]
) -> None:
    names = ["割合 50%.csv", "A_b.csv", "Axb.csv", "ｶﾞｲﾄﾞ.csv", "か\u3099イド ガイド.csv"]
    _set_documents(*(_document(f"d{index}", item) for index, item in enumerate(names)))
    found = _find(name, _headers(_user(auth)))
    assert {item["file_name"] for item in found["documents"]} == expected
    assert (found["next_step"] is None) is bool(expected)


def test_limit_is_reported_and_blank_name_is_refused(auth: ProductionAuth) -> None:
    _set_documents(*(_document(f"d{index:02}", f"売上 {index:02}.csv") for index in range(30)))
    headers = _headers(_user(auth))
    found = _find("売上", headers)
    assert len(found["documents"]) == document_files.FIND_DOCUMENTS_DEFAULT
    assert found["truncated"] is True and found["next_step"]
    assert len(_find("売上", headers, limit=50)["documents"]) == 30
    for arguments in ({"name": "  "}, {"name": "売上", "limit": 51}, {"name": ""}):
        refused = _call("rag_find_documents", arguments, headers)
        assert refused["error_code"] == "MCP_TOOL_ARGUMENTS_INVALID"


def test_found_document_tells_what_can_be_done_with_it(
    auth: ProductionAuth, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "chat_attachment_max_bytes", 1024 * 1024)
    _set_documents(
        _document("d1", "資料.pdf"),
        _document("d2", "資料.XLSX"),
        _document("d3", "資料 大.csv", data=b"x" * 1024 * 1024),
        _document("d4", "資料 旧.csv", superseded_by_document_id="d2"),
    )
    user = _user(auth)
    # 旧版は、求めたときだけ返す。
    current = _find("資料", _headers(user))["documents"]
    assert sorted(item["document_id"] for item in current) == ["d1", "d2", "d3"]
    documents = _find("資料", _headers(user), include_superseded=True)["documents"]
    found = {item["document_id"]: item for item in documents}
    assert {key: item["file_available"] for key, item in found.items()} == {
        "d1": False,
        "d2": True,
        "d3": False,  # 上限は添付と同じで、その値を含まない
        "d4": True,
    }
    assert [key for key, item in found.items() if item["superseded"]] == ["d4"]
    assert found["d1"]["knowledge_bases"] == ["ナレッジベース kb-1"]
    approved = _headers(user, APPROVED)
    assert _file("d1", approved)["error_code"] == "document_file_unsupported"
    assert _file("d3", approved)["error_code"] == "document_file_too_large"
    assert _file("d2", approved)["version"] == found["d2"]["version"]


def test_duplicates_are_returned_once_as_the_original_document(auth: ProductionAuth) -> None:
    """会話で外した資料・本文の読み取りは正本の ID を使うので、正本の ID で返す。"""
    _set_documents(
        _document("d1", "売上.csv", kb="kb-2"),
        _document("d2", "売上の写し.csv", duplicate_of_document_id="d1"),
    )
    _Oracle.unreadable = {"d2"}
    [found] = _find("写し", _headers(_user(auth)))["documents"]
    assert (found["document_id"], found["file_name"], found["other_names"]) == (
        "d1",
        "売上.csv",
        ["売上の写し.csv"],
    )
    # 正本のナレッジベースが利用者の範囲の外でも、当たった登録の所属が分かる。
    assert "ナレッジベース kb-1" in found["knowledge_bases"]
    assert len(_find("売上", _headers(_user(auth)))["documents"]) == 1
    # 自前の索引がある重複は、回答の資料にも外す資料にも自分の ID で出るので、まとめない。
    _Oracle.unreadable = set()
    [found] = _find("写し", _headers(_user(auth)))["documents"]
    assert (found["document_id"], found["read_document_id"]) == ("d2", "d2")


@pytest.mark.parametrize("kb", ["kb-1", "kb-2"])
@pytest.mark.parametrize("data", [CSV, b"other"])
def test_current_duplicate_of_a_superseded_original_is_superseded(
    auth: ProductionAuth, kb: str, data: bytes
) -> None:
    """正本が旧版なら、正本の本文を使う重複も旧版として扱う（検索は旧版の正本を返さない）。"""
    _set_documents(
        _document("d1", "売上.csv", kb=kb, superseded_by_document_id="d9"),
        _document("d2", "売上.csv", data=data, duplicate_of_document_id="d1"),
    )
    _Oracle.unreadable = {"d2"}
    user = _user(auth)
    assert _find("売上", _headers(user))["documents"] == []
    documents = _find("売上", _headers(user), include_superseded=True)["documents"]
    assert documents and all(item["superseded"] for item in documents)
    for item in documents:
        file = _file(item["document_id"], _headers(user, APPROVED))
        assert file["version"] == item["version"]
    # 自前の索引がある重複は、自分の本文を使うので今の版。
    _Oracle.unreadable = set()
    [found] = _find("売上", _headers(user))["documents"]
    assert (found["document_id"], found["superseded"]) == ("d2", False)


def test_url_stops_when_the_original_of_the_duplicate_is_superseded(auth: ProductionAuth) -> None:
    """URL を作った後に正本が旧版になると、重複が今の版のままでも取れない。"""
    original = _document("d1", "売上.csv", kb="kb-2")
    copy = _document("d2", "売上.csv", duplicate_of_document_id="d1")
    _set_documents(original, copy)
    _Oracle.unreadable = {"d2"}
    path = _path(_file("d1", _headers(_user(auth), APPROVED)))
    assert client.get(path).status_code == 200
    _set_documents(original.model_copy(update={"superseded_by_document_id": "d9"}), copy)
    _Oracle.unreadable = {"d2"}
    assert client.get(path).status_code == 409


def test_superseded_duplicate_is_not_found(auth: ProductionAuth) -> None:
    _set_documents(
        _document("d1", "売上.csv"),
        _document("d2", "写し.csv", duplicate_of_document_id="d1", superseded_by_document_id="d9"),
    )
    assert _find("写し", _headers(_user(auth)))["documents"] == []


@pytest.mark.parametrize("own_index", [False, True])
@pytest.mark.parametrize("superseded", [False, True])
def test_original_outside_the_scope_is_reached_only_through_its_duplicate(
    auth: ProductionAuth, own_index: bool, superseded: bool
) -> None:
    """正本が範囲の外のナレッジベースにだけあるとき、検索と同じ条件でだけ正本を返す・渡す。

    検索が正本に届くのは、自前の索引が無い重複からだけ。旧版かは、その重複の登録で決まる。
    """
    newer: dict[str, Any] = {"superseded_by_document_id": "d9"} if superseded else {}
    _set_documents(
        _document("d1", "売上.csv", kb="kb-2"),
        _document("d2", "写し.csv", duplicate_of_document_id="d1", **newer),
    )
    _Oracle.unreadable = set() if own_index else {"d2"}
    user = _user(auth)
    # 正本の名前で探す（正本そのものは、利用者のナレッジベースに無い）。
    current = _find("売上", _headers(user))["documents"]
    every = _find("売上", _headers(user), include_superseded=True)["documents"]
    file = _file("d1", _headers(user, APPROVED))
    if own_index:
        assert current == every == []
        assert file["error_code"] == "source_not_found"
        copies = _find("写し", _headers(user), include_superseded=True)["documents"]
        assert [item["document_id"] for item in copies] == ["d2"]
        return
    assert [item["document_id"] for item in current] == ([] if superseded else ["d1"])
    [found] = every
    assert (found["document_id"], found["superseded"]) == ("d1", superseded)
    assert found["knowledge_bases"] == ["ナレッジベース kb-1"]
    assert found["version"] == file["version"]
    assert client.get(_path(file)).content == CSV


def test_url_stops_when_the_duplicate_no_longer_reaches_the_original(
    auth: ProductionAuth,
) -> None:
    """URL を作った後に、重複が自前の索引を持つ・旧版になると、正本は取れない。"""
    original = _document("d1", "売上.csv", kb="kb-2")
    copy = _document("d2", "写し.csv", duplicate_of_document_id="d1")
    _set_documents(original, copy)
    _Oracle.unreadable = {"d2"}
    path = _path(_file("d1", _headers(_user(auth), APPROVED)))
    assert client.get(path).status_code == 200
    _Oracle.unreadable = set()
    assert client.get(path).status_code == 404
    _set_documents(original, copy.model_copy(update={"superseded_by_document_id": "d9"}))
    _Oracle.unreadable = {"d2"}
    assert client.get(path).status_code == 409


def test_original_with_another_file_is_replaced_by_the_registration_of_the_user(
    auth: ProductionAuth,
) -> None:
    """正本が範囲の外でファイルも違えば、正本の名前で探しても、利用者の側の登録を返す。"""
    _set_documents(
        _document("d1", "売上.csv", kb="kb-2"),
        _document("d2", "写し.csv", data=b"other", duplicate_of_document_id="d1"),
    )
    _Oracle.unreadable = {"d2"}
    user = _user(auth)
    [found] = _find("売上", _headers(user))["documents"]
    assert (found["document_id"], found["read_document_id"], found["other_names"]) == (
        "d2",
        "d1",
        ["売上.csv"],
    )
    assert _file("d1", _headers(user, APPROVED))["error_code"] == "source_not_found"


def test_duplicate_with_another_file_keeps_its_own_original(auth: ProductionAuth) -> None:
    """本文は同じでもファイルが違う重複は、正本のファイルに置き換えない（本文は正本で読む）。"""
    _set_documents(
        _document("d1", "売上.csv"),
        _document("d2", "売上.csv", data=b"other", duplicate_of_document_id="d1"),
    )
    _Storage.files["docs/d2"] = b"other"
    _Oracle.unreadable = {"d2"}
    user = _user(auth)
    first, second = _find("売上", _headers(user))["documents"]
    assert (first["document_id"], first["read_document_id"]) == ("d1", "d1")
    assert (second["document_id"], second["read_document_id"], second["readable"]) == (
        "d2",
        "d1",
        True,
    )
    assert first["version"] != second["version"]
    file = _file("d2", _headers(user, APPROVED))
    assert client.get(_path(file)).content == b"other"
    # 自分の本文を取り込んだ重複は、自分の id で読む。
    _Oracle.unreadable = set()
    assert _find("売上", _headers(user))["documents"][1]["read_document_id"] == "d2"


def test_url_returns_the_original_and_is_recorded(
    auth: ProductionAuth, monkeypatch: MonkeyPatch, audit_results: list[tuple[str, str]]
) -> None:
    file = _file("d1", _headers(_user(auth), APPROVED))
    assert (file["file_name"], file["file_size_bytes"]) == ("売上明細.csv", len(CSV))
    assert file["download_url"].startswith("http://testserver/api/mcp?file=")
    # 中身は結果に入らない。
    assert "甲" not in str(file)
    response = client.get(_path(file))
    assert (response.status_code, response.content) == (200, CSV)
    assert response.headers["content-disposition"].startswith("attachment;")
    assert response.headers["cache-control"] == "private, no-store"
    assert ("文書のファイルを取得", "success") in audit_results

    monkeypatch.setattr(get_settings(), "app_public_base_url", "https://suite.example.test")
    url = _file("d1", _headers(_user(auth), APPROVED))["download_url"]
    assert url.startswith("https://suite.example.test/rag/api/mcp?file=")
    gateway = "https://gw.example.test/suite/rag/api/mcp"
    headers = {**_headers(_user(auth), APPROVED), GATEWAY_MCP_URL_HEADER: gateway}
    assert _file("d1", headers)["download_url"].startswith(f"{gateway}?file=")


def test_model_calls_in_a_run_get_no_url(auth: ProductionAuth) -> None:
    """claim `purpose` の無いサービストークン（モデルの呼び出し）では作らない。"""
    user = _user(auth)
    for claims in (AGENT, {**AGENT, "purpose": "source_preview"}):
        refused = _file("d1", _headers(user, claims))
        assert (refused["error_code"], refused["status"]) == ("document_file_not_allowed", 403)


def test_url_rechecks_the_current_user_permission_scope_and_version(auth: ProductionAuth) -> None:
    user = _user(auth)
    path = _path(_file("d1", _headers(user, APPROVED)))
    assert client.get(path).status_code == 200

    # 新しい版が登録された。
    original = _Oracle.documents["d1"]
    _Oracle.documents["d1"] = original.model_copy(update={"superseded_by_document_id": "d9"})
    assert client.get(path).status_code == 409
    # 保存先のファイルが、登録した内容と違う。
    _Oracle.documents["d1"] = original
    _Storage.files["docs/d1"] = b"changed"
    assert client.get(path).status_code == 409
    _Storage.files.clear()
    assert client.get(path).status_code == 404
    _Storage.files["docs/d1"] = CSV
    # 文書がナレッジベースから外れた・削除された。
    _Oracle.documents = {"d1": _document("d1", "売上明細.csv", kb="kb-2")}
    moved = client.get(path)
    _Oracle.documents = {}
    deleted = client.get(path)
    assert (moved.status_code, deleted.status_code) == (404, 404)
    assert moved.json()["error_messages"] == deleted.json()["error_messages"]
    _Oracle.documents = {"d1": original}
    # ロールの権限・利用者の状態が変わった。
    stored = auth.store.get_user(user)
    assert stored is not None
    role = auth.create_role(["menu.upload"], knowledge_base_ids=["kb-1"])
    auth.store.update_user(
        user,
        expected_version=stored.version,
        display_name=stored.display_name,
        status="ACTIVE",
        role_ids=[role.role_id],
    )
    assert client.get(path).status_code == 403


def test_url_keeps_the_data_scope_of_the_calling_agent(
    auth: ProductionAuth, monkeypatch: MonkeyPatch
) -> None:
    views = {
        "bv-1": SearchAnswerProfileConfig(knowledge_base_ids=["kb-1"]),
        "bv-2": SearchAnswerProfileConfig(knowledge_base_ids=["kb-2"]),
    }
    monkeypatch.setattr(profile_scope, "OracleClient", lambda *_a, **_k: ScopedViewOracle(views))
    _set_documents(_document("d1", "売上.csv"), _document("d2", "売上.csv", kb="kb-2"))
    user = auth.user_with_permissions(
        "scoped",
        ["menu.search"],
        search_answer_profile_ids=["bv-1", "bv-2"],
        knowledge_base_ids=["kb-1", "kb-2"],
    ).user_uuid
    scoped = _headers(user, APPROVED, ["bv-1"])
    assert [item["document_id"] for item in _find("売上", scoped)["documents"]] == ["d1"]
    assert _file("d2", scoped)["error_code"] == "source_not_found"
    path = _path(_file("d1", scoped))
    assert client.get(path).status_code == 200
    # URL を作った後に、範囲のプロファイルの参照先から外れた。利用者自身には見える文書でも渡さない。
    views["bv-1"] = SearchAnswerProfileConfig(knowledge_base_ids=["kb-2"])
    assert client.get(path).status_code == 404
    assert client.get(_path(_file("d1", _headers(user, APPROVED)))).status_code == 200


def test_api_key_url_stops_when_the_key_is_revoked(auth: ProductionAuth) -> None:
    auth.user_with_permissions("searcher", ["menu.search"], knowledge_base_ids=["kb-1"])
    session = login(client, "searcher")
    created = client.post(
        "/api/account/api-keys",
        json={"name": "外部", "products": ["rag"], "expires_in_days": 30},
        headers=session,
    ).json()["data"]
    headers = {"Authorization": f"Bearer {created['token']}"}
    assert [item["document_id"] for item in _find("売上", headers)["documents"]] == ["d1"]
    path = _path(_file("d1", headers))
    assert client.get(path).content == CSV
    client.delete(f"/api/account/api-keys/{created['key']['id']}", headers=session)
    assert client.get(path).status_code == 403


def test_get_without_a_valid_token_reads_nothing(
    auth: ProductionAuth, monkeypatch: MonkeyPatch
) -> None:
    assert permission_for_route("GET", "/mcp") is None
    assert client.get("/api/mcp").status_code == 405
    user = _user(auth)
    path = _path(_file("d1", _headers(user, APPROVED)))
    assert client.get(f"{path}x").status_code == 403
    values: dict[str, Any] = {"subject": user, "document_id": "d1", "version": "v"}
    old, _ = issue_document_file_token(SECRET, **values, now=time.time() - 400)
    assert client.get(f"/api/mcp?file={old}").status_code == 410
    # 別の用途のトークンは使えない。
    figure, _ = issue_figure_token(
        SECRET, subject=user, document_id="d1", chunk_id="c1", chunk_set_id=None
    )
    assert client.get(f"/api/mcp?file={figure}").status_code == 403
    with pytest.raises(SignedTokenError):
        verify_document_file_token(SECRET, figure)
    monkeypatch.setattr(get_settings(), "app_service_token_secret", "")
    assert client.get(path).status_code == 503
    with pytest.raises(SignedUrlUnavailableError):
        issue_document_file_token("", **values)


def test_access_log_masks_the_file_token() -> None:
    for path in ("/api/mcp?file=d1.body.sign", "/rag/api/mcp?x=1&file=d1.body.sign&y=2"):
        record = logging.LogRecord(
            "uvicorn.access", logging.INFO, "", 0, "%s", ("1", "GET", path, "1.1", 200), None
        )
        assert _FigureTokenAccessFilter().filter(record) is True
        assert "d1.body.sign" not in str(record.args)
        assert "file={token}" in str(record.args)


@pytest.mark.usefixtures("oracle_db")
async def test_names_and_details_follow_the_viewer_scope_on_real_oracle() -> None:
    from dataclasses import replace

    from app.rag.request_context import reset_audit_request_context, set_audit_request_context

    oracle = OracleClient()
    token = uuid4().hex[:12]
    kb_a = await oracle.create_knowledge_base(name=f"名前 A {token}")
    kb_b = await oracle.create_knowledge_base(name=f"名前 B {token}")

    async def create(name: str, kb_id: str, **values: Any) -> str:
        created = await oracle.create_document(
            file_name=f"{name}-{token}.csv",
            object_storage_path=f"local://{name}-{token}.csv",
            content_type="text/csv",
            knowledge_base_ids=[kb_id],
            **values,
        )
        return str(created.id)

    in_a = await create("売上 10", kb_a.id)
    await create("売上 9", kb_b.id)
    original = await create("正本", kb_b.id)
    copy = await create("写し", kb_a.id, duplicate_of_document_id=original, content_sha256="a" * 64)
    await oracle.set_document_superseded_by(in_a, copy)
    ids = [in_a, original, copy, "missing"]
    scoped = set_audit_request_context(
        replace(current_audit_request_context(), allowed_knowledge_base_ids=frozenset({kb_a.id}))
    )
    try:
        rows = [row for row in await oracle.list_document_names() if token in row.file_name]
        details = await oracle.list_named_documents(ids)
    finally:
        reset_audit_request_context(scoped)
    # 見られるのは A の文書と、A の写しの正本だけ（B だけの文書は名前も出ない）。
    by_row = {row.document_id: (row.content_sha256, row.superseded) for row in rows}
    assert by_row == {in_a: (None, True), original: (None, False), copy: ("a" * 64, False)}
    # 索引の無い重複の本文は正本。
    sources = {row.document_id: row.source_document_id for row in rows}
    assert sources == {in_a: in_a, original: original, copy: original}
    assert {item.summary.id for item in details} == {in_a, original, copy}
    assert {item.summary.id: item.readable for item in details}[in_a] is False
    by_id = {item.summary.id: item.summary for item in details}
    assert [ref.name for ref in by_id[in_a].knowledge_bases] == [f"名前 A {token}"]
    # 正本だけがある B のナレッジベースの名前は、利用者に見えない。
    assert by_id[original].knowledge_bases == []


@pytest.mark.usefixtures("oracle_db")
async def test_original_outside_the_scope_follows_the_search_rule_on_real_oracle() -> None:
    """範囲の外の正本には、名前・本文・原本のどれも、検索と同じ条件でだけ届く。"""
    from dataclasses import replace

    from app.rag.request_context import reset_audit_request_context, set_audit_request_context

    oracle = OracleClient()
    token = uuid4().hex[:12]
    inside = await oracle.create_knowledge_base(name=f"範囲の中 {token}")
    outside = await oracle.create_knowledge_base(name=f"範囲の外 {token}")

    async def pair(name: str, *, own_index: bool) -> tuple[str, str]:
        digest = hashlib.sha256(f"{name}{token}".encode()).hexdigest()
        original = await _indexed_document(
            oracle,
            file_name=f"正本 {name} {token}.csv",
            chunks=[_chunk(0, "本文")],
            knowledge_base_ids=[outside.id],
            content_sha256=digest,
        )
        if own_index:
            return original, await _indexed_document(
                oracle,
                file_name=f"写し {name} {token}.csv",
                chunks=[_chunk(0, "本文")],
                duplicate_of_document_id=original,
                knowledge_base_ids=[inside.id],
                content_sha256=digest,
            )
        copy = await oracle.create_document(
            file_name=f"写し {name} {token}.csv",
            object_storage_path=f"local://{name}-{token}.csv",
            content_type="text/csv",
            duplicate_of_document_id=original,
            knowledge_base_ids=[inside.id],
            content_sha256=digest,
        )
        return original, str(copy.id)

    own_original, own_copy = await pair("索引あり", own_index=True)
    original, copy = await pair("索引なし", own_index=False)

    async def found(name: str, **values: Any) -> list[tuple[str, str, bool]]:
        arguments = document_files.FindDocumentsInput(name=f"{name} {token}", **values)
        output = await document_files.find_documents(arguments)
        assert all(item.knowledge_bases for item in output.documents)
        return [
            (item.document_id, item.read_document_id, item.superseded) for item in output.documents
        ]

    async def file_version(document_id: str) -> str | None:
        document = await oracle.get_document_summary(document_id)
        assert document is not None
        try:
            return await document_files.document_file_version(oracle, document)
        except McpToolError:
            return None

    scoped = set_audit_request_context(
        replace(current_audit_request_context(), allowed_knowledge_base_ids=frozenset({inside.id}))
    )
    try:
        # 自前の索引がある重複からは、正本に届かない。
        assert await found("正本 索引あり") == []
        assert await found("写し 索引あり") == [(own_copy, own_copy, False)]
        assert await file_version(own_original) is None
        assert await file_version(own_copy) is not None
        assert (await oracle.document_reading_index(own_original))[1] == []
        assert (await oracle.document_reading_index(own_copy))[1] != []
        # 自前の索引が無い重複からは、正本に届く。
        assert await found("正本 索引なし") == [(original, original, False)]
        assert (await oracle.document_reading_index(original))[1] != []
        current = await file_version(original)
        # 正本が旧版なら、重複が今の版でも旧版（検索と同じ）。
        await oracle.set_document_superseded_by(original, own_original)
        assert await found("正本 索引なし") == []
        assert await found("写し 索引なし", include_superseded=True) == [(original, original, True)]
        assert await file_version(original) not in (None, current)
        await oracle.set_document_superseded_by(original, None)
        assert await file_version(original) == current
        # 重複を旧版にすると、求めたときだけ旧版として返す。版も変わる。
        await oracle.set_document_superseded_by(copy, own_copy)
        assert await found("正本 索引なし") == []
        assert await found("正本 索引なし", include_superseded=True) == [(original, original, True)]
        assert await file_version(original) not in (None, current)
        # 検索と同じく、アーカイブしたナレッジベースの登録からは、どれにも届かない。
        await oracle.archive_knowledge_base(inside.id)
        for name in ("索引あり", "索引なし"):
            assert await found(name, include_superseded=True) == []
        for document_id in (own_original, own_copy, original, copy):
            assert await file_version(document_id) is None
            assert (await oracle.document_reading_index(document_id))[1] == []
    finally:
        reset_audit_request_context(scoped)
    # 範囲の制限が無い利用者には、正本も重複も自分の登録として見える。
    assert len(await found("索引あり")) == 2
