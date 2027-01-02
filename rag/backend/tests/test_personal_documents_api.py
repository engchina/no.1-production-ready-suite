"""個人用の資料の API: 上限・ファイル名を残さないこと・検索の切り替え（D-7274）。"""

import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import HTTPException
from pr_system_settings.audit_log.records import AuditLogEntry
from pr_system_settings.audit_log.writer import AuditLog

from app.api.routes import documents as shared
from app.api.routes import feedback as feedback_route
from app.api.routes import personal_documents as routes
from app.api.routes import search as search_routes
from app.api.routes.search import _with_personal_documents
from app.clients.object_storage import ObjectStorageClient
from app.clients.oracle import OracleClient, personal_knowledge_base_id
from app.config import get_settings
from app.main import app
from app.rag.personal_documents import (
    PERSONAL_DOCUMENT_LABEL,
    PersonalDocumentLimitError,
    PersonalDocumentLimits,
    PersonalDocumentUsage,
    personal_storage_key,
)
from app.rag.request_context import (
    NO_PERSONAL_SCOPE,
    AuditRequestContext,
    PersonalScope,
    current_audit_request_context,
)
from app.schemas.document import DocumentDetail, IngestionJob, IngestionJobStatus
from app.schemas.search import SearchRequest
from app.security.permissions import MENU_PERSONAL_DOCUMENTS
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient
from tests.test_document_workspace import FakeWorkspaceOracle
from tests.test_personal_documents_routes import scope_context

client = AsgiTestClient(app, raise_app_exceptions=False)
_NAME = "内緒の資料.txt"


class PersonalOracle(FakeWorkspaceOracle):
    """登録した人の範囲だけを確かめる fake。"""

    async def personal_document_usage(self) -> PersonalDocumentUsage:
        sizes = [item.file_size_bytes or 0 for item in self.documents.values()]
        return PersonalDocumentUsage(files=len(sizes), total_bytes=sum(sizes))

    async def create_document(
        self, *, personal_limits: PersonalDocumentLimits | None = None, **values: Any
    ) -> DocumentDetail:
        personal = current_audit_request_context().personal
        assert personal_limits is not None
        assert personal.only and personal.owner_user_uuid
        personal_limits.check(
            await self.personal_document_usage(),
            added_files=1,
            added_bytes=values["file_size_bytes"],
        )
        detail = await super().create_document(**values)
        self.documents[detail.id] = detail.model_copy(update={"personal": True})
        return self.documents[detail.id]


@pytest.fixture
def oracle(monkeypatch: pytest.MonkeyPatch) -> PersonalOracle:
    fake = PersonalOracle()
    monkeypatch.setattr(shared, "OracleClient", lambda: fake)
    monkeypatch.setattr(routes, "OracleClient", lambda: fake)
    return fake


@pytest.fixture
def entries(monkeypatch: pytest.MonkeyPatch) -> list[AuditLogEntry]:
    found: list[AuditLogEntry] = []
    monkeypatch.setattr(AuditLog, "record", lambda _self, entry: found.append(entry))
    return found


