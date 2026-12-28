"""利用者に合わせた回答の書き方（#7304。D-7343）。使うのは RAG だけ。

チャットの最後の回答の生成にだけ使う。材料は、本人の会話の質問のうち、個人用の資料を使った会話・
消した会話の質問と、安全チェックが止めた質問を除いたもの。
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import replace
from datetime import datetime

from fastapi.concurrency import run_in_threadpool
from pr_backend_core.observability.model_purpose import async_call_with_model_purpose
from pr_system_settings.answer_style.records import AnswerStyleProvider
from pr_system_settings.answer_style.updater import (
    AnswerStyleUpdater,
    StyleQuestion,
    SummarizedStyle,
)

from app.clients.oci_enterprise_ai import OciEnterpriseAiClient
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag.loop_calls import submit_to_loop
from app.rag.personal_documents import used_personal_documents
from app.rag.request_context import (
    AuditRequestContext,
    caller_owns,
    current_audit_request_context,
    set_audit_request_context,
)
from app.security.service import get_security_service

# 1 回の更新で読む会話の数（新しい順）。
CONVERSATION_LIMIT = 50
# 裏の thread が読み取り・モデルの応答を待つ上限。
UPDATE_TIMEOUT_SECONDS = 300.0

# 質問を受けた event loop と、利用者ごとの範囲（裏の thread は、どちらも引き継がない）。
_loops: list[asyncio.AbstractEventLoop] = []
_contexts: dict[str, AuditRequestContext] = {}


async def current_answer_style() -> str:
    """いま質問している利用者のプロファイル。使わない・読めないときは空。"""
    user_uuid = current_audit_request_context().user_uuid or ""
    if not user_uuid:
        return ""
    return await run_in_threadpool(lambda: get_security_service().answer_style.current(user_uuid))


async def skip_question_while_off(asked_at: datetime) -> None:
    """質問を保存する前に呼ぶ。回答を待たないので、止めた・途中で切れた回答の質問も漏れない。"""
    user_uuid = current_audit_request_context().user_uuid or ""
    provider = get_security_service().answer_style
    if user_uuid and not provider.enabled:
        await run_in_threadpool(provider.skip_while_off, user_uuid, asked_at)


def notify_answer_style() -> None:
    """チャットの回答が終わったことを知らせる（要るときだけ、裏で更新する）。"""
    context = current_audit_request_context()
    if context.user_uuid:
        # system_admin でも、読むのは本人の会話だけ。
        _contexts[context.user_uuid] = replace(context, all_users_visible=False)
        _loops[:] = [asyncio.get_running_loop()]
        answer_style_updater.notify(context.user_uuid)


async def own_chat_questions(after: datetime) -> list[StyleQuestion]:
    """`after` より後に、本人がチャットで送った質問。"""
    oracle = OracleClient()
    found: list[StyleQuestion] = []
    conversations = await oracle.list_conversations(updated_since=after, limit=CONVERSATION_LIMIT)
    for conversation in conversations:
        if not caller_owns(conversation.user_id_hash):
            continue
        messages = await oracle.list_messages(conversation.id)
        if used_personal_documents(message.file_scope for message in messages):
            continue
        found += [
            StyleQuestion(message.content, message.created_at)
            for message in messages
            # 安全チェックが止めた質問は、本文の代わりに定型の文が保存されている（`ERROR`）。
            if message.role == "USER"
            and message.status == "COMPLETE"
            and message.created_at > after
        ]
    return found


def _in_loop[R](factory: Callable[[], Awaitable[R]]) -> R:
    return submit_to_loop(factory, _loops[0]).result(timeout=UPDATE_TIMEOUT_SECONDS)


def _questions(user_uuid: str, after: datetime) -> list[StyleQuestion]:
    async def read() -> list[StyleQuestion]:
        set_audit_request_context(_contexts[user_uuid])
        return await own_chat_questions(after)

    return _in_loop(read)


def _generate(system: str, payload: str) -> str:
    return _in_loop(
        lambda: async_call_with_model_purpose(
            "answer_style.summarize",
            OciEnterpriseAiClient(settings=get_settings()).generate,
            "",
            payload,
            system_prompt=system,
            response_schema=SummarizedStyle.model_json_schema(),
            response_schema_name="answer_style_summary",
        )
    )


def _provider() -> AnswerStyleProvider:
    return get_security_service().answer_style


answer_style_updater = AnswerStyleUpdater(
    provider=_provider, questions=_questions, generate=_generate
)
