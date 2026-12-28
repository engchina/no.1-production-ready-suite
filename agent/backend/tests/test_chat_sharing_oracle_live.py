"""会話の共有の表と SQL を、実 Oracle で確かめる（D-7303）。"""

from __future__ import annotations

import os
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from functools import partial
from uuid import uuid4

import pytest
from pr_system_settings.auth.domain import UserRecord
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.migrations import apply_platform_auth_schema
from pr_system_settings.chat_sharing.records import (
    MAX_SHARED_USERS,
    ChatShare,
    ChatShareLimitExceeded,
    OracleChatShareStore,
)

from app.oracle_connection import connect_platform_oracle
from app.security.store import OracleSecurityStore

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)


@pytest.fixture
def people() -> Iterator[list[str]]:
    """合成の利用者（上限より 10 人多い）。会話の共有は、利用者を消すと一緒に消える。"""
    store = OracleSecurityStore()
    token = uuid4().hex[:8]
    created = [
        store.create_user(
            UserRecord(
                user_uuid=str(uuid4()),
                login_user_id=f"share-{token}-{index:02}",
                display_name=f"合成 利用者_{token} {index:02}",
                password_hash="x",
                status="ACTIVE",
                force_password_change=False,
                failed_login_count=0,
                locked_until=None,
                version=1,
                role_ids=[],
            )
        ).user_uuid
        for index in range(MAX_SHARED_USERS + 10)
    ]
    yield created
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        cursor.executemany(
            "DELETE FROM PLATFORM_USERS WHERE USER_UUID = :1", [(i,) for i in created]
        )
        connection.commit()


@pytest.fixture
def store() -> Iterator[OracleChatShareStore]:
    product = f"t{uuid4().hex[:12]}"
    yield OracleChatShareStore(connect_platform_oracle, product)
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        cursor.execute("DELETE FROM PLATFORM_CHAT_SHARES WHERE PRODUCT = :product", product=product)
        connection.commit()


def _share(conversation_id: str = "conv-1", last_turn_id: str = "turn-1") -> ChatShare:
    return ChatShare(conversation_id, str(uuid4()), "target-a", "合成の会話" * 40, last_turn_id)


def _together(*jobs: Callable[[], object]) -> list[BaseException | None]:
    """全部を同時に始め、起きた例外を返す。"""
    with ThreadPoolExecutor(len(jobs)) as pool:
        return [future.exception() for future in [pool.submit(job) for job in jobs]]


def test_share_round_trip(store: OracleChatShareStore, people: list[str]) -> None:
    viewer, other, *_rest = people
    share = _share()
    store.add(share, [viewer])
    store.add(_share(last_turn_id="turn-9"), [viewer, other])

    # 後から人を足しても、見せる範囲は進まない。日時は UTC。
    saved = store.get("conv-1")
    assert saved is not None and saved.shared_at is not None
    assert (saved.last_turn_id, saved.title) == ("turn-1", share.title)
    assert abs(datetime.now(UTC) - saved.shared_at) < timedelta(minutes=5)
    assert set(store.user_uuids("conv-1")) == {viewer, other}
    assert store.shared_with(viewer, "conv-1") == saved
    assert store.shared_with(viewer, "conv-2") is None
    assert store.received(viewer, None) == store.received(viewer, saved.shared_at) == [saved]
    assert store.received(viewer, saved.shared_at + timedelta(seconds=1)) == []
    # 別の製品の同じ ID の会話には効かない。
    assert OracleChatShareStore(connect_platform_oracle, "another").get("conv-1") is None

    assert store.refresh(_share(last_turn_id="turn-2"))
    refreshed = store.get("conv-1")
    assert refreshed is not None and refreshed.last_turn_id == "turn-2"

    assert store.remove("conv-1", viewer)
    assert not store.remove("conv-1", viewer)
    assert store.shared_with(viewer, "conv-1") is None
    # 最後の 1 人を取り消すと、共有そのものが消える。
    assert store.remove("conv-1", other)
    assert store.get("conv-1") is None
    assert not store.refresh(share)


def test_deleting_a_person_removes_only_their_access(
    store: OracleChatShareStore, people: list[str]
) -> None:
    viewer, other, *_rest = people
    store.add(_share(), [viewer, other])
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        cursor.execute("DELETE FROM PLATFORM_USERS WHERE USER_UUID = :id", id=viewer)
        connection.commit()
    assert store.user_uuids("conv-1") == [other]
    with pytest.raises(SecurityApiError) as error:
        store.add(_share(), [viewer])
    assert error.value.code == "CHAT_SHARE_USER_UNAVAILABLE"
    assert store.user_uuids("conv-1") == [other]


