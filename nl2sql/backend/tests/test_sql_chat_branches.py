"""NL2SQL チャットの質問のやり直しと分岐（#7236）。

決定 D-7236（docs/decisions/D-7236-chat-question-retry-branches.md）を確かめる。
"""

from __future__ import annotations

from collections.abc import Callable
from functools import partial
from typing import Any

import pytest
import test_chat_attachments
import test_nl2sql_ai_use_visibility
import test_sql_chat
from fastapi import HTTPException
from pydantic import ValidationError
from test_chat_attachments import _Client, _table_name, _upload
from test_nl2sql_ai_use_visibility import (
    ADMIN,
    ALICE,
    BOB,
    PAGE,
    _assert_others_content_forbidden,
    _chat_turn,
    _http,
)
from test_nl2sql_job_runtime import _repository, _worker
from test_sql_chat import ChatFixture, request, run

from app.features.nl2sql import router
from app.features.nl2sql import service as service_module
from app.features.nl2sql.models import (
    JobCreateRequest,
    JobData,
    Nl2SqlEngine,
    SqlChatBranchRequest,
    SqlChatData,
)
from app.features.nl2sql.service import Nl2SqlService
from app.settings import get_settings

# ほかのテストの fixture を使う。
attachment_service = test_chat_attachments.service
chats = test_nl2sql_ai_use_visibility.chats
chat = test_sql_chat.chat


def _retry_first(question: str, conversation_id: str) -> JobCreateRequest:
    return request(question).model_copy(update={"retry_conversation_id": conversation_id})


def _open(service: Nl2SqlService, conversation_id: str, job_id: str | None = None) -> SqlChatData:
    data = service.get_sql_chat(conversation_id, actor="user-1", job_id=job_id)
    assert data is not None
    return data


def _questions(data: SqlChatData) -> list[str]:
    return [turn.question for turn in data.turns]


def _three_turns(service: Nl2SqlService) -> list[JobData]:
    turns: list[JobData] = []
    for question in ("条件-1", "条件-2", "条件-3"):
        turns.append(run(service, request(question, turns[-1].job_id if turns else None)))
    return turns


def test_retry_uses_only_the_turns_before_the_question(chat: ChatFixture) -> None:
    """3 往復の 1 つ目からやり直すと 2・3 つ目が文脈に入らず、元の分岐は戻って続けられる。"""
    service, repository, client = chat
    first, second, third = _three_turns(service)
    conversation = first.job_id

    retried = run(service, _retry_first("条件-1-直し", conversation))
    assert retried.conversation_id == conversation
    assert not any(word in client.prompts[-1] for word in ("条件-2", "条件-3", "会話履歴"))
    shown = _open(service, conversation)
    assert _questions(shown) == ["条件-1-直し"]
    assert shown.turns[0].previous_branch_id == first.job_id
    follow = run(service, request("直しの続き", retried.job_id))
    assert "条件-1-直し" in client.prompts[-1] and "条件-2" not in client.prompts[-1]

    # 会話の一覧は 1 件のまま。
    page = service.list_sql_chats(actor="user-1", profile_ids=None)
    assert [item.id for item in page.items] == [conversation]

    # 元の分岐へ戻す。別の worker・開き直しでも残り、続きはその分岐だけを文脈にする。
    selected = service.select_sql_chat_branch(conversation, first.job_id, actor="user-1")
    assert _questions(selected) == ["条件-1", "条件-2", "条件-3"]
    assert _questions(_open(_worker(repository), conversation)) == ["条件-1", "条件-2", "条件-3"]
    run(service, request("条件-4", third.job_id))
    assert "条件-3" in client.prompts[-1] and "直し" not in client.prompts[-1]
    # 送った後は、選んだ記録でなく、最後に送ったターンの分岐を出す。
    assert _questions(_open(service, conversation))[-1] == "条件-4"
    run(service, request("直しの続き 2", follow.job_id))
    assert _questions(_open(service, conversation)) == ["条件-1-直し", "直しの続き", "直しの続き 2"]

    # 途中のやり直しは、その前のターンだけを使う。
    run(service, request("条件-2-直し", first.job_id))
    assert "条件-1" in client.prompts[-1] and "条件-3" not in client.prompts[-1]
    assert _questions(_open(service, conversation, second.job_id))[1] == "条件-2"


def test_deleting_the_conversation_removes_every_branch(chat: ChatFixture) -> None:
    service = chat[0]
    first, _, _ = _three_turns(service)
    retried = run(service, _retry_first("条件-1-直し", first.job_id))
    service.delete_sql_chat(first.job_id, actor="user-1")
    assert service.get_sql_chat(first.job_id, actor="user-1") is None
    for follow in (request("続き", retried.job_id), _retry_first("もう一度", first.job_id)):
        with pytest.raises(ValueError, match="前の会話が見つかりません"):
            service.start_job(follow, actor_user_uuid="user-1")


