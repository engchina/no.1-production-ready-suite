"""DB 管理チャットの会話の検索（#7301）。

本人の会話を、会話名・質問・説明・SQL の語で探す。system_admin も本人の会話だけ（決定 D-3244）、
削除した会話は出さない（決定 D-7300）。同じ確認を実 Oracle でも流す
（`test_chat_search_oracle_live.py`）。
"""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

import pytest
from pr_backend_core.chat_history_search import ChatHistorySearchRequest
from test_nl2sql_ai_use_visibility import ADMIN, PAGE, _http
from test_sql_job import JobFixture
from test_sql_job import jobs as jobs

from app.features.nl2sql import router
from app.features.nl2sql.db_admin_chat_store import DbAdminChatStore
from app.features.nl2sql.models import DbAdminChatPlan, DbAdminChatTurn


def check_db_admin_chat_search(store: DbAdminChatStore) -> None:
    def turn(turn_id: str, question: str, explanation: str, sql: str) -> DbAdminChatTurn:
        return DbAdminChatTurn(
            turn_id=turn_id,
            question=question,
            created_at="2026-01-01T00:00:00+00:00",
            generated_at="2026-01-01T00:00:01+00:00",
            explanation=explanation,
            plan=DbAdminChatPlan(sql=sql),
        )

    for conversation, owner, title in (
        ("s-1", "alice", "表の確認"),
        ("s-2", "alice", "索引の相談"),
        ("s-3", "bob", "索引の相談"),
        ("s-4", "alice", "索引の相談"),
    ):
        store.create_conversation(conversation, owner_user_uuid=owner, title=title)
    store.append_turn("s-1", turn("st-1", "索引を 50%_ 使う", "**索引**の一覧です。", "SELECT 1"))
    store.append_turn("s-1", turn("st-2", "続き", "あ" * 40000, "SELECT INDEX_NAME FROM X"))
    assert store.delete_conversation("s-4") is True

    def search(query: str, owner: str = "alice", offset: int = 0, limit: int = 10) -> Any:
        return store.search_conversations(query, owner_user_uuid=owner, offset=offset, limit=limit)

    items, total = search("索引")
    assert ([item.id for item in items], total) == (["s-1", "s-2"], 2)
    assert (items[1].match.title_ranges, items[1].match.item_id) == ([(0, 2)], None)
    assert (items[0].match.item_id, items[0].match.excerpt) == ("st-1", "索引の一覧です。")
    [found], _ = search("index_name")
    assert (found.id, found.match.item_id) == ("s-1", "st-2")
    assert [item.id for item in search("50%_")[0]] == ["s-1"]
    assert search("5_%_") == ([], 0)
    assert [search("索引", offset=offset, limit=1)[1] for offset in range(3)] == [2, 2, 2]
    assert [item.id for item in search("索引", owner="bob")[0]] == ["s-3"]


def test_db_admin_chat_search() -> None:
    check_db_admin_chat_search(DbAdminChatStore())


def test_route_returns_only_own_chats_to_system_admin(
    jobs: JobFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = jobs[0]
    monkeypatch.setattr(router, "nl2sql_service", service)
    store = service._db_admin_chat_store
    store.create_conversation("admin-chat", owner_user_uuid="admin", title="索引の注文")
    store.create_conversation("bob-chat", owner_user_uuid="bob", title="索引の注文")
    monkeypatch.setattr(service, "_require_db_admin_chat_permission", MagicMock())
    data = router.search_db_admin_chats(
        _http(ADMIN), ChatHistorySearchRequest(query="の注文"), PAGE
    ).data
    assert data is not None and [item.id for item in data.items] == ["admin-chat"]
