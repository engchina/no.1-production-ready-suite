"""会話の検索の SQL を実 Oracle で確かめる（#7301）。内容は `test_chat_search.py` と同じ。"""

from __future__ import annotations

import os
from uuid import uuid4

import pytest
import test_nl2sql_db_admin_chat_history_oracle_live as db_admin_live
from test_chat_search import check_db_admin_chat_search, check_sql_chat_search
from test_job_takeover_oracle_live import _service

from app.features.nl2sql.db_admin_chat_store import DbAdminChatStore
from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

# DB 管理チャットの表は、一意な名前の一時の表に作る。
live_settings = db_admin_live.live_settings
chat_store = db_admin_live.chat_store


def test_sql_chat_search_on_oracle(live_catalog_adapter: OracleNl2SqlAdapter) -> None:
    repository = OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    profile = f"search-{uuid4().hex[:12]}"
    try:
        check_sql_chat_search(_service(repository), profile)
    finally:
        for index in range(1, 6):
            repository.delete_document("jobs", f"{profile}-{index}")


def test_db_admin_chat_search_on_oracle(
    chat_store: tuple[OracleNl2SqlAdapter, DbAdminChatStore],
) -> None:
    check_db_admin_chat_search(chat_store[1])