def test_retry_is_rejected_while_generating_or_with_another_parent(
    chat: ChatFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = chat[0]
    created = service.start_job(request(), actor_user_uuid="user-1", actor_is_system_admin=True)
    with pytest.raises(ValueError, match="生成が終わる"):
        service.start_job(_retry_first("直し", created.job_id), actor_user_uuid="user-1")
    assert service.run_next_nl2sql_job(worker_id="branch", job_id=created.job_id)
    second = run(service, request("続き", created.job_id))
    # 会話の最初のターンでない ID・前のターンとの同時の指定は受け付けない。
    with pytest.raises(ValueError, match="前の会話が見つかりません"):
        service.start_job(_retry_first("直し", second.job_id), actor_user_uuid="user-1")
    with pytest.raises(ValidationError):
        JobCreateRequest(question="直し", chat=True, previous_job_id="a", retry_conversation_id="b")
    # すべての分岐の合計にも上限がある（1 回で読める数を超えると、分岐を読み落とす）。
    monkeypatch.setattr(service_module, "CHAT_CONVERSATION_MAX_TURNS", 2)
    with pytest.raises(ValueError, match="会話が長すぎます"):
        service.start_job(_retry_first("直し", created.job_id), actor_user_uuid="user-1")


def test_attachments_do_not_leak_between_branches(
    attachment_service: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """添付の表は、付けた分岐の続きの生成と確認だけが読む。"""
    monkeypatch.setattr(get_settings(), "nl2sql_job_worker_mode", "external")
    attachment_id = _upload(attachment_service)
    client = _Client(_table_name(attachment_id))
    worker = _worker(_repository(), client)
    direct = {"engine": Nl2SqlEngine.ENTERPRISE_AI_DIRECT}

    first = run(worker, request("条件-1").model_copy(update=direct))
    second = run(
        worker,
        request("条件-2", first.job_id).model_copy(
            update={**direct, "attachment_ids": [attachment_id]}
        ),
    )
    run(worker, request("条件-3", second.job_id).model_copy(update=direct))
    assert "attachment_tables:" in client.contexts[-1]

    retry = request("条件-2-直し", first.job_id).model_copy(update=direct)
    client.contexts.clear()
    run(worker, retry)
    assert client.contexts and not any("attachment_tables:" in item for item in client.contexts)
    for prepared, expected in (
        (retry, 0),
        (request("続き", second.job_id).model_copy(update=direct), 1),
        # 最初の質問のやり直しに、会話に送信済みの添付を付け直せる。
        (
            _retry_first("条件-1-直し", first.job_id).model_copy(
                update={**direct, "attachment_ids": [attachment_id]}
            ),
            1,
        ),
    ):
        context = worker.chat_requirement_attachments(
            prepared, actor_user_uuid="user-1", actor_is_system_admin=True
        )
        assert len(context.tables) == expected


def test_only_the_owner_can_retry_or_select_a_branch(
    chat: ChatFixture,
    chats: dict[str, str],
) -> None:
    """やり直しと分岐の選択は持ち主だけ。system_admin は 403、ほかの利用者は 404（D-3244）。"""
    service = chat[0]
    first = chats["alice"]
    retry = _chat_turn("alice の直し").model_copy(update={"retry_conversation_id": first})
    created = router.create_job(retry, _http(ALICE)).data
    assert created is not None
    assert service.run_next_nl2sql_job(worker_id="branch", job_id=created.job_id)

    choose = SqlChatBranchRequest(job_id=first)
    calls: tuple[Callable[[Any], object], ...] = (
        lambda who: router.create_job(retry, _http(who)),
        lambda who: router.select_sql_chat_branch(first, choose, _http(who)),
    )
    for call in calls:
        _assert_others_content_forbidden(partial(call, ADMIN))
        with pytest.raises(HTTPException) as hidden:
            call(BOB)
        assert hidden.value.status_code == 404
    listed = router.list_sql_chats(_http(ALICE), PAGE).data
    assert listed is not None and [item.id for item in listed.items] == [first]

    # 閲覧だけの利用者も別の分岐は見られ、最後に使った分岐は変わらない。
    viewed = router.get_sql_chat(first, _http(ADMIN), job_id=first).data
    assert viewed is not None and [turn.job_id for turn in viewed.turns] == [first]
    current = router.get_sql_chat(first, _http(ALICE)).data
    assert current is not None and [turn.job_id for turn in current.turns] == [created.job_id]
    selected = router.select_sql_chat_branch(first, choose, _http(ALICE)).data
    assert selected is not None and [turn.job_id for turn in selected.turns] == [first]
    with pytest.raises(HTTPException) as missing:
        router.select_sql_chat_branch(first, SqlChatBranchRequest(job_id="x"), _http(ALICE))
    assert missing.value.status_code == 404
