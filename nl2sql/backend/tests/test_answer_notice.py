"""回答の注意書き（設定は製品ごと。#2405・#2449）を、SQL 生成のジョブ・DB 管理チャット・MCP で
確かめる。

文は backend が回答の確定の後に、回答とは別の項目（`notice`）として付ける。モデルに渡す DB 管理
DB 管理チャットの会話の履歴（前の質問と SQL）には入れない。MCP は API キーで呼んだ外部の
クライアントにだけ返す。
LLM・Oracle は決定論のスタブ（memory の保存先）。
"""

from __future__ import annotations

from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import Request
from pr_system_settings.answer_notice import DEFAULT_ANSWER_NOTICE_TEXT, AnswerNoticeRecord
from test_nl2sql_db_admin_chat_history import ALICE, _answer, _send
from test_nl2sql_db_admin_chat_history import setup as setup  # noqa: F401 - fixture
from test_sql_job import JobFixture, request, run
from test_sql_job import jobs as jobs

from app.features.mcp import tools as mcp_tools
from app.features.nl2sql.models import JobStatus, QueryResults
from app.features.nl2sql.oracle_adapter import OracleAdapterError
from app.security.service import get_security_service, reset_security_service


@pytest.fixture(autouse=True)
def _fresh_security_service() -> Iterator[None]:
    # 注意書きの設定はプロセスの中の共通認証の service が持つ（テストごとに初期化する）。
    reset_security_service()
    yield
    reset_security_service()


def test_job_result_gets_notice_outside_the_explanation(jobs: JobFixture) -> None:
    service, _, _ = jobs
    first = run(service, request())
    assert first.status == JobStatus.DONE
    assert first.result is not None
    assert first.result.notice == DEFAULT_ANSWER_NOTICE_TEXT
    assert DEFAULT_ANSWER_NOTICE_TEXT not in first.result.explanation


def test_job_uses_saved_text_and_omits_when_disabled(jobs: JobFixture) -> None:
    service, _, _ = jobs
    notice = get_security_service().answer_notice
    notice.save(AnswerNoticeRecord(enabled=True, text="独自の注意書き"))
    job = run(service, request())
    assert job.result is not None
    assert (
        job.result.notice
        == "独自の注意書き\n解決しない場合は、サポート窓口へお問い合わせください。"
    )

    notice.save(AnswerNoticeRecord(enabled=False, text="独自の注意書き"))
    job = run(service, request("顧客の一覧"))
    assert job.result is not None and job.result.notice is None


def test_failed_execution_does_not_get_notice(
    jobs: JobFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, _, _ = jobs

    def fail(*_args: object, **_kwargs: object) -> None:
        raise OracleAdapterError("合成の実行失敗 ORA-00942")

    monkeypatch.setattr(service, "execute_sql", fail)
    job = run(service, request())
    assert job.status == JobStatus.ERROR
    assert job.result is not None and job.result.notice is None


def test_db_admin_chat_turn_gets_notice_and_follow_up_context_does_not(
    setup: Any,  # noqa: F811
) -> None:
    _service, _adapter, ai = setup
    ai.responses.append(_answer("SELECT QTY FROM APP.ITEM_STOCK", "在庫の数量です"))
    first = _send(ALICE, "ITEM_STOCK の数量")
    assert first.turn.notice == DEFAULT_ANSWER_NOTICE_TEXT
    assert DEFAULT_ANSWER_NOTICE_TEXT not in first.turn.explanation

    ai.responses.append(_answer("SELECT COUNT(*) FROM APP.ITEM_STOCK"))
    _send(ALICE, "件数は？", conversation_id=first.conversation.id)
    context = ai.calls[-1]["context"]
    assert "ITEM_STOCK の数量" in context
    assert DEFAULT_ANSWER_NOTICE_TEXT.splitlines()[0] not in context


def _job(status: JobStatus, notice: str | None) -> Any:
    result = SimpleNamespace(
        engine_meta={},
        safety=SimpleNamespace(blocked_reason="", warnings=[], is_safe=True, safety_checked=True),
        generated_sql="SELECT 1 FROM DUAL",
        executable_sql="SELECT 1 FROM DUAL",
        explanation="説明",
        results=QueryResults(
            columns=[], rows=[], returned_count=0, total=0, has_more=False, truncated=False
        ),
        history_id="h-1",
        notice=notice,
    )
    return SimpleNamespace(
        job_id="job-1",
        status=status,
        profile_id="p-1",
        model_id=None,
        error_code=None,
        error_message=None,
        error_detail=None,
        requirement_outcome="",
        requirement_result=None,
        result=result,
    )


def _request_with(**state: Any) -> Request:
    return cast(Request, SimpleNamespace(state=SimpleNamespace(**state)))


def test_mcp_returns_notice_only_to_api_key_callers() -> None:
    assert mcp_tools.called_with_api_key(_request_with(api_key=object())) is True
    # Agent のサービストークン・local（認証なし）は API キーではない。
    assert mcp_tools.called_with_api_key(_request_with(service_token_claims={"sub": "u"})) is False
    assert mcp_tools.called_with_api_key(_request_with()) is False

    done = _job(JobStatus.DONE, "注意書き")
    output = mcp_tools._job_result(done, include_notice=True)
    assert output.notice == "注意書き"
    assert output.column_metadata == []
    assert mcp_tools._job_result(done).notice is None
    # 答えていない job（実行中・失敗）には付けない。
    assert (
        mcp_tools._job_result(_job(JobStatus.RUNNING, "注意書き"), include_notice=True).notice
        is None
    )
    assert (
        mcp_tools._job_result(_job(JobStatus.ERROR, "注意書き"), include_notice=True).notice is None
    )
