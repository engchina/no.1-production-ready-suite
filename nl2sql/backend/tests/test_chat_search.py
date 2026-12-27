"""NL2SQL チャットと DB 管理チャットの会話の検索（#7301）。

本人の会話を、会話名・質問・説明・SQL の語で探す。system_admin も本人の会話だけ（決定 D-3244）、
削除した会話は出さない（決定 D-7300）。同じ確認を実 Oracle でも流す
（`test_chat_search_oracle_live.py`）。
"""

from __future__ import annotations

import threading
from typing import Any
from unittest.mock import MagicMock

import pytest
import test_nl2sql_ai_use_visibility
import test_sql_chat
from pr_backend_core.chat_history_search import ChatHistorySearchRequest
from test_nl2sql_ai_use_visibility import ADMIN, ALICE, BOB, PAGE, _http
from test_nl2sql_job_runtime import _worker
from test_sql_chat import ChatFixture, request, run

from app.features.nl2sql import router
from app.features.nl2sql.db_admin_chat_store import DbAdminChatStore
from app.features.nl2sql.incremental_store import IncrementalNl2SqlRepository
from app.features.nl2sql.models import DbAdminChatPlan, DbAdminChatTurn
from app.features.nl2sql.service import Nl2SqlService, StoredJob

# ほかのテストの fixture を使う。
chat = test_sql_chat.chat
chats = test_nl2sql_ai_use_visibility.chats


def put_job(
    repository: IncrementalNl2SqlRepository,
    profile: str,
    job_id: str,
    question: str,
    *,
    owner: str = "alice",
    root: str = "",
    **values: Any,
) -> None:
    """チャットのジョブの記録（`_job_to_snapshot` のうち、検索が読む項目）。"""
    repository.put_document(
        "jobs",
        job_id,
        {
            "job_id": job_id,
            "conversation_id": root or job_id,
            "chat_root": "" if root else "1",
            "chat_title": "",
            "profile_id": profile,
            "actor_user_uuid": owner,
            "conversation_owner_user_uuid": owner,
            "created_at": f"2026-01-01T00:00:0{job_id[-1]}+00:00",
            "request": {"question": question},
            "result": None,
            **values,
        },
        profile_id=profile,
        status="done",
    )


def check_sql_chat_search(service: Nl2SqlService, profile: str) -> None:
    repository = service._incremental_repository
    assert repository is not None
    put_job(repository, profile, f"{profile}-1", "在庫の差を 50%_a\\b で見る")
    put_job(
        repository,
        profile,
        f"{profile}-2",
        "続きの質問",
        root=f"{profile}-1",
        result={"explanation": "倉庫ごとに集計します。", "generated_sql": "SELECT QTY FROM STOCK"},
    )
    put_job(repository, profile, f"{profile}-3", "ほかの話", chat_title="在庫の相談")
    put_job(repository, profile, f"{profile}-4", "在庫", owner="bob")
    put_job(repository, profile, f"{profile}-5", "在庫", chat_root="", chat_deleted=True)

    def search(query: str, actor: str = "alice", **values: Any) -> Any:
        return service.search_sql_chats(query, actor=actor, profile_ids={profile}, **values)

    first, titled = f"{profile}-1", f"{profile}-3"
    page = search("在庫")
    assert [item.id for item in page.items] == [titled, first]
    assert (page.total, page.history_days) == (2, 0)
    assert page.items[0].match.model_dump() == {
        "title_ranges": [(0, 2)],
        "excerpt": "",
        "excerpt_ranges": [],
        "item_id": None,
    }
    assert page.items[1].match.item_id == first
    # 続きのターンの説明・SQL も探し、開くためのジョブの ID を返す。大文字と小文字は区別しない。
    for word, excerpt in (("倉庫", "倉庫ごとに集計します。"), ("stock", "…QTY FROM STOCK")):
        [item] = search(word).items
        assert (item.id, item.match.item_id) == (first, f"{profile}-2")
        assert item.match.excerpt == excerpt
    # 記号はただの文字。
    assert [item.id for item in search("50%_a\\b").items] == [first]
    assert search("5_%_a").total == 0
    # ページと件数。
    pages = [search("在庫", offset=offset, limit=1) for offset in range(3)]
    assert [[item.id for item in item.items] for item in pages] == [[titled], [first], []]
    assert {item.total for item in pages} == {2}
    # ほかの利用者の会話・使えない業務プロファイルの会話は出ない。
    assert [item.id for item in search("在庫", actor="bob").items] == [f"{profile}-4"]
    for allowed in (set(), {"another"}):
        found = service.search_sql_chats("在庫", actor="alice", profile_ids=allowed)
        assert found.total == 0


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
    assert ([item.id for item in items], total) == (["s-2", "s-1"], 2)
    assert (items[0].match.title_ranges, items[0].match.item_id) == ([(0, 2)], None)
    assert (items[1].match.item_id, items[1].match.excerpt) == ("st-1", "索引の一覧です。")
    [found], _ = search("index_name")
    assert (found.id, found.match.item_id) == ("s-1", "st-2")
    assert [item.id for item in search("50%_")[0]] == ["s-1"]
    assert search("5_%_") == ([], 0)
    assert [search("索引", offset=offset, limit=1)[1] for offset in range(3)] == [2, 2, 2]
    assert [item.id for item in search("索引", owner="bob")[0]] == ["s-3"]


