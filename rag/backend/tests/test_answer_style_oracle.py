"""回答の書き方の DDL と SQL を、一時の表を使って実 Oracle で確かめる（#7304。D-7354）。"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from pr_system_settings.answer_style.records import (
    ANSWER_STYLE_DDL,
    AnswerStyle,
    OracleAnswerStyleStore,
)

from tests import _oracle_test_db

pytestmark = pytest.mark.usefixtures("oracle_db")


@contextmanager
def _connection() -> Iterator[Any]:
    connection = _oracle_test_db._connect()
    try:
        yield connection
    finally:
        connection.close()


class _TemporaryNames:
    """共通の表の名前を一時の名前に替えて実行する cursor / connection。"""

    def __init__(self, target: Any, prefix: str) -> None:
        self._target, self._prefix = target, prefix

    def __getattr__(self, name: str) -> Any:
        return getattr(self._target, name)

    @contextmanager
    def cursor(self) -> Iterator[_TemporaryNames]:
        with self._target.cursor() as cursor:
            yield _TemporaryNames(cursor, self._prefix)

    def execute(self, sql: str, binds: dict[str, Any] | None = None) -> None:
        self._target.execute(sql.replace("PLATFORM_ANSWER_STYLE", self._prefix), binds or {})


@pytest.fixture
def store() -> Iterator[OracleAnswerStyleStore]:
    """本番と同じ DDL で一時の表を作り、終わったら消す（共通の表には触らない）。"""
    prefix = f"TMP_AS_{uuid4().hex[:10].upper()}"

    @contextmanager
    def connect() -> Iterator[_TemporaryNames]:
        with _connection() as connection:
            yield _TemporaryNames(connection, prefix)

    try:
        with connect() as connection, connection.cursor() as cursor:
            for statement in ANSWER_STYLE_DDL:
                cursor.execute(statement)
        yield OracleAnswerStyleStore(connect)
    finally:
        with _connection() as connection, connection.cursor() as cursor:
            cursor.execute(f"DROP TABLE IF EXISTS {prefix}S PURGE")


def test_oracle_store_round_trip(store: OracleAnswerStyleStore) -> None:
    user, other = str(uuid4()), str(uuid4())
    # 小数秒まで残る。
    now = datetime(2026, 12, 27, 1, 2, 3, 456789, tzinfo=UTC)
    assert store.get(user) == AnswerStyle()
    store.set_enabled(user, True, now)
    assert store.active_text(user) == ""
    first = store.get(user)
    assert (first.enabled, first.version) == (True, 1)
    # 同じ状態への切り替えは、版を変えない。
    store.set_enabled(user, True, now + timedelta(days=3))
    assert store.get(user) == first

    text = "あ😀" * 250
    assert store.save_text(user, text, expected_version=1, now=now)
    # 読んだ後に変わっていれば、古い画面からの保存で上書きしない。
    assert not store.save_text(user, "古い", expected_version=1, now=now)
    saved = store.get(user)
    assert (saved.text, saved.updated_at) == (text, now)
    assert store.active_text(user) == text and store.active_text(other) == ""

    store.set_enabled(user, False, now)
    assert store.active_text(user) == "" and store.get(user).text == text
    store.clear(user)
    cleared = store.get(user)
    assert (cleared.text, cleared.updated_at) == ("", None)
    store.delete(user)
    assert store.get(user) == AnswerStyle()
