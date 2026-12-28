"""会話の検索の SQL を実 Oracle で確かめる（#7301）。内容は `test_chat_search.py` と同じ。"""

from __future__ import annotations

import os

import pytest
import test_nl2sql_db_admin_chat_history_oracle_live as db_admin_live
from test_chat_search import check_db_admin_chat_search

from app.features.nl2sql.db_admin_chat_store import DbAdminChatStore
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

# DB 管理チャットの表は、一意な名前の一時の表に作る。
live_settings = db_admin_live.live_settings
chat_store = db_admin_live.chat_store


def test_db_admin_chat_search_on_oracle(
    chat_store: tuple[OracleNl2SqlAdapter, DbAdminChatStore],
) -> None:
    check_db_admin_chat_search(chat_store[1])
