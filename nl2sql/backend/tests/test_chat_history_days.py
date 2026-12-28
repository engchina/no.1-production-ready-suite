"""DB 管理チャットの「会話の履歴」の期間（最後の更新が直近 N 日。#2340）。

DB 管理チャットの会話の一覧は、共通の設定 `PLATFORM_CHAT_HISTORY_DAYS` の期間の
中の会話だけを、件数と 1 ページの両方で返す。期間の外の会話は消さず、ID では開ける。
LLM と Oracle は決定論のスタブ（memory の保存先）と、SQL の文字列の確認で置き換える。
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock

import pytest
from test_nl2sql_db_admin_chat_history import ALICE, PAGE, _answer, _http, _send, setup

from app.features.nl2sql import router
from app.features.nl2sql.db_admin_chat_store import DbAdminChatStore
from app.features.nl2sql.service import Nl2SqlService
from app.settings import get_settings

__all__ = ["setup"]  # pytest の fixture を他のテストの module から使う

OLD = (datetime.now(UTC) - timedelta(days=91)).isoformat()


def test_db_admin_chat_list_excludes_conversations_outside_history_days(
    setup: tuple[Nl2SqlService, object, object], monkeypatch: pytest.MonkeyPatch
) -> None:
    service, _adapter, ai = setup
    ai.responses.extend([_answer("SELECT 1 FROM DUAL"), _answer("SELECT 2 FROM DUAL")])  # type: ignore[attr-defined]
    old = _send(ALICE, "質問 1").conversation.id
    recent = _send(ALICE, "質問 2").conversation.id
    store = service._db_admin_chat_store  # noqa: SLF001
    stored = store._conversations[old]  # noqa: SLF001
    stored.summary = stored.summary.model_copy(update={"updated_at": OLD})
    monkeypatch.setattr(get_settings(), "chat_history_days", 90)

    listed = router.list_db_admin_chats(_http(ALICE), PAGE).data
    assert listed is not None
    assert [item.id for item in listed.items] == [recent]
    assert (listed.total, listed.history_days) == (1, 90)
    # 期間の外の会話も ID では開ける。
    assert router.get_db_admin_chat(old, _http(ALICE)).data is not None

    monkeypatch.setattr(get_settings(), "chat_history_days", 0)
    listed = router.list_db_admin_chats(_http(ALICE), PAGE).data
    assert listed is not None and listed.total == 2 and listed.history_days == 0


def test_db_admin_chat_store_oracle_filters_count_and_page() -> None:
    connection = MagicMock()
    cursor = connection.cursor.return_value.__enter__.return_value
    cursor.fetchone.return_value = (0,)
    cursor.fetchall.return_value = []
    context = MagicMock()
    context.__enter__.return_value = connection
    store = DbAdminChatStore(lambda: context)

    store.list_conversations(owner_user_uuid="alice", offset=0, limit=25, updated_within_days=90)
    count_sql, count_binds = cursor.execute.call_args_list[0].args
    page_sql, page_binds = cursor.execute.call_args_list[1].args
    predicate = "UPDATED_AT >= SYSTIMESTAMP - NUMTODSINTERVAL(:days, 'DAY')"
    assert predicate in count_sql and predicate in page_sql
    assert "OWNER_USER_UUID = :owner AND" in count_sql
    assert count_binds == {"owner": "alice", "days": 90}
    assert page_binds["days"] == 90

    cursor.execute.reset_mock()
    store.list_conversations(owner_user_uuid=None, offset=0, limit=25)
    count_sql, count_binds = cursor.execute.call_args_list[0].args
    # 削除した会話はいつも除く（D-7300）。
    assert count_sql.endswith(" WHERE DELETED_AT IS NULL") and count_binds == {}
