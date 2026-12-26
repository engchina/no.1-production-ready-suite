"""個人用の資料が他の利用者に出ないことを、実 Oracle AI Database で確かめる（D-7274）。

経路の一覧は `test_personal_documents_routes` の表を使う。表に API を足すと、ここでも確かめる。
"""

import asyncio
import json
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest
from pr_system_settings.auth.service_token import issue_service_token

from app.api.routes import search as search_routes
from app.api.routes.search import _has_searchable_personal_documents
from app.clients.oracle import OracleClient, personal_knowledge_base_id
from app.config import get_settings
from app.main import app
from app.rag.request_context import (
    AuditRequestContext,
    PersonalScope,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.document import IngestionJob, IngestionJobPhase, IngestionJobStatus
from app.security.permissions import ALL_PERMISSION_CODES
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient
from tests.test_answer_scope_oracle import _chunk, _index_document, _indexed_document
from tests.test_mcp_api import SECRET
from tests.test_personal_documents_routes import HIDDEN, USED, VIEWED

client = AsgiTestClient(app)

type Headers = dict[str, str]


@dataclass
class World:
    """共通の資料 1 件と、owner の個人用の資料 1 件。"""

    token: str
    headers: dict[str, Headers]
    uuids: dict[str, str]
    base: str
    profile: str
    shared: str
    personal: str
    recipe: str
    chunk: str

    @property
    def name(self) -> str:
        return f"private-{self.token}.txt"

    @property
    def body(self) -> str:
        return f"合成の個人用の本文 {self.token} です。"

    def leaked(self, text: str) -> bool:
        return any(item in text for item in (self.personal, self.name, self.body, self.chunk))

    def search(self, who: str, **values: Any) -> dict[str, Any]:
        response = client.post(
            "/api/search",
            headers=self.headers[who],
            json={"query": f"合成の本文 {self.token}", **values},
        )
        assert response.status_code == 200, response.text
        data: dict[str, Any] = response.json()["data"]
        return data


@contextmanager
def _system_access() -> Iterator[None]:
    """worker と同じ範囲。`oracle_db` は印の無い context を差し替えるので、request_id を付ける。"""
    token = set_audit_request_context(
        AuditRequestContext(request_id="personal-seed", personal=PersonalScope(all_owners=True))
    )
    try:
        yield
    finally:
        reset_audit_request_context(token)


def _upload(headers: Headers, name: str, content: str) -> httpx.Response:
    return client.post(
        "/api/personal-documents",
        headers=headers,
        files=[("files", (name, content.encode(), "text/plain"))],
    )


async def _publish(document_id: str, text: str) -> tuple[str, str]:
    """登録した個人用の資料を検索できるようにする。（レシピ, chunk）の ID を返す。"""
    with _system_access():
        oracle = OracleClient()
        await _index_document(oracle, document_id, [_chunk(0, text)])
        recipe = (await oracle.list_document_recipes(document_id))[0]
        chunks = await oracle._fetch_all(
            "SELECT chunk_id FROM rag_chunks WHERE document_id = :document_id",
            {"document_id": document_id},
        )
    return str(recipe["recipe_id"]), str(chunks[0]["chunk_id"])


@pytest.fixture
def world(oracle_db: None, monkeypatch: pytest.MonkeyPatch) -> Iterator[World]:
    monkeypatch.setattr(
        search_routes, "_has_searchable_personal_documents", _has_searchable_personal_documents
    )
    monkeypatch.setattr(get_settings(), "app_service_token_secret", SECRET)
    token = uuid4().hex[:12]

    async def seed() -> tuple[str, str, str]:
        with _system_access():
            oracle = OracleClient()
            base = await oracle.create_knowledge_base(name=f"共通 {token}")
            shared = await _indexed_document(
                oracle,
                file_name=f"shared-{token}.txt",
                chunks=[_chunk(0, f"合成の共通の本文 {token} です。")],
                knowledge_base_ids=[base.id],
            )
            profile = await oracle.create_search_answer_profile(
                name=f"合成 {token}",
                config=SearchAnswerProfileConfig(knowledge_base_ids=[base.id]),
            )
            return base.id, shared, profile.id

    base, shared, profile = asyncio.run(seed())
    auth = enable_production_auth(monkeypatch)
    headers, uuids = {}, {}
    for who in ("owner", "other"):
        # 利用者は 2 人とも、ナレッジベースの管理を含む全部の権限を持つ。
        user = auth.user_with_permissions(
            who,
            ALL_PERMISSION_CODES,
            knowledge_base_ids=[base],
            search_answer_profile_ids=[profile],
        )
        uuids[who], headers[who] = user.user_uuid, login(client, who)
    admin = auth.create_user("admin", system_admin=True)
    uuids["admin"], headers["admin"] = admin.user_uuid, login(client, "admin")
    made = World(token, headers, uuids, base, profile, shared, "", "", "")
    response = _upload(headers["owner"], made.name, made.body)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert (data["uploaded_count"], data["not_started_count"]) == (1, 0), data
    made.personal = data["items"][0]["id"]
    made.recipe, made.chunk = asyncio.run(_publish(made.personal, made.body))
    yield made


# 必須の引数（引数の誤りの 422 ではなく、資料を引く所まで進ませる）。
_REQUIRED = {
    "expected_revision": "r",
    "chunk_id": "missing",
    "chunk_set_id": "missing",
    "base_chunk_set_id": "missing",
    "target_chunk_set_id": "missing",
    "element_id": "missing",
    "node": "0" * 64,
    "revision": "1",
    "page": "1",
    "x0": "0",
    "y0": "0",
    "x1": "10",
    "y1": "10",
    "page_width": "100",
    "page_height": "100",
}


_RECIPE = "/documents/{document_id}/recipes/{recipe_id}"
_REQUIRED_BODY: dict[str, dict[str, Any]] = {
    "PUT /documents/{document_id}/knowledge-bases": {"knowledge_base_ids": ["missing"]},
    f"POST {_RECIPE}/extraction-revisions/{{revision_no}}/restore": {
        "expected_extraction_recipe_id": "missing"
    },
    f"POST {_RECIPE}/versions/{{chunk_set_id}}/activate": {
        "expected_active_chunk_set_id": "missing"
    },
    "PUT /documents/{document_id}/sections": {"sections": []},
    "POST /documents/{document_id}/sections/revisions/{revision_no}/restore": {
        "expected_revision": None
    },
}


def _request(operation: str, headers: Headers, values: dict[str, str]) -> httpx.Response:
    method, path = operation.split(" ", 1)
    for name, value in values.items():
        path = path.replace(f"{{{name}}}", value)
    path = re.sub(r"\{(page_number|revision_no|revision)\}", "1", path)
    path = re.sub(r"\{\w+\}", "missing", path)
    return client.request(
        method,
        "/api" + path,
        headers=headers,
        params=_REQUIRED if method == "GET" else None,
        json=None if method == "GET" else _REQUIRED_BODY.get(operation, {}),
    )


_REQUEST_ID = r'(?<="request_id":")\w+'
_BY_DOCUMENT = [item for item in (*USED, *VIEWED, *HIDDEN) if "{document_id}" in item]


def test_other_users_get_the_same_answer_as_for_a_missing_document(world: World) -> None:
    """正しい ID・レシピ・chunk を知っていても、無い資料と同じ応答になる（資料の ID の全 API）。"""
    missing = uuid4().hex
    for operation in _BY_DOCUMENT:
        if operation.startswith("DELETE /personal-documents"):
            viewers = ["other"]  # system_admin の削除は別のテスト
        elif operation in VIEWED:
            viewers = ["other"]
        else:
            # 見る API ではないものは、本人にも system_admin にも、共通の資料として出ない。
            viewers = ["other", "admin"] + (["owner"] if operation in HIDDEN else [])
        for who in viewers:
            answers = [
                _request(
                    operation,
                    world.headers[who],
                    {
                        "knowledge_base_id": world.base,
                        "document_id": document_id,
                        "recipe_id": world.recipe,
                        "chunk_id": world.chunk,
                    },
                )
                for document_id in (world.personal, missing)
            ]
            seen, absent = (
                (
                    item.status_code,
                    re.sub(rf"{world.personal}|{missing}|{_REQUEST_ID}", "ID", item.text),
                )
                for item in answers
            )
            assert seen == absent, (who, operation)
            # 引数の誤りではなく、資料を引いた結果の「無い」で比べている。
            assert seen[0] == 404, (who, operation, seen)
            assert not world.leaked(answers[0].text.replace(world.personal, "")), (who, operation)


def test_personal_document_is_in_no_list(world: World) -> None:
    """一覧・件数・候補・割り当て・評価・監査の全 API に、個人用の資料もナレッジベースも出ない。"""
    lists = [
        item
        for item in (*USED, *VIEWED, *HIDDEN)
        if item.startswith("GET ") and "{" not in item and "/personal-documents" not in item
    ]
    lists += ["GET /audit-logs", "GET /security/roles", "GET /ready"]
    personal_base = personal_knowledge_base_id(world.uuids["owner"])
    answered = 0
    for operation in lists:
        for who in ("owner", "other", "admin"):
            response = client.get("/api" + operation.split(" ", 1)[1], headers=world.headers[who])
            answered += response.status_code == 200
            assert not world.leaked(response.text), (who, operation)
            assert personal_base not in response.text, (who, operation)
    assert answered > len(lists)
    # ナレッジベースの ID を指定しても、無いナレッジベースと同じ。
    for who in ("owner", "other", "admin"):
        for operation in HIDDEN:
            if "{knowledge_base_id}" not in operation or operation.startswith("DELETE "):
                continue
            seen, absent = (
                _request(operation, world.headers[who], {"knowledge_base_id": base})
                for base in (personal_base, "personal-missing")
            )
            assert seen.status_code == absent.status_code, (who, operation, seen.text)
            assert not world.leaked(seen.text), (who, operation)


def test_only_the_owner_finds_personal_documents(world: World) -> None:
    """検索の結果・根拠。system_admin も、他人の個人用の資料は検索できない。"""
    found = world.search("owner")
    documents = {item["document_id"]: item for item in found["citations"]}
    assert set(documents) == {world.personal, world.shared}
    assert documents[world.personal]["metadata"]["personal"] is True
    assert "personal" not in documents[world.shared]["metadata"]
    assert world.leaked(json.dumps(found, ensure_ascii=False))

    off = world.search("owner", include_personal_documents=False)
    chosen = world.search("owner", knowledge_base_ids=[world.base])
    for found in (off, chosen):
        assert {item["document_id"] for item in found["citations"]} == {world.shared}
        assert not world.leaked(json.dumps(found, ensure_ascii=False))
    for who in ("other", "admin"):
        for values in (
            {},
            {"knowledge_base_ids": [personal_knowledge_base_id(world.uuids["owner"])]},
            {"required_document_ids": [world.personal]},
            {"filters": {"include_document_ids": world.personal}},
        ):
            response = client.post(
                "/api/search",
                headers=world.headers[who],
                json={"query": f"合成の本文 {world.token}", **values},
            )
            text = response.text.replace(world.personal, "") if values else response.text
            assert not world.leaked(text), (who, values, response.text)


def _mcp(
    world: World,
    who: str,
    name: str,
    arguments: dict[str, Any],
    profile_ids: list[str] | None = None,
) -> str:
    token = issue_service_token(
        SECRET,
        subject=world.uuids[who],
        audience="rag",
        issuer="agent",
        claims={"run_id": "r", "agent_id": "a"},
        profile_ids=profile_ids,
    )
    headers = {"Authorization": f"Bearer {token}"}
    response = client.post(
        "/api/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
    )
    assert response.status_code == 200, response.text
    return response.text


def test_mcp_uses_only_the_callers_personal_documents(world: World) -> None:
    question = {"query": f"合成の本文 {world.token}"}
    source = {"document_id": world.personal, "chunk_id": world.chunk}
    assert world.leaked(_mcp(world, "owner", "rag_search", question))
    assert world.body in _mcp(world, "owner", "rag_read_source", source)
    by_id = {"document_id": world.personal}
    readers: dict[str, dict[str, Any]] = {
        "rag_read_source": source,
        "rag_outline": by_id,
        "rag_read_document": by_id,
        "rag_read_section": {**by_id, "chunk_id": world.chunk},
    }
    readable = {"document_ids": [world.personal]}
    grep = {"text": world.token}
    assert world.personal in _mcp(world, "owner", "rag_readable_documents", readable)
    for who in ("other", "admin"):
        for tool in ("rag_search", "rag_chat"):
            text = _mcp(world, who, tool, question)
            assert not world.leaked(text), (who, tool, text)
        assert not world.leaked(_mcp(world, who, "rag_grep", grep)), who
        for tool, arguments in readers.items():
            text = _mcp(world, who, tool, arguments)
            assert '"isError":true' in text.replace(" ", ""), (who, tool, text)
            assert not world.leaked(text.replace(world.personal, "")), (who, tool)
        assert world.personal not in _mcp(world, who, "rag_readable_documents", readable), who

    # データの範囲（`profile_ids`）を決めた業務 Agent では、本人の分も使わない。
    scope = world.profile
    question = {**question, "search_answer_profile_id": scope}
    scoped = _mcp(world, "owner", "rag_search", question, [scope])
    assert world.shared in scoped, scoped
    assert not world.leaked(scoped)
    assert world.body not in _mcp(world, "owner", "rag_read_source", source, [scope])
    assert world.leaked(_mcp(world, "owner", "rag_search", question))


def test_chat_uses_only_the_senders_personal_documents(world: World) -> None:
    """チャット。使ったことが質問の記録に残り、ほかの利用者の会話・検索には出ない。"""

    def ask(who: str, **values: Any) -> tuple[str, str]:
        headers = world.headers[who]
        conversation = client.post(
            "/api/chat/conversations",
            headers=headers,
            json={"search_answer_profile_id": world.profile},
        )
        assert conversation.status_code == 200, conversation.text
        path = f"/api/chat/conversations/{conversation.json()['data']['id']}"
        answer = client.post(
            f"{path}/messages/stream",
            headers=headers,
            json={"content": f"合成の本文 {world.token}", **values},
        )
        assert answer.status_code == 200, answer.text
        assert world.shared in answer.text, answer.text
        return path, answer.text

    path, answer = ask("owner")
    assert world.leaked(answer)
    for who in ("owner", "admin"):
        saved = client.get(path, headers=world.headers[who])
        assert saved.status_code == 200 and world.leaked(saved.text), who
        [question] = [
            item for item in saved.json()["data"]["messages"] if item["role"].upper() == "USER"
        ]
        assert question["personal_documents"] is True
    assert client.get(path, headers=world.headers["other"]).status_code == 404
    off, answer = ask("owner", include_personal_documents=False)
    assert not world.leaked(answer)
    assert '"personal_documents":true' not in client.get(off, headers=world.headers["owner"]).text
    for who in ("other", "admin"):
        assert not world.leaked(ask(who)[1]), who


def test_saved_answer_and_its_evidence_stay_with_the_owner(world: World) -> None:
    """回答の記録・実行履歴。ほかの利用者には、回答も根拠も出ない（一覧の件数も）。"""
    trace = world.search("owner")["trace_id"]
    own = client.get(f"/api/search/answers/{trace}", headers=world.headers["owner"])
    assert own.status_code == 200 and world.leaked(own.text), own.text
    admin = client.get(f"/api/search/answers/{trace}", headers=world.headers["admin"])
    assert admin.status_code == 200, admin.text
    denied = client.get(f"/api/search/answers/{trace}", headers=world.headers["other"])
    assert denied.status_code in {403, 404}, denied.text
    listed = client.get(
        "/api/search/answers", headers=world.headers["other"], params={"trace_id": trace}
    ).json()["data"]
    assert (listed["items"], listed["total"]) == ([], 0)


def test_owner_and_admin_views(world: World) -> None:
    """本人は自分の資料を見て消せる。system_admin は見て消せるが、内容は足せない。"""
    path = f"/api/personal-documents/{world.personal}"
    for who, owned in (("owner", None), ("admin", False)):
        items = client.get("/api/personal-documents", headers=world.headers[who]).json()["data"]
        assert [(item["id"], item.get("owned")) for item in items["items"]] == [
            (world.personal, owned if owned is not None else items["items"][0].get("owned"))
        ]
        assert client.get(path, headers=world.headers[who]).status_code == 200
        shown = client.get(f"/api/documents/{world.personal}", headers=world.headers[who])
        assert shown.status_code == 200, shown.text
        assert shown.json()["data"]["knowledge_bases"] == []
    # 共通の資料は、個人用の API からは見えない・消せない。
    for who in ("owner", "admin"):
        shared = f"/api/personal-documents/{world.shared}"
        assert client.get(shared, headers=world.headers[who]).status_code == 404
        assert client.delete(shared, headers=world.headers[who]).status_code == 404
    assert (
        client.get("/api/personal-documents", headers=world.headers["other"]).json()["data"][
            "total"
        ]
        == 0
    )
    assert client.delete(path, headers=world.headers["other"]).status_code == 404
    started = client.post(f"{path}/ingestion", headers=world.headers["admin"])
    assert started.status_code == 404, started.text
    removed = client.delete(path, headers=world.headers["admin"])
    assert removed.status_code == 200, removed.text
    assert client.get(path, headers=world.headers["owner"]).status_code == 404


def test_deleted_owner_is_found_by_admin(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.routes import personal_documents as routes

    params = {"owner": "deleted"}

    def deleted(**extra: str) -> list[dict[str, Any]]:
        response = client.get(
            "/api/personal-documents",
            headers=world.headers["admin"],
            params={**params, **extra},
        )
        assert response.status_code == 200, response.text
        items: list[dict[str, Any]] = response.json()["data"]["items"]
        return items

    assert deleted() == []
    monkeypatch.setattr(routes, "existing_user_names", lambda _uuids: {})
    [item] = deleted()
    assert (item["id"], item["owner_deleted"]) == (world.personal, True)
    assert world.uuids["owner"] not in json.dumps(item)


def test_same_file_is_not_a_duplicate_across_owners(world: World) -> None:
    """重複の判定は、個人用と共通・個人用どうしをまたがない（ほかの人の登録が分からない）。"""
    same = _upload(world.headers["other"], world.name, world.body).json()["data"]
    assert same["items"][0].get("duplicate_of_document_id") is None
    shared = client.post(
        "/api/documents/upload",
        headers=world.headers["other"],
        files={"file": (world.name, world.body.encode(), "text/plain")},
        data={"knowledge_base_ids": world.base},
    )
    assert shared.status_code == 200, shared.text
    assert shared.json()["data"].get("duplicate_of_document_id") is None
    assert not re.search(world.personal, shared.text)
    # 本人が同じ内容をもう一度登録したときだけ、重複になる。
    again = _upload(world.headers["owner"], "again.txt", world.body).json()["data"]
    assert again["items"][0]["duplicate_of_document_id"] == world.personal


# ---- 上限と取り込みの順番 ----


def _context(owner: str) -> AuditRequestContext:
    return AuditRequestContext(
        request_id="personal", user_uuid=owner, personal=PersonalScope(owner_user_uuid=owner)
    )


@pytest.mark.usefixtures("oracle_db")
async def test_concurrent_uploads_do_not_exceed_the_limit() -> None:
    from app.rag.personal_documents import PersonalDocumentLimitError, PersonalDocumentLimits

    owner = uuid4().hex
    limits = PersonalDocumentLimits(max_files=3, max_bytes=1000)

    async def add(index: int) -> object:
        try:
            return await OracleClient().create_document(
                file_name=f"{index}.txt",
                object_storage_path=f"personal/{uuid4().hex}/source.txt",
                content_type="text/plain",
                file_size_bytes=10,
                personal_limits=limits,
            )
        except PersonalDocumentLimitError as exc:
            return exc

    token = set_audit_request_context(_context(owner))
    try:
        results = await asyncio.gather(*(add(index) for index in range(6)))
        assert sum(isinstance(item, PersonalDocumentLimitError) for item in results) == 3
        usage = await OracleClient().personal_document_usage()
        assert (usage.files, usage.total_bytes) == (3, 30)
    finally:
        reset_audit_request_context(token)


@pytest.mark.usefixtures("oracle_db")
async def test_one_job_per_owner_and_shared_jobs_go_in_between() -> None:
    """1 人 1 件ずつ。先に 3 件送った人がいても、ほかの人と共通の資料の取り込みが間に入る。"""
    from app.rag.personal_documents import PersonalDocumentLimits

    limits = PersonalDocumentLimits(max_files=10, max_bytes=1000)
    base = datetime.now(UTC) - timedelta(minutes=10)
    order = 0

    async def job(owner: str | None) -> str:
        nonlocal order
        order += 1
        token = set_audit_request_context(_context(owner)) if owner else None
        try:
            document = await OracleClient().create_document(
                file_name=f"{order}.txt",
                object_storage_path=f"personal/{uuid4().hex}/source.txt",
                content_type="text/plain",
                file_size_bytes=1,
                personal_limits=limits if owner else None,
            )
        finally:
            if token is not None:
                reset_audit_request_context(token)
        created = await OracleClient().create_ingestion_job(
            IngestionJob(
                id=f"job_personal_{uuid4().hex[:16]}",
                document_id=document.id,
                status=IngestionJobStatus.QUEUED,
                phase=IngestionJobPhase.PREPROCESS,
                parser_profile="local_text_structure",
                queued_at=base + timedelta(seconds=order),
                attempt_count=0,
            )
        )
        return created.id

    first, second = uuid4().hex, uuid4().hex
    with _system_access():
        mine = [await job(first) for _ in range(3)]
        theirs = await job(second)
        shared = [await job(None), await job(None)]
        ours = {*mine, theirs, *shared}
        oracle = OracleClient()

        async def waiting() -> list[str]:
            jobs = await oracle.list_dispatchable_ingestion_jobs(limit=50)
            return [item.id for item in jobs if item.id in ours]

        assert await waiting() == [mine[0], theirs, *shared]
        now = datetime.now(UTC)
        # 2 つの worker が、同じ人の別の job を同時に取っても、動くのは 1 件だけ。
        claimed = await asyncio.gather(
            *(
                OracleClient().claim_ingestion_job(item, started_at=now, lease_owner=f"w-{item}")
                for item in mine
            )
        )
        [running] = [item for item in claimed if item is not None]
        assert await waiting() == [theirs, *shared]
        for item in (theirs, *shared):
            assert await oracle.claim_ingestion_job(item, started_at=now, lease_owner="w")
        assert await waiting() == []
        assert running.id in mine