def test_limit_holds_for_concurrent_shares(store: OracleChatShareStore, people: list[str]) -> None:
    """別々の画面から同時に足しても、1 つの会話は 50 人まで。"""
    groups = [people[start : start + 10] for start in range(0, len(people), 10)]
    errors = _together(*(partial(store.add, _share(), group) for group in groups))
    assert len(store.user_uuids("conv-1")) == MAX_SHARED_USERS
    assert [type(error) for error in errors if error] == [ChatShareLimitExceeded]


def test_concurrent_changes_do_not_deadlock(store: OracleChatShareStore, people: list[str]) -> None:
    """共有・更新・取り消し・会話の削除・利用者の削除が重なっても、互いに待ち合わない。"""
    accounts = OracleSecurityStore()
    group = people[:20]
    for leaving in people[-8:]:
        store.add(_share(), group[:10])

        def leave(user_uuid: str = leaving) -> None:
            with connect_platform_oracle() as connection, connection.cursor() as cursor:
                cursor.execute("DELETE FROM PLATFORM_USERS WHERE USER_UUID = :id", id=user_uuid)
                connection.commit()

        errors = _together(
            lambda: store.add(_share(), group),
            lambda: store.add(_share(), list(reversed(group))),
            partial(store.add, _share(), [leaving]),
            leave,
            lambda: store.refresh(_share(last_turn_id="turn-2")),
            lambda: store.remove("conv-1", group[0]),
            lambda: store.delete("conv-1"),
        )
        # 選んだ人が同時に消えたときの案内だけは、起きてよい。
        for error in errors:
            assert error is None or (
                isinstance(error, SecurityApiError) and error.code == "CHAT_SHARE_USER_UNAVAILABLE"
            ), repr(error.__cause__)
        store.delete("conv-1")
        assert store.get("conv-1") is None
        assert store.user_uuids("conv-1") == []
        assert accounts.get_user(leaving) is None


def test_sharing_takes_the_person_before_the_conversation(
    store: OracleChatShareStore, people: list[str]
) -> None:
    """相手の行を待つ間は、会話の行を持たない（ユーザーの削除と順が逆だと、互いに待ち合う。#7379）。"""
    first, second, *_rest = people
    store.add(_share(), [first])
    with ThreadPoolExecutor(1) as pool, connect_platform_oracle() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT 1 FROM PLATFORM_USERS WHERE USER_UUID = :id FOR UPDATE", id=second
            )
            adding = pool.submit(store.add, _share(), [second])
            try:
                with pytest.raises(TimeoutError):
                    adding.result(timeout=2)
                cursor.execute(
                    "SELECT 1 FROM PLATFORM_CHAT_SHARES "
                    "WHERE CONVERSATION_ID = 'conv-1' FOR UPDATE NOWAIT"
                )
            finally:
                connection.rollback()
        adding.result(timeout=30)
    assert set(store.user_uuids("conv-1")) == {first, second}


def test_people_search_matches_every_word_literally(people: list[str]) -> None:
    accounts = OracleSecurityStore()
    first = accounts.get_user(people[0])
    assert first is not None
    token = first.login_user_id.split("-")[1]

    def found(keyword: str, limit: int = 100) -> list[str]:
        return [user.user_uuid for user in accounts.search_active_users(keyword, limit=limit)]

    assert found(token) == people
    assert found(f"{token.upper()} share-{token}-00") == [people[0]]
    assert found(token, limit=3) == people[:3]
    # `%` と `_` は文字として探す。
    assert found(f"利用者_{token}") == people
    assert found(f"利用者%{token}") == found(f"share_{token}") == []
    accounts.update_user(
        people[0], expected_version=1, display_name="合成", status="DISABLED", role_ids=[]
    )
    assert found(token) == people[1:]


def test_applying_the_schema_again_keeps_the_shares(
    store: OracleChatShareStore, people: list[str]
) -> None:
    store.add(_share(), people[:2])
    with connect_platform_oracle() as connection:
        apply_platform_auth_schema(connection)
    assert set(store.user_uuids("conv-1")) == set(people[:2])
