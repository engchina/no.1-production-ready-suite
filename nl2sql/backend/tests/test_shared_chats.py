"""会話の共有（D-7303）: 共有された人に見える中身と、会話のほかの API が閉じたままであること。

相手の候補・上限・取り消しの共通の規則は platform の `test_chat_sharing.py` で確かめる。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
import test_sql_chat
from fastapi.testclient import TestClient
from pr_system_settings.chat_attachments import ChatAttachmentReference
from pr_system_settings.chat_sharing.service import SHARED_FAILED_ANSWER, SHARED_STOPPED_ANSWER
from test_nl2sql_ai_use_visibility import _chat_turn
from test_nl2sql_job_runtime import _PROFILE_ID
from test_security import _configure_memory_api_auth, _create_active_user
from test_sql_chat import ChatFixture

from app.features.nl2sql import router, shared_chats
from app.features.nl2sql.models import JobStatus
from app.features.nl2sql.service import JOB_CANCELLED_ERROR_CODE
from app.main import app
from app.security.permissions import CHAT_SHARE_PERMISSION
from app.security.service import reset_security_service

chat = test_sql_chat.chat
PASSWORD = "SharedChatPass!123"  # nosec B105 - テスト用
SQL = "SELECT ID FROM APP.ORDERS"


class _World:
    def __init__(self, auth: Any, service: Any) -> None:
        self.auth, self.service = auth, service
        self.admin, _, _ = auth.login("ADMIN", "BootstrapPass!123")
        self.users: dict[str, Any] = {}
        self.clients: dict[str, TestClient] = {}
        for name, permissions in (
            ("owner", {CHAT_SHARE_PERMISSION, "menu.chat"}),
            ("viewer", {"menu.chat"}),
            ("other", {"menu.chat"}),
        ):
            self.add(name, permissions)
        self.clients["admin"] = self._client("ADMIN", "BootstrapPass!123")
        self.first = self.ask("最初の質問")

    def role(self, name: str, permissions: set[str], profiles: set[str]) -> str:
        role = self.auth.create_role(
            role_code=name.upper(),
            display_name=name,
            description="",
            permissions=permissions,
            entitlements=[],
            allowed_profile_ids=profiles,
            actor=self.admin,
        )
        return str(role.role_id)

    def add(self, name: str, permissions: set[str]) -> None:
        self.users[name] = _create_active_user(
            self.auth,
            self.admin,
            login_user_id=f"{name}.user",
            display_name=f"{name} の表示名",
            role_ids=[self.role(name, permissions, {_PROFILE_ID})],
            password=PASSWORD,
        )
        self.clients[name] = self._client(f"{name}.user", PASSWORD)

    @staticmethod
    def _client(login_user_id: str, password: str) -> TestClient:
        client = TestClient(app)
        body = {"login_user_id": login_user_id, "password": password}
        assert client.post("/api/auth/login", json=body).status_code == 200
        client.headers["X-CSRF-Token"] = str(client.cookies.get("pr_csrf"))
        return client

    def ask(self, question: str, previous: str | None = None, *, run: bool = True) -> str:
        created = self.service.start_job(
            _chat_turn(question, previous),
            actor_user_uuid=self.users["owner"].user_uuid,
            actor_is_system_admin=False,
        )
        if run:
            assert self.service.run_next_nl2sql_job(worker_id="share", job_id=created.job_id)
        return str(created.job_id)

    def call(self, user: str, method: str, path: str, **kwargs: Any) -> Any:
        return self.clients[user].request(method, f"/api{path}", **kwargs)

    def share(self, turn_id: str) -> Any:
        body = {"user_uuids": [self.users["viewer"].user_uuid], "turn_id": turn_id}
        return self.call("owner", "POST", f"/chat-shares/{self.first}/users", json=body)

    def shared(self, user: str = "viewer") -> Any:
        return self.call(user, "GET", f"/shared-chats/{self.first}")

    def data(self) -> dict[str, Any]:
        response = self.shared()
        assert response.status_code == 200, response.text
        return dict(response.json()["data"])


@pytest.fixture
def world(chat: ChatFixture, monkeypatch: pytest.MonkeyPatch) -> Iterator[_World]:
    auth = _configure_memory_api_auth(monkeypatch)
    monkeypatch.setattr(router, "nl2sql_service", chat[0])
    monkeypatch.setattr(shared_chats, "nl2sql_service", chat[0])
    yield _World(auth, chat[0])
    reset_security_service()


def test_shared_person_sees_only_the_branch_up_to_the_shared_time(world: _World) -> None:
    hidden = world.ask("やり直す前の質問", world.first)
    second = world.ask("続きの質問", world.first)
    assert hidden != second
    assert world.shared().status_code == 404
    assert world.share(second).status_code == 200
    # 共有した後の質問と回答・名前は、「共有を更新」まで出ない。
    third = world.ask("後の質問", second)
    path = f"/nl2sql/chats/{world.first}"
    assert world.call("owner", "PATCH", path, json={"title": "後の名前"}).status_code == 200
    data = world.data()
    assert [turn["question"] for turn in data["turns"]] == ["最初の質問", "続きの質問"]
    assert (data["title"], data["actor_display_name"]) == ("最初の質問", "owner の表示名")
    # 返すのは、質問・説明・SQL だけ。結果の行・件数・経過・添付・モデルの項目は無い。
    assert data["turns"][0]["sql"] == SQL
    assert set(data["turns"][0]) == {
        "job_id",
        "question",
        "explanation",
        "sql",
        "note",
        "notice",
        "created_at",
    }

    refreshed = world.call(
        "owner", "POST", f"/chat-shares/{world.first}/refresh", json={"turn_id": third}
    )
    assert refreshed.json()["data"]["has_updates"] is False
    data = world.data()
    assert (data["title"], data["turns"][-1]["question"]) == ("後の名前", "後の質問")


def test_unfinished_and_failed_turns(world: _World) -> None:
    running = world.ask("生成中の質問", world.first, run=False)
    assert world.share(running).status_code == 200
    assert [turn["question"] for turn in world.data()["turns"]] == ["最初の質問"]

    data = world.service.get_sql_chat(world.first, actor=world.users["owner"].user_uuid)
    failed = data.turns[0].model_copy(
        update={
            "status": JobStatus.ERROR,
            "error_message": "内部の理由",
            "attachments": [
                ChatAttachmentReference(attachment_id="a", file_name="持ち主の添付.csv", kind="csv")
            ],
        }
    )
    assert shared_chats.shareable_turns([failed]) == []
    shown = shared_chats.shared_turn(failed)
    assert (shown.note, shown.sql, shown.explanation) == (SHARED_FAILED_ANSWER, "", "")
    assert "内部" not in shown.model_dump_json() and "添付" not in shown.model_dump_json()
    stopped = failed.model_copy(update={"error_code": JOB_CANCELLED_ERROR_CODE})
    assert shared_chats.shared_turn(stopped).note == SHARED_STOPPED_ANSWER


def test_it_disappears_when_revoked_deleted_or_access_is_lost(world: _World) -> None:
    viewer = world.users["viewer"]
    world.share(world.first)
    listed = world.call("viewer", "GET", "/shared-chats").json()["data"]["items"]
    assert [item["conversation_id"] for item in listed] == [world.first]
    world.call("owner", "DELETE", f"/chat-shares/{world.first}/users/{viewer.user_uuid}")
    assert world.shared().status_code == 404

    world.share(world.first)
    stored = world.auth.store.get_user(viewer.user_uuid)
    allowed = list(stored.role_ids)
    # SQL には表と列の名前が入るので、プロファイルを使えなければ会話ごと見せない。
    without_profile = world.role("no_profile", {"menu.chat"}, set())
    without_chat = world.role("no_chat", {"menu.query"}, {_PROFILE_ID})
    for role_ids, status in (([without_profile], 404), ([without_chat], 403), (allowed, 200)):
        world.auth.store.users[viewer.user_uuid].role_ids = role_ids
        assert world.shared().status_code == status

    assert world.call("owner", "DELETE", f"/nl2sql/chats/{world.first}").status_code == 200
    assert world.shared().status_code == 404
    assert world.call("viewer", "GET", "/shared-chats").json()["data"]["items"] == []
    assert world.auth.chat_shares.get(world.first) is None


def test_every_other_conversation_api_stays_closed_to_the_reader(world: _World) -> None:
    world.share(world.first)
    chats, job = f"/nl2sql/chats/{world.first}", f"/nl2sql/jobs/{world.first}"
    for method, path, body in (
        ("GET", chats, None),
        ("GET", f"{chats}/export?format=docx", None),
        ("GET", f"{chats}/turns/{world.first}/export?format=xlsx", None),
        ("POST", f"{chats}/branch", {"job_id": world.first}),
        ("PATCH", chats, {"title": "改名"}),
        ("DELETE", chats, None),
        ("GET", job, None),
        ("GET", f"{job}/trace", None),
        ("POST", f"{job}/execute", None),
        ("POST", f"{job}/cancel", None),
        ("POST", "/nl2sql/jobs", _chat_turn("続き", world.first).model_dump(mode="json")),
    ):
        for user in ("viewer", "other"):
            response = world.call(user, method, path, json=body)
            # 権限「SQL の生成」が無い人の続きは、会話を確かめる前に 403。
            assert response.status_code in (403, 404), (user, method, path, response.text)
            assert SQL not in response.text
    for user in ("viewer", "other"):
        listed = world.call(user, "GET", "/nl2sql/chats").json()["data"]
        assert (listed["items"], listed["total"]) == ([], 0)
    assert world.shared("other").status_code == 404
    assert world.shared().status_code == 200


def test_sharing_needs_the_permission_and_ownership(world: _World) -> None:
    world.share(world.first)
    world.add("sharer", {CHAT_SHARE_PERMISSION, "menu.chat"})
    path = f"/chat-shares/{world.first}"
    for method, url, body in (
        ("GET", path, None),
        ("GET", f"{path}/candidates?keyword=vi", None),
        ("POST", f"{path}/users", {"user_uuids": ["x"], "turn_id": world.first}),
        ("POST", f"{path}/refresh", {"turn_id": world.first}),
        ("DELETE", f"{path}/users/{world.users['viewer'].user_uuid}", None),
    ):
        # 権限が無い人は、共有された人も 403。権限があっても他人の会話は 404。管理者は 403。
        assert world.call("viewer", method, url, json=body).status_code == 403
        assert world.call("sharer", method, url, json=body).status_code == 404
        assert world.call("admin", method, url, json=body).status_code == 403
    assert world.shared().status_code == 200
