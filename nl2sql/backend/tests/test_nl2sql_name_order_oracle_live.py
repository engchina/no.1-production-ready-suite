"""実 Oracle AI Database で、業務プロファイルとオブジェクトの一覧の自然順の keyset（#2765）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、一意な名前の一時の
業務プロファイルを作り、finally で必ず消す。オブジェクトの一覧は既存のカタログを読むだけ。
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from dotenv import dotenv_values

from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import Nl2SqlProfile
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1",
    reason="NL2SQL_RUN_ORACLE_INTEGRATION=1 の明示指定が必要です。",
)


@pytest.fixture
def repository() -> Iterator[OracleIncrementalNl2SqlRepository]:
    """conftest が PLATFORM_ORACLE_USER=APP を強制するため、共通 .env の接続ユーザーへ戻す。"""
    settings = get_settings()
    env_user = str(
        dotenv_values(Path(__file__).resolve().parents[3] / "platform" / ".env").get(
            "PLATFORM_ORACLE_USER"
        )
        or os.environ.get("PLATFORM_ORACLE_USER", "")
    )
    original_user = settings.oracle_user
    if env_user:
        settings.oracle_user = env_user
    try:
        adapter = OracleNl2SqlAdapter(settings)
        yield OracleIncrementalNl2SqlRepository(connection_factory=adapter.state_connection)
    finally:
        settings.oracle_user = original_user


def _page_ids(repository: OracleIncrementalNl2SqlRepository, tag: str, direction: str) -> list[str]:
    ids: list[str] = []
    cursor: str | None = None
    while True:
        page = repository.search_profiles(
            cursor=cursor, limit=2, query=tag, include_archived=True, direction=direction
        )
        ids += [item.id for item in page.items]
        cursor = page.next_cursor
        if not cursor:
            return ids


def test_profiles_are_paged_in_natural_name_order(repository: Any) -> None:
    tag = uuid.uuid4().hex[:10]
    names = ["1", "2", "１０", "20", "a2b10", "b", "あ"]
    created: dict[str, Any] = {}
    try:
        # 名前と逆の順で作り、作成・更新の順ではなく名前の順になることを確かめる。
        for name in reversed(names):
            created[name] = repository.save_profile(
                Nl2SqlProfile(id=str(uuid.uuid4()), name=f"T2765_{tag}_{name}"),
                expected_etag=None,
            )
        expected = [created[name].id for name in names]
        assert _page_ids(repository, tag, "asc") == expected
        assert _page_ids(repository, tag, "desc") == list(reversed(expected))
    finally:
        for profile in created.values():
            repository.delete_profile(profile.id, expected_etag=profile.etag)


def test_schema_objects_keyset_pages_match_one_page(repository: Any) -> None:
    whole = repository.search_schema_objects(
        cursor=None, limit=60, query="", owner="", object_type="", allowed_names=None
    )
    if len(whole.items) < 4:
        pytest.skip("カタログのオブジェクトが少ないため確かめられません。")
    expected = [(item.owner, item.object_name) for item in whole.items]
    paged: list[tuple[str, str]] = []
    cursor: str | None = None
    while len(paged) < len(expected):
        page = repository.search_schema_objects(
            cursor=cursor, limit=7, query="", owner="", object_type="", allowed_names=None
        )
        paged += [(item.owner, item.object_name) for item in page.items]
        cursor = page.next_cursor
        if not cursor:
            break
    assert paged[: len(expected)] == expected