@pytest.fixture
def me(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("me", [MENU_PERSONAL_DOCUMENTS])
    return login(client, "me")


def _job(
    document_id: str,
    status: IngestionJobStatus = IngestionJobStatus.QUEUED,
    skip_reason: str | None = None,
) -> IngestionJob:
    return IngestionJob(
        id="job-1",
        document_id=document_id,
        status=status,
        skip_reason=skip_reason,
        parser_profile="default",
        queued_at=datetime.now(UTC),
    )


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    ids: list[str] = []

    async def enqueue(document_id: str, **_: Any) -> IngestionJob:
        ids.append(document_id)
        return _job(document_id)

    monkeypatch.setattr(shared, "_enqueue_ingestion_job_for_document", enqueue)
    return ids


def _upload(headers: dict[str, str], *names: str, content: bytes = b"synthetic") -> Any:
    return client.post(
        "/api/personal-documents",
        headers=headers,
        files=[("files", (name, content + name.encode(), "text/plain")) for name in names],
    )


def _objects() -> list[str]:
    root = Path(get_settings().local_storage_dir)
    return [str(path.relative_to(root)) for path in root.rglob("*") if path.is_file()]


def test_upload_starts_ingestion_and_keeps_the_name_out_of_logs(
    oracle: PersonalOracle,
    me: dict[str, str],
    started: list[str],
    entries: list[AuditLogEntry],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    response = _upload(me, _NAME)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert (data["uploaded_count"], data["not_started_count"]) == (1, 0)
    # 本人の画面には名前を出し、登録の後すぐに取り込みを始める。
    assert data["items"][0]["file_name"] == _NAME
    assert started == [data["items"][0]["id"]]
    # 保存先・監査・ログには残さない。
    [stored] = _objects()
    assert "内緒" not in stored and stored.endswith("source.txt")
    [entry] = [item for item in entries if item.target_id]
    assert (entry.target_id, entry.target_name) == (started[0], PERSONAL_DOCUMENT_LABEL)
    assert "内緒" not in repr(entries)
    assert all("内緒" not in repr(record.__dict__) for record in caplog.records)


def test_content_that_differs_from_the_extension_is_refused(
    oracle: PersonalOracle, me: dict[str, str], started: list[str]
) -> None:
    """拡張子と中身が違う資料は、共通の文書と同じ検査で、保存も取り込みもしない（#7956）。"""
    data = _upload(me, "image.txt", content=b"\x89PNG\r\n\x1a\n").json()["data"]
    assert data["items"] == []
    [failed] = data["failed_items"]
    assert (failed["file_name"], failed["status_code"]) == ("image.txt", 415)
    assert "中身が拡張子の形式と一致しません" in failed["message"]
    assert started == [] and _objects() == []


def test_same_content_is_reported_as_a_duplicate(
    oracle: PersonalOracle, me: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """同じ内容の資料は取り込まないので、始めた件数に入れず、重複元を返す（#7728）。"""

    async def enqueue(document_id: str, **_: Any) -> IngestionJob:
        return _job(document_id)

    with monkeypatch.context() as patch:
        patch.setattr(shared, "_enqueue_ingestion_job_for_document", enqueue)
        [source] = _upload(me, "a.txt").json()["data"]["items"]
    data = _upload(me, "a.txt").json()["data"]
    assert (data["uploaded_count"], data["duplicate_count"], data["not_started_count"]) == (1, 1, 0)

    [item] = data["items"]
    detail = client.get(f"/api/personal-documents/{item['id']}", headers=me).json()["data"]
    assert detail["status"] == "UPLOADED"
    assert detail["duplicate_source"]["id"] == source["id"]
    job = client.post(f"/api/personal-documents/{item['id']}/ingestion", headers=me).json()["data"]
    assert (job["status"], job["skip_reason"]) == ("SKIPPED", "duplicate_content")


def test_unsupported_document_is_not_counted_as_started(
    oracle: PersonalOracle, me: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """重複以外の理由で飛ばした資料も、取り込みを始めた件数に入れない（#7728）。"""

    async def skipped(document_id: str, **_: Any) -> IngestionJob:
        return _job(document_id, IngestionJobStatus.SKIPPED, "unsupported_format")

    monkeypatch.setattr(shared, "_enqueue_ingestion_job_for_document", skipped)
    data = _upload(me, "a.txt").json()["data"]
    assert (data["duplicate_count"], data["not_started_count"]) == (0, 1)


def test_failures_do_not_leave_the_name_in_logs(
    oracle: PersonalOracle,
    me: dict[str, str],
    started: list[str],
    entries: list[AuditLogEntry],
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    caplog.set_level(logging.DEBUG)

    async def broken(*_: object, **__: object) -> None:
        raise RuntimeError("保存できません")

    with monkeypatch.context() as patch:
        patch.setattr(ObjectStorageClient, "put", broken)
        assert _upload(me, _NAME).json()["data"]["failed_count"] == 1
    monkeypatch.setattr(shared, "_enqueue_ingestion_job_for_document", broken)
    assert _upload(me, _NAME).json()["data"]["not_started_count"] == 1
    assert {"upload_storage_put_failed", "personal_document_ingestion_start_failed"} <= {
        record.message for record in caplog.records
    }
    assert "内緒" not in repr(entries)
    assert all("内緒" not in repr(record.__dict__) for record in caplog.records)


def test_limit_stops_before_anything_is_stored(
    oracle: PersonalOracle,
    me: dict[str, str],
    started: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """件数か合計の大きさを超える登録は、1 件も保存せずに理由を返す。"""
    monkeypatch.setattr(get_settings(), "personal_documents_max_files", 2)
    assert _upload(me, "a.txt").status_code == 200
    stored = _objects()
    response = _upload(me, "b.txt", "c.txt")
    assert response.status_code == 409
    assert "2 件まで" in response.text and "登録済み 1 件、追加 2 件" in response.text
    monkeypatch.setattr(get_settings(), "personal_documents_max_bytes", 1024**2)
    response = _upload(me, "b.txt", content=b"x" * 1024**2)
    assert response.status_code == 409
    assert "合計 1 MiB まで" in response.text
    assert (_objects(), len(started), len(oracle.documents)) == (stored, 1, 1)


def test_limits() -> None:
    limits = PersonalDocumentLimits(max_files=2, max_bytes=100)
    limits.check(PersonalDocumentUsage(1, 50), added_files=1, added_bytes=50)
    for files, size in ((2, 1), (1, 51)):
        with pytest.raises(PersonalDocumentLimitError):
            limits.check(PersonalDocumentUsage(1, 50), added_files=files, added_bytes=size)
    settings = type(get_settings())()
    assert PersonalDocumentLimits.from_settings(settings) == PersonalDocumentLimits(
        200, 2 * 1024**3
    )
    assert "内緒" not in personal_storage_key(_NAME)


# ---- 検索の範囲 ----


class _Usage:
    def __init__(self, searchable: int) -> None:
        self.searchable = searchable

    async def personal_document_usage(self) -> PersonalDocumentUsage:
        return PersonalDocumentUsage(files=5, searchable_files=self.searchable)


@pytest.fixture
def _real_usage(monkeypatch: pytest.MonkeyPatch) -> None:
    async def usage(oracle: Any) -> bool:
        return bool((await oracle.personal_document_usage()).searchable_files)

    monkeypatch.setattr(search_routes, "_has_searchable_personal_documents", usage)


@pytest.mark.usefixtures("_real_usage")
@pytest.mark.parametrize(
    ("searchable", "included", "explicit", "used"),
    [
        (1, True, False, True),
        (1, False, False, False),
        (0, True, False, False),
        (1, True, True, False),
    ],
    ids=["使う", "オフ", "検索できる資料が無い", "ナレッジベースを指定"],
)
async def test_personal_knowledge_base_is_added_last(
    searchable: int, included: bool, explicit: bool, used: bool
) -> None:
    """プロファイルの範囲に本人の分だけを足す。使わないときは、後の読み取りの範囲からも外す。"""
    request = SearchRequest(
        query="合成", knowledge_base_ids=["kb-a"], include_personal_documents=included
    )
    with scope_context(AuditRequestContext(personal=PersonalScope(owner_user_uuid="me"))):
        result = await _with_personal_documents(
            cast(OracleClient, _Usage(searchable)),
            request,
            explicit_knowledge_bases=explicit,
        )
        personal = current_audit_request_context().personal
    mine = personal_knowledge_base_id("me")
    assert result.knowledge_base_ids == (["kb-a", mine] if used else ["kb-a"])
    assert personal == (PersonalScope(owner_user_uuid="me") if used else NO_PERSONAL_SCOPE)


@pytest.mark.usefixtures("_real_usage")
@pytest.mark.parametrize(
    "personal",
    [NO_PERSONAL_SCOPE, PersonalScope(all_owners=True)],
    ids=["評価などの CLI", "取り込みと system_admin の閲覧"],
)
async def test_routes_without_an_owner_do_not_add_personal_documents(
    personal: PersonalScope,
) -> None:
    request = SearchRequest(query="合成", knowledge_base_ids=["kb-a"])
    with scope_context(AuditRequestContext(personal=personal)):
        result = await _with_personal_documents(
            cast(OracleClient, _Usage(1)),
            request,
            explicit_knowledge_bases=False,
        )
    assert result is request


async def test_answer_from_personal_documents_is_not_copied_to_shared_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """個人用の資料も検索した回答は、登録済みQ&A と評価のケースへ反映できない。"""

    class Oracle:
        used = True

        async def feedback_used_personal_documents(self, _feedback_id: str) -> bool:
            return self.used

    detail = type(
        "Detail", (), {"target_type": "answer", "feedback_id": "f", "agent_answer": None}
    )()

    async def scoped(*_: object) -> Any:
        return detail

    monkeypatch.setattr(feedback_route, "_scoped_feedback_detail", scoped)
    fake = Oracle()
    oracle = cast(OracleClient, fake)
    with pytest.raises(HTTPException) as error:
        await feedback_route._promotable_feedback(oracle, "f")
    assert error.value.status_code == 409
    fake.used = False
    assert await feedback_route._promotable_feedback(oracle, "f") is detail