def test_sql_chat_search(chat: ChatFixture) -> None:
    check_sql_chat_search(chat[0], "search")


def test_db_admin_chat_search() -> None:
    check_db_admin_chat_search(DbAdminChatStore())


def test_sql_chat_search_opens_the_branch_that_has_the_word(chat: ChatFixture) -> None:
    """最後に使った分岐に無い語でも見つかり、`item_id` でその分岐が開く。"""
    service, repository, _ = chat
    first = run(service, request("希少な条件"))
    run(
        service,
        request("直した条件").model_copy(update={"retry_conversation_id": first.job_id}),
    )
    observer = _worker(repository)
    [found] = observer.search_sql_chats("希少な", actor="user-1", profile_ids=None).items
    assert found.id == first.job_id and found.match is not None
    shown = observer.get_sql_chat(first.job_id, actor="user-1")
    assert shown is not None and [turn.question for turn in shown.turns] == ["直した条件"]
    opened = observer.get_sql_chat(first.job_id, actor="user-1", job_id=found.match.item_id)
    assert opened is not None and [turn.question for turn in opened.turns] == ["希少な条件"]


def test_sql_chat_search_without_repository() -> None:
    """保存先の無い構成（memory）でも同じ条件で探す。"""
    service = Nl2SqlService.__new__(Nl2SqlService)
    service._incremental_repository = None
    service._lock = threading.RLock()
    service._jobs = {
        job_id: StoredJob(
            job_id=job_id,
            request=request(question, previous=root or None),
            conversation_id=root or job_id,
            actor_user_uuid=owner,
            created_at=f"2026-01-01T00:00:0{index}+00:00",
        )
        for index, (job_id, question, root, owner) in enumerate(
            (("a", "在庫", "", "alice"), ("b", "差", "a", "alice"), ("c", "在庫", "", "bob"))
        )
    }
    page = service.search_sql_chats("在庫", actor="alice", profile_ids=None)
    assert [item.id for item in page.items] == ["a"] and page.total == 1
    assert service.search_sql_chats("差", actor="alice", profile_ids={"other"}).total == 0


def test_routes_return_only_own_chats_to_system_admin(
    chat: ChatFixture, chats: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = ChatHistorySearchRequest(query="の注文")
    for principal, expected in ((ALICE, ["alice"]), (BOB, ["bob"]), (ADMIN, [])):
        page = router.search_sql_chats(_http(principal), payload, PAGE).data
        assert page is not None
        assert [item.id for item in page.items] == [chats[name] for name in expected]
        assert all(item.owned and item.match for item in page.items)

    service = chat[0]
    store = service._db_admin_chat_store
    store.create_conversation("admin-chat", owner_user_uuid="admin", title="索引の注文")
    store.create_conversation("bob-chat", owner_user_uuid="bob", title="索引の注文")
    monkeypatch.setattr(service, "_require_db_admin_chat_permission", MagicMock())
    data = router.search_db_admin_chats(_http(ADMIN), payload, PAGE).data
    assert data is not None and [item.id for item in data.items] == ["admin-chat"]
