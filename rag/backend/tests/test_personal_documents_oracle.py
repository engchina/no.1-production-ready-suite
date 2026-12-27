"""個人用の資料が他の利用者に出ないことを、実 Oracle AI Database で確かめる（D-7274）。

経路の一覧は `test_personal_documents_routes` の表を使う。表に API を足すと、ここでも確かめる。
"""

import asyncio
import json
import re
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from pr_system_settings.audit_log.records import AuditLogEntry
from pr_system_settings.audit_log.writer import AuditLog
from pr_system_settings.auth.service_token import issue_service_token

from app.api.routes import search as search_routes
from app.api.routes.search import _has_searchable_personal_documents
from app.clients.oracle import (
    OracleClient,
    _oracle_retrieval_where,
    personal_knowledge_base_id,
)
from app.config import get_settings
from app.main import app
from app.mcp import tools as mcp_tools
from app.mcp.tools import _caller_registered_personal_documents
from app.rag import evaluation_run_cli
from app.rag.document_file_url import issue_document_file_token
from app.rag.personal_documents import PERSONAL_DOCUMENT_LABEL
from app.rag.request_context import (
    NO_PERSONAL_SCOPE,
    AuditRequestContext,
    PersonalScope,
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.document import IngestionJob, IngestionJobPhase, IngestionJobStatus
from app.security import dependencies as security_dependencies
from app.security.permissions import (
    ALL_PERMISSION_CODES,
    MENU_CHAT,
    MENU_PERSONAL_DOCUMENTS,
)
from tests.security_support import ProductionAuth, enable_production_auth, login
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
    auth: ProductionAuth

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
    monkeypatch.setattr(
        mcp_tools, "_caller_registered_personal_documents", _caller_registered_personal_documents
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
    made = World(token, headers, uuids, base, profile, shared, "", "", "", auth)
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
    claims: dict[str, str] | None = None,
) -> str:
    token = issue_service_token(
        SECRET,
        subject=world.uuids[who],
        audience="rag",
        issuer="agent",
        claims={"run_id": "r", "agent_id": "a", **(claims or {})},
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


def _tool(
    world: World,
    who: str,
    name: str,
    arguments: dict[str, Any],
    profile_ids: list[str] | None = None,
    claims: dict[str, str] | None = None,
) -> dict[str, Any]:
    text = _mcp(world, who, name, arguments, profile_ids, claims)
    content: dict[str, Any] = json.loads(text)["result"]["structuredContent"]
    return content


def test_named_search_and_original_file_are_only_for_the_owner(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """名前で探す・Excel や CSV の原本を取る（#7268）。Agent が Sandbox に渡す経路。"""
    entries: list[AuditLogEntry] = []
    monkeypatch.setattr(AuditLog, "record", lambda _self, entry: entries.append(entry))
    # 共通のナレッジベースを 1 つだけ使える利用者（`owner` は全部のナレッジベースを使える）。
    limited = world.auth.user_with_permissions(
        "limited",
        [MENU_CHAT, MENU_PERSONAL_DOCUMENTS],
        knowledge_base_ids=[world.base],
        search_answer_profile_ids=[world.profile],
    )
    world.uuids["limited"], world.headers["limited"] = limited.user_uuid, login(client, "limited")
    files: dict[str, str] = {}
    for who in ("owner", "limited"):
        name = f"table-{who}-{world.token}.csv"
        sent = _upload(world.headers[who], name, f"部門,売上\n{who},1\n")
        assert sent.status_code == 200, sent.text
        files[who] = sent.json()["data"]["items"][0]["id"]

    def found(who: str, scope: list[str] | None = None, **values: Any) -> dict[str, Any]:
        return _tool(world, who, "rag_find_documents", {"name": world.token, **values}, scope)

    def ids(result: dict[str, Any]) -> set[str]:
        return {item["document_id"] for item in result["documents"]}

    # 本人だけが、自分の資料を名前で見つける。印で共通の資料と見分けられる。
    assert ids(found("owner")) == {world.shared, world.personal, files["owner"]}
    assert ids(found("limited")) == {world.shared, files["limited"]}
    bases = {item["document_id"]: item["knowledge_bases"] for item in found("limited")["documents"]}
    assert bases[files["limited"]] == [PERSONAL_DOCUMENT_LABEL]
    assert bases[world.shared] == [f"共通 {world.token}"]
    # ほかの利用者・system_admin・データの範囲を決めた業務 Agent には、名前も件数も出ない。
    for who, scope in (("other", None), ("admin", None), ("owner", [world.profile])):
        result = found(who, scope, limit=1)
        assert ids(result) == {world.shared}, who
        assert result["truncated"] is False, who

    def file(
        who: str, document_id: str, scope: list[str] | None = None, *, approved: bool = True
    ) -> dict[str, Any]:
        arguments = {"document_id": document_id}
        claims = {"purpose": "document_file"} if approved else {}
        return _tool(world, who, "rag_get_document_file", arguments, scope, claims)

    # 承認の前（モデルの呼び出し）には、本人の資料でも URL を作らない。
    assert "download_url" not in file("owner", files["owner"], approved=False)
    for who, scope in (("other", None), ("admin", None), ("owner", [world.profile])):
        missing = file(who, "missing", scope)
        assert "download_url" not in missing
        assert file(who, files["owner"], scope) == missing, who

    def download(url: str) -> httpx.Response:
        return client.get("/api/mcp?" + url.split("?", 1)[1])

    urls = {}
    for who in ("owner", "limited"):
        made = file(who, files[who])
        urls[who] = made["download_url"]
        entries.clear()
        response = download(urls[who])
        assert response.status_code == 200, response.text
        assert who in response.text
        # 監査に残すのは、ID と「個人用の資料」だけ。
        assert [(entry.target_id, entry.target_name) for entry in entries] == [
            (files[who], PERSONAL_DOCUMENT_LABEL)
        ]
        assert world.token not in repr(entries)
        # 署名の正しい URL でも、本人でなければ、無い資料と同じ。
        secret = get_settings().app_service_token_secret
        for subject in ("other", "admin"):
            answers = [
                download(
                    "?file="
                    + issue_document_file_token(
                        secret,
                        subject=world.uuids[subject],
                        document_id=document_id,
                        version=made["version"],
                    )[0]
                )
                for document_id in (files[who], "missing")
            ]
            assert [item.status_code for item in answers] == [404, 404], subject
            assert answers[0].json()["error_messages"] == answers[1].json()["error_messages"]
    # 権限を外すと、作った後の URL でも取れない。
    monkeypatch.setattr(
        security_dependencies, "personal_scope_for_route", lambda *_a, **_k: NO_PERSONAL_SCOPE
    )
    assert download(urls["owner"]).status_code == 404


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


class _Chat:
    """1 つの会話。`other` は `rag.feedback.manage` を含む全部の権限を持つ別の利用者。"""

    def __init__(self, world: World, who: str = "owner") -> None:
        self.world, self.headers = world, world.headers[who]
        made = client.post(
            "/api/chat/conversations",
            headers=self.headers,
            json={"search_answer_profile_id": world.profile},
        )
        assert made.status_code == 200, made.text
        self.path = f"/api/chat/conversations/{made.json()['data']['id']}"

    def ask(self, **values: Any) -> tuple[bool, str, str]:
        """（質問に付いた「個人用の資料も検索」の表示, 回答の trace, 回答のメッセージの ID）"""
        sent = client.post(
            f"{self.path}/messages/stream",
            headers=self.headers,
            json={"content": f"合成の本文 {self.world.token}", **values},
        )
        assert sent.status_code == 200, sent.text
        saved = client.get(self.path, headers=self.headers).json()["data"]["messages"]
        assert saved[-1]["status"] == "COMPLETE", saved[-1]
        return saved[-2]["personal_documents"], saved[-1]["trace_id"], saved[-1]["message_id"]

    def readable_by(self, who: str, trace: str) -> bool:
        found = client.get(f"/api/search/answers/{trace}", headers=self.world.headers[who])
        assert found.status_code in {200, 403, 404}, found.text
        return found.status_code == 200


def test_later_answers_in_the_conversation_stay_with_the_owner(world: World) -> None:
    """個人用をオフにした後の回答にも、会話の履歴から内容が入り得るので、本人だけが読む。"""
    chat = _Chat(world)
    assert chat.ask()[0] is True
    # 履歴を通して続く（印の付いた回答の次も、その次も）。画面の表示は、その質問の範囲のまま。
    for _ in range(2):
        shown, trace, _message = chat.ask(include_personal_documents=False)
        assert shown is False
        assert chat.readable_by("owner", trace) and chat.readable_by("admin", trace)
        assert not chat.readable_by("other", trace)
    # 個人用を一度も使っていない会話は、今までどおり共通の回答。
    shared = _Chat(world)
    for _ in range(2):
        shown, trace, _message = shared.ask(include_personal_documents=False)
        assert shown is False and shared.readable_by("other", trace)


def test_answers_in_another_branch_stay_with_the_owner(world: World) -> None:
    """個人用を使った質問をやり直しても、同じ会話の回答は本人だけが読み、反映もできない（#7236）。"""
    chat = _Chat(world)
    assert chat.ask()[0] is True
    used = client.get(chat.path, headers=chat.headers).json()["data"]["messages"][0]["message_id"]
    shown, trace, _message = chat.ask(include_personal_documents=False, parent_message_id="root")
    assert shown is False
    assert chat.readable_by("owner", trace) and not chat.readable_by("other", trace)
    assert not _promoted(world, _feedback(world, trace, source_surface="chat"))
    # 回答の記録が消えた後の評価も、会話から同じに判定する。
    _delete_answer_record(trace)
    assert not _promoted(
        world, _feedback(world, trace, source_surface="chat", rating="not_helpful")
    )
    # 元の分岐へ戻すと、本人には個人用の根拠が出る。印は使った質問にだけ付く。
    assert not world.leaked(client.get(chat.path, headers=chat.headers).text)
    back = client.post(f"{chat.path}/branch", headers=chat.headers, json={"message_id": used})
    assert back.status_code == 200 and world.leaked(back.text), back.text
    assert back.json()["data"]["messages"][0]["personal_documents"] is True


def _delete_answer_record(trace: str) -> None:
    def operation(connection: Any) -> None:
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM rag_answer_records WHERE trace_id = :id", {"id": trace})

    asyncio.run(OracleClient()._run_transaction(operation))


def _feedback(world: World, trace: str, **values: Any) -> str:
    response = client.post(
        "/api/feedback",
        headers=world.headers["owner"],
        json={
            "trace_id": trace,
            "search_answer_profile_id": world.profile,
            "target_type": "answer",
            "rating": "helpful",
            **values,
        },
    )
    assert response.status_code == 200, response.text
    return str(response.json()["data"]["feedback_id"])


def _promoted(world: World, feedback_id: str) -> bool:
    """評価ケースにできるか。登録済みQ&A への反映も同じ判定を通る。"""
    response = client.get(
        f"/api/feedback/{feedback_id}/evaluation-case", headers=world.headers["owner"]
    )
    assert response.status_code in {200, 409}, response.text
    if response.status_code == 409:
        assert "個人用の資料も検索した回答" in response.text
    return response.status_code == 200


@pytest.mark.parametrize("left_out", ["KB の指定", "権限なし", "削除の後", "データの範囲"])
def test_mcp_answers_stay_with_a_caller_who_registered_documents(
    world: World, monkeypatch: pytest.MonkeyPatch, left_out: str
) -> None:
    """MCP からは呼び出し元の会話が見えない。モデルが前の回答の内容を質問に補うことがある。"""
    arguments: dict[str, dict[str, Any]] = {
        "rag_search": {"knowledge_base_ids": [world.base]},
        "rag_chat": {"search_answer_profile_id": world.profile},
    }
    scope = None
    if left_out == "KB の指定":
        # rag_chat は KB を指定できない。
        del arguments["rag_chat"]
    elif left_out == "権限なし":
        monkeypatch.setattr(
            security_dependencies, "personal_scope_for_route", lambda *_a, **_k: NO_PERSONAL_SCOPE
        )
    elif left_out == "削除の後":
        removed = client.delete(
            f"/api/personal-documents/{world.personal}", headers=world.headers["owner"]
        )
        assert removed.status_code == 200, removed.text
    else:
        scope = [world.profile]
        arguments["rag_search"]["search_answer_profile_id"] = world.profile

    def answer(who: str, tool: str, values: dict[str, Any]) -> str:
        question = {"query": f"合成の本文 {world.token}", **values}
        reply = _mcp(world, who, tool, question, scope)
        assert world.shared in reply and not world.leaked(reply), reply
        [trace] = set(re.findall(r'"trace_id":\s*"([^"]+)"', reply))
        return str(trace)

    def readable(who: str, trace: str) -> bool:
        found = client.get(f"/api/search/answers/{trace}", headers=world.headers[who])
        assert found.status_code in {200, 403, 404}, found.text
        return found.status_code == 200

    for tool, values in arguments.items():
        trace = answer("owner", tool, values)
        assert readable("owner", trace) and readable("admin", trace), tool
        assert not readable("other", trace), tool
        saved = _feedback(world, trace, source_surface="search")
        assert not _promoted(world, saved), tool
        # 個人用の資料を登録したことの無い人の回答は、今までどおり。
        assert readable("owner", answer("other", tool, values)), tool

    # 画面の RAG 検索は会話を持たず、質問は利用者が書くので、範囲の外なら印を付けない。
    shown = world.search("owner", knowledge_base_ids=[world.base])["trace_id"]
    assert readable("other", shown)


@pytest.mark.parametrize("deleted", ["保存の前", "保存の後"])
@pytest.mark.parametrize("personal", [True, False], ids=["個人用", "共通だけ"])
def test_feedback_remembers_that_personal_documents_were_used(
    world: World, personal: bool, deleted: str
) -> None:
    """回答の記録が保持期間で消えても、共通の資料へ反映できない。共通だけの回答は止めない。"""
    chat = _Chat(world)
    _shown, trace, message = chat.ask(include_personal_documents=personal)
    if deleted == "保存の前":
        _delete_answer_record(trace)
    saved = _feedback(world, trace, source_surface="chat", message_id=message)
    _delete_answer_record(trace)
    assert _promoted(world, saved) is not personal
    # 評価をやり直しても、印は消えない。
    assert _feedback(world, trace, source_surface="chat", message_id=message) == saved
    assert _promoted(world, saved) is not personal


def test_feedback_without_any_record_is_not_promoted(world: World) -> None:
    """何も残っていない回答は、個人用の資料を登録したことのある人の分だけを止める。"""
    snapshot = {"question": "合成の質問", "answer": "合成の回答"}
    values = {"source_surface": "search", "content_snapshot": snapshot}
    assert not _promoted(world, _feedback(world, f"none-{world.token}", **values))
    owner = world.headers["owner"]
    try:
        world.headers["owner"] = world.headers["other"]
        assert _promoted(world, _feedback(world, f"none-{world.token}", **values))
    finally:
        world.headers["owner"] = owner


def test_evaluation_cli_does_not_search_personal_documents(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """評価の CLI の範囲。検索の条件そのものを流し、個人用の chunk が 0 件なことを確かめる。"""
    seen: list[AuditRequestContext] = []

    def capture(_args: object) -> int:
        seen.append(current_audit_request_context())
        return 0

    monkeypatch.setattr(evaluation_run_cli, "_run", capture)
    assert evaluation_run_cli.main(["run", "golden.json"]) == 0

    async def found() -> set[str]:
        # `oracle_db` は印の無い context を差し替えるので、request_id だけを足す。
        token = set_audit_request_context(replace(seen[0], request_id="evaluation-cli"))
        try:
            where, binds = _oracle_retrieval_where({})
            rows = await OracleClient()._fetch_all(
                "SELECT DISTINCT d.document_id FROM rag_chunks c"
                " JOIN rag_documents d ON d.document_id = c.document_id"
                " LEFT JOIN rag_chunk_sets cs ON cs.chunk_set_id = c.chunk_set_id"
                f" WHERE {where} AND d.document_id IN (:personal, :shared)",
                {**binds, "personal": world.personal, "shared": world.shared},
            )
        finally:
            reset_audit_request_context(token)
        return {str(row["document_id"]) for row in rows}

    assert asyncio.run(found()) == {world.shared}


_ROLLBACK_GUIDE = (
    Path(__file__).resolve().parents[2] / "docs/deployment/updates/7274-personal-documents.md"
)


def _guide_statements() -> dict[str, list[str]]:
    """更新手順の SQL（書いてある順）。"""
    text = _ROLLBACK_GUIDE.read_text(encoding="utf-8")
    blocks = re.findall(r"```sql\n(.*?)```", text, re.DOTALL)
    names = ("records", "counts", "originals", "documents")
    assert len(blocks) == len(names)
    return {
        name: [
            statement.strip()
            for statement in re.findall(
                r"\s*DECLARE\b.*?\bEND;|[^;]+",
                # コメントと、SQL*Plus だけの行（失敗したら止める・PL/SQL の終わり）を除く。
                re.sub(r"^\s*(--.*|WHENEVER .*|/)$", "", block, flags=re.MULTILINE),
                re.DOTALL,
            )
            if statement.strip()
        ]
        for name, block in zip(names, blocks, strict=True)
    }


def test_rollback_guide_leaves_nothing_an_older_version_would_show(world: World) -> None:
    """戻し方の SQL を書いてあるとおりに流す（最後に取り消すので、ほかの行は変わらない）。"""
    chat = _Chat(world)
    traces = [chat.ask()[1], chat.ask(include_personal_documents=False)[1]]
    traces.append(world.search("owner")["trace_id"])
    shared = _Chat(world)
    kept = shared.ask(include_personal_documents=False)[1]
    for trace in (traces[0], kept):
        _feedback(world, trace, source_surface="chat")
    guide = _guide_statements()

    def rows(cursor: Any, statement: str, **binds: Any) -> list[tuple[Any, ...]]:
        cursor.execute(statement, binds)
        return [tuple(row) for row in cursor.fetchall()]

    connection = OracleClient().acquire_connection()
    try:
        with closing(connection.cursor()) as cursor:
            assert all(rows(cursor, guide["counts"][0])[0])
            assert any(row[1] == world.name for row in rows(cursor, guide["originals"][0]))
            # 会話を片付ける文が失敗したまま進むと、印を消す前の確かめで止まる。
            [still_open] = [item for item in guide["records"] if item.startswith("DECLARE")]
            with pytest.raises(Exception, match="ORA-20001"):
                cursor.execute(still_open)
            # 画面が起動しないときの順（資料 → 記録）。画面で消したときは、記録だけを流す。
            for statement in [*guide["documents"], *guide["records"]]:
                if statement != "COMMIT":
                    cursor.execute(statement)
            assert rows(cursor, guide["counts"][0]) == [(0, 0, 0, 0)]
            # 旧版の条件（持ち主の列も印も読まない）でも、内容の入った行が無い。
            for table, column in (("rag_chunks", "chunk_text"), ("rag_documents", "file_name")):
                found = f"SELECT COUNT(*) FROM {table} WHERE {column} LIKE :value"  # nosec B608
                text = world.body if table == "rag_chunks" else world.name
                assert rows(cursor, found, value=f"%{text}%") == [(0,)]
            answers = "SELECT trace_id FROM rag_answer_records WHERE trace_id IN (:a, :b, :c, :d)"
            votes = answers.replace("rag_answer_records", "rag_citation_feedback")
            binds = dict(zip("abcd", [*traces, kept], strict=True))
            assert rows(cursor, answers, **binds) == [(kept,)]
            assert rows(cursor, votes, **binds) == [(kept,)]
            status = "SELECT status FROM rag_conversations WHERE conversation_id = :id"
            for item, expected in ((chat, "ARCHIVED"), (shared, "ACTIVE")):
                found_status = rows(cursor, status, id=item.path.rsplit("/", 1)[1])
                assert found_status == [(expected,)]
    finally:
        connection.rollback()
        connection.close()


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
