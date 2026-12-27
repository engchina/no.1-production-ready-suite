"""回答の書き方の DDL と SQL を、一時の表を使って実 Oracle で確かめる（#7304。D-7304）。"""

from __future__ import annotations

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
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
            for table in (f"{prefix}S", f"{prefix}_SETTINGS"):
                cursor.execute(f"DROP TABLE IF EXISTS {table} PURGE")


def test_oracle_store_round_trip(store: OracleAnswerStyleStore) -> None:
    user, other = str(uuid4()), str(uuid4())
    # 小数秒まで残る（材料の「この時刻より後」の判定に使う）。
    now = datetime(2026, 12, 27, 1, 2, 3, 456789, tzinfo=UTC)
    assert not store.feature_enabled()
    assert store.get(user) == AnswerStyle()
    store.set_enabled(user, True, now)
    assert store.active_text(user) == ""
    assert store.claim_update(user, now) is None  # 機能がオフ
    store.set_feature_enabled(True, now)
    store.set_feature_enabled(True, now)
    assert store.feature_enabled()
    first = store.get(user)
    assert (first.enabled, first.collect_from, first.version) == (True, now, 1)
    # 同じ状態への切り替えは、材料の始まりも版も変えない。
    store.set_enabled(user, True, now + timedelta(days=3))
    assert store.get(user) == first

    text = "あ😀" * 250
    read_at = now + timedelta(microseconds=1)
    claimed = store.claim_update(user, now)
    assert claimed is not None and claimed.attempted_at == now
    assert store.finish_update(user, text, read_at=read_at, expected_version=1, now=now)
    assert not store.finish_update(user, "古い", read_at=now, expected_version=1, now=now)
    saved = store.get(user)
    assert (saved.text, saved.read_at, saved.updated_at) == (text, read_at, now)
    assert store.active_text(user) == text and store.active_text(other) == ""
    assert store.claim_update(user, now + timedelta(hours=23)) is None

    assert not store.save_edited(user, "直した", expected_version=1, now=now)
    assert store.save_edited(user, "直した", expected_version=saved.version, now=now)
    assert store.claim_update(user, now + timedelta(days=2)) is None  # 本人が直した
    # 更新の権利を取った後に本人が直すと、読んだ版が合っていても、まとめた文で上書きしない。
    edited = store.get(user).version
    assert not store.finish_update(user, "古い", read_at=now, expected_version=edited, now=now)
    assert store.get(user).text == "直した"
    store.resume_auto(user)
    assert store.claim_update(user, now + timedelta(days=2)) is not None

    cleared_at = now + timedelta(days=3)
    store.clear(user, cleared_at)
    cleared = store.get(user)
    assert (cleared.text, cleared.read_at, cleared.collect_from) == ("", None, cleared_at)
    store.set_enabled(user, False, now)
    # 権利を取った後に本人がオフにすると、読んだ版が合っていても保存しない。
    version = store.get(user).version
    assert not store.finish_update(user, "古い", read_at=now, expected_version=version, now=now)
    assert store.claim_update(user, now + timedelta(days=9)) is None
    store.delete(user)
    assert store.get(user) == AnswerStyle()


def test_the_feature_switch_decides_the_material_and_the_running_update(
    store: OracleAnswerStyleStore,
) -> None:
    user, off_user = str(uuid4()), str(uuid4())
    now = datetime(2026, 12, 27, 1, 2, 3, 456789, tzinfo=UTC)
    store.set_feature_enabled(True, now)
    for name in (user, off_user):
        store.set_enabled(name, True, now)
    store.set_enabled(off_user, False, now)
    claimed = store.claim_update(user, now)
    assert claimed is not None
    # まとめている間に管理者がオフにしたら、保存しない。
    off, on = now + timedelta(hours=1), now + timedelta(hours=2)
    store.set_feature_enabled(False, off)
    assert not store.finish_update(
        user, "古い", read_at=now, expected_version=claimed.version, now=off
    )
    assert store.get(user).text == ""
    # オンに戻した時刻より前の質問は使わない。すでにオンなら動かさない。
    store.set_feature_enabled(True, on)
    store.set_feature_enabled(True, on + timedelta(hours=1))
    assert store.get(user).questions_after() == on
    assert store.get(off_user).collect_from == now


def test_only_one_of_the_concurrent_claims_wins(store: OracleAnswerStyleStore) -> None:
    user, now = str(uuid4()), datetime.now(UTC)
    store.set_feature_enabled(True, now)
    store.set_enabled(user, True, now)
    with ThreadPoolExecutor(4) as pool:
        claims = list(pool.map(lambda _: store.claim_update(user, now), range(4)))
    assert sum(claim is not None for claim in claims) == 1
